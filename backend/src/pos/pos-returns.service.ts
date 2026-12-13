import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { queueWebhook } from '../webhooks/webhook-outbox';
import { DatabaseService } from '../database/database.service';
import { AccountingService } from '../accounting/accounting.service';
import { PosPolicyService } from './pos-policy.service';
import { PosActor, PosRepository } from './pos.repository';
import { collect } from '../finance/receivables';
import { PosHeldService } from './pos-held.service';

/** Estado del producto devuelto (D53): nuevo o abierto en buen estado vuelve a stock; dañado o defectuoso va a cuarentena. */
const CONDITIONS = ['sealed', 'opened', 'damaged', 'defective'] as const;
type Condition = (typeof CONDITIONS)[number];
const toQuarantine = (c: Condition) => c === 'damaged' || c === 'defective';
/** Reembolso por el mismo medio del pago original (D53): reverso en tarjeta o transferencia al cliente. */
const ORIGINAL_KINDS = { card: ['card'], transfer: ['transfer', 'deposit', 'mobile_payment'] } as const;

/*
 * Devoluciones de clientes en el POS (D38, 2026-12-04, aprobado por el propietario).
 * Se busca la venta original, se eligen productos y cantidades (hasta lo vendido menos lo ya
 * devuelto) y su estado: lo bueno vuelve a su lote y ubicación de origen como disponible; lo
 * dañado va a la bodega de cuarentena. El dinero se devuelve:
 *   - en efectivo, como egreso de la caja abierta (cuadra en el arqueo), o
 *   - con una nota de crédito interna: saldo a favor del cliente para su próxima compra, o
 *   - si la venta fue a crédito y aún se debe, bajando la deuda (D47).
 * La autoriza un supervisor (su clave en la caja) salvo que el usuario ya pueda anular ventas.
 * La nota de crédito electrónica del SRI llega con el resto de comprobantes (al final del roadmap).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

@Injectable()
export class PosReturnsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly pos: PosRepository,
    private readonly policy: PosPolicyService,
    @Optional() private readonly accounting?: AccountingService,
  ) {}

  /**
   * Líneas de una venta con lo que aún se puede devolver y cuánto se reembolsa por unidad.
   * El reembolso de cada línea es su parte del total cobrado (incluye IVA y descuento general).
   */
  private async saleLines(client: { query: DatabaseService['query'] } | any, saleId: string) {
    const lines = (await client.query(
      `SELECT si.id sale_item_id, si.quantity::float quantity, si.total_amount, si.batch_id, si.inventory_id, p.id product_id, p.name product, p.sku,
              p.allows_decimals, CASE WHEN p.allows_decimals THEN p.measure_unit END measure_unit,
              COALESCE((SELECT SUM(ri.quantity) FROM return_items ri JOIN returns r ON r.id = ri.return_id WHERE ri.sale_item_id = si.id), 0)::float returned,
              COALESCE((SELECT SUM(ri.refund_amount) FROM return_items ri JOIN returns r ON r.id = ri.return_id WHERE ri.sale_item_id = si.id), 0)::numeric refunded,
              COALESCE((SELECT json_agg(x.serial_number ORDER BY x.serial_number) FROM sale_item_serials x WHERE x.sale_item_id = si.id AND x.returned_at IS NULL), '[]') serials
       FROM sales_items si JOIN product_batches b ON b.id = si.batch_id JOIN products p ON p.id = b.product_id
       WHERE si.sale_id = $1 ORDER BY si.created_at`,
      [saleId],
    )).rows;
    return lines;
  }

  private async findSale(actor: PosActor, where: string, value: string, client: any = this.db) {
    const sale = (await client.query(
      `SELECT s.id, s.sale_number, s.sale_date, s.status, s.total_amount, s.customer_id, s.cash_session_id, s.delivery_required, s.branch_id,
              (s.created_at AT TIME ZONE 'UTC') created_at, c.name customer_name, c.identification_number customer_identification,
              (SELECT json_build_object('number', f.fulfillment_number, 'status', f.status) FROM fulfillment_orders f
               WHERE f.sale_id = s.id AND f.status <> 'cancelled' ORDER BY f.created_at DESC LIMIT 1) dispatch_order,
              (SELECT rc.total - rc.paid_amount FROM receivables rc WHERE rc.sale_id = s.id AND rc.status IN ('open', 'partial')) receivable_balance
       FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
       WHERE ${where} AND s.company_id = $2 AND ($3::uuid IS NULL OR s.branch_id = $3)`,
      [value, actor.companyId, actor.branchScope],
    )).rows[0];
    if (!sale) throw new NotFoundException('Venta no encontrada.');
    return sale;
  }

  /** Busca una venta del POS por su número para devolver productos. */
  async lookup(actor: PosActor, number: string) {
    const n = String(number ?? '').trim().toUpperCase();
    if (n.length < 3) throw new BadRequestException('Escribe el número de la venta (está en el ticket).');
    const sale = await this.findSale(actor, 'upper(s.sale_number) = $1', n);
    if (!sale.cash_session_id) throw new BadRequestException('Esa venta no se hizo en el punto de venta.');
    const lines = await this.saleLines(this.db, sale.id);
    const sum = lines.reduce((t: number, l: any) => t + Number(l.total_amount), 0);
    const credit = sale.customer_id
      ? (await this.db.query(`SELECT COALESCE(SUM(balance), 0)::numeric b FROM customer_credit_notes WHERE company_id = $1 AND customer_id = $2 AND status = 'open'`, [actor.companyId, sale.customer_id])).rows[0].b
      : 0;
    return {
      ...sale,
      total_amount: Number(sale.total_amount),
      refundable_by_method: await this.refundableByMethod(this.db, sale.id),
      customer_credit_balance: Number(credit),
      receivable_balance: sale.receivable_balance === null ? 0 : Number(sale.receivable_balance),
      blocked: this.blockReason(sale),
      lines: lines.map((l: any) => {
        const share = sum > 0 ? (Number(sale.total_amount) * Number(l.total_amount)) / sum : 0;
        return {
          sale_item_id: l.sale_item_id,
          product: l.product,
          sku: l.sku,
          quantity: l.quantity,
          returned: l.returned,
          returnable: Math.round((l.quantity - l.returned) * 1000) / 1000,
          allows_decimals: Boolean(l.allows_decimals),
          measure_unit: l.measure_unit,
          serials: l.serials,
          unit_refund: l.quantity > 0 ? r2(share / l.quantity) : 0,
        };
      }),
    };
  }

  /** Cuánto se cobró con tarjeta y con transferencia/depósito, menos lo ya reembolsado por ese medio. */
  private async refundableByMethod(client: any, saleId: string) {
    const rows = (await client.query(
      `SELECT
         COALESCE((SELECT SUM(amount) FROM sale_payments WHERE sale_id = $1 AND method = 'card'), 0)
           - COALESCE((SELECT SUM(refund_amount) FROM returns WHERE sale_id = $1 AND refund_method = 'card'), 0) card,
         COALESCE((SELECT SUM(amount) FROM sale_payments WHERE sale_id = $1 AND method IN ('transfer', 'deposit', 'mobile_payment')), 0)
           - COALESCE((SELECT SUM(refund_amount) FROM returns WHERE sale_id = $1 AND refund_method = 'transfer'), 0) transfer`,
      [saleId],
    )).rows[0];
    return { card: r2(Math.max(Number(rows.card), 0)), transfer: r2(Math.max(Number(rows.transfer), 0)) };
  }

  /**
   * Ventas del POS para devolver cuando el cliente no trae el ticket (D53): por cliente (nombre o
   * identificación), número parcial o fechas. Solo cobradas, de la sucursal del usuario.
   */
  async search(actor: PosActor, query: any) {
    const q = typeof query?.q === 'string' ? query.q.trim().slice(0, 80) : '';
    const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const from = date(query?.from);
    const to = date(query?.to);
    if (q.length < 2 && !from) throw new BadRequestException('Escribe el cliente, su cédula o RUC, o elige las fechas.');
    return (await this.db.query(
      `SELECT s.id, s.sale_number, (s.created_at AT TIME ZONE 'UTC') created_at, s.total_amount::float total_amount, s.status,
              c.name customer_name, c.identification_number customer_identification,
              (SELECT COALESCE(SUM(ri.quantity), 0)::int FROM return_items ri JOIN returns r ON r.id = ri.return_id WHERE r.sale_id = s.id) returned_units
       FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
       WHERE s.company_id = $1 AND ($2::uuid IS NULL OR s.branch_id = $2) AND s.cash_session_id IS NOT NULL AND s.status = 'completed'
         AND ($3 = '' OR s.sale_number ILIKE '%' || $3 || '%' OR c.name ILIKE '%' || $3 || '%' OR c.identification_number LIKE $3 || '%')
         AND ($4::date IS NULL OR (s.created_at AT TIME ZONE 'America/Guayaquil')::date >= $4::date)
         AND ($5::date IS NULL OR (s.created_at AT TIME ZONE 'America/Guayaquil')::date <= $5::date)
       ORDER BY s.created_at DESC LIMIT 50`,
      [actor.companyId, actor.branchScope, q, from, to ?? from],
    )).rows;
  }

  /** Devoluciones por fechas (ERP). */
  async history(actor: PosActor, from: string, to: string) {
    return (await this.db.query(
      `SELECT r.id, r.return_number, r.created_at, r.refund_amount::float refund_amount, r.refund_method, r.refund_reference, r.reason,
              r.requires_electronic_credit_note, s.sale_number, c.name customer_name, u.full_name created_by_name, a.full_name authorized_by_name,
              (SELECT string_agg(DISTINCT ri.condition, ',') FROM return_items ri WHERE ri.return_id = r.id) conditions
       FROM returns r JOIN sales s ON s.id = r.sale_id LEFT JOIN customers c ON c.id = r.customer_id
       LEFT JOIN users u ON u.id = r.created_by LEFT JOIN users a ON a.id = r.authorized_by
       WHERE r.company_id = $1 AND r.direction = 'customer' AND r.cash_session_id IS NOT NULL AND ($2::uuid IS NULL OR s.branch_id = $2)
         AND (r.created_at AT TIME ZONE 'America/Guayaquil')::date BETWEEN $3::date AND $4::date
       ORDER BY r.created_at DESC LIMIT 500`,
      [actor.companyId, actor.branchScope, from, to],
    )).rows;
  }

  private blockReason(sale: any): string | null {
    if (sale.status === 'cancelled') return 'La venta está anulada.';
    if (sale.status !== 'completed') return 'La venta no está cobrada.';
    if (sale.dispatch_order && sale.dispatch_order.status !== 'dispatched') {
      return `La venta está en despacho (${sale.dispatch_order.number}) y todavía no sale: pide a bodega que anule el pedido.`;
    }
    return null;
  }

  async create(actor: PosActor, body: any) {
    if (!UUID.test(String(body?.sale_id ?? ''))) throw new BadRequestException('Elige la venta.');
    // 'exchange' (D60): cambio de producto; el importe queda en un vale que paga la venta nueva.
    const method = ['credit_note', 'cash', 'receivable', 'card', 'transfer', 'exchange'].includes(body?.refund_method)
      ? (body.refund_method as 'credit_note' | 'cash' | 'receivable' | 'card' | 'transfer' | 'exchange')
      : null;
    if (!method) throw new BadRequestException('Elige cómo se devuelve el dinero: efectivo, saldo a favor, bajar la deuda o por el medio con que pagó.');
    const refundReference = typeof body?.refund_reference === 'string' ? body.refund_reference.trim().slice(0, 100) : '';
    const refundBank = typeof body?.refund_bank === 'string' ? body.refund_bank.trim().slice(0, 80) : '';
    if (method === 'card' && !refundReference) throw new BadRequestException('Escribe la referencia del reverso en el datáfono.');
    if (method === 'transfer' && (!refundReference || !refundBank)) throw new BadRequestException('Escribe el banco y el número de la transferencia al cliente.');
    const raw: any[] = Array.isArray(body?.items) ? body.items.filter((i: any) => Number(i?.quantity) > 0) : [];
    if (!raw.length) throw new BadRequestException('Elige los productos y las cantidades que devuelve el cliente.');
    const requested = new Map<string, { quantity: number; condition: Condition; serials: string[] }>();
    for (const i of raw) {
      const qty = Number(i.quantity);
      if (!UUID.test(String(i.sale_item_id ?? '')) || !Number.isFinite(qty) || Math.abs(qty * 1000 - Math.round(qty * 1000)) > 1e-6 || qty <= 0) throw new BadRequestException('Las cantidades deben ser mayores a 0 (hasta 3 decimales).');
      if (requested.has(i.sale_item_id)) throw new BadRequestException('Un producto aparece dos veces.');
      const serials = Array.isArray(i.serials) ? i.serials.map((s: unknown) => String(s ?? '').trim()).filter(Boolean) : [];
      if (serials.length && serials.length !== qty) throw new BadRequestException('Marca una serie por cada unidad que devuelve.');
      // Compatibilidad: 'good' (antes de D53) = abierto en buen estado.
      const condition: Condition = CONDITIONS.includes(i.condition) ? i.condition : i.condition === 'good' || i.condition === undefined ? 'opened' : (null as never);
      if (!condition) throw new BadRequestException('El estado del producto no es válido.');
      requested.set(i.sale_item_id, { quantity: qty, condition, serials });
    }

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      // Caja abierta de quien registra: el efectivo sale de ella y ahí se pide la autorización.
      const session = (await client.query(
        `SELECT id, company_id, opening_float FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open' FOR UPDATE`,
        [actor.companyId, actor.userId],
      )).rows[0];
      if (!session) throw new ConflictException('Abre tu caja antes de registrar una devolución.');
      const { reason_id: reasonId, reason } = await PosHeldService.resolveReason(client, actor.companyId, 'return', body?.reason_id, body?.reason);
      if (reason.length < 5) throw new BadRequestException('Explica el motivo de la devolución (mínimo 5 caracteres).');
      const authorizedBy = (await this.pos.hasPermission(actor, 'pos.void'))
        ? actor.userId
        : await this.policy.consumeReturnAuthorization(client, actor, session.id, body?.authorization_id);

      const sale = await this.findSale(actor, 's.id = $1', body.sale_id, client);
      await client.query('SELECT id FROM sales WHERE id = $1 FOR UPDATE', [sale.id]);
      if (!sale.cash_session_id) throw new BadRequestException('Esa venta no se hizo en el punto de venta.');
      const blocked = this.blockReason(sale);
      if (blocked) throw new ConflictException(blocked);
      if (method === 'credit_note' && !sale.customer_id) throw new BadRequestException('La venta fue a consumidor final: la nota de crédito necesita un cliente. Devuelve en efectivo.');

      const lines = await this.saleLines(client, sale.id);
      const sum = lines.reduce((t: number, l: any) => t + Number(l.total_amount), 0);
      const chosen: Array<{ line: any; quantity: number; damaged: boolean; condition: Condition; refund: number; serials: string[]; destination?: 'quarantine' | 'defective' }> = [];
      for (const [id, r] of requested) {
        const line = lines.find((l: any) => l.sale_item_id === id);
        if (!line) throw new BadRequestException('Un producto no pertenece a esa venta.');
        const left = Math.round((Number(line.quantity) - Number(line.returned)) * 1000) / 1000;
        if (!line.allows_decimals && !Number.isInteger(r.quantity)) throw new BadRequestException(`${line.product} se devuelve por unidades enteras.`);
        if (r.quantity > left + 1e-9) throw new ConflictException(`De ${line.product} solo quedan ${left} por devolver.`);
        const share = sum > 0 ? (Number(sale.total_amount) * Number(line.total_amount)) / sum : 0;
        // Si se devuelve todo lo que queda de la línea, se reembolsa exactamente el resto (sin centavos sueltos).
        const refund = r.quantity === left ? r2(share - Number(line.refunded)) : r2((share * r.quantity) / Number(line.quantity));
        const pending: string[] = line.serials ?? [];
        const lower = pending.map((s) => s.toLowerCase());
        if (r.serials.some((s) => !lower.includes(s.toLowerCase()))) throw new BadRequestException(`Una serie no pertenece a ${line.product} de esta venta o ya se devolvió.`);
        chosen.push({ line, quantity: r.quantity, damaged: toQuarantine(r.condition), condition: r.condition, refund, serials: r.serials });
      }
      const total = r2(chosen.reduce((t, c) => t + c.refund, 0));
      if (total <= 0) throw new BadRequestException('La devolución no tiene importe.');
      // Venta a crédito que aún se debe: la devolución baja la deuda (no se devuelve dinero que no se pagó).
      const debt = (await client.query(
        `SELECT id, total - paid_amount balance FROM receivables WHERE sale_id = $1 AND status IN ('open', 'partial') FOR UPDATE`, [sale.id])).rows[0];
      const owed = debt ? Number(debt.balance) : 0;
      if (method === 'receivable') {
        if (!debt) throw new BadRequestException('Esa venta no tiene deuda pendiente: devuelve en efectivo o con nota de crédito.');
        if (total > owed + 0.005) throw new ConflictException(`La devolución ($${total.toFixed(2)}) supera lo que aún se debe ($${owed.toFixed(2)}): devuelve en efectivo o con nota de crédito.`);
      } else if (debt && total <= owed + 0.005) {
        throw new ConflictException(`Esta venta fue a crédito y aún se deben $${owed.toFixed(2)}: la devolución baja la deuda.`);
      }
      if (method === 'card' || method === 'transfer') {
        const refundable = (await this.refundableByMethod(client, sale.id))[method];
        if (total > refundable + 0.005) {
          throw new ConflictException(method === 'card'
            ? `Con tarjeta se puede devolver hasta $${refundable.toFixed(2)} (lo cobrado con tarjeta en esa venta).`
            : `Por transferencia se puede devolver hasta $${refundable.toFixed(2)} (lo cobrado por transferencia o depósito).`);
        }
      }
      if (method === 'cash') {
        const expected = await this.pos.expectedCash(client, session);
        if (total > expected + 0.005) throw new ConflictException(`No hay suficiente efectivo en caja ($${expected.toFixed(2)}) para devolver $${total.toFixed(2)}. Usa nota de crédito.`);
      }

      const year = new Date().getFullYear();
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`returns:${actor.companyId}:${year}`]);
      const seq = (await client.query(`SELECT COALESCE(MAX(substring(return_number from 10)::int), 0) + 1 n FROM returns WHERE company_id = $1 AND return_number LIKE $2`, [actor.companyId, `RET-${year}-%`])).rows[0].n;
      const returnNumber = `RET-${year}-${String(seq).padStart(6, '0')}`;
      const ret = (await client.query(
        `INSERT INTO returns(company_id, sale_id, customer_id, reason, status, refund_amount, return_number, direction, created_by, refund_method, cash_session_id, authorized_by, resolved_by, resolved_at,
           reason_id, refund_reference, refund_bank, requires_electronic_credit_note)
         VALUES ($1, $2, $3, $4, 'completed', $5, $6, 'customer', $7, $8, $9, $10, $7, now(), $11, $12, $13,
           EXISTS (SELECT 1 FROM invoices WHERE sale_id = $2 AND status IN ('pending', 'authorized'))) RETURNING id`,
        [actor.companyId, sale.id, sale.customer_id, reason, total, returnNumber, actor.userId, method, session.id, authorizedBy,
          reasonId, refundReference || null, refundBank || null],
      )).rows[0];

      // Lo dañado va a cuarentena (se revisa); lo defectuoso (no funciona) va directo a la bodega de
      // productos dañados o defectuosos si la empresa tiene una (D60); si no, también a cuarentena.
      let quarantine: { id: string; location: string; code: string } | null = null;
      let defectiveStore: { id: string; location: string; code: string } | null | undefined;
      for (const c of chosen) {
        let inventoryId: string;
        if (c.damaged) {
          if (c.condition === 'defective' && defectiveStore === undefined) {
            defectiveStore = (await client.query(
              `SELECT w.id, l.id location, l.code FROM warehouses w JOIN storage_locations l ON l.warehouse_id = w.id AND l.status = 'active'
               WHERE w.company_id = $1 AND w.operating_type = 'danada' AND COALESCE(w.is_active, true)
               ORDER BY (w.branch_id = $2) DESC NULLS LAST, l.is_default DESC LIMIT 1`,
              [actor.companyId, sale.branch_id ?? null],
            )).rows[0] ?? null;
          }
          if (!(c.condition === 'defective' && defectiveStore) && !quarantine) {
            const q = (await client.query(
              `SELECT w.id, l.id location, l.code FROM warehouses w JOIN storage_locations l ON l.warehouse_id = w.id AND l.status = 'active'
               WHERE w.company_id = $1 AND (w.code = 'WH-QUARANTINE' OR w.operating_type = 'cuarentena') AND COALESCE(w.is_active, true)
               ORDER BY (w.code = 'WH-QUARANTINE') DESC, l.is_default DESC LIMIT 1`,
              [actor.companyId],
            )).rows[0];
            if (!q) throw new NotFoundException('No hay bodega de cuarentena configurada para lo dañado (Bodega → Bodegas y ubicaciones).');
            quarantine = q;
          }
          const target = c.condition === 'defective' && defectiveStore ? defectiveStore : quarantine!;
          c.destination = target === quarantine ? 'quarantine' : 'defective';
          inventoryId = (await client.query(
            `INSERT INTO inventory(batch_id, warehouse_id, storage_location_id, stock_status, quantity, bin_location) VALUES ($1, $2, $3, 'damaged', $4, $5)
             ON CONFLICT (batch_id, warehouse_id, storage_location_id, stock_status) DO UPDATE SET quantity = inventory.quantity + EXCLUDED.quantity, last_updated = CURRENT_TIMESTAMP
             RETURNING id`,
            [c.line.batch_id, target.id, target.location, c.quantity, target.code],
          )).rows[0].id;
        } else if (!c.line.inventory_id) {
          // Vendido sin stock (D54) y aún pendiente de regularizar: se reduce lo pendiente, no hay stock que devolver.
          await client.query(
            `UPDATE pos_stock_shortages SET quantity = GREATEST(quantity - $2, 0.001),
               status = CASE WHEN quantity - $2 <= 0.0005 THEN 'cancelled' ELSE status END,
               notes = CASE WHEN quantity - $2 <= 0.0005 THEN 'Devuelto por el cliente' ELSE notes END
             WHERE sale_item_id = $1 AND status = 'pending'`,
            [c.line.sale_item_id, c.quantity],
          );
          continue;
        } else {
          // Lo bueno vuelve a su lote y ubicación de origen.
          const back = await client.query('UPDATE inventory SET quantity = quantity + $1, last_updated = CURRENT_TIMESTAMP WHERE id = $2 RETURNING id', [c.quantity, c.line.inventory_id]);
          if (!back.rowCount) throw new ConflictException(`No se encontró la ubicación de origen de ${c.line.product}.`);
          inventoryId = back.rows[0].id;
        }
        await client.query(
          `INSERT INTO stock_movements(inventory_id, batch_id, movement_type, quantity_change, reference_id, notes, created_by) VALUES ($1, $2, 'return', $3, $4, $5, $6)`,
          [inventoryId, c.line.batch_id, c.quantity, ret.id, `Devolución ${returnNumber} de ${sale.sale_number}${c.damaged ? ` (${c.condition === 'defective' ? 'defectuoso' : 'dañado'}, a ${c.destination === 'defective' ? 'productos defectuosos' : 'cuarentena'})` : ''}`, actor.userId],
        );
        // Series devueltas (D49): las marcadas, o las primeras pendientes de la línea.
        await client.query(
          `WITH r AS (
             SELECT id, serial_id FROM sale_item_serials WHERE sale_item_id = $1 AND returned_at IS NULL
               AND (cardinality($6::text[]) = 0 OR lower(serial_number) = ANY($6::text[]))
             ORDER BY serial_number LIMIT $2 FOR UPDATE),
           u AS (UPDATE sale_item_serials x SET returned_at = now(), return_id = $3 FROM r WHERE x.id = r.id RETURNING x.serial_id)
           UPDATE inventory_unit_serials s SET status = $4, inventory_id = $5, updated_at = CURRENT_TIMESTAMP FROM u WHERE s.id = u.serial_id`,
          [c.line.sale_item_id, c.quantity, ret.id, c.damaged ? 'quarantine' : 'in_stock', inventoryId, c.serials.map((s) => s.toLowerCase())],
        );
        await client.query(
          `INSERT INTO return_items(return_id, sale_item_id, quantity, disposition, product_id, batch_id, inventory_id, received_quantity, condition, refund_amount)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $3, $8, $9)`,
          [ret.id, c.line.sale_item_id, c.quantity, c.damaged ? (c.destination === 'defective' ? 'repair' : 'quarantine') : 'restock', c.line.product_id, c.line.batch_id, inventoryId, c.condition, c.refund],
        );
      }

      let creditNote: { id: string; credit_number: string; expires_at?: string | null; bearer?: boolean } | null = null;
      if (method === 'exchange') {
        // Vale de cambio (D60): paga la venta nueva. Sin cliente en la venta original, es al portador.
        const days = (await this.policy.settings(actor.companyId, client)).exchange_voucher_days;
        const cseq = (await client.query(`SELECT COALESCE(MAX(substring(credit_number from 9)::int), 0) + 1 n FROM customer_credit_notes WHERE company_id = $1 AND credit_number LIKE $2`, [actor.companyId, `NC-${year}-%`])).rows[0].n;
        creditNote = (await client.query(
          `INSERT INTO customer_credit_notes(company_id, customer_id, credit_number, return_id, amount, balance, created_by, origin, expires_at)
           VALUES ($1, $2, $3, $4, $5, $5, $6, 'exchange', now() + make_interval(days => $7)) RETURNING id, credit_number, expires_at`,
          [actor.companyId, sale.customer_id, `NC-${year}-${String(cseq).padStart(6, '0')}`, ret.id, total, actor.userId, days],
        )).rows[0];
        creditNote!.bearer = !sale.customer_id;
      } else if (method === 'cash') {
        await client.query(
          `INSERT INTO cash_movements(company_id, session_id, movement_type, amount, reason, created_by, source) VALUES ($1, $2, 'cash_out', $3, $4, $5, 'refund')`,
          [actor.companyId, session.id, total, `Devolución ${returnNumber} de ${sale.sale_number}`, actor.userId],
        );
      } else if (method === 'card' || method === 'transfer') {
        // El dinero vuelve por el banco o el datáfono: no sale de la gaveta. Queda la referencia.
      } else if (method === 'receivable') {
        await collect(client, { companyId: actor.companyId, userId: actor.userId, receivableId: debt.id, amount: total, method: 'return', allowReturn: true, returnId: ret.id, notes: `Devolución ${returnNumber}`, reference: returnNumber });
      } else if (method === 'credit_note') {
        const cseq = (await client.query(`SELECT COALESCE(MAX(substring(credit_number from 9)::int), 0) + 1 n FROM customer_credit_notes WHERE company_id = $1 AND credit_number LIKE $2`, [actor.companyId, `NC-${year}-%`])).rows[0].n;
        creditNote = (await client.query(
          `INSERT INTO customer_credit_notes(company_id, customer_id, credit_number, return_id, amount, balance, created_by) VALUES ($1, $2, $3, $4, $5, $5, $6) RETURNING id, credit_number`,
          [actor.companyId, sale.customer_id, `NC-${year}-${String(cseq).padStart(6, '0')}`, ret.id, total, actor.userId],
        )).rows[0];
      }
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'pos.return', 'returns', $3, 200, $4::jsonb)`,
        [actor.companyId, actor.userId, ret.id, JSON.stringify({ return_number: returnNumber, sale_number: sale.sale_number, total, method, authorized_by: authorizedBy, credit_note: creditNote?.credit_number ?? null })],
      );
      await this.accounting?.recordReturn(client, actor.companyId, ret.id, actor.userId);
      await queueWebhook(client, actor.companyId, 'return.created', ret.id, { inTransaction: true });
      await client.query('COMMIT');
      return { id: ret.id, return_number: returnNumber, refund_amount: total, refund_method: method, credit_note: creditNote, reason };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Comprobante de la devolución para imprimir y firmar. */
  async receipt(actor: PosActor, id: string) {
    const r = (await this.db.query(
      `SELECT r.id, r.return_number, r.reason, r.refund_amount, r.refund_method, r.refund_reference, r.refund_bank, r.requires_electronic_credit_note, r.created_at, s.sale_number, (s.created_at AT TIME ZONE 'UTC') sale_created_at,
              c.name customer_name, c.identification_number customer_identification, u.full_name created_by_name, a.full_name authorized_by_name,
              n.credit_number, n.balance credit_balance, n.expires_at credit_expires_at, (n.id IS NOT NULL AND n.customer_id IS NULL) credit_bearer, t.code terminal_code,
              co.trade_name company_trade_name, co.legal_name company_legal_name, co.tax_id company_tax_id, b.name branch_name, b.address branch_address
       FROM returns r JOIN sales s ON s.id = r.sale_id JOIN companies co ON co.id = r.company_id JOIN branches b ON b.id = s.branch_id
       LEFT JOIN customers c ON c.id = r.customer_id LEFT JOIN users u ON u.id = r.created_by LEFT JOIN users a ON a.id = r.authorized_by
       LEFT JOIN customer_credit_notes n ON n.return_id = r.id LEFT JOIN cash_sessions cs ON cs.id = r.cash_session_id LEFT JOIN pos_terminals t ON t.id = cs.terminal_id
       WHERE r.id = $1 AND r.company_id = $2 AND r.direction = 'customer' AND ($3::uuid IS NULL OR s.branch_id = $3)`,
      [id, actor.companyId, actor.branchScope],
    )).rows[0];
    if (!r) throw new NotFoundException('Devolución no encontrada.');
    const items = (await this.db.query(
      `SELECT p.name product, p.sku, ri.quantity, ri.condition, ri.refund_amount FROM return_items ri JOIN products p ON p.id = ri.product_id WHERE ri.return_id = $1 ORDER BY p.name`,
      [id],
    )).rows.map((i) => ({ ...i, refund_amount: Number(i.refund_amount) }));
    return { ...r, refund_amount: Number(r.refund_amount), credit_balance: r.credit_balance === null ? null : Number(r.credit_balance), items };
  }

  /** Notas de crédito con saldo de un cliente (para cobrar con ellas). Los vales vencidos no se ofrecen. */
  async creditNotes(actor: PosActor, customerId: string) {
    return (await this.db.query(
      `SELECT id, credit_number, amount, balance, created_at, origin, expires_at FROM customer_credit_notes
       WHERE company_id = $1 AND customer_id = $2 AND status = 'open' AND balance > 0 AND (expires_at IS NULL OR expires_at > now()) ORDER BY created_at`,
      [actor.companyId, customerId],
    )).rows.map((n) => ({ ...n, amount: Number(n.amount), balance: Number(n.balance) }));
  }

  /**
   * Vale de cambio por su número (D60), para cobrar con él. Un vale al portador lo usa cualquiera que lo
   * presente; uno con cliente, solo ese cliente (la venta lo valida).
   */
  async voucher(actor: PosActor, number: string) {
    const code = String(number ?? '').trim().toUpperCase();
    if (!/^NC-\d{4}-\d{1,9}$/.test(code)) throw new BadRequestException('Escribe el número del vale (NC-2026-000123).');
    const row = (await this.db.query(
      `SELECT n.id, n.credit_number, n.amount, n.balance, n.created_at, n.origin, n.expires_at, n.status, n.customer_id, c.name customer_name
       FROM customer_credit_notes n LEFT JOIN customers c ON c.id = n.customer_id WHERE n.company_id = $1 AND upper(n.credit_number) = $2`,
      [actor.companyId, code],
    )).rows[0];
    if (!row) throw new NotFoundException('No existe un vale con ese número.');
    if (row.status !== 'open' || Number(row.balance) <= 0) throw new ConflictException('Ese vale ya se usó completo.');
    if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) throw new ConflictException('Ese vale está vencido.');
    return { ...row, amount: Number(row.amount), balance: Number(row.balance), bearer: row.customer_id === null };
  }
}
