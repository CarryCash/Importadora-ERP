import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { OPEN_STATUSES, STATUS_LABELS, phoneKey, type RepairStatus } from './repair-rules';
import { balanceOf, orderBalance, paidFrom, repairSales, saleShare } from './repair-sales';
import { type Actor, FOLD, RepairsService } from './repairs.service';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function amountOf(value: unknown, field: string) {
  if (value === undefined || value === null || value === '') return null;
  const n = r2(Number(String(value).replace(',', '.')));
  if (!Number.isFinite(n) || n < 0 || n > 100000) throw new BadRequestException(`«${field}» no es un valor válido.`);
  return n;
}

/**
 * Servicio técnico en la Caja (D89, D91): el equipo entra con la venta (botón «Servicio»), la cajera busca los
 * equipos del cliente, cobra el saldo facturándolo y entrega. El técnico sigue la orden en el ERP.
 */
@Injectable()
export class RepairsPosService {
  constructor(
    private readonly db: DatabaseService,
    private readonly repairs: RepairsService,
  ) {}

  async meta(actor: Actor) {
    const [settings, privacy, company, product] = await Promise.all([
      this.repairs.settings(actor.companyId),
      this.repairs.privacyText(actor.companyId),
      this.db.query(`SELECT COALESCE(NULLIF(trade_name, ''), legal_name) AS name, phone FROM companies WHERE id = $1`, [actor.companyId]),
      this.balanceProduct(actor.companyId),
    ]);
    return {
      quick_jobs: settings.quickJobs,
      warranty_days: settings.warrantyDays,
      statuses: STATUS_LABELS,
      company: company.rows[0] ?? null,
      conditions: settings.conditions,
      privacy,
      // Producto con el que se factura el saldo («Cobrar saldo»); lo elige el administrador en el ERP.
      balance_product: product,
    };
  }

  private async balanceProduct(companyId: string) {
    const id = (await this.repairs.settings(companyId)).balanceProductId;
    if (!id) return null;
    const r = await this.db.query(
      `SELECT id, name, sku, barcode, COALESCE(sale_price, price, 0)::float AS sale_price, iva_rate::float AS iva_rate
         FROM products WHERE id = $1 AND company_id = $2 AND product_type = 'service' AND archived_at IS NULL AND COALESCE(is_active, true)`,
      [id, companyId],
    );
    return r.rows[0] ?? null;
  }

  /** Busca por número de orden, código del comprobante, nombre, teléfono o IMEI. Todos los equipos del cliente. */
  async search(actor: Actor, raw: unknown) {
    const q = String(raw ?? '').trim().slice(0, 80);
    if (q.length < 2) return { items: [] };
    const digits = q.replace(/\D/g, '');
    const number = /^(os-?)?\d{1,6}$/i.test(q) ? `OS-${digits.padStart(6, '0')}` : null;
    const token = /[0-9a-f]{32}/i.exec(q)?.[0]?.toLowerCase() ?? null;
    const key = phoneKey(q);
    const r = await this.db.query(
      `SELECT o.id, o.number, o.status, o.brand, o.model, o.reported_issue, o.estimated_price::float AS estimated_price, o.final_price::float AS final_price,
              o.advance::float AS advance, o.contact_phone, o.pending_work, o.created_at, o.delivered_at, o.warranty_expires_on, o.customer_id,
              c.name AS customer_name, u.full_name AS received_by,
              (SELECT COALESCE(SUM(p.amount), 0) FROM repair_payments p WHERE p.order_id = o.id)::float
                + (SELECT COALESCE(SUM(rs.amount), 0) FROM repair_sales rs JOIN sales s ON s.id = rs.sale_id WHERE rs.order_id = o.id AND s.voided_at IS NULL)::float AS paid_pos,
              (SELECT COUNT(*) FROM repair_payments p WHERE p.order_id = o.id)::int
                + (SELECT COUNT(*) FROM repair_sales rs JOIN sales s ON s.id = rs.sale_id WHERE rs.order_id = o.id AND s.voided_at IS NULL)::int AS payments
         FROM repair_orders o JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = o.created_by
        WHERE o.company_id = $1 AND o.status <> 'cancelled'
          AND ( o.number = $2 OR o.qr_token = $3
                OR ($2::text IS NULL AND $3::text IS NULL AND (o.number ILIKE '%' || $4 || '%' OR ${FOLD('c.name')} LIKE '%' || ${FOLD('$4')} || '%'
                OR o.imei ILIKE '%' || $4 || '%' OR (o.brand || ' ' || o.model) ILIKE '%' || $4 || '%'
                OR ($5::text IS NOT NULL AND right(regexp_replace(COALESCE(o.contact_phone, ''), '\\D', '', 'g'), 9) = $5)))
                OR o.customer_id IN (SELECT o2.customer_id FROM repair_orders o2 WHERE o2.company_id = $1 AND (o2.number = $2 OR o2.qr_token = $3)) )
        ORDER BY (o.status = ANY($6)) DESC, o.created_at DESC LIMIT 40`,
      [actor.companyId, number, token, q, key, OPEN_STATUSES],
    );
    return { items: r.rows.map((o: any) => this.summary(o)) };
  }

  /** Equipos del cliente que siguen en el local: para unir la venta a uno de ellos (botón «Servicio»). */
  async openForCustomer(actor: Actor, customerId: string) {
    if (!UUID.test(customerId)) return { items: [] };
    const name = (await this.db.query(`SELECT name FROM customers WHERE id = $1 AND company_id = $2`, [customerId, actor.companyId])).rows[0]?.name;
    if (!name) return { items: [] };
    const all = await this.search(actor, name);
    return { items: all.items.filter((o) => o.customer_id === customerId && o.open) };
  }

  private summary(o: any) {
    const paid = o.payments ? Number(o.paid_pos) : Number(o.advance ?? 0);
    const price = o.final_price ?? o.estimated_price;
    return {
      id: o.id,
      number: o.number,
      status: o.status as RepairStatus,
      status_label: STATUS_LABELS[o.status as RepairStatus] ?? o.status,
      open: OPEN_STATUSES.includes(o.status),
      customer_id: o.customer_id,
      customer_name: o.customer_name,
      contact_phone: o.contact_phone,
      device: `${o.brand} ${o.model}`.trim(),
      job: o.reported_issue,
      price,
      paid,
      balance: price === null || price === undefined ? null : balanceOf(Number(price), paid),
      pending_work: o.pending_work,
      received_by: o.received_by,
      created_at: o.created_at,
      delivered_at: o.delivered_at,
      warranty_expires_on: o.warranty_expires_on,
    };
  }

  /** Lo que la cajera necesita para responder al cliente: estado, qué se hizo, qué falta y lo pagado. Sin fotos. */
  async detail(actor: Actor, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('La orden no existe.');
    const r = await this.db.query(
      `SELECT o.*, o.estimated_price::float AS estimated_price, o.final_price::float AS final_price, o.advance::float AS advance,
              c.name AS customer_name, u.full_name AS received_by, 0 AS payments, 0 AS paid_pos
         FROM repair_orders o JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = o.created_by
        WHERE o.id = $1 AND o.company_id = $2`,
      [id, actor.companyId],
    );
    const o = r.rows[0];
    if (!o) throw new NotFoundException('La orden no existe.');
    const [payments, sales, findings, company] = await Promise.all([
      this.repairs.payments(id),
      repairSales(this.db, id),
      this.db.query(
        `SELECT f.kind, f.title, f.description, f.created_at, u.full_name AS created_by_name
           FROM repair_findings f LEFT JOIN users u ON u.id = f.created_by
          WHERE f.order_id = $1 AND f.kind IN ('finding', 'repair', 'approval', 'delivery') ORDER BY f.created_at`,
        [id],
      ),
      this.db.query(
        `SELECT COALESCE(NULLIF(c.trade_name, ''), c.legal_name) AS name, c.phone, b.name AS branch_name
           FROM companies c LEFT JOIN branches b ON b.id = $2 WHERE c.id = $1`,
        [actor.companyId, o.branch_id],
      ),
    ]);
    const paid = paidFrom(o, payments, sales);
    const s = this.summary({ ...o, payments: payments.length + sales.filter((x) => !x.voided).length, paid_pos: paid });
    return {
      ...s,
      paid,
      brand: o.brand,
      model: o.model,
      warranty_days: o.warranty_days,
      final_price: o.final_price,
      estimated_price: o.estimated_price,
      received_by_name: o.received_by_name,
      qr_token: o.qr_token,
      company: company.rows[0] ?? null,
      payments,
      sales,
      findings: findings.rows,
    };
  }

  /**
   * Equipo que entra (D91). Normal: botón «Servicio» en la venta → la orden se une a esa venta con la parte de
   * los productos elegidos (DP, batería, revisión…). Sin venta: garantía o presupuesto, sin cobrar.
   */
  async create(actor: Actor, body: any) {
    const job = String(body?.job ?? '').trim();
    if (!job) throw new BadRequestException('Escriba qué se repara (por ejemplo «Pantalla (DP)»).');
    const saleId = typeof body?.sale_id === 'string' && UUID.test(body.sale_id) ? body.sale_id : null;
    if (body?.sale_id && !saleId) throw new BadRequestException('La venta no es válida.');
    const productIds: string[] = Array.isArray(body?.product_ids)
      ? [...new Set<string>(body.product_ids.filter((x: unknown) => typeof x === 'string' && UUID.test(x)))]
      : [];
    if (saleId && !productIds.length) throw new BadRequestException('Elija las líneas de la venta que son del servicio técnico.');
    let price = amountOf(body?.price, 'Valor');
    let customerId = typeof body?.customer_id === 'string' && UUID.test(body.customer_id) ? body.customer_id : undefined;
    let share = 0;
    if (saleId) {
      const sale = (await this.db.query(
        `SELECT id, customer_id, cashier_id, voided_at, created_at > now() - interval '12 hours' AS recent FROM sales WHERE id = $1 AND company_id = $2`,
        [saleId, actor.companyId],
      )).rows[0];
      if (!sale || sale.cashier_id !== actor.userId) throw new NotFoundException('La venta no existe en su caja.');
      if (sale.voided_at) throw new ConflictException('La venta está anulada.');
      if (!sale.recent) throw new ConflictException('El equipo se registra con la venta del momento, no con una antigua.');
      // Reintento (se cortó la red al registrar): devuelve la orden que ya se creó con esta venta.
      const already = (await this.db.query(
        `SELECT order_id FROM repair_sales WHERE sale_id = $1 AND kind = 'intake' AND product_ids @> $2::uuid[] AND product_ids <@ $2::uuid[]`,
        [saleId, productIds],
      )).rows[0];
      if (already) return this.detail(actor, already.order_id);
      share = await saleShare(this.db, saleId, productIds);
      if (share <= 0) throw new BadRequestException('Esos productos no están en la venta.');
      if (price === null || price < share) price = share;
      // Cliente de la factura; a consumidor final se le pide el nombre.
      if (!customerId && sale.customer_id) {
        const c = (await this.db.query(`SELECT identification_number FROM customers WHERE id = $1`, [sale.customer_id])).rows[0];
        if (c && !/^9{10,13}$/.test(String(c.identification_number ?? ''))) customerId = sale.customer_id;
      }
    }
    const name = String(body?.customer_name ?? '').trim();
    if (!customerId && !name) throw new BadRequestException('Escriba el nombre y apellido del cliente.');
    const phone = String(body?.phone ?? '').trim() || undefined;
    const created = await this.repairs.create(
      actor,
      {
        brand: body?.brand,
        model: body?.model,
        device_type: body?.device_type ?? 'celular',
        reported_issue: job,
        intake_notes: body?.notes,
        estimated_price: price,
        advance: 0,
        customer_id: customerId,
        new_customer: customerId ? undefined : { name, phone },
        contact_phone: phone,
        // El aviso de privacidad va impreso en el comprobante que se entrega al cliente.
        privacy_informed: true,
      },
      {
        source: 'pos',
        after: async (client, order) => {
          if (!saleId) return;
          await client.query(
            `INSERT INTO repair_sales (company_id, order_id, sale_id, kind, product_ids, amount, created_by) VALUES ($1, $2, $3, 'intake', $4, $5, $6)`,
            [actor.companyId, order.id, saleId, productIds, share, actor.userId],
          );
          await client.query(`INSERT INTO repair_events (company_id, order_id, event, detail, created_by) VALUES ($1, $2, 'sale', $3, $4)`, [
            actor.companyId,
            order.id,
            JSON.stringify({ sale_id: saleId, amount: share }),
            actor.userId,
          ]);
        },
      },
    );
    return this.detail(actor, created.id);
  }

  /**
   * Entrega en la Caja. El saldo se cobra antes con la venta («Cobrar saldo»): reparado solo sin saldo.
   * Devuelto sin reparar: el precio final es lo ya facturado (por ejemplo la revisión).
   */
  async deliver(actor: Actor, id: string, body: any) {
    if (!UUID.test(id)) throw new NotFoundException('La orden no existe.');
    const returned = body?.outcome === 'returned';
    const pre = await this.db.query(`SELECT number FROM repair_orders WHERE id = $1 AND company_id = $2`, [id, actor.companyId]);
    if (!pre.rowCount) throw new NotFoundException('La orden no existe.');
    const { paid, price, balance } = await orderBalance(this.db, id);
    if (!returned) {
      if (price === null) throw new ConflictException('La orden no tiene precio: el técnico lo pone en el ERP.');
      if (balance) throw new ConflictException(`Falta cobrar $${balance.toFixed(2)}: use «Cobrar saldo» y facture antes de entregar.`);
    }
    await this.repairs.deliver(actor, id, { ...body, final_price: returned ? paid : price });
    return this.detail(actor, id);
  }
}
