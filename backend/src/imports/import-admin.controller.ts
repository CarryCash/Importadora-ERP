import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, NotFoundException, Optional, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { AccountingService } from '../accounting/accounting.service';
import { Permissions } from '../auth/permissions.decorator';
import { DatabaseService } from '../database/database.service';
import { ALLOCATION_BASES, allocate, basisWeights, type AllocationBasis } from './import-liquidation';
import { ImportsRepository } from './imports.repository';
import { upsertPayable, voidPayable } from '../finance/payables';

/*
 * Importaciones rehechas (D40, 2026-12-05, aprobado por el propietario).
 *   - Lista paginada con indicadores (en tránsito, en aduana, por recibir, atrasadas) y filtros.
 *   - Estados con orden fijo: Pedido → En tránsito → En aduana → Recibida en parte → En bodega,
 *     o Anulada. «Recibida en parte» y «En bodega» solo los pone Bodega → Recepción.
 *   - Datos del embarque editables y anulación con motivo mientras no se haya recibido nada.
 *   - Seguimiento (antes «Embarques y aduana», pantalla aparte): contenedor, puertos, fechas,
 *     depósito temporal, agente de aduana, eventos y documentos, dentro de la importación.
 *     Se guarda en logistics_import_expeditions (uno por importación) y sus eventos/documentos.
 * La liquidación (FOB, flete, seguro, ad valorem, FODINFA, ISD, IVA) sigue en /api/imports (D19).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const IMPORT_STATUS: Record<string, string> = {
  PENDING: 'Pedido',
  IN_TRANSIT: 'En tránsito',
  CUSTOMS: 'En aduana',
  PARTIAL: 'Recibida en parte',
  WAREHOUSE: 'En bodega',
  CANCELED: 'Anulada',
};
/** Cambios de estado que se hacen a mano (los de recepción los pone Bodega). */
const MANUAL: Record<string, string[]> = {
  PENDING: ['IN_TRANSIT', 'CUSTOMS'],
  IN_TRANSIT: ['PENDING', 'CUSTOMS'],
  CUSTOMS: ['IN_TRANSIT'],
  PARTIAL: [],
  WAREHOUSE: [],
  CANCELED: [],
};
const DOC_TYPES: Record<string, string> = {
  commercial_invoice: 'Factura comercial',
  bl: 'Conocimiento de embarque (BL / guía aérea)',
  packing_list: 'Lista de empaque',
  insurance: 'Póliza de seguro',
  origin_certificate: 'Certificado de origen',
  dai: 'Declaración aduanera (DAI)',
  permit: 'Permiso o registro (ARCSA, INEN, Agrocalidad)',
  payment: 'Comprobante de pago al exterior',
  other: 'Otro',
};
/** Conceptos de gasto de una importación (facturas de terceros en Ecuador). */
export const COST_CONCEPTS: Record<string, string> = {
  customs_broker: 'Agente de aduana',
  storage: 'Almacenaje / depósito temporal',
  port: 'Gastos portuarios y de naviera',
  demurrage: 'Demoraje / garantía de contenedor',
  inland_transport: 'Transporte a bodega',
  verification: 'Verificadora / inspección',
  permits: 'Permisos (ARCSA, INEN, Agrocalidad)',
  local_insurance: 'Seguro local',
  bank: 'Gastos bancarios',
  other: 'Otro',
};
export const CUSTOMS_REGIMES: Record<string, string> = {
  '10': '10 · Importación para el consumo',
  '20': '20 · Admisión temporal para reexportación en el mismo estado',
  '21': '21 · Admisión temporal para perfeccionamiento activo',
  '70': '70 · Depósito aduanero',
  other: 'Otro',
};
export const INSPECTION_CHANNELS: Record<string, string> = {
  automatic: 'Aforo automático',
  electronic: 'Aforo electrónico',
  documentary: 'Aforo documental',
  physical: 'Aforo físico',
};
const r4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

const TRACKING_FIELDS = [
  'mode', 'freight_forwarder', 'customs_broker', 'container_number', 'seal_number', 'cargo_type', 'transport_document_type',
  'origin_port', 'transshipment_ports', 'destination_port', 'etd', 'actual_departure', 'temporary_depot', 'temporary_depot_entry',
  'temporary_depot_release', 'domestic_carrier', 'notes',
] as const;
const TRACKING_DATES = new Set(['etd', 'actual_departure', 'temporary_depot_entry', 'temporary_depot_release']);

@Injectable()
export class ImportAdminService {
  constructor(
    private readonly db: DatabaseService,
    private readonly imports: ImportsRepository,
    @Optional() private readonly accounting?: AccountingService,
  ) {}

  private status(raw: unknown) {
    const s = String(raw ?? '').toUpperCase();
    return IMPORT_STATUS[s] ? s : 'PENDING';
  }

  async list(companyId: string, q: any) {
    const pageSize = Math.min(100, Math.max(10, Number(q?.pageSize) || 25));
    const page = Math.max(1, Math.floor(Number(q?.page) || 1));
    const params: unknown[] = [companyId];
    const where = ['i.company_id = $1'];
    const view = String(q?.view ?? 'open');
    if (view === 'open') where.push(`upper(COALESCE(i.status, 'PENDING')) NOT IN ('WAREHOUSE', 'CANCELED')`);
    else if (view === 'late') where.push(`upper(COALESCE(i.status, 'PENDING')) IN ('PENDING', 'IN_TRANSIT', 'CUSTOMS') AND i.estimated_arrival < CURRENT_DATE`);
    else if (IMPORT_STATUS[String(view).toUpperCase()]) { params.push(String(view).toUpperCase()); where.push(`upper(COALESCE(i.status, 'PENDING')) = $${params.length}`); }
    if (UUID.test(String(q?.supplier_id ?? ''))) { params.push(q.supplier_id); where.push(`i.supplier_id = $${params.length}`); }
    if (DATE.test(String(q?.from ?? ''))) { params.push(q.from); where.push(`i.import_date >= $${params.length}::date`); }
    if (DATE.test(String(q?.to ?? ''))) { params.push(q.to); where.push(`i.import_date <= $${params.length}::date`); }
    const search = String(q?.search ?? '').trim();
    if (search) {
      params.push(`%${search.toLowerCase()}%`);
      const n = params.length;
      where.push(`(lower(COALESCE(i.bl_number, '')) LIKE $${n} OR lower(COALESCE(i.tracking_number, '')) LIKE $${n} OR lower(COALESCE(i.supplier_invoice_number, '')) LIKE $${n}
                   OR lower(COALESCE(i.customs_declaration_number, '')) LIKE $${n} OR lower(s.name) LIKE $${n} OR lower(COALESCE(e.container_number, '')) LIKE $${n})`);
    }
    const from = `FROM imports i JOIN suppliers s ON s.id = i.supplier_id LEFT JOIN logistics_import_expeditions e ON e.import_id = i.id AND e.company_id = i.company_id WHERE ${where.join(' AND ')}`;
    const [rows, count, kpis] = await Promise.all([
      this.db.query(
        `SELECT i.id, i.import_date, i.bl_number, i.tracking_number, upper(COALESCE(i.status, 'PENDING')) status, i.incoterm, i.country, i.estimated_arrival, i.actual_arrival,
                i.fob_value, i.total_cost, i.liquidated_at, s.id supplier_id, s.name supplier, e.container_number, e.mode,
                (SELECT COALESCE(SUM(ii.expected_quantity), 0)::int FROM import_items ii WHERE ii.import_id = i.id) units,
                (SELECT COALESCE(SUM(ii.received_quantity), 0)::int FROM import_items ii WHERE ii.import_id = i.id) received
         ${from}
         ORDER BY (upper(COALESCE(i.status, 'PENDING')) IN ('WAREHOUSE', 'CANCELED')), i.estimated_arrival NULLS LAST, i.import_date DESC
         LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        params,
      ),
      this.db.query(`SELECT COUNT(*)::int n ${from}`, params),
      this.db.query(
        `SELECT COUNT(*) FILTER (WHERE upper(COALESCE(status, 'PENDING')) = 'PENDING')::int pending,
                COUNT(*) FILTER (WHERE upper(status) = 'IN_TRANSIT')::int in_transit,
                COUNT(*) FILTER (WHERE upper(status) = 'CUSTOMS')::int customs,
                COUNT(*) FILTER (WHERE upper(status) IN ('PENDING', 'IN_TRANSIT', 'CUSTOMS', 'PARTIAL'))::int to_receive,
                COUNT(*) FILTER (WHERE upper(COALESCE(status, 'PENDING')) IN ('PENDING', 'IN_TRANSIT', 'CUSTOMS') AND estimated_arrival < CURRENT_DATE)::int late,
                COALESCE(SUM(fob_value) FILTER (WHERE upper(COALESCE(status, 'PENDING')) IN ('PENDING', 'IN_TRANSIT', 'CUSTOMS', 'PARTIAL')), 0)::numeric fob_open
         FROM imports WHERE company_id = $1`,
        [companyId],
      ),
    ]);
    const k = kpis.rows[0];
    return {
      items: rows.rows.map((r) => ({ ...r, status: this.status(r.status), fob_value: Number(r.fob_value ?? 0), total_cost: r.total_cost === null ? null : Number(r.total_cost) })),
      total: count.rows[0].n,
      page,
      pageSize,
      kpis: { ...k, fob_open: r2(Number(k.fob_open)) },
    };
  }

  private async header(companyId: string, id: string, client: any = this.db, lock = false) {
    const row = (await client.query(
      `SELECT i.*, upper(COALESCE(i.status, 'PENDING')) status, s.name supplier, s.country supplier_country, u.full_name cancelled_by_name
       FROM imports i JOIN suppliers s ON s.id = i.supplier_id LEFT JOIN users u ON u.id = i.cancelled_by
       WHERE i.id = $1 AND i.company_id = $2 ${lock ? 'FOR UPDATE OF i' : ''}`,
      [id, companyId],
    )).rows[0];
    if (!row) throw new NotFoundException('Importación no encontrada.');
    return { ...row, status: this.status(row.status) };
  }

  async detail(companyId: string, id: string) {
    const head = await this.header(companyId, id);
    const [totals, receipts, tracking, costs] = await Promise.all([
      this.db.query(
        `SELECT COALESCE(SUM(expected_quantity), 0)::int units, COALESCE(SUM(received_quantity), 0)::int received, COUNT(*)::int lines FROM import_items WHERE import_id = $1`,
        [id],
      ),
      this.db.query(
        `SELECT g.id, g.receipt_number, g.status, g.closed_at, w.name warehouse,
                (SELECT COALESCE(SUM(gi.received_quantity), 0)::int FROM goods_receipt_items gi WHERE gi.receipt_id = g.id) units,
                (SELECT COALESCE(SUM(gi.damaged_quantity), 0)::int FROM goods_receipt_items gi WHERE gi.receipt_id = g.id) damaged
         FROM goods_receipts g LEFT JOIN warehouses w ON w.id = g.target_warehouse_id
         WHERE g.company_id = $1 AND g.source_type = 'import' AND g.source_id = $2 ORDER BY g.created_at`,
        [companyId, id],
      ),
      this.tracking(companyId, id),
      this.db.query(
        `SELECT c.id, c.concept, c.description, c.supplier_id, COALESCE(s.name, c.supplier_name) supplier, c.invoice_number, c.invoice_date, c.amount, c.iva_rate,
                c.iva_amount, c.basis, c.after_receipt, c.sold_share, c.created_at, u.full_name created_by
         FROM import_costs c LEFT JOIN suppliers s ON s.id = c.supplier_id LEFT JOIN users u ON u.id = c.created_by
         WHERE c.import_id = $1 AND c.company_id = $2 ORDER BY c.after_receipt, c.created_at`,
        [id, companyId],
      ),
    ]);
    const t = totals.rows[0];
    const openReceipt = receipts.rows.some((r) => ['in_progress', 'inspection', 'ready'].includes(r.status));
    return {
      import: {
        id: head.id, status: head.status, status_label: IMPORT_STATUS[head.status], supplier_id: head.supplier_id, supplier: head.supplier,
        import_date: head.import_date, country: head.country || head.supplier_country, incoterm: head.incoterm, courier: head.courier,
        bl_number: head.bl_number, tracking_number: head.tracking_number, supplier_invoice_number: head.supplier_invoice_number,
        customs_declaration_number: head.customs_declaration_number, estimated_arrival: head.estimated_arrival, actual_arrival: head.actual_arrival,
        status_changed_at: head.status_changed_at, notes: head.notes, liquidated_at: head.liquidated_at,
        customs_regime: head.customs_regime, inspection_channel: head.inspection_channel, senae_liquidation_number: head.senae_liquidation_number,
        taxes_paid_at: head.taxes_paid_at, post_receipt_costs: Number(head.post_receipt_costs ?? 0), allocation_basis: head.allocation_basis,
        fob_value: Number(head.fob_value ?? 0), total_cost: head.total_cost === null ? null : Number(head.total_cost),
        cancelled_at: head.cancelled_at, cancel_reason: head.cancel_reason, cancelled_by: head.cancelled_by_name,
      },
      totals: t,
      receipts: receipts.rows,
      tracking,
      allowed: MANUAL[head.status] ?? [],
      can_receive: ['PENDING', 'IN_TRANSIT', 'CUSTOMS', 'PARTIAL'].includes(head.status) && t.received < t.units,
      can_cancel: head.status !== 'CANCELED' && t.received === 0 && !openReceipt,
      statuses: IMPORT_STATUS,
      document_types: DOC_TYPES,
      costs: costs.rows.map((c) => ({ ...c, amount: Number(c.amount), iva_rate: Number(c.iva_rate), iva_amount: Number(c.iva_amount), sold_share: c.sold_share === null ? null : Number(c.sold_share) })),
      cost_concepts: COST_CONCEPTS,
      customs_regimes: CUSTOMS_REGIMES,
      inspection_channels: INSPECTION_CHANNELS,
    };
  }

  private async tracking(companyId: string, importId: string) {
    const e = (await this.db.query(`SELECT * FROM logistics_import_expeditions WHERE company_id = $1 AND import_id = $2`, [companyId, importId])).rows[0] ?? null;
    if (!e) return { expedition: null, events: [], documents: [] };
    const [events, documents] = await Promise.all([
      this.db.query(
        `SELECT ev.id, ev.event_type, ev.title, ev.description, ev.occurred_at, ev.location, ev.is_incident, u.full_name created_by
         FROM logistics_expedition_events ev LEFT JOIN users u ON u.id = ev.created_by
         WHERE ev.company_id = $1 AND ev.direction = 'import' AND ev.expedition_id = $2 ORDER BY ev.occurred_at DESC, ev.created_at DESC`,
        [companyId, e.id],
      ),
      this.db.query(
        `SELECT d.id, d.document_type, d.document_number, d.file_name, d.notes, d.created_at, u.full_name uploaded_by
         FROM logistics_expedition_documents d LEFT JOIN users u ON u.id = d.uploaded_by
         WHERE d.company_id = $1 AND d.direction = 'import' AND d.expedition_id = $2 ORDER BY d.created_at DESC`,
        [companyId, e.id],
      ),
    ]);
    return { expedition: e, events: events.rows, documents: documents.rows };
  }

  /** Expediente de seguimiento de la importación (se crea la primera vez). */
  private async expeditionId(client: any, companyId: string, userId: string, importId: string) {
    const row = (await client.query(
      `INSERT INTO logistics_import_expeditions(company_id, import_id, created_by, status) VALUES ($1, $2, $3, 'planned')
       ON CONFLICT (company_id, import_id) DO UPDATE SET updated_at = now() RETURNING id`,
      [companyId, importId, userId],
    )).rows[0];
    return row.id as string;
  }

  private async event(client: any, companyId: string, userId: string, importId: string, ev: { type: string; title: string; description?: string | null; occurred_at?: string | null; location?: string | null; incident?: boolean }) {
    const expeditionId = await this.expeditionId(client, companyId, userId, importId);
    await client.query(
      `INSERT INTO logistics_expedition_events(company_id, direction, expedition_id, event_type, title, description, occurred_at, location, is_incident, created_by)
       VALUES ($1, 'import', $2, $3, $4, $5, COALESCE($6::timestamptz, now()), $7, $8, $9)`,
      [companyId, expeditionId, ev.type, ev.title, ev.description ?? null, ev.occurred_at ?? null, ev.location ?? null, Boolean(ev.incident), userId],
    );
  }

  /** Datos del embarque que se pueden corregir mientras la importación no esté anulada. */
  async update(companyId: string, userId: string, id: string, body: any) {
    const head = await this.header(companyId, id);
    if (head.status === 'CANCELED') throw new ConflictException('La importación está anulada.');
    const text = (k: string, max: number) => (body?.[k] === undefined ? undefined : String(body[k] ?? '').trim().slice(0, max) || null);
    const date = (k: string, label: string) => {
      if (body?.[k] === undefined) return undefined;
      const v = String(body[k] ?? '').trim();
      if (!v) return null;
      if (!DATE.test(v)) throw new BadRequestException(`${label} no es una fecha válida.`);
      return v;
    };
    const cols: Record<string, unknown> = {
      bl_number: text('bl_number', 100),
      tracking_number: text('tracking_number', 100),
      courier: text('courier', 120),
      country: text('country', 80),
      supplier_invoice_number: text('supplier_invoice_number', 100),
      customs_declaration_number: text('customs_declaration_number', 60),
      notes: text('notes', 2000),
      estimated_arrival: date('estimated_arrival', 'La llegada estimada'),
      customs_regime: body?.customs_regime === undefined ? undefined : CUSTOMS_REGIMES[String(body.customs_regime)] ? String(body.customs_regime) : null,
      inspection_channel: body?.inspection_channel === undefined ? undefined : INSPECTION_CHANNELS[String(body.inspection_channel)] ? String(body.inspection_channel) : null,
      senae_liquidation_number: text('senae_liquidation_number', 60),
      taxes_paid_at: date('taxes_paid_at', 'La fecha de pago de tributos'),
      import_date: date('import_date', 'La fecha del pedido'),
    };
    if (cols.import_date === null) throw new BadRequestException('La fecha del pedido es obligatoria.');
    const keys = Object.keys(cols).filter((k) => cols[k] !== undefined);
    if (!keys.length) return this.detail(companyId, id);
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE imports SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = now() WHERE id = $1 AND company_id = $2`,
        [id, companyId, ...keys.map((k) => cols[k])],
      );
      if (cols.estimated_arrival !== undefined && String(cols.estimated_arrival ?? '') !== String(head.estimated_arrival ? new Date(head.estimated_arrival).toISOString().slice(0, 10) : '')) {
        await this.event(client, companyId, userId, id, { type: 'eta_change', title: cols.estimated_arrival ? `Nueva llegada estimada: ${cols.estimated_arrival}` : 'Llegada estimada sin fecha' });
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.detail(companyId, id);
  }

  async changeStatus(companyId: string, userId: string, id: string, body: any) {
    const next = String(body?.status ?? '').toUpperCase();
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const head = await this.header(companyId, id, client, true);
      if (next === 'PARTIAL' || next === 'WAREHOUSE') throw new BadRequestException('«Recibida» la pone Bodega → Recepción al recibir la mercadería.');
      if (next === 'CANCELED') throw new BadRequestException('Para anular usa «Anular importación» (pide el motivo).');
      if (!(MANUAL[head.status] ?? []).includes(next)) throw new ConflictException(`No se puede pasar de «${IMPORT_STATUS[head.status]}» a «${IMPORT_STATUS[next] ?? next}».`);
      await client.query(`UPDATE imports SET status = $3, status_changed_at = now(), updated_at = now() WHERE id = $1 AND company_id = $2`, [id, companyId, next]);
      const note = String(body?.note ?? '').trim().slice(0, 300) || null;
      await this.event(client, companyId, userId, id, { type: 'status', title: `${IMPORT_STATUS[head.status]} → ${IMPORT_STATUS[next]}`, description: note });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.detail(companyId, id);
  }

  async cancel(companyId: string, userId: string, id: string, body: any) {
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se anula (mínimo 5 caracteres).');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const head = await this.header(companyId, id, client, true);
      if (head.status === 'CANCELED') throw new ConflictException('La importación ya está anulada.');
      const received = (await client.query('SELECT COALESCE(SUM(received_quantity), 0)::int n FROM import_items WHERE import_id = $1', [id])).rows[0].n;
      if (received > 0) throw new ConflictException('Ya se recibió mercadería de esta importación: no se anula.');
      const open = (await client.query(`SELECT receipt_number FROM goods_receipts WHERE company_id = $1 AND source_type = 'import' AND source_id = $2 AND status IN ('in_progress', 'inspection', 'ready') LIMIT 1`, [companyId, id])).rows[0];
      if (open) throw new ConflictException(`La recepción ${open.receipt_number} está abierta: anúlala en Bodega → Recepción primero.`);
      await client.query(
        `UPDATE imports SET status = 'CANCELED', cancelled_at = now(), cancelled_by = $3, cancel_reason = $4, status_changed_at = now(), updated_at = now() WHERE id = $1 AND company_id = $2`,
        [id, companyId, userId, reason],
      );
      // La deuda con el proveedor se anula; si ya hay pagos (anticipo), no se anula la importación.
      await voidPayable(client, 'import', id, `Importación anulada: ${reason}`);
      await voidPayable(client, 'import_customs', id, `Importación anulada: ${reason}`);
      await this.accounting?.syncPayableBySource(client, companyId, 'import', id, userId);
      await this.accounting?.syncPayableBySource(client, companyId, 'import_customs', id, userId);
      for (const c of (await client.query('SELECT id FROM import_costs WHERE import_id = $1', [id])).rows) {
        await voidPayable(client, 'import_cost', c.id, `Importación anulada: ${reason}`);
        await this.accounting?.syncPayableBySource(client, companyId, 'import_cost', c.id, userId);
      }
      await this.event(client, companyId, userId, id, { type: 'cancelled', title: 'Importación anulada', description: reason, incident: true });
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'import.cancel', 'imports', $3, 200, $4::jsonb)`,
        [companyId, userId, id, JSON.stringify({ reason, previous_status: head.status })],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.detail(companyId, id);
  }

  /** Datos del seguimiento: contenedor, puertos, fechas, depósito temporal, agente de aduana. */
  async updateTracking(companyId: string, userId: string, id: string, body: any) {
    const head = await this.header(companyId, id);
    if (head.status === 'CANCELED') throw new ConflictException('La importación está anulada.');
    const values: Record<string, unknown> = {};
    for (const k of TRACKING_FIELDS) {
      if (body?.[k] === undefined) continue;
      const v = String(body[k] ?? '').trim();
      if (TRACKING_DATES.has(k)) {
        if (v && !DATE.test(v)) throw new BadRequestException('Revisa las fechas del seguimiento.');
        values[k] = v || null;
      } else {
        values[k] = v.slice(0, k === 'notes' ? 2000 : 160) || null;
      }
    }
    if (values.mode && !['sea', 'air', 'land', 'courier'].includes(String(values.mode))) throw new BadRequestException('Medio de transporte no válido.');
    if (values.transport_document_type && !['bl', 'awb', 'cmr', 'other'].includes(String(values.transport_document_type))) throw new BadRequestException('Tipo de documento de transporte no válido.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const expeditionId = await this.expeditionId(client, companyId, userId, id);
      const keys = Object.keys(values);
      if (keys.length) {
        await client.query(
          `UPDATE logistics_import_expeditions SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = now() WHERE id = $1 AND company_id = $2`,
          [expeditionId, companyId, ...keys.map((k) => values[k])],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.tracking(companyId, id);
  }

  // ─── Gastos de la importación (D41) ──────────────────────────────────────
  /**
   * Registra un gasto (factura de un tercero). Antes de recibir se suma a la liquidación y cambia el
   * costo de cada producto. Después de recibir ajusta el costo de lo recibido: los lotes en bodega
   * suben su costo unitario y lo que falta recibir entra ya con el costo nuevo; lo ya vendido conserva
   * su costo de venta y su parte queda anotada (sold_share) para tratarla como gasto del período.
   */
  async addCost(companyId: string, userId: string, id: string, body: any) {
    const head = await this.header(companyId, id);
    if (head.status === 'CANCELED') throw new ConflictException('La importación está anulada.');
    const concept = COST_CONCEPTS[String(body?.concept ?? '')] ? String(body.concept) : null;
    if (!concept) throw new BadRequestException('Elige el concepto del gasto.');
    const amount = Number(String(body?.amount ?? '').replace(',', '.'));
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Escribe el monto sin IVA.');
    const ivaRate = Number(body?.iva_rate ?? 0);
    if (![0, 5, 15].includes(ivaRate)) throw new BadRequestException('El IVA del gasto es 0, 5 o 15 %.');
    const basis = (ALLOCATION_BASES as string[]).includes(String(body?.basis)) ? (body.basis as AllocationBasis) : 'fob';
    let supplierId: string | null = null;
    if (body?.supplier_id) {
      if (!UUID.test(String(body.supplier_id))) throw new BadRequestException('Proveedor no válido.');
      const sup = (await this.db.query('SELECT id FROM suppliers WHERE id = $1 AND company_id = $2', [body.supplier_id, companyId])).rows[0];
      if (!sup) throw new NotFoundException('Proveedor no encontrado.');
      supplierId = sup.id;
    }
    const supplierName = supplierId ? null : String(body?.supplier_name ?? '').trim().slice(0, 200) || null;
    const invoice = String(body?.invoice_number ?? '').trim().slice(0, 40) || null;
    if (invoice && !/^\d{3}-\d{3}-\d{1,9}$/.test(invoice)) throw new BadRequestException('El número de factura tiene el formato 001-001-000000123.');
    const invoiceDate = String(body?.invoice_date ?? '').trim() || null;
    if (invoiceDate && !DATE.test(invoiceDate)) throw new BadRequestException('La fecha de la factura no es válida.');
    const amount2 = r2(amount);
    const iva = r2((amount2 * ivaRate) / 100);
    const description = String(body?.description ?? '').trim().slice(0, 300) || null;

    const client = await this.db.getPool().connect();
    let costId: string;
    let afterReceipt = false;
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM imports WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId]);
      const items = (await client.query(
        `SELECT id, product_id, expected_quantity::int quantity, received_quantity::int received, fob_amount, weight_kg, volume_m3 FROM import_items WHERE import_id = $1 ORDER BY created_at, id`,
        [id],
      )).rows;
      const received = items.reduce((t: number, i: any) => t + Number(i.received), 0);
      const open = (await client.query(`SELECT receipt_number FROM goods_receipts WHERE company_id = $1 AND source_type = 'import' AND source_id = $2 AND status IN ('in_progress', 'inspection', 'ready') LIMIT 1`, [companyId, id])).rows[0];
      if (open) throw new ConflictException(`La recepción ${open.receipt_number} está abierta: termínala o anúlala antes de registrar gastos.`);
      afterReceipt = received > 0;
      // Se valida el reparto antes de guardar (por ejemplo, si falta el peso de los productos).
      const weights = basisWeights(basis, items.map((i: any) => ({ fob: Number(i.fob_amount), quantity: Number(i.quantity), weight: Number(i.weight_kg), volume: Number(i.volume_m3) })), 'el gasto');
      costId = (await client.query(
        `INSERT INTO import_costs(company_id, import_id, concept, description, supplier_id, supplier_name, invoice_number, invoice_date, amount, iva_rate, iva_amount, basis, after_receipt, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
        [companyId, id, concept, description, supplierId, supplierName, invoice, invoiceDate, amount2, ivaRate, iva, basis, afterReceipt, userId],
      )).rows[0].id;
      // Cuenta por pagar de la factura del gasto (D44).
      await upsertPayable(client, {
        companyId,
        supplierId,
        supplierName,
        sourceType: 'import_cost',
        sourceId: costId,
        documentNumber: invoice,
        documentDate: invoiceDate || new Date().toISOString().slice(0, 10),
        description: `${COST_CONCEPTS[concept]}${head.bl_number ? ` · BL ${head.bl_number}` : ''}`,
        subtotal: amount2,
        tax: iva,
        total: r2(amount2 + iva),
        userId,
      });
      if (afterReceipt) {
        const shares = allocate(amount2, weights);
        let soldShare = 0;
        let pendingShare = 0;
        for (const [i, item] of items.entries()) {
          if (!shares[i]) continue;
          const inc = r4(shares[i] / Number(item.quantity));
          // Lo que aún no llega entrará a bodega con este mayor costo (D73: queda en tránsito hasta recibirse).
          pendingShare += Math.max(0, Number(item.quantity) - Number(item.received)) * inc;
          await client.query(
            `UPDATE import_items SET unit_cost = unit_cost + $2, post_receipt_amount = post_receipt_amount + $3, landed_total = landed_total + $3,
               local_costs_amount = local_costs_amount + $3 WHERE id = $1`,
            [item.id, inc, shares[i]],
          );
          // Lotes ya recibidos de esta importación: sube su costo unitario.
          const batches = (await client.query(
            `UPDATE product_batches SET unit_cost = COALESCE(unit_cost, 0) + $3 WHERE import_id = $1 AND product_id = $2 RETURNING id`,
            [id, item.product_id, inc],
          )).rows.map((b: any) => b.id);
          if (batches.length) {
            const onHand = Number((await client.query('SELECT COALESCE(SUM(quantity), 0) q FROM inventory WHERE batch_id = ANY($1::uuid[])', [batches])).rows[0].q);
            soldShare += Math.max(0, Number(item.received) - onHand) * inc;
          }
        }
        await client.query('UPDATE import_costs SET sold_share = $2, in_transit_share = $3 WHERE id = $1', [costId, r2(soldShare), r2(pendingShare)]);
        await client.query(
          `UPDATE imports SET total_cost = COALESCE(total_cost, 0) + $3, post_receipt_costs = post_receipt_costs + $3, updated_at = now() WHERE id = $1 AND company_id = $2`,
          [id, companyId, amount2],
        );
      }
      // Asiento D73 del gasto: a tránsito antes de recibir; después, a Inventario / Costo de ventas / tránsito.
      await this.accounting?.syncPayableBySource(client, companyId, 'import_cost', costId, userId);
      await this.event(client, companyId, userId, id, {
        type: 'cost',
        title: `Gasto: ${COST_CONCEPTS[concept]} ${amount2.toFixed(2)} USD${afterReceipt ? ' (ajusta el costo de lo recibido)' : ''}`,
        description: [supplierName, invoice && `Factura ${invoice}`, description].filter(Boolean).join(' · ') || null,
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    if (!afterReceipt) {
      // Antes de recibir: se vuelve a liquidar con los gastos detallados.
      try {
        await this.imports.updateLiquidation(companyId, id, {});
      } catch (error) {
        // Deshace el gasto: primero su asiento (por diferencia, con la deuda anulada) y luego los registros.
        const undo = await this.db.getPool().connect();
        try {
          await undo.query('BEGIN');
          await undo.query(`UPDATE payables SET status = 'void', voided_at = now(), void_reason = 'Gasto no aplicado' WHERE source_type = 'import_cost' AND source_id = $1 AND paid_amount = 0`, [costId]);
          await this.accounting?.syncPayableBySource(undo, companyId, 'import_cost', costId, userId);
          await undo.query(`DELETE FROM payables WHERE source_type = 'import_cost' AND source_id = $1 AND paid_amount = 0`, [costId]);
          await undo.query('DELETE FROM import_costs WHERE id = $1', [costId]);
          await undo.query('COMMIT');
        } catch {
          await undo.query('ROLLBACK');
        } finally {
          undo.release();
        }
        throw error;
      }
    }
    return this.detail(companyId, id);
  }

  /** Quita un gasto que todavía no se aplicó a mercadería recibida, y vuelve a liquidar. */
  async removeCost(companyId: string, userId: string, id: string, costId: string) {
    const cost = (await this.db.query('SELECT id, after_receipt, concept, amount FROM import_costs WHERE id = $1 AND import_id = $2 AND company_id = $3', [costId, id, companyId])).rows[0];
    if (!cost) throw new NotFoundException('Gasto no encontrado.');
    if (cost.after_receipt) throw new ConflictException('Ese gasto ya ajustó el costo de mercadería recibida: no se quita. Registra uno por la diferencia.');
    const received = (await this.db.query('SELECT COALESCE(SUM(received_quantity), 0)::int n FROM import_items WHERE import_id = $1', [id])).rows[0].n;
    if (received > 0) throw new ConflictException('Ya se recibió mercadería: la liquidación quedó fija y ese gasto no se puede quitar.');
    {
      const c = await this.db.getPool().connect();
      try {
        await c.query('BEGIN');
        await voidPayable(c, 'import_cost', costId, 'Gasto quitado de la importación');
        await this.accounting?.syncPayableBySource(c, companyId, 'import_cost', costId, userId);
        await c.query('DELETE FROM import_costs WHERE id = $1', [costId]);
        await c.query('COMMIT');
      } catch (error) {
        await c.query('ROLLBACK');
        throw error;
      } finally {
        c.release();
      }
    }
    await this.imports.updateLiquidation(companyId, id, {});
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await this.event(client, companyId, userId, id, { type: 'cost', title: `Gasto quitado: ${COST_CONCEPTS[cost.concept] ?? cost.concept} ${Number(cost.amount).toFixed(2)} USD` });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.detail(companyId, id);
  }

  async addEvent(companyId: string, userId: string, id: string, body: any) {
    await this.header(companyId, id);
    const title = String(body?.title ?? '').trim().slice(0, 160);
    if (title.length < 3) throw new BadRequestException('Escribe qué pasó (por ejemplo «Zarpó de Shanghái»).');
    const occurred = String(body?.occurred_at ?? '').trim();
    if (occurred && Number.isNaN(new Date(occurred).getTime())) throw new BadRequestException('La fecha del evento no es válida.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await this.event(client, companyId, userId, id, {
        type: body?.is_incident ? 'incident' : 'milestone',
        title,
        description: String(body?.description ?? '').trim().slice(0, 1000) || null,
        occurred_at: occurred || null,
        location: String(body?.location ?? '').trim().slice(0, 160) || null,
        incident: Boolean(body?.is_incident),
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.tracking(companyId, id);
  }

  async addDocument(companyId: string, userId: string, id: string, body: any) {
    await this.header(companyId, id);
    const type = DOC_TYPES[String(body?.document_type ?? '')] ? String(body.document_type) : null;
    if (!type) throw new BadRequestException('Elige el tipo de documento.');
    const number = String(body?.document_number ?? '').trim().slice(0, 100) || null;
    const notes = String(body?.notes ?? '').trim().slice(0, 500) || null;
    if (!number && !notes) throw new BadRequestException('Escribe el número del documento o una nota.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const expeditionId = await this.expeditionId(client, companyId, userId, id);
      await client.query(
        `INSERT INTO logistics_expedition_documents(company_id, direction, expedition_id, document_type, document_number, file_name, notes, uploaded_by)
         VALUES ($1, 'import', $2, $3, $4, $5, $6, $7)`,
        [companyId, expeditionId, type, number, `${DOC_TYPES[type]}${number ? ` ${number}` : ''}`, notes, userId],
      );
      // La DAI es la declaración aduanera de la importación: se guarda también en la cabecera.
      if (type === 'dai' && number) await client.query('UPDATE imports SET customs_declaration_number = $3, updated_at = now() WHERE id = $1 AND company_id = $2', [id, companyId, number]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return this.tracking(companyId, id);
  }
}

@Controller('api/import-admin')
export class ImportAdminController {
  constructor(private readonly service: ImportAdminService) {}

  @Get('imports') @Permissions('imports.read')
  list(@Req() req: any, @Query() q: unknown) { return this.service.list(req.user.company_id, q); }

  @Get('imports/:id') @Permissions('imports.read')
  detail(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.detail(req.user.company_id, id); }

  @Patch('imports/:id') @Permissions('imports.write')
  update(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.update(req.user.company_id, req.user.sub, id, body); }

  @Post('imports/:id/status') @Permissions('imports.write')
  status(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.changeStatus(req.user.company_id, req.user.sub, id, body); }

  @Post('imports/:id/cancel') @Permissions('imports.write')
  cancel(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.cancel(req.user.company_id, req.user.sub, id, body); }

  @Patch('imports/:id/tracking') @Permissions('imports.write')
  tracking(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.updateTracking(req.user.company_id, req.user.sub, id, body); }

  @Post('imports/:id/costs') @Permissions('imports.write')
  addCost(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.addCost(req.user.company_id, req.user.sub, id, body); }

  @Post('imports/:id/costs/:costId/remove') @Permissions('imports.write')
  removeCost(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Param('costId', ParseUUIDPipe) costId: string) { return this.service.removeCost(req.user.company_id, req.user.sub, id, costId); }

  @Post('imports/:id/events') @Permissions('imports.write')
  event(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.addEvent(req.user.company_id, req.user.sub, id, body); }

  @Post('imports/:id/documents') @Permissions('imports.write')
  document(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.addDocument(req.user.company_id, req.user.sub, id, body); }
}
