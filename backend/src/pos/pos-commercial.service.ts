import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import type { PosActor } from './pos.repository';

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const text = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const isDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const day = (value: unknown, field: string) => {
  if (value === undefined || value === null || value === '') return null;
  if (!isDate(value)) throw new BadRequestException(`${field} no es una fecha válida.`);
  return value as string;
};
/** Fecha de negocio en Ecuador. */
const TODAY = `(now() AT TIME ZONE 'America/Guayaquil')::date`;

/** Línea de la venta ya cotizada (sin IVA), agrupada por producto: lo que usan combos y cupones. */
export interface PricedProduct {
  product_id: string;
  quantity: number;
  net: number;
  tax_rate: number;
}

export interface PromotionPlan {
  /** Descuento general final (manual + cupón), en %. */
  discount: number;
  /** % extra por producto que dan los combos (se combina con el descuento de la línea). */
  comboShare: Map<string, number>;
  promotions: Array<{ kind: 'coupon' | 'combo'; coupon_id?: string; combo_id?: string; name: string; times: number; amount: number }>;
}

/**
 * Posventa y comercial (D60): cupones y combos que la caja aplica sola, e historial del cliente.
 *
 * Combos: si el carrito tiene el juego completo (p. ej. 1 café + 1 sánduche), cada juego se cobra al precio
 * del combo (sin IVA, como los precios de los productos). El ahorro se reparte entre los productos del juego.
 * Cupones: % o $ menos del total a pagar, con compra mínima, vigencia, usos máximos y usos por cliente.
 * Ninguno pide clave de supervisor: los aprobó el administrador al crearlos.
 */
@Injectable()
export class PosCommercialService {
  constructor(private readonly db: DatabaseService) {}

  // ─── Administración de cupones ───────────────────────────────────────────
  async coupons(companyId: string) {
    return (await this.db.query(
      `SELECT c.id, c.code, c.name, c.discount_type, c.value::float value, c.min_purchase::float min_purchase, c.starts_on::text starts_on, c.ends_on::text ends_on,
              c.max_uses, c.max_uses_per_customer, c.is_active,
              (SELECT COUNT(*)::int FROM pos_sale_promotions p WHERE p.coupon_id = c.id AND p.reverted_at IS NULL) uses,
              (SELECT COALESCE(SUM(p.amount), 0)::float FROM pos_sale_promotions p WHERE p.coupon_id = c.id AND p.reverted_at IS NULL) discounted
       FROM pos_coupons c WHERE c.company_id = $1 ORDER BY c.is_active DESC, c.created_at DESC`,
      [companyId],
    )).rows;
  }

  private couponData(body: any, current?: any) {
    const pick = (key: string) => (body?.[key] === undefined ? current?.[key] : body[key]);
    const code = text(pick('code'), 30).toUpperCase();
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) throw new BadRequestException('El código va de 3 a 30 letras, números o guiones, sin espacios.');
    const name = text(pick('name'), 120);
    if (name.length < 3) throw new BadRequestException('Escribe para qué es el cupón (nombre).');
    const type = pick('discount_type');
    if (type !== 'percent' && type !== 'amount') throw new BadRequestException('Elige si el cupón descuenta un % o un monto.');
    const value = Number(pick('value'));
    if (!Number.isFinite(value) || value <= 0 || (type === 'percent' && value > 100) || value > 100000) throw new BadRequestException('El valor del cupón no es válido.');
    const minPurchase = Number(pick('min_purchase') ?? 0);
    if (!Number.isFinite(minPurchase) || minPurchase < 0) throw new BadRequestException('La compra mínima no es válida.');
    const startsOn = day(pick('starts_on'), 'La fecha de inicio');
    const endsOn = day(pick('ends_on'), 'La fecha de fin');
    if (startsOn && endsOn && endsOn < startsOn) throw new BadRequestException('La fecha de fin es anterior a la de inicio.');
    const count = (key: string, label: string) => {
      const v = pick(key);
      if (v === undefined || v === null || v === '') return null;
      const n = Number(v);
      if (!Number.isInteger(n) || n <= 0) throw new BadRequestException(`${label} debe ser un número entero mayor a cero.`);
      return n;
    };
    const active = pick('is_active');
    return {
      code, name, discount_type: type, value: r2(value), min_purchase: r2(minPurchase), starts_on: startsOn, ends_on: endsOn,
      max_uses: count('max_uses', 'Los usos máximos'), max_uses_per_customer: count('max_uses_per_customer', 'Los usos por cliente'),
      is_active: active === undefined ? true : active === true,
    };
  }

  async saveCoupon(actor: PosActor, id: string | null, body: any) {
    const current = id
      ? (await this.db.query('SELECT *, starts_on::text starts_on, ends_on::text ends_on FROM pos_coupons WHERE id = $1 AND company_id = $2', [id, actor.companyId])).rows[0]
      : undefined;
    if (id && !current) throw new NotFoundException('Cupón no encontrado.');
    const d = this.couponData(body, current);
    try {
      const row = id
        ? (await this.db.query(
          `UPDATE pos_coupons SET code = $3, name = $4, discount_type = $5, value = $6, min_purchase = $7, starts_on = $8, ends_on = $9,
                  max_uses = $10, max_uses_per_customer = $11, is_active = $12, updated_at = now() WHERE id = $1 AND company_id = $2 RETURNING id`,
          [id, actor.companyId, d.code, d.name, d.discount_type, d.value, d.min_purchase, d.starts_on, d.ends_on, d.max_uses, d.max_uses_per_customer, d.is_active],
        )).rows[0]
        : (await this.db.query(
          `INSERT INTO pos_coupons(company_id, code, name, discount_type, value, min_purchase, starts_on, ends_on, max_uses, max_uses_per_customer, is_active, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
          [actor.companyId, d.code, d.name, d.discount_type, d.value, d.min_purchase, d.starts_on, d.ends_on, d.max_uses, d.max_uses_per_customer, d.is_active, actor.userId],
        )).rows[0];
      await this.audit(actor, id ? 'pos.coupon.edit' : 'pos.coupon.new', 'pos_coupons', row.id, d);
      return row;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Ya existe un cupón con ese código.');
      throw error;
    }
  }

  // ─── Administración de combos ────────────────────────────────────────────
  async combos(companyId: string, onlyCurrent = false) {
    return (await this.db.query(
      `SELECT c.id, c.name, c.price::float price, c.starts_on::text starts_on, c.ends_on::text ends_on, c.is_active,
              COALESCE(json_agg(json_build_object('product_id', i.product_id, 'name', p.name, 'sku', p.sku, 'quantity', i.quantity::float,
                'sale_price', p.sale_price::float) ORDER BY p.name) FILTER (WHERE i.product_id IS NOT NULL), '[]') items,
              (SELECT COUNT(*)::int FROM pos_sale_promotions s WHERE s.combo_id = c.id AND s.reverted_at IS NULL) sales
       FROM pos_combos c LEFT JOIN pos_combo_items i ON i.combo_id = c.id LEFT JOIN products p ON p.id = i.product_id
       WHERE c.company_id = $1 AND (NOT $2 OR (c.is_active AND (c.starts_on IS NULL OR c.starts_on <= ${TODAY}) AND (c.ends_on IS NULL OR c.ends_on >= ${TODAY})))
       GROUP BY c.id ORDER BY c.is_active DESC, c.name`,
      [companyId, onlyCurrent],
    )).rows;
  }

  async saveCombo(actor: PosActor, id: string | null, body: any) {
    const name = text(body?.name, 120);
    if (name.length < 3) throw new BadRequestException('Escribe el nombre del combo.');
    const price = Number(body?.price);
    if (!Number.isFinite(price) || price <= 0 || price > 1_000_000) throw new BadRequestException('El precio del combo debe ser mayor a cero.');
    const startsOn = day(body?.starts_on, 'La fecha de inicio');
    const endsOn = day(body?.ends_on, 'La fecha de fin');
    if (startsOn && endsOn && endsOn < startsOn) throw new BadRequestException('La fecha de fin es anterior a la de inicio.');
    const items: Array<{ product_id: string; quantity: number }> = Array.isArray(body?.items) ? body.items : [];
    const ids = new Set<string>();
    for (const item of items) {
      if (!UUID.test(String(item?.product_id ?? ''))) throw new BadRequestException('Un producto del combo no es válido.');
      if (ids.has(item.product_id)) throw new BadRequestException('Un producto aparece dos veces en el combo: sube su cantidad.');
      ids.add(item.product_id);
      const qty = Number(item.quantity);
      if (!Number.isFinite(qty) || qty <= 0 || qty > 10000) throw new BadRequestException('Las cantidades del combo deben ser mayores a cero.');
      item.quantity = Math.round(qty * 1000) / 1000;
    }
    if (items.length < 2 && !(items.length === 1 && items[0].quantity > 1)) {
      throw new BadRequestException('Un combo lleva al menos dos productos (o varias unidades de uno: «3 × $5»).');
    }
    const found = (await this.db.query('SELECT id, sale_price::float sale_price FROM products WHERE company_id = $1 AND id = ANY($2::uuid[])', [actor.companyId, [...ids]])).rows;
    if (found.length !== ids.size) throw new BadRequestException('Un producto del combo no pertenece a la empresa.');
    const regular = items.reduce((sum, i) => sum + (found.find((p) => p.id === i.product_id)?.sale_price ?? 0) * i.quantity, 0);
    if (price >= regular - 0.004) throw new BadRequestException(`El combo debe costar menos que los productos sueltos ($${regular.toFixed(2)} sin IVA).`);
    const active = body?.is_active === undefined ? true : body.is_active === true;

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      let comboId = id;
      if (id) {
        const updated = await client.query(
          `UPDATE pos_combos SET name = $3, price = $4, starts_on = $5, ends_on = $6, is_active = $7, updated_at = now() WHERE id = $1 AND company_id = $2`,
          [id, actor.companyId, name, r2(price), startsOn, endsOn, active],
        );
        if (!updated.rowCount) throw new NotFoundException('Combo no encontrado.');
        await client.query('DELETE FROM pos_combo_items WHERE combo_id = $1', [id]);
      } else {
        comboId = (await client.query(
          `INSERT INTO pos_combos(company_id, name, price, starts_on, ends_on, is_active, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [actor.companyId, name, r2(price), startsOn, endsOn, active, actor.userId],
        )).rows[0].id;
      }
      for (const item of items) {
        await client.query('INSERT INTO pos_combo_items(combo_id, product_id, quantity) VALUES ($1, $2, $3)', [comboId, item.product_id, item.quantity]);
      }
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'pos_combos', $4, 200, $5::jsonb)`,
        [actor.companyId, actor.userId, id ? 'pos.combo.edit' : 'pos.combo.new', comboId, JSON.stringify({ name, price, items, starts_on: startsOn, ends_on: endsOn, is_active: active })],
      );
      await client.query('COMMIT');
      return { id: comboId };
    } catch (error) {
      await client.query('ROLLBACK');
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Ya existe un combo con ese nombre.');
      throw error;
    } finally {
      client.release();
    }
  }

  // ─── Historial del cliente en la caja ────────────────────────────────────
  async history(actor: PosActor, customerId: string) {
    const customer = (await this.db.query(
      'SELECT id, name, identification_number, phone, email, address, city FROM customers WHERE id = $1 AND company_id = $2',
      [customerId, actor.companyId],
    )).rows[0];
    if (!customer) throw new NotFoundException('Cliente no encontrado.');
    const [summary, sales, products, credit] = await Promise.all([
      this.db.query(
        `SELECT COUNT(*)::int sales, COALESCE(SUM(total_amount), 0)::float total, COALESCE(AVG(total_amount), 0)::float average,
                MAX(created_at) last_purchase, MIN(created_at) first_purchase
         FROM sales WHERE company_id = $1 AND customer_id = $2 AND status <> 'cancelled'`,
        [actor.companyId, customerId],
      ),
      this.db.query(
        `SELECT s.id, s.sale_number, s.created_at, s.total_amount::float total, s.status, b.name branch_name,
                (SELECT COUNT(*)::int FROM sales_items si WHERE si.sale_id = s.id) lines,
                EXISTS (SELECT 1 FROM returns r WHERE r.sale_id = s.id AND r.direction = 'customer') has_returns
         FROM sales s LEFT JOIN branches b ON b.id = s.branch_id
         WHERE s.company_id = $1 AND s.customer_id = $2 ORDER BY s.created_at DESC LIMIT 15`,
        [actor.companyId, customerId],
      ),
      this.db.query(
        `SELECT p.id, p.name, SUM(si.quantity)::float quantity, COUNT(DISTINCT s.id)::int times, MAX(s.created_at) last_bought
         FROM sales s JOIN sales_items si ON si.sale_id = s.id JOIN product_batches pb ON pb.id = si.batch_id JOIN products p ON p.id = pb.product_id
         WHERE s.company_id = $1 AND s.customer_id = $2 AND s.status <> 'cancelled'
         GROUP BY p.id ORDER BY times DESC, quantity DESC LIMIT 8`,
        [actor.companyId, customerId],
      ),
      this.db.query(
        `SELECT COALESCE(SUM(balance), 0)::float credit_balance FROM customer_credit_notes
         WHERE company_id = $1 AND customer_id = $2 AND status = 'open' AND (expires_at IS NULL OR expires_at > now())`,
        [actor.companyId, customerId],
      ),
    ]);
    return { customer, summary: { ...summary.rows[0], credit_balance: credit.rows[0].credit_balance }, sales: sales.rows, products: products.rows };
  }

  // ─── Lo que aplica la caja ──────────────────────────────────────────────
  /**
   * Calcula combos y cupón sobre lo ya cotizado (líneas sin IVA por producto).
   * discount = descuento general manual (%); customerId para los límites por cliente.
   */
  static async plan(client: Db, companyId: string, lines: PricedProduct[], discount: number, couponCode: string | null, customerId: string | null): Promise<PromotionPlan> {
    const plan: PromotionPlan = { discount, comboShare: new Map(), promotions: [] };
    const byProduct = new Map(lines.map((l) => [l.product_id, { ...l, left: l.quantity }]));
    const savingsByProduct = new Map<string, number>();

    // Combos vigentes que tocan algún producto del carrito; primero los que más ahorran por juego.
    const combos = (await client.query(
      `SELECT c.id, c.name, c.price::float price, json_agg(json_build_object('product_id', i.product_id, 'quantity', i.quantity::float)) items
       FROM pos_combos c JOIN pos_combo_items i ON i.combo_id = c.id
       WHERE c.company_id = $1 AND c.is_active AND (c.starts_on IS NULL OR c.starts_on <= ${TODAY}) AND (c.ends_on IS NULL OR c.ends_on >= ${TODAY})
         AND EXISTS (SELECT 1 FROM pos_combo_items x WHERE x.combo_id = c.id AND x.product_id = ANY($2::uuid[]))
       GROUP BY c.id`,
      [companyId, [...byProduct.keys()]],
    )).rows;
    const unit = (id: string) => {
      const l = byProduct.get(id)!;
      return l.quantity > 0 ? l.net / l.quantity : 0;
    };
    const setValue = (combo: any) => combo.items.reduce((sum: number, i: any) => sum + (byProduct.has(i.product_id) ? unit(i.product_id) * i.quantity : Infinity), 0);
    combos.sort((a, b) => (setValue(b) - b.price) - (setValue(a) - a.price));
    for (const combo of combos) {
      if (!combo.items.every((i: any) => byProduct.has(i.product_id))) continue;
      const value = setValue(combo);
      if (!(value > combo.price + 0.004)) continue;
      const times = Math.floor(Math.min(...combo.items.map((i: any) => byProduct.get(i.product_id)!.left / i.quantity)) + 1e-9);
      if (times < 1) continue;
      let gross = 0;
      for (const i of combo.items) {
        const l = byProduct.get(i.product_id)!;
        l.left -= times * i.quantity;
        const share = (times * i.quantity * unit(i.product_id) / value) * (value - combo.price);
        savingsByProduct.set(i.product_id, (savingsByProduct.get(i.product_id) ?? 0) + share);
        gross += share * (1 - discount / 100) * (1 + l.tax_rate / 100);
      }
      plan.promotions.push({ kind: 'combo', combo_id: combo.id, name: combo.name, times, amount: r2(gross) });
    }
    for (const [productId, saved] of savingsByProduct) {
      const l = byProduct.get(productId)!;
      if (l.net > 0) plan.comboShare.set(productId, Math.min(saved / l.net, 1));
    }

    if (couponCode) {
      const code = couponCode.trim().toUpperCase();
      const coupon = (await client.query(
        `SELECT c.*, c.value::float value, c.min_purchase::float min_purchase,
                (c.starts_on IS NULL OR c.starts_on <= ${TODAY}) started, (c.ends_on IS NULL OR c.ends_on >= ${TODAY}) not_ended,
                (SELECT COUNT(*)::int FROM pos_sale_promotions p WHERE p.coupon_id = c.id AND p.reverted_at IS NULL) uses,
                (SELECT COUNT(*)::int FROM pos_sale_promotions p WHERE p.coupon_id = c.id AND p.reverted_at IS NULL AND p.customer_id = $3) customer_uses
         FROM pos_coupons c WHERE c.company_id = $1 AND upper(c.code) = $2 FOR UPDATE`,
        [companyId, code, customerId],
      )).rows[0];
      if (!coupon || !coupon.is_active) throw new BadRequestException(`El cupón ${code} no existe o no está activo.`);
      if (!coupon.started) throw new BadRequestException(`El cupón ${code} todavía no está vigente.`);
      if (!coupon.not_ended) throw new BadRequestException(`El cupón ${code} ya venció.`);
      if (coupon.max_uses !== null && coupon.uses >= coupon.max_uses) throw new BadRequestException(`El cupón ${code} ya se usó las ${coupon.max_uses} veces permitidas.`);
      if (coupon.max_uses_per_customer !== null) {
        if (!customerId) throw new BadRequestException(`El cupón ${code} pide identificar al cliente.`);
        if (coupon.customer_uses >= coupon.max_uses_per_customer) throw new BadRequestException(`Este cliente ya usó el cupón ${code} las veces permitidas.`);
      }
      // Total a pagar con combos y descuento general, antes del cupón.
      const before = [...byProduct.values()].reduce((sum, l) => {
        const net = l.net - (savingsByProduct.get(l.product_id) ?? 0);
        return sum + net * (1 - discount / 100) * (1 + l.tax_rate / 100);
      }, 0);
      if (before + 0.004 < coupon.min_purchase) throw new BadRequestException(`El cupón ${code} pide una compra mínima de $${coupon.min_purchase.toFixed(2)}.`);
      const pct = coupon.discount_type === 'percent' ? coupon.value : before > 0 ? (Math.min(coupon.value, before) / before) * 100 : 0;
      plan.discount = 100 * (1 - (1 - discount / 100) * (1 - pct / 100));
      plan.promotions.push({ kind: 'coupon', coupon_id: coupon.id, name: `Cupón ${coupon.code} · ${coupon.name}`, times: 1, amount: r2((before * pct) / 100) });
    }
    return plan;
  }

  /** Líneas de una venta provisional (sin IVA), agrupadas por producto. */
  static async pricedLines(client: Db, saleId: string): Promise<PricedProduct[]> {
    return (await client.query(
      `SELECT pb.product_id, SUM(si.quantity)::float quantity, SUM(si.total_amount)::float net, MAX(si.tax_rate)::float tax_rate
       FROM sales_items si JOIN product_batches pb ON pb.id = si.batch_id WHERE si.sale_id = $1 GROUP BY pb.product_id`,
      [saleId],
    )).rows;
  }

  /** ¿Puede aplicar algún combo a estos productos? (evita el cálculo previo cuando no hay nada). */
  static async anyCombo(client: Db, companyId: string, productIds: string[]) {
    const r = await client.query(
      `SELECT 1 FROM pos_combos c JOIN pos_combo_items i ON i.combo_id = c.id
       WHERE c.company_id = $1 AND c.is_active AND i.product_id = ANY($2::uuid[])
         AND (c.starts_on IS NULL OR c.starts_on <= ${TODAY}) AND (c.ends_on IS NULL OR c.ends_on >= ${TODAY}) LIMIT 1`,
      [companyId, productIds],
    );
    return Boolean(r.rowCount);
  }

  static async record(client: Db, companyId: string, saleId: string, customerId: string | null, plan: PromotionPlan) {
    for (const p of plan.promotions) {
      await client.query(
        `INSERT INTO pos_sale_promotions(company_id, sale_id, kind, coupon_id, combo_id, customer_id, name, times, amount) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [companyId, saleId, p.kind, p.coupon_id ?? null, p.combo_id ?? null, customerId, p.name, p.times, p.amount],
      );
    }
  }

  private async audit(actor: PosActor, action: string, resource: string, id: string, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, $4, $5, 200, $6::jsonb)`,
      [actor.companyId, actor.userId, action, resource, id, JSON.stringify(changes)],
    );
  }
}
