import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { readFeatures } from '../company/business-features';
import { OPEN_STATUSES } from './repair-rules';

/**
 * D91: el servicio técnico se cobra con la venta (factura) de la Caja.
 * Una orden queda unida a las ventas que la pagan (repair_sales); lo pagado es la parte de esas ventas
 * que corresponde a la orden, sin contar las ventas anuladas. Cobros antiguos de D89 (repair_payments)
 * siguen sumando; una orden sin nada de eso usa el anticipo anotado en el ERP.
 */
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Db = { query: (text: string, params?: any[]) => Promise<any> };

/** Ventas que pagan la orden (las anuladas salen marcadas y no cuentan). */
export async function repairSales(db: Db, orderId: string) {
  const r = await db.query(
    `SELECT rs.id, rs.kind, rs.amount::float AS amount, rs.created_at, s.id AS sale_id, s.sale_number, s.voided_at,
            sd.document_number AS sri_document_number, u.full_name AS created_by_name
       FROM repair_sales rs JOIN sales s ON s.id = rs.sale_id
       LEFT JOIN LATERAL (SELECT d.document_number FROM sri_documents d
                           WHERE d.company_id = s.company_id AND d.source_type = 'sale' AND d.source_id = s.id AND d.status = 'authorized' LIMIT 1) sd ON true
       LEFT JOIN users u ON u.id = rs.created_by
      WHERE rs.order_id = $1 ORDER BY rs.created_at`,
    [orderId],
  ).catch(async (error: any) => {
    // Bases sin facturación electrónica todavía: sin número del SRI.
    if (error?.code !== '42P01') throw error;
    return db.query(
      `SELECT rs.id, rs.kind, rs.amount::float AS amount, rs.created_at, s.id AS sale_id, s.sale_number, s.voided_at,
              NULL AS sri_document_number, u.full_name AS created_by_name
         FROM repair_sales rs JOIN sales s ON s.id = rs.sale_id LEFT JOIN users u ON u.id = rs.created_by
        WHERE rs.order_id = $1 ORDER BY rs.created_at`,
      [orderId],
    );
  });
  return r.rows.map((x: any) => ({ ...x, voided: Boolean(x.voided_at) }));
}

/** Lo pagado de la orden: ventas no anuladas + cobros antiguos de la caja; si no hay ninguno, el anticipo del ERP. */
export function paidFrom(o: { advance: unknown }, payments: Array<{ amount: number }>, sales: Array<{ amount: number; voided: boolean }>) {
  const valid = sales.filter((s) => !s.voided);
  if (!payments.length && !valid.length) return Number(o.advance ?? 0);
  return r2([...payments, ...valid].reduce((t, p) => t + Number(p.amount), 0));
}

/** Parte de la venta que corresponde a esos productos (con su IVA y el descuento general prorrateado). */
export async function saleShare(db: Db, saleId: string, productIds: string[]) {
  const r = await db.query(
    `SELECT s.total_amount::float AS total,
            COALESCE(SUM(si.total_amount + si.tax_amount + COALESCE(si.ice_amount, 0)), 0)::float AS lines,
            COALESCE(SUM(si.total_amount + si.tax_amount + COALESCE(si.ice_amount, 0)) FILTER (WHERE pb.product_id = ANY($2::uuid[])), 0)::float AS selected
       FROM sales s JOIN sales_items si ON si.sale_id = s.id JOIN product_batches pb ON pb.id = si.batch_id
      WHERE s.id = $1 GROUP BY s.total_amount`,
    [saleId, productIds],
  );
  const row = r.rows[0];
  if (!row || row.lines <= 0 || row.selected <= 0) return 0;
  return r2((Number(row.total) * Number(row.selected)) / Number(row.lines));
}

async function assertRepairsOn(db: Db, companyId: string) {
  const r = await db.query(`SELECT settings FROM company_settings WHERE company_id = $1`, [companyId]);
  if (!readFeatures(r.rows[0]?.settings).repairs) throw new ForbiddenException('El servicio técnico no está activado en esta empresa.');
  return r.rows[0]?.settings?.repairs ?? {};
}

/** Pagado y saldo de una orden dentro de una transacción. */
export async function orderBalance(db: Db, orderId: string) {
  const o = (await db.query(`SELECT advance, estimated_price, final_price FROM repair_orders WHERE id = $1`, [orderId])).rows[0];
  const payments = (await db.query(`SELECT amount::float AS amount FROM repair_payments WHERE order_id = $1`, [orderId])).rows;
  const paid = paidFrom(o, payments, await repairSales(db, orderId));
  const price = o.final_price ?? o.estimated_price;
  return { paid, price: price === null ? null : Number(price), balance: price === null ? null : balanceOf(Number(price), paid) };
}

/** Saldo: un centavo de diferencia por el redondeo del IVA no queda como deuda. */
export function balanceOf(price: number, paid: number) {
  const b = r2(Math.max(price - paid, 0));
  return b <= 0.01 ? 0 : b;
}

/**
 * Antes de vender: valida las líneas que van a una orden y pone el precio de la línea «saldo»
 * (producto de servicio configurado, valor ≤ saldo). Se marcan como from_repair para no pedir clave de precio.
 */
export async function prepareRepairLines(client: Db, companyId: string, items: any[]) {
  const linked = items.filter((i) => i.repair_order_id);
  if (!linked.length) return;
  const settings = await assertRepairsOn(client, companyId);
  for (const item of linked) {
    const o = (await client.query(`SELECT id, number, status FROM repair_orders WHERE id = $1 AND company_id = $2 FOR UPDATE`, [item.repair_order_id, companyId])).rows[0];
    if (!o) throw new NotFoundException('La orden de servicio técnico no existe.');
    if (!OPEN_STATUSES.includes(o.status)) throw new ConflictException(`La orden ${o.number} ya está cerrada.`);
    if (!item.repair_amount) continue;
    if (item.product_id !== settings.balanceProductId) throw new BadRequestException('El saldo se cobra con el producto de servicio técnico configurado.');
    if (Number(item.quantity) !== 1 || Number(item.discount ?? 0) !== 0) throw new BadRequestException('La línea del saldo va con cantidad 1 y sin descuento.');
    const { balance } = await orderBalance(client, o.id);
    if (balance === null) throw new ConflictException(`La orden ${o.number} todavía no tiene precio: el técnico lo pone en el ERP.`);
    if (item.repair_amount > balance + 0.009) throw new BadRequestException(`El saldo de ${o.number} es $${balance.toFixed(2)}.`);
    const iva = Number((await client.query(`SELECT iva_rate FROM products WHERE id = $1 AND company_id = $2 AND product_type = 'service'`, [item.product_id, companyId])).rows[0]?.iva_rate ?? NaN);
    if (!Number.isFinite(iva)) throw new BadRequestException('El producto del saldo debe ser un servicio.');
    item.unit_price = netPrice(item.repair_amount, iva);
    item.from_repair = true;
  }
}

/** Precio sin IVA (a centavos, como lo guarda la venta) cuyo total con IVA queda más cerca del valor cobrado. */
export function netPrice(amount: number, iva: number) {
  const base = Math.floor((amount / (1 + iva / 100)) * 100) / 100;
  let best = base;
  let diff = Infinity;
  for (const p of [base - 0.01, base, base + 0.01, base + 0.02].map(r2)) {
    const d = Math.abs(r2(p + r2((p * iva) / 100)) - amount);
    if (d < diff - 1e-9) [best, diff] = [p, d];
  }
  return best;
}

/** Después de vender: une la venta a cada orden con la parte que le toca. */
export async function linkRepairLines(client: Db, companyId: string, userId: string, saleId: string, items: any[]) {
  const byOrder = new Map<string, string[]>();
  for (const item of items) if (item.repair_order_id) byOrder.set(item.repair_order_id, [...(byOrder.get(item.repair_order_id) ?? []), item.product_id]);
  for (const [orderId, productIds] of byOrder) {
    const amount = await saleShare(client, saleId, productIds);
    if (amount <= 0) continue;
    await client.query(
      `INSERT INTO repair_sales (company_id, order_id, sale_id, kind, product_ids, amount, created_by) VALUES ($1, $2, $3, 'payment', $4, $5, $6)`,
      [companyId, orderId, saleId, productIds, amount, userId],
    );
    await client.query(`INSERT INTO repair_events (company_id, order_id, event, detail, created_by) VALUES ($1, $2, 'sale', $3, $4)`, [
      companyId, orderId, JSON.stringify({ sale_id: saleId, amount }), userId,
    ]);
  }
}

export function readRepairItem(item: any) {
  const orderId = typeof item?.repair_order_id === 'string' && UUID.test(item.repair_order_id) ? item.repair_order_id : undefined;
  if (item?.repair_order_id && !orderId) throw new BadRequestException('La orden de servicio técnico no es válida.');
  let amount: number | undefined;
  if (item?.repair_amount !== undefined && item?.repair_amount !== null && item?.repair_amount !== '') {
    amount = r2(Number(item.repair_amount));
    if (!orderId || !Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new BadRequestException('El valor a cobrar de la orden no es válido.');
  }
  return { repair_order_id: orderId, repair_amount: amount };
}
