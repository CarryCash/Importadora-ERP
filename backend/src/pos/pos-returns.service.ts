import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { PosPolicyService } from './pos-policy.service';
import { PosActor, PosRepository } from './pos.repository';

/*
 * Devoluciones de clientes en el POS (D38, 2026-12-04, aprobado por el propietario).
 * Se busca la venta original, se eligen productos y cantidades (hasta lo vendido menos lo ya
 * devuelto) y su estado: lo bueno vuelve a su lote y ubicación de origen como disponible; lo
 * dañado va a la bodega de cuarentena. El dinero se devuelve:
 *   - en efectivo, como egreso de la caja abierta (cuadra en el arqueo), o
 *   - con una nota de crédito interna: saldo a favor del cliente para su próxima compra.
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
  ) {}

  /**
   * Líneas de una venta con lo que aún se puede devolver y cuánto se reembolsa por unidad.
   * El reembolso de cada línea es su parte del total cobrado (incluye IVA y descuento general).
   */
  private async saleLines(client: { query: DatabaseService['query'] } | any, saleId: string) {
    const lines = (await client.query(
      `SELECT si.id sale_item_id, si.quantity::int quantity, si.total_amount, si.batch_id, si.inventory_id, p.id product_id, p.name product, p.sku,
              COALESCE((SELECT SUM(ri.quantity) FROM return_items ri JOIN returns r ON r.id = ri.return_id WHERE ri.sale_item_id = si.id), 0)::int returned,
              COALESCE((SELECT SUM(ri.refund_amount) FROM return_items ri JOIN returns r ON r.id = ri.return_id WHERE ri.sale_item_id = si.id), 0)::numeric refunded
       FROM sales_items si JOIN product_batches b ON b.id = si.batch_id JOIN products p ON p.id = b.product_id
       WHERE si.sale_id = $1 ORDER BY si.created_at`,
      [saleId],
    )).rows;
    return lines;
  }

  private async findSale(actor: PosActor, where: string, value: string, client: any = this.db) {
    const sale = (await client.query(
      `SELECT s.id, s.sale_number, s.sale_date, s.status, s.total_amount, s.customer_id, s.cash_session_id, s.delivery_required,
              (s.created_at AT TIME ZONE 'UTC') created_at, c.name customer_name, c.identification_number customer_identification,
              (SELECT json_build_object('number', f.fulfillment_number, 'status', f.status) FROM fulfillment_orders f
               WHERE f.sale_id = s.id AND f.status <> 'cancelled' ORDER BY f.created_at DESC LIMIT 1) dispatch_order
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
      customer_credit_balance: Number(credit),
      blocked: this.blockReason(sale),
      lines: lines.map((l: any) => {
        const share = sum > 0 ? (Number(sale.total_amount) * Number(l.total_amount)) / sum : 0;
        return {
          sale_item_id: l.sale_item_id,
          product: l.product,
          sku: l.sku,
          quantity: l.quantity,
          returned: l.returned,
          returnable: l.quantity - l.returned,
          unit_refund: l.quantity > 0 ? r2(share / l.quantity) : 0,
        };
      }),
    };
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
    const method = body?.refund_method === 'credit_note' ? 'credit_note' : body?.refund_method === 'cash' ? 'cash' : null;
    if (!method) throw new BadRequestException('Elige cómo se devuelve el dinero: efectivo o nota de crédito.');
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Explica el motivo de la devolución (mínimo 5 caracteres).');
    const raw: any[] = Array.isArray(body?.items) ? body.items.filter((i: any) => Number(i?.quantity) > 0) : [];
    if (!raw.length) throw new BadRequestException('Elige los productos y las cantidades que devuelve el cliente.');
    const requested = new Map<string, { quantity: number; damaged: boolean }>();
    for (const i of raw) {
      const qty = Number(i.quantity);
      if (!UUID.test(String(i.sale_item_id ?? '')) || !Number.isInteger(qty) || qty <= 0) throw new BadRequestException('Las cantidades deben ser enteras y mayores a 0.');
      if (requested.has(i.sale_item_id)) throw new BadRequestException('Un producto aparece dos veces.');
      requested.set(i.sale_item_id, { quantity: qty, damaged: i.condition === 'damaged' });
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
      const chosen: Array<{ line: any; quantity: number; damaged: boolean; refund: number }> = [];
      for (const [id, r] of requested) {
        const line = lines.find((l: any) => l.sale_item_id === id);
        if (!line) throw new BadRequestException('Un producto no pertenece a esa venta.');
        const left = Number(line.quantity) - Number(line.returned);
        if (r.quantity > left) throw new ConflictException(`De ${line.product} solo quedan ${left} por devolver.`);
        const share = sum > 0 ? (Number(sale.total_amount) * Number(line.total_amount)) / sum : 0;
        // Si se devuelve todo lo que queda de la línea, se reembolsa exactamente el resto (sin centavos sueltos).
        const refund = r.quantity === left ? r2(share - Number(line.refunded)) : r2((share * r.quantity) / Number(line.quantity));
        chosen.push({ line, quantity: r.quantity, damaged: r.damaged, refund });
      }
      const total = r2(chosen.reduce((t, c) => t + c.refund, 0));
      if (total <= 0) throw new BadRequestException('La devolución no tiene importe.');
      if (method === 'cash') {
        const expected = await this.pos.expectedCash(client, session);
        if (total > expected + 0.005) throw new ConflictException(`No hay suficiente efectivo en caja ($${expected.toFixed(2)}) para devolver $${total.toFixed(2)}. Usa nota de crédito.`);
      }

      const year = new Date().getFullYear();
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`returns:${actor.companyId}:${year}`]);
      const seq = (await client.query(`SELECT COALESCE(MAX(substring(return_number from 10)::int), 0) + 1 n FROM returns WHERE company_id = $1 AND return_number LIKE $2`, [actor.companyId, `RET-${year}-%`])).rows[0].n;
      const returnNumber = `RET-${year}-${String(seq).padStart(6, '0')}`;
      const ret = (await client.query(
        `INSERT INTO returns(company_id, sale_id, customer_id, reason, status, refund_amount, return_number, direction, created_by, refund_method, cash_session_id, authorized_by, resolved_by, resolved_at)
         VALUES ($1, $2, $3, $4, 'completed', $5, $6, 'customer', $7, $8, $9, $10, $7, now()) RETURNING id`,
        [actor.companyId, sale.id, sale.customer_id, reason, total, returnNumber, actor.userId, method, session.id, authorizedBy],
      )).rows[0];

      // Bodega de cuarentena para lo dañado.
      let quarantine: { id: string; location: string; code: string } | null = null;
      for (const c of chosen) {
        let inventoryId: string;
        if (c.damaged) {
          if (!quarantine) {
            const q = (await client.query(
              `SELECT w.id, l.id location, l.code FROM warehouses w JOIN storage_locations l ON l.warehouse_id = w.id AND l.status = 'active'
               WHERE w.company_id = $1 AND (w.code = 'WH-QUARANTINE' OR w.operating_type = 'cuarentena') AND COALESCE(w.is_active, true)
               ORDER BY (w.code = 'WH-QUARANTINE') DESC, l.is_default DESC LIMIT 1`,
              [actor.companyId],
            )).rows[0];
            if (!q) throw new NotFoundException('No hay bodega de cuarentena configurada para lo dañado (Bodega → Bodegas y ubicaciones).');
            quarantine = q;
          }
          inventoryId = (await client.query(
            `INSERT INTO inventory(batch_id, warehouse_id, storage_location_id, stock_status, quantity, bin_location) VALUES ($1, $2, $3, 'damaged', $4, $5)
             ON CONFLICT (batch_id, warehouse_id, storage_location_id, stock_status) DO UPDATE SET quantity = inventory.quantity + EXCLUDED.quantity, last_updated = CURRENT_TIMESTAMP
             RETURNING id`,
            [c.line.batch_id, quarantine!.id, quarantine!.location, c.quantity, quarantine!.code],
          )).rows[0].id;
        } else {
          // Lo bueno vuelve a su lote y ubicación de origen.
          const back = await client.query('UPDATE inventory SET quantity = quantity + $1, last_updated = CURRENT_TIMESTAMP WHERE id = $2 RETURNING id', [c.quantity, c.line.inventory_id]);
          if (!back.rowCount) throw new ConflictException(`No se encontró la ubicación de origen de ${c.line.product}.`);
          inventoryId = back.rows[0].id;
        }
        await client.query(
          `INSERT INTO stock_movements(inventory_id, batch_id, movement_type, quantity_change, reference_id, notes, created_by) VALUES ($1, $2, 'return', $3, $4, $5, $6)`,
          [inventoryId, c.line.batch_id, c.quantity, ret.id, `Devolución ${returnNumber} de ${sale.sale_number}${c.damaged ? ' (dañado, a cuarentena)' : ''}`, actor.userId],
        );
        await client.query(
          `INSERT INTO return_items(return_id, sale_item_id, quantity, disposition, product_id, batch_id, inventory_id, received_quantity, condition, refund_amount)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $3, $8, $9)`,
          [ret.id, c.line.sale_item_id, c.quantity, c.damaged ? 'quarantine' : 'restock', c.line.product_id, c.line.batch_id, inventoryId, c.damaged ? 'damaged' : 'opened', c.refund],
        );
      }

      let creditNote: { id: string; credit_number: string } | null = null;
      if (method === 'cash') {
        await client.query(
          `INSERT INTO cash_movements(company_id, session_id, movement_type, amount, reason, created_by) VALUES ($1, $2, 'cash_out', $3, $4, $5)`,
          [actor.companyId, session.id, total, `Devolución ${returnNumber} de ${sale.sale_number}`, actor.userId],
        );
      } else {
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
      await client.query('COMMIT');
      return { id: ret.id, return_number: returnNumber, refund_amount: total, refund_method: method, credit_note: creditNote };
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
      `SELECT r.id, r.return_number, r.reason, r.refund_amount, r.refund_method, r.created_at, s.sale_number, (s.created_at AT TIME ZONE 'UTC') sale_created_at,
              c.name customer_name, c.identification_number customer_identification, u.full_name created_by_name, a.full_name authorized_by_name,
              n.credit_number, n.balance credit_balance, t.code terminal_code,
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

  /** Notas de crédito con saldo de un cliente (para cobrar con ellas). */
  async creditNotes(actor: PosActor, customerId: string) {
    return (await this.db.query(
      `SELECT id, credit_number, amount, balance, created_at FROM customer_credit_notes
       WHERE company_id = $1 AND customer_id = $2 AND status = 'open' AND balance > 0 ORDER BY created_at`,
      [actor.companyId, customerId],
    )).rows.map((n) => ({ ...n, amount: Number(n.amount), balance: Number(n.balance) }));
  }
}
