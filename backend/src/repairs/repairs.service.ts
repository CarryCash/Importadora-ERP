import { paidFrom, repairSales } from './repair-sales';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { CustomersService } from '../customers/customers.service';
import { DatabaseService } from '../database/database.service';
import { PrivacyService } from '../privacy/privacy.service';
import { renderRepairPdf, type RepairDoc } from './repair-pdf';
import {
  CHECK_METHODS,
  CHECK_RESULTS,
  CHECKLIST,
  NOTICE_METHODS,
  OPEN_STATUSES,
  STATUS_LABELS,
  canMove,
  containsUnlockCode,
  imageType,
  nextStatuses,
  normalizeChecklist,
  phoneKey,
  readQuickJobs,
  readRepairSettings,
  type NoticeMethod,
  type RepairStatus,
  warrantyExpiry,
  whatsappNumber,
} from './repair-rules';

export interface Actor {
  companyId: string;
  userId: string;
  branchId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const MAX_PHOTOS_PER_FINDING = 12;
const FINDING_KINDS = ['intake', 'finding', 'repair', 'delivery', 'approval', 'correction'] as const;
const DOC_KINDS = ['intake', 'report', 'delivery'] as const;
const NOTICE_TOPICS = ['intake', 'finding', 'approval', 'ready', 'delivery', 'other'] as const;
const PIN_MESSAGE = 'No registre el PIN, patrón ni contraseña del cliente. Si hace falta para probar el equipo, el cliente lo ingresa en persona.';
const APPROVAL_CHANNELS = ['whatsapp', 'presencial', 'llamada'] as const;

function noUnlockCode(...values: unknown[]) {
  if (values.some((v) => containsUnlockCode(v))) throw new BadRequestException(PIN_MESSAGE);
}
/** Búsqueda sin tildes ni mayúsculas («maria» encuentra «María»). */
export const FOLD = (expr: string) => `translate(lower(${expr}), 'áéíóúüñàèìòù', 'aeiouunaeiou')`;
const DEVICE_TYPES = ['celular', 'tablet', 'laptop', 'reloj', 'otro'] as const;

function text(value: unknown, max: number, field: string, required = false): string | null {
  const s = typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : String(value).trim();
  if (!s) {
    if (required) throw new BadRequestException(`Falta «${field}».`);
    return null;
  }
  if (s.length > max) throw new BadRequestException(`«${field}» admite hasta ${max} caracteres.`);
  return s;
}

function money(value: unknown, field: string): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100000) throw new BadRequestException(`«${field}» no es un valor válido.`);
  return Math.round(n * 100) / 100;
}

function days(value: unknown, fallback: number) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 365) throw new BadRequestException('Los días de garantía van de 0 a 365.');
  return n;
}

/** Lo pagado: los cobros de la Caja; si la orden no tiene (recibida en el ERP), el anticipo anotado. */
/** Lo pagado sin ventas unidas (compatibilidad); ver paidFrom en repair-sales.ts. */
export function paidTotal(o: { advance: unknown }, payments: Array<{ kind: string; amount: number }>) {
  return paidFrom(o, payments, []);
}

@Injectable()
export class RepairsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly customers: CustomersService,
  ) {}

  private async tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private event(client: PoolClient | DatabaseService, actor: Actor, orderId: string, event: string, detail: Record<string, unknown> = {}) {
    return client.query(`INSERT INTO repair_events (company_id, order_id, event, detail, created_by) VALUES ($1, $2, $3, $4, $5)`, [
      actor.companyId,
      orderId,
      event,
      JSON.stringify(detail),
      actor.userId,
    ]);
  }

  // ── Configuración ─────────────────────────────────────────────────────

  async settings(companyId: string) {
    const r = await this.db.query(`SELECT settings->'repairs' AS repairs FROM company_settings WHERE company_id = $1`, [companyId]);
    return readRepairSettings(r.rows[0]?.repairs);
  }

  async meta(companyId: string) {
    const [settings, technicians, services] = await Promise.all([
      this.settings(companyId),
      this.db.query(
        `SELECT u.id, COALESCE(NULLIF(u.full_name, ''), u.username) AS name
           FROM company_memberships m JOIN users u ON u.id = m.user_id
          WHERE m.company_id = $1 AND m.is_active AND u.is_active ORDER BY 2`,
        [companyId],
      ),
      this.db.query(
        `SELECT id, name, COALESCE(sale_price, price, 0)::float AS sale_price FROM products
          WHERE company_id = $1 AND product_type = 'service' AND archived_at IS NULL AND COALESCE(is_active, true) ORDER BY name LIMIT 300`,
        [companyId],
      ),
    ]);
    return {
      settings,
      service_products: services.rows,
      checklist: CHECKLIST,
      check_results: CHECK_RESULTS,
      check_methods: CHECK_METHODS,
      notice_methods: NOTICE_METHODS,
      privacy: await this.privacyContact(companyId),
      statuses: STATUS_LABELS,
      technicians: technicians.rows,
    };
  }

  async saveSettings(actor: Actor, body: any) {
    const conditions = text(body?.conditions, 6000, 'Condiciones', true)!;
    const warrantyTerms = text(body?.warrantyTerms, 3000, 'Condiciones de la garantía', true)!;
    const warrantyDays = days(body?.warrantyDays, 7);
    const privacyNotice = text(body?.privacyNotice, 4000, 'Aviso de privacidad', true)!;
    const current = await this.settings(actor.companyId);
    const showQr = body?.showQr === undefined ? current.showQr : body.showQr === true;
    let balanceProductId = body?.balanceProductId === undefined ? current.balanceProductId : body.balanceProductId || null;
    if (balanceProductId) {
      const ok = await this.db.query(`SELECT 1 FROM products WHERE id::text = $1 AND company_id = $2 AND product_type = 'service' AND archived_at IS NULL`, [
        String(balanceProductId),
        actor.companyId,
      ]);
      if (!ok.rowCount) throw new BadRequestException('Elija un producto de tipo servicio para cobrar los saldos.');
      balanceProductId = String(balanceProductId);
    }
    const quickJobs = body?.quickJobs === undefined ? (await this.settings(actor.companyId)).quickJobs : readQuickJobs(body.quickJobs);
    await this.db.query(
      `INSERT INTO company_settings (company_id, settings, updated_by, updated_at)
       VALUES ($1, jsonb_build_object('repairs', $2::jsonb), $3, now())
       ON CONFLICT (company_id) DO UPDATE
         SET settings = COALESCE(company_settings.settings, '{}'::jsonb) || jsonb_build_object('repairs', $2::jsonb),
             updated_by = $3, updated_at = now()`,
      [actor.companyId, JSON.stringify({ conditions, warrantyTerms, warrantyDays, privacyNotice, quickJobs, showQr, balanceProductId }), actor.userId],
    );
    return this.settings(actor.companyId);
  }

  /** Contacto para ejercer derechos sobre los datos (Configuración → Protección de datos). */
  private async privacyContact(companyId: string) {
    const r = await this.db.query(
      `SELECT c.legal_name, c.trade_name, c.tax_id, c.email, c.phone, p.contact_email, p.contact_name, p.notice_version
         FROM companies c LEFT JOIN privacy_settings p ON p.company_id = c.id WHERE c.id = $1`,
      [companyId],
    );
    const x = r.rows[0] ?? {};
    return {
      company: x.trade_name || x.legal_name || 'el local',
      tax_id: x.tax_id || 'sin RUC registrado',
      contact: x.contact_email || x.email || x.phone || 'en el mismo local',
      notice_version: x.notice_version ?? 1,
    };
  }

  /** Aviso de privacidad con los datos de la empresa. */
  async privacyText(companyId: string) {
    const [settings, who] = await Promise.all([this.settings(companyId), this.privacyContact(companyId)]);
    return settings.privacyNotice.replace(/\{empresa\}/g, who.company).replace(/\{ruc\}/g, who.tax_id).replace(/\{contacto\}/g, who.contact);
  }

  // ── Clientes ──────────────────────────────────────────────────────────

  async findCustomers(companyId: string, q: string) {
    const term = String(q ?? '').trim();
    if (term.length < 3) return [];
    const key = phoneKey(term);
    const r = await this.db.query(
      `SELECT c.id, c.code, c.name, c.phone, c.identification_number,
              (SELECT COUNT(*)::int FROM repair_orders o WHERE o.customer_id = c.id) AS repairs
         FROM customers c
        WHERE c.company_id = $1 AND c.is_active AND c.anonymized_at IS NULL
          AND ( ($2::text IS NOT NULL AND right(regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g'), 9) = $2)
                OR ${FOLD('c.name')} LIKE '%' || ${FOLD('$3')} || '%' OR c.identification_number = $3 )
        ORDER BY c.name LIMIT 10`,
      [companyId, key, term],
    );
    return r.rows;
  }

  // ── Órdenes ───────────────────────────────────────────────────────────

  async list(companyId: string, query: any) {
    const status = String(query?.status ?? 'open');
    const q = String(query?.q ?? '').trim().slice(0, 80);
    const statuses = status === 'open' ? OPEN_STATUSES : status === 'all' ? null : [status];
    if (statuses && statuses.some((s) => !(s in STATUS_LABELS))) throw new BadRequestException('Estado no válido.');
    const key = phoneKey(q);
    const r = await this.db.query(
      `SELECT o.id, o.number, o.status, o.brand, o.model, o.imei, o.reported_issue, o.estimated_price, o.final_price,
              o.created_at, o.delivered_at, o.contact_phone, o.intake_source, o.intake_reviewed_at, c.name AS customer_name, u.full_name AS technician_name,
              (SELECT COUNT(*)::int FROM repair_findings f WHERE f.order_id = o.id AND f.kind = 'finding') AS findings
         FROM repair_orders o
         JOIN customers c ON c.id = o.customer_id
         LEFT JOIN users u ON u.id = o.technician_id
        WHERE o.company_id = $1
          AND ($2::text[] IS NULL OR o.status = ANY($2))
          AND ($3 = '' OR o.number ILIKE '%' || $3 || '%' OR o.qr_token = lower($3) OR o.imei ILIKE '%' || $3 || '%' OR ${FOLD('c.name')} LIKE '%' || ${FOLD('$3')} || '%'
               OR (o.brand || ' ' || o.model) ILIKE '%' || $3 || '%'
               OR ($4::text IS NOT NULL AND right(regexp_replace(o.contact_phone, '\\D', '', 'g'), 9) = $4))
        ORDER BY o.created_at DESC LIMIT 200`,
      [companyId, statuses, q, key],
    );
    const counts = await this.db.query(`SELECT status, COUNT(*)::int AS n FROM repair_orders WHERE company_id = $1 GROUP BY status`, [companyId]);
    return { items: r.rows, counts: Object.fromEntries(counts.rows.map((x: any) => [x.status, x.n])) };
  }

  /**
   * Nueva orden. Desde la Caja (D89) llega sin revisión (la completa el técnico) y con el cobro del abono,
   * que `after` registra en la misma transacción.
   */
  async create(actor: Actor, body: any, opts: { source?: 'erp' | 'pos'; after?: (client: PoolClient, order: { id: string; number: string }) => Promise<void> } = {}) {
    const source = opts.source ?? 'erp';
    const brand = text(body?.brand, 60, 'Marca', true)!;
    const model = text(body?.model, 80, 'Modelo', true)!;
    const reported = text(body?.reported_issue, 2000, 'Falla que reporta el cliente', true)!;
    const deviceType = String(body?.device_type ?? 'celular');
    if (!DEVICE_TYPES.includes(deviceType as any)) throw new BadRequestException('Tipo de equipo no válido.');
    const imei = text(body?.imei, 40, 'IMEI o serie');
    if (imei && !/^[0-9A-Za-z-]{4,40}$/.test(imei)) throw new BadRequestException('El IMEI o serie solo lleva letras, números y guiones.');
    let checklist: Record<string, unknown>;
    try {
      checklist = normalizeChecklist(body?.intake_checklist);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    const estimated = money(body?.estimated_price, 'Precio estimado');
    const advance = money(body?.advance, 'Anticipo') ?? 0;
    if (estimated !== null && advance > estimated) throw new BadRequestException('El anticipo no puede ser mayor que el precio estimado.');
    const settings = await this.settings(actor.companyId);
    const warranty = days(body?.warranty_days, settings.warrantyDays);
    const technicianId = body?.technician_id ? String(body.technician_id) : null;
    if (technicianId && !UUID.test(technicianId)) throw new BadRequestException('Técnico no válido.');
    const testAccessories = text(body?.test_accessories, 300, 'Cargador o cable usado en las pruebas');
    const privacyInformed = body?.privacy_informed === true || body?.new_customer?.privacy_notice === true;
    noUnlockCode(body?.intake_notes, body?.accessories, testAccessories, body?.reported_issue, body?.color);

    // Cliente: uno existente o se registra en este momento con su WhatsApp.
    let customerId = body?.customer_id ? String(body.customer_id) : null;
    let contactPhone = text(body?.contact_phone, 30, 'WhatsApp del cliente');
    if (customerId) {
      if (!UUID.test(customerId)) throw new BadRequestException('Cliente no válido.');
      const c = await this.db.query(`SELECT phone FROM customers WHERE id = $1 AND company_id = $2 AND is_active AND anonymized_at IS NULL`, [customerId, actor.companyId]);
      if (!c.rowCount) throw new BadRequestException('El cliente no existe o está inactivo.');
      contactPhone = contactPhone ?? c.rows[0].phone ?? null;
    } else {
      const nc = body?.new_customer ?? {};
      const name = text(nc.name, 200, 'Nombre del cliente', true)!;
      contactPhone = contactPhone ?? text(nc.phone, 30, 'WhatsApp del cliente');
      const idNumber = text(nc.identification_number, 20, 'Cédula o RUC');
      const idType = idNumber ? (idNumber.length === 13 ? 'RUC' : idNumber.length === 10 ? 'CEDULA' : 'PASAPORTE') : 'OTHER';
      const created = await this.customers.create(actor.companyId, actor.userId, {
        name,
        phone: contactPhone,
        email: text(nc.email, 150, 'Correo'),
        party_type: 'natural',
        identification_type: idType,
        identification_number: idNumber,
        customer_type: 'Minorista',
        privacy_notice: privacyInformed,
        consent_channel: 'erp',
      });
      customerId = created.id;
    }
    // El teléfono es opcional (hay clientes que no lo dejan); si se escribe, debe ser un número válido.
    if (contactPhone && !whatsappNumber(contactPhone)) throw new BadRequestException('El teléfono del cliente no parece un número válido.');

    return this.tx(async (client) => {
      if (technicianId) {
        const t = await client.query(`SELECT 1 FROM company_memberships WHERE company_id = $1 AND user_id = $2 AND is_active`, [actor.companyId, technicianId]);
        if (!t.rowCount) throw new BadRequestException('El técnico no pertenece a la empresa.');
      }
      const counter = await client.query(
        `INSERT INTO repair_counters (company_id, last_number) VALUES ($1, 1)
         ON CONFLICT (company_id) DO UPDATE SET last_number = repair_counters.last_number + 1 RETURNING last_number`,
        [actor.companyId],
      );
      const number = `OS-${String(counter.rows[0].last_number).padStart(6, '0')}`;
      // Cliente que ya existía: queda la constancia (con la versión del aviso) de que se le informó.
      if (privacyInformed && body?.customer_id) {
        await PrivacyService.recordConsent(client as any, actor.companyId, customerId!, actor.userId, { privacy_notice: true, channel: 'erp', notes: `Orden ${number}` });
      }
      const noticeVersion = privacyInformed
        ? ((await client.query(`SELECT notice_version FROM privacy_settings WHERE company_id = $1`, [actor.companyId])).rows[0]?.notice_version ?? 1)
        : null;
      const order = await client.query(
        `INSERT INTO repair_orders (company_id, branch_id, number, customer_id, contact_phone, device_type, brand, model, imei, color,
                                    accessories, reported_issue, intake_checklist, intake_notes, estimated_price, advance, warranty_days,
                                    technician_id, conditions_text, test_accessories, privacy_informed, privacy_notice_version, created_by, intake_source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING id, number`,
        [
          actor.companyId, actor.branchId, number, customerId, contactPhone, deviceType, brand, model, imei,
          text(body?.color, 40, 'Color'), text(body?.accessories, 500, 'Accesorios'), reported, JSON.stringify(checklist),
          text(body?.intake_notes, 2000, 'Observaciones'), estimated, advance, warranty, technicianId, settings.conditions,
          testAccessories, privacyInformed, noticeVersion, actor.userId, source,
        ],
      );
      const orderId = order.rows[0].id;
      // Registro de ingreso: aquí se cuelgan las fotos de cómo llegó el equipo.
      const intake = await client.query(
        `INSERT INTO repair_findings (company_id, order_id, kind, title, description, created_by) VALUES ($1, $2, 'intake', 'Estado al recibir', $3, $4) RETURNING id`,
        [actor.companyId, orderId, text(body?.intake_notes, 2000, 'Observaciones'), actor.userId],
      );
      await this.event(client, actor, orderId, 'created', { number, privacy_informed: privacyInformed, source });
      if (opts.after) await opts.after(client, { id: orderId, number });
      return { id: orderId, number, intake_finding_id: intake.rows[0].id };
    });
  }

  private async order(companyId: string, id: string, client?: PoolClient, lock = false) {
    if (!UUID.test(id)) throw new NotFoundException('La orden no existe.');
    const r = await (client ?? this.db).query(`SELECT * FROM repair_orders WHERE id = $1 AND company_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, companyId]);
    if (!r.rowCount) throw new NotFoundException('La orden no existe.');
    return r.rows[0];
  }

  async detail(companyId: string, id: string) {
    const o = await this.order(companyId, id);
    const [customer, findings, photos, events, history, notices, documents] = await Promise.all([
      this.db.query(`SELECT id, code, name, phone, email, identification_number FROM customers WHERE id = $1`, [o.customer_id]),
      this.db.query(
        `SELECT f.id, f.kind, f.title, f.description, f.created_at, f.notified_at, f.corrects_id, u.full_name AS created_by_name, n.full_name AS notified_by_name
           FROM repair_findings f LEFT JOIN users u ON u.id = f.created_by LEFT JOIN users n ON n.id = f.notified_by
          WHERE f.order_id = $1 ORDER BY f.created_at`,
        [id],
      ),
      this.db.query(
        `SELECT p.id, p.finding_id, p.notice_id, p.size, p.sha256, p.created_at, u.full_name AS created_by_name
           FROM repair_photos p LEFT JOIN users u ON u.id = p.created_by WHERE p.order_id = $1 ORDER BY p.created_at`,
        [id],
      ),
      this.db.query(
        `SELECT e.event, e.detail, e.created_at, u.full_name AS user_name FROM repair_events e LEFT JOIN users u ON u.id = e.created_by
          WHERE e.order_id = $1 ORDER BY e.created_at`,
        [id],
      ),
      this.db.query(
        `SELECT id, number, status, created_at, reported_issue FROM repair_orders
          WHERE company_id = $1 AND id <> $2 AND ((imei IS NOT NULL AND imei = $3) OR customer_id = $4) ORDER BY created_at DESC LIMIT 10`,
        [companyId, id, o.imei, o.customer_id],
      ),
      this.db.query(
        `SELECT n.id, n.parent_id, n.kind, n.method, n.destination, n.topic, n.finding_id, n.note, n.created_at, n.document_id,
                d.kind AS document_kind, d.version AS document_version, d.sha256 AS document_sha256, u.full_name AS created_by_name
           FROM repair_notices n LEFT JOIN repair_documents d ON d.id = n.document_id LEFT JOIN users u ON u.id = n.created_by
          WHERE n.order_id = $1 ORDER BY n.created_at`,
        [id],
      ),
      this.db.query(
        `SELECT d.id, d.kind, d.version, d.sha256, d.size, d.created_at, u.full_name AS created_by_name
           FROM repair_documents d LEFT JOIN users u ON u.id = d.created_by WHERE d.order_id = $1 ORDER BY d.created_at`,
        [id],
      ),
    ]);
    const names = await this.db.query(`SELECT id, full_name FROM users WHERE id = ANY($1::uuid[])`, [
      [o.technician_id, o.created_by, o.approved_by, o.delivered_by, o.intake_reviewed_by].filter(Boolean),
    ]);
    const payments = await this.payments(id);
    const sales = await repairSales(this.db, id);
    const nameOf = (uid: string | null) => names.rows.find((x: any) => x.id === uid)?.full_name ?? null;
    return {
      ...o,
      signature: undefined,
      has_signature: Boolean(o.signature),
      technician_name: nameOf(o.technician_id),
      created_by_name: nameOf(o.created_by),
      approved_by_name: nameOf(o.approved_by),
      delivered_by_name: nameOf(o.delivered_by),
      intake_reviewed_by_name: nameOf(o.intake_reviewed_by),
      payments,
      sales,
      paid: paidFrom(o, payments, sales),
      customer: customer.rows[0] ?? null,
      whatsapp: whatsappNumber(o.contact_phone),
      findings: findings.rows.map((f: any) => ({ ...f, photos: photos.rows.filter((p: any) => p.finding_id === f.id) })),
      notices: notices.rows
        .filter((n: any) => n.kind === 'sent')
        .map((n: any) => ({
          ...n,
          photos: photos.rows.filter((p: any) => p.notice_id === n.id),
          confirmations: notices.rows.filter((c: any) => c.parent_id === n.id),
        })),
      documents: documents.rows,
      events: events.rows,
      history: history.rows,
      next_statuses: nextStatuses(o.status),
    };
  }

  async update(actor: Actor, id: string, body: any) {
    return this.tx(async (client) => {
      const o = await this.order(actor.companyId, id, client, true);
      if (!OPEN_STATUSES.includes(o.status)) throw new ConflictException('La orden ya está cerrada.');
      const fields: Record<string, unknown> = {};
      if ('estimated_price' in (body ?? {})) fields.estimated_price = money(body.estimated_price, 'Precio estimado');
      if ('advance' in (body ?? {})) fields.advance = money(body.advance, 'Anticipo') ?? 0;
      if ('warranty_days' in (body ?? {})) fields.warranty_days = days(body.warranty_days, o.warranty_days);
      if ('technician_id' in (body ?? {})) {
        const t = body.technician_id ? String(body.technician_id) : null;
        if (t) {
          if (!UUID.test(t)) throw new BadRequestException('Técnico no válido.');
          const ok = await client.query(`SELECT 1 FROM company_memberships WHERE company_id = $1 AND user_id = $2 AND is_active`, [actor.companyId, t]);
          if (!ok.rowCount) throw new BadRequestException('El técnico no pertenece a la empresa.');
        }
        fields.technician_id = t;
      }
      if ('contact_phone' in (body ?? {})) {
        const p = text(body.contact_phone, 30, 'Teléfono del cliente');
        if (p && !whatsappNumber(p)) throw new BadRequestException('El teléfono del cliente no parece un número válido.');
        fields.contact_phone = p;
      }
      if ('pending_work' in (body ?? {})) {
        noUnlockCode(body.pending_work);
        fields.pending_work = text(body.pending_work, 1000, 'Queda por hacer');
      }
      const keys = Object.keys(fields);
      if (!keys.length) return this.detail(actor.companyId, id);
      const est = keys.includes('estimated_price') ? fields.estimated_price : o.estimated_price;
      const adv = keys.includes('advance') ? fields.advance : o.advance;
      if (est !== null && Number(adv) > Number(est)) throw new BadRequestException('El anticipo no puede ser mayor que el precio estimado.');
      await client.query(
        `UPDATE repair_orders SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = now() WHERE id = $1 AND company_id = $2`,
        [id, actor.companyId, ...keys.map((k) => fields[k])],
      );
      const before = Object.fromEntries(keys.map((k) => [k, o[k]]));
      await this.event(client, actor, id, 'updated', { before, after: fields });
      return { ok: true };
    });
  }

  async addFinding(actor: Actor, id: string, body: any) {
    const kind = String(body?.kind ?? 'finding');
    if (!FINDING_KINDS.includes(kind as any) || kind === 'intake') throw new BadRequestException('Tipo de registro no válido.');
    if (kind === 'approval') throw new BadRequestException('La respuesta del cliente se registra con «Respuesta del cliente».');
    const title = text(body?.title, 150, 'Título', true)!;
    const description = text(body?.description, 3000, 'Detalle');
    noUnlockCode(title, description);
    const correctsId = kind === 'correction' ? String(body?.corrects_id ?? '') : null;
    if (kind === 'correction' && !UUID.test(correctsId!)) throw new BadRequestException('Indica qué registro se corrige.');
    if (kind === 'correction' && !description) throw new BadRequestException('Explica la corrección.');
    return this.tx(async (client) => {
      const o = await this.order(actor.companyId, id, client, true);
      // Una corrección se puede agregar aunque la orden ya esté cerrada: nunca se sobrescribe lo anterior.
      if (!OPEN_STATUSES.includes(o.status) && kind !== 'delivery' && kind !== 'correction') throw new ConflictException('La orden ya está cerrada.');
      if (correctsId) {
        const target = await client.query(`SELECT kind FROM repair_findings WHERE id = $1 AND order_id = $2`, [correctsId, id]);
        if (!target.rowCount) throw new BadRequestException('El registro que se corrige no es de esta orden.');
      }
      const r = await client.query(
        `INSERT INTO repair_findings (company_id, order_id, kind, title, description, corrects_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, created_at`,
        [actor.companyId, id, kind, title, description, correctsId, actor.userId],
      );
      await this.event(client, actor, id, kind === 'correction' ? 'correction' : 'finding', { kind, title, corrects_id: correctsId });
      // Un hallazgo nuevo en diagnóstico o reparación deja la orden esperando que el cliente apruebe.
      if (kind === 'finding' && body?.needs_approval === true && ['received', 'diagnosing', 'repairing'].includes(o.status)) {
        await client.query(`UPDATE repair_orders SET status = 'waiting_approval', approved_at = NULL, approved_by = NULL, approval_note = NULL, updated_at = now() WHERE id = $1`, [id]);
        await this.event(client, actor, id, 'status', { from: o.status, to: 'waiting_approval' });
      }
      return r.rows[0];
    });
  }

  async addPhoto(actor: Actor, id: string, findingId: string, file: { buffer?: Buffer; size?: number } | undefined, owner: 'finding' | 'notice' = 'finding') {
    if (!UUID.test(findingId)) throw new NotFoundException('El registro no existe.');
    const buf = file?.buffer;
    if (!buf?.length) throw new BadRequestException('Adjunta una foto.');
    if (buf.length > MAX_PHOTO_BYTES) throw new BadRequestException('La foto pesa más de 6 MB.');
    const mime = imageType(buf);
    if (!mime) throw new BadRequestException('La foto debe ser JPG o PNG.');
    return this.tx(async (client) => {
      await this.order(actor.companyId, id, client, true);
      const table = owner === 'notice' ? 'repair_notices' : 'repair_findings';
      const f = await client.query(`SELECT id FROM ${table} WHERE id = $1 AND order_id = $2`, [findingId, id]);
      if (!f.rowCount) throw new NotFoundException('El registro no existe.');
      const col = owner === 'notice' ? 'notice_id' : 'finding_id';
      const n = await client.query(`SELECT COUNT(*)::int AS n FROM repair_photos WHERE ${col} = $1`, [findingId]);
      if (n.rows[0].n >= MAX_PHOTOS_PER_FINDING) throw new BadRequestException(`Máximo ${MAX_PHOTOS_PER_FINDING} fotos por registro.`);
      const sha = createHash('sha256').update(buf).digest('hex');
      const r = await client.query(
        `INSERT INTO repair_photos (company_id, order_id, ${col}, mime, size, sha256, data, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, size, sha256, created_at`,
        [actor.companyId, id, findingId, mime, buf.length, sha, buf, actor.userId],
      );
      await this.event(client, actor, id, 'photo', { [col]: findingId, sha256: sha });
      return r.rows[0];
    });
  }

  async photo(companyId: string, photoId: string) {
    if (!UUID.test(photoId)) throw new NotFoundException('La foto no existe.');
    const r = await this.db.query(`SELECT mime, data FROM repair_photos WHERE id = $1 AND company_id = $2`, [photoId, companyId]);
    if (!r.rowCount) throw new NotFoundException('La foto no existe.');
    return r.rows[0] as { mime: string; data: Buffer };
  }

  /**
   * Aviso al cliente (D88). Queda «aviso registrado»: quién, cuándo, por qué medio, a qué número y qué
   * documento exacto (se guarda el PDF con su huella y su versión). No prueba que el cliente lo leyó:
   * eso es otro registro, «recepción confirmada».
   */
  async notify(actor: Actor, id: string, body: any) {
    const method = String(body?.method ?? 'whatsapp') as NoticeMethod;
    if (!(method in NOTICE_METHODS)) throw new BadRequestException('Medio de aviso no válido.');
    const topic = String(body?.topic ?? 'finding');
    if (!NOTICE_TOPICS.includes(topic as any)) throw new BadRequestException('Motivo del aviso no válido.');
    const docKind = body?.document ? String(body.document) : null;
    if (docKind && !DOC_KINDS.includes(docKind as any)) throw new BadRequestException('Documento no válido.');
    const findingId = body?.finding_id ? String(body.finding_id) : null;
    if (findingId && !UUID.test(findingId)) throw new BadRequestException('Registro no válido.');
    const note = text(body?.note, 1000, 'Nota');
    const o = await this.order(actor.companyId, id);
    if (docKind === 'delivery' && !['delivered', 'returned'].includes(o.status)) throw new BadRequestException('El acta de entrega se genera cuando el equipo se entrega.');
    const destination = method === 'whatsapp' ? whatsappNumber(o.contact_phone) : method === 'llamada' ? o.contact_phone : null;
    if (method === 'whatsapp' && !destination) throw new BadRequestException('El WhatsApp del cliente no parece un número válido.');
    // El PDF se genera antes de la transacción (puede tardar) y se guarda tal cual se envía.
    const pdf = docKind ? await renderRepairPdf(docKind as RepairDoc, await this.forPdf(actor.companyId, id)) : null;
    return this.tx(async (client) => {
      await this.order(actor.companyId, id, client, true);
      if (findingId) {
        const f = await client.query(`SELECT 1 FROM repair_findings WHERE id = $1 AND order_id = $2`, [findingId, id]);
        if (!f.rowCount) throw new BadRequestException('El registro no es de esta orden.');
      }
      let documentId: string | null = null;
      let version: number | null = null;
      if (pdf) {
        version = (await client.query(`SELECT COALESCE(MAX(version), 0) + 1 AS v FROM repair_documents WHERE order_id = $1 AND kind = $2`, [id, docKind])).rows[0].v;
        const sha = createHash('sha256').update(pdf).digest('hex');
        documentId = (
          await client.query(
            `INSERT INTO repair_documents (company_id, order_id, kind, version, sha256, size, data, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [actor.companyId, id, docKind, version, sha, pdf.length, pdf, actor.userId],
          )
        ).rows[0].id;
      }
      const notice = await client.query(
        `INSERT INTO repair_notices (company_id, order_id, finding_id, kind, method, destination, document_id, topic, note, created_by)
         VALUES ($1,$2,$3,'sent',$4,$5,$6,$7,$8,$9) RETURNING id, created_at`,
        [actor.companyId, id, findingId, method, destination, documentId, topic, note, actor.userId],
      );
      if (findingId) {
        await client.query(`UPDATE repair_findings SET notified_at = now(), notified_by = $2 WHERE id = $1 AND notified_at IS NULL`, [findingId, actor.userId]);
      }
      await this.event(client, actor, id, 'notified', { notice_id: notice.rows[0].id, method, destination, document: docKind, version, finding_id: findingId });
      return { id: notice.rows[0].id, created_at: notice.rows[0].created_at, document_id: documentId, document_version: version, destination };
    });
  }

  /** El cliente confirmó que recibió el aviso (respondió, llamó o lo dijo en persona). */
  async confirmNotice(actor: Actor, id: string, noticeId: string, body: any) {
    if (!UUID.test(noticeId)) throw new NotFoundException('El aviso no existe.');
    const method = String(body?.method ?? 'whatsapp') as NoticeMethod;
    if (!(method in NOTICE_METHODS)) throw new BadRequestException('Medio no válido.');
    const note = text(body?.note, 1000, 'Cómo lo confirmó el cliente', true)!;
    return this.tx(async (client) => {
      await this.order(actor.companyId, id, client, true);
      const n = await client.query(`SELECT topic, finding_id FROM repair_notices WHERE id = $1 AND order_id = $2 AND kind = 'sent'`, [noticeId, id]);
      if (!n.rowCount) throw new NotFoundException('El aviso no existe.');
      const r = await client.query(
        `INSERT INTO repair_notices (company_id, order_id, finding_id, parent_id, kind, method, topic, note, created_by)
         VALUES ($1,$2,$3,$4,'confirmed',$5,$6,$7,$8) RETURNING id, created_at`,
        [actor.companyId, id, n.rows[0].finding_id, noticeId, method, n.rows[0].topic, note, actor.userId],
      );
      await this.event(client, actor, id, 'notice_confirmed', { notice_id: noticeId, method, note });
      return r.rows[0];
    });
  }

  /** PDF exactamente como se envió al cliente. */
  async document(companyId: string, documentId: string) {
    if (!UUID.test(documentId)) throw new NotFoundException('El documento no existe.');
    const r = await this.db.query(
      `SELECT d.kind, d.version, d.data, o.number FROM repair_documents d JOIN repair_orders o ON o.id = d.order_id WHERE d.id = $1 AND d.company_id = $2`,
      [documentId, companyId],
    );
    if (!r.rowCount) throw new NotFoundException('El documento no existe.');
    return r.rows[0] as { kind: RepairDoc; version: number; data: Buffer; number: string };
  }

  async setStatus(actor: Actor, id: string, body: any) {
    const to = String(body?.status ?? '') as RepairStatus;
    if (!(to in STATUS_LABELS)) throw new BadRequestException('Estado no válido.');
    const note = text(body?.note, 1000, 'Nota');
    return this.tx(async (client) => {
      const o = await this.order(actor.companyId, id, client, true);
      if (!canMove(o.status, to)) {
        throw new ConflictException(`No se puede pasar de «${STATUS_LABELS[o.status as RepairStatus]}» a «${STATUS_LABELS[to]}».`);
      }
      if (to === 'cancelled' && !note) throw new BadRequestException('Indica por qué se anula la orden.');
      await client.query(`UPDATE repair_orders SET status = $2, updated_at = now() WHERE id = $1`, [id, to]);
      await this.event(client, actor, id, 'status', { from: o.status, to, note });
      return { ok: true, status: to };
    });
  }

  /** El cliente respondió (normalmente por WhatsApp) si se sigue con la reparación. */
  async approval(actor: Actor, id: string, body: any) {
    const approved = body?.approved === true;
    if (body?.approved !== true && body?.approved !== false) throw new BadRequestException('Indica si el cliente aprobó o no.');
    const note = text(body?.note, 1000, 'Detalle de la respuesta del cliente', true)!;
    const channel = String(body?.channel ?? '');
    if (!APPROVAL_CHANNELS.includes(channel as any)) throw new BadRequestException('Indica por qué medio respondió el cliente: WhatsApp, en persona o llamada.');
    const price = money(body?.approved_price ?? body?.estimated_price, 'Precio autorizado');
    if (approved && price === null) throw new BadRequestException('Indica el precio que autorizó el cliente.');
    return this.tx(async (client) => {
      const o = await this.order(actor.companyId, id, client, true);
      if (o.status !== 'waiting_approval') throw new ConflictException('La orden no está esperando la aprobación del cliente.');
      const to = approved ? 'repairing' : 'ready';
      await client.query(
        `UPDATE repair_orders SET status = $2, approved_at = CASE WHEN $3 THEN now() END, approved_by = CASE WHEN $3 THEN $4::uuid END,
                approval_note = $5, approval_channel = $7, approved_price = CASE WHEN $3 THEN $6::numeric END,
                estimated_price = COALESCE($6, estimated_price), updated_at = now() WHERE id = $1`,
        [id, to, approved, actor.userId, note, price, channel],
      );
      // Registro inalterable de la respuesta; ahí se adjunta la captura del chat, si existe.
      const channelLabel = channel === 'whatsapp' ? 'WhatsApp' : channel === 'llamada' ? 'llamada' : 'en persona';
      const record = await client.query(
        `INSERT INTO repair_findings (company_id, order_id, kind, title, description, created_by) VALUES ($1, $2, 'approval', $3, $4, $5) RETURNING id`,
        [
          actor.companyId,
          id,
          approved ? `El cliente aprobó por ${channelLabel}${price !== null ? ` · $${price.toFixed(2)}` : ''}` : `El cliente no aprobó (${channelLabel})`,
          note,
          actor.userId,
        ],
      );
      await this.event(client, actor, id, approved ? 'approved' : 'rejected', { note, channel, approved_price: price });
      await this.event(client, actor, id, 'status', { from: o.status, to });
      return { ok: true, status: to, finding_id: record.rows[0].id };
    });
  }

  /** Entrega al cliente: reparado (con garantía) o devuelto sin reparar. */
  /**
   * Revisión al recibir que completa el técnico cuando el equipo llegó por la Caja (D89). Se guarda una
   * sola vez (después se corrige con «Corregir», como cualquier registro) y deja un registro con su hora.
   */
  async reviewIntake(actor: Actor, id: string, body: any) {
    let checklist: Record<string, unknown>;
    try {
      checklist = normalizeChecklist(body?.intake_checklist);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    if (!Object.keys(checklist).length) throw new BadRequestException('Marque al menos un punto de la revisión.');
    const imei = text(body?.imei, 40, 'IMEI o serie');
    if (imei && !/^[0-9A-Za-z-]{4,40}$/.test(imei)) throw new BadRequestException('El IMEI o serie solo lleva letras, números y guiones.');
    const testAccessories = text(body?.test_accessories, 300, 'Cargador o cable usado en las pruebas');
    const notes = text(body?.notes, 2000, 'Observaciones del estado');
    const color = text(body?.color, 40, 'Color');
    const accessories = text(body?.accessories, 500, 'Accesorios');
    noUnlockCode(notes, testAccessories, accessories, color);
    return this.tx(async (client) => {
      const o = await this.order(actor.companyId, id, client, true);
      if (o.intake_reviewed_at || Object.keys(o.intake_checklist ?? {}).length) throw new ConflictException('La revisión al recibir ya está registrada. Si algo quedó mal, use «Corregir».');
      if (!OPEN_STATUSES.includes(o.status)) throw new ConflictException('La orden ya está cerrada.');
      await client.query(
        `UPDATE repair_orders SET intake_checklist = $2, test_accessories = $3, imei = COALESCE($4, imei), color = COALESCE($5, color),
                accessories = COALESCE($6, accessories), intake_notes = COALESCE($7, intake_notes), intake_reviewed_at = now(), intake_reviewed_by = $8, updated_at = now()
          WHERE id = $1`,
        [id, JSON.stringify(checklist), testAccessories, imei, color, accessories, notes, actor.userId],
      );
      const f = await client.query(
        `INSERT INTO repair_findings (company_id, order_id, kind, title, description, created_by) VALUES ($1, $2, 'finding', 'Revisión al recibir (técnico)', $3, $4) RETURNING id`,
        [actor.companyId, id, notes, actor.userId],
      );
      if (o.status === 'received') {
        await client.query(`UPDATE repair_orders SET status = 'diagnosing' WHERE id = $1`, [id]);
        await this.event(client, actor, id, 'status', { from: 'received', to: 'diagnosing' });
      }
      await this.event(client, actor, id, 'intake_reviewed', { points: Object.keys(checklist).length });
      return { ok: true, finding_id: f.rows[0].id };
    });
  }

  /** Cobros de la orden hechos en la Caja (abono y saldo). */
  async payments(orderId: string) {
    const r = await this.db.query(
      `SELECT p.id, p.kind, p.amount::float AS amount, p.method, pm.name AS method_name, p.reference, p.created_at, u.full_name AS created_by_name
         FROM repair_payments p LEFT JOIN payment_methods pm ON pm.id = p.payment_method_id LEFT JOIN users u ON u.id = p.created_by
        WHERE p.order_id = $1 ORDER BY p.created_at`,
      [orderId],
    );
    return r.rows as Array<{ kind: string; amount: number }>;
  }

  async deliver(actor: Actor, id: string, body: any, after?: (client: PoolClient, order: any, finalPrice: number | null) => Promise<void>) {
    const outcome = body?.outcome === 'returned' ? 'returned' : 'delivered';
    const receivedBy = text(body?.received_by_name, 150, 'Nombre de quien retira', true)!;
    const note = text(body?.note, 2000, 'Observaciones de la entrega');
    const finalPrice = money(body?.final_price, 'Precio final');
    return this.tx(async (client) => {
      const o = await this.order(actor.companyId, id, client, true);
      if (outcome === 'delivered' && o.status !== 'ready') throw new ConflictException('Solo se entrega reparado un equipo que está «Listo para retirar».');
      if (!OPEN_STATUSES.includes(o.status)) throw new ConflictException('La orden ya está cerrada.');
      if (outcome === 'delivered' && finalPrice === null) throw new BadRequestException('Indica el precio final.');
      const warranty = outcome === 'delivered' ? days(body?.warranty_days, o.warranty_days) : 0;
      // La garantía corre desde la entrega (hora del servidor), no desde la recepción.
      const deliveredAt = new Date((await client.query(`SELECT now() AS t`)).rows[0].t);
      const expires = outcome === 'delivered' ? warrantyExpiry(deliveredAt, warranty) : null;
      await client.query(
        `UPDATE repair_orders SET status = $2, final_price = $3, warranty_days = $4, delivered_at = $8, delivered_by = $5,
                delivery_note = $6, received_by_name = $7, warranty_expires_on = $9, updated_at = now() WHERE id = $1`,
        [id, outcome, outcome === 'delivered' ? finalPrice : (finalPrice ?? 0), warranty, actor.userId, note, receivedBy, deliveredAt, expires],
      );
      await client.query(
        `INSERT INTO repair_findings (company_id, order_id, kind, title, description, created_by) VALUES ($1, $2, 'delivery', $3, $4, $5)`,
        [actor.companyId, id, outcome === 'delivered' ? 'Entrega del equipo reparado' : 'Devolución sin reparar', note, actor.userId],
      );
      await this.event(client, actor, id, 'status', { from: o.status, to: outcome, received_by_name: receivedBy, final_price: finalPrice, warranty_expires_on: expires });
      if (after) await after(client, o, outcome === 'delivered' ? finalPrice : (finalPrice ?? 0));
      return { ok: true, status: outcome };
    });
  }

  /** Datos completos para los PDF (incluye las fotos con su huella y quién las subió). */
  async forPdf(companyId: string, id: string) {
    const o = await this.order(companyId, id);
    const [company, customer, findings, photos, settings, names] = await Promise.all([
      this.db.query(
        `SELECT c.legal_name, c.trade_name, c.tax_id, c.main_address, c.phone, c.email, s.settings->>'logoDataUrl' AS logo
           FROM companies c LEFT JOIN company_settings s ON s.company_id = c.id WHERE c.id = $1`,
        [companyId],
      ),
      this.db.query(`SELECT name, phone, identification_number FROM customers WHERE id = $1`, [o.customer_id]),
      this.db.query(
        `SELECT f.id, f.kind, f.title, f.description, f.created_at, f.notified_at, f.corrects_id, u.full_name AS created_by_name
           FROM repair_findings f LEFT JOIN users u ON u.id = f.created_by WHERE f.order_id = $1 ORDER BY f.created_at`,
        [id],
      ),
      this.db.query(
        `SELECT p.finding_id, p.data, p.sha256, p.created_at, u.full_name AS created_by_name
           FROM repair_photos p LEFT JOIN users u ON u.id = p.created_by WHERE p.order_id = $1 AND p.finding_id IS NOT NULL ORDER BY p.created_at`,
        [id],
      ),
      this.settings(companyId),
      this.db.query(`SELECT id, full_name FROM users WHERE id = ANY($1::uuid[])`, [[o.technician_id, o.created_by, o.delivered_by, o.approved_by].filter(Boolean)]),
    ]);
    const [privacy, notices] = await Promise.all([
      this.privacyText(companyId),
      this.db.query(
        `SELECT n.kind, n.method, n.destination, n.topic, n.created_at, n.parent_id, n.id, d.kind AS document_kind, d.version AS document_version, u.full_name AS created_by_name
           FROM repair_notices n LEFT JOIN repair_documents d ON d.id = n.document_id LEFT JOIN users u ON u.id = n.created_by
          WHERE n.order_id = $1 ORDER BY n.created_at`,
        [id],
      ),
    ]);
    const nameOf = (uid: string | null) => names.rows.find((x: any) => x.id === uid)?.full_name ?? null;
    // Pagado: ventas de la Caja (D91) o cobros antiguos; si no hay, el anticipo anotado en el ERP.
    const paid = paidFrom(o, await this.payments(id), await repairSales(this.db, id));
    return {
      order: { ...o, paid, technician_name: nameOf(o.technician_id), created_by_name: nameOf(o.created_by), delivered_by_name: nameOf(o.delivered_by), approved_by_name: nameOf(o.approved_by) },
      company: company.rows[0],
      customer: customer.rows[0],
      findings: findings.rows.map((f: any) => ({
        ...f,
        photos: photos.rows
          .filter((p: any) => p.finding_id === f.id)
          .map((p: any) => ({ data: p.data as Buffer, sha256: p.sha256 as string, created_at: p.created_at as Date, created_by_name: p.created_by_name as string | null })),
      })),
      notices: notices.rows,
      privacy,
      settings,
    };
  }
}
