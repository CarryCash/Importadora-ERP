import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { PosActor } from './pos.repository';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CARD_BRANDS = ['visa', 'mastercard', 'diners', 'discover', 'amex', 'other'] as const;
export type CardBrand = (typeof CARD_BRANDS)[number];
const PROVIDERS = ['simulator', 'datafast', 'medianet'];

export interface CardRoute {
  id: string;
  priority: number;
  card_brand: CardBrand | null;
  card_type: 'credit' | 'debit' | null;
  credit_mode: 'current' | 'deferred' | null;
  provider: string;
  payment_method_id: string | null;
  deferred_months: number[];
  is_active: boolean;
}

/** La primera regla activa (por prioridad) cuya marca, tipo y plazo coinciden; null = cualquiera. */
export function matchRoute(routes: CardRoute[], brand: string | null, cardType: string | null, creditMode: 'current' | 'deferred'): CardRoute | null {
  return (
    [...routes]
      .filter((r) => r.is_active)
      .sort((a, b) => a.priority - b.priority)
      .find((r) => (!r.card_brand || r.card_brand === brand) && (!r.card_type || r.card_type === cardType) && (!r.credit_mode || r.credit_mode === creditMode)) ?? null
  );
}

/**
 * Configuración del POS administrada en Cajas (D79): margen mínimo por categoría o marca y enrutamiento
 * de tarjetas por adquirente. Cada cambio queda en el historial con el antes y el después.
 */
@Injectable()
export class PosConfigService {
  constructor(private readonly db: DatabaseService) {}

  private async audit(actor: PosActor, action: string, resource: string, id: string | null, before: unknown, after: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, $4, $5, 200, $6::jsonb)`,
      [actor.companyId, actor.userId, action, resource, id, JSON.stringify({ before, after })],
    );
  }

  // ─── Direcciones del cliente (caja) ──────────────────────────────────────
  static readonly ADDRESS_COLUMNS = `a.id, a.address_type, a.label, a.street, a.street_number, a.intersection, a.city, a.province, a.reference,
    a.is_billing_default, a.is_delivery_default, customer_address_text(a) text`;

  async addresses(actor: PosActor, customerId: string) {
    const customer = (await this.db.query('SELECT id, address, city FROM customers WHERE id = $1 AND company_id = $2', [customerId, actor.companyId])).rows[0];
    if (!customer) throw new NotFoundException('Cliente no encontrado.');
    const rows = (await this.db.query(
      `SELECT ${PosConfigService.ADDRESS_COLUMNS} FROM customer_addresses a
       WHERE a.company_id = $1 AND a.customer_id = $2 AND a.is_active
       ORDER BY a.is_billing_default DESC, a.is_delivery_default DESC, a.created_at`,
      [actor.companyId, customerId],
    )).rows;
    return { addresses: rows, main_address: customer.address ?? null };
  }

  /** Dirección nueva desde la caja (calle, número, intersección, ciudad, referencia). */
  async addAddress(actor: PosActor, customerId: string, body: any) {
    const customer = (await this.db.query('SELECT id FROM customers WHERE id = $1 AND company_id = $2', [customerId, actor.companyId])).rows[0];
    if (!customer) throw new NotFoundException('Cliente no encontrado.');
    const text = (key: string, max: number) => (typeof body?.[key] === 'string' ? body[key].trim().slice(0, max) || null : null);
    const street = text('street', 180);
    const city = text('city', 100);
    if (!street || street.length < 3) throw new BadRequestException('Escribe la calle de la dirección.');
    if (!city) throw new BadRequestException('Escribe la ciudad.');
    const type = ['billing', 'delivery', 'other'].includes(body?.address_type) ? body.address_type : 'delivery';
    const row = (await this.db.query(
      `INSERT INTO customer_addresses (company_id, customer_id, address_type, label, street, street_number, intersection, city, province, reference)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [actor.companyId, customerId, type, text('label', 120), street, text('street_number', 40), text('intersection', 180), city, text('province', 100), text('reference', 500)],
    )).rows[0];
    await this.audit(actor, 'pos.address_add', 'customer_addresses', row.id, null, { customer_id: customerId, street, city });
    return (await this.db.query(`SELECT ${PosConfigService.ADDRESS_COLUMNS} FROM customer_addresses a WHERE a.id = $1`, [row.id])).rows[0];
  }

  /** Valida la dirección elegida en la caja: debe ser del cliente de la venta. */
  static async checkAddress(client: { query: (t: string, p?: any[]) => Promise<any> }, companyId: string, customerId: string | null, addressId: unknown): Promise<string | null> {
    if (addressId === undefined || addressId === null || addressId === '') return null;
    if (typeof addressId !== 'string' || !UUID.test(addressId)) throw new BadRequestException('La dirección no es válida.');
    if (!customerId) throw new BadRequestException('Para elegir una dirección, identifica al cliente.');
    const ok = await client.query('SELECT 1 FROM customer_addresses WHERE id = $1 AND company_id = $2 AND customer_id = $3 AND is_active', [addressId, companyId, customerId]);
    if (!ok.rowCount) throw new BadRequestException('Esa dirección no es del cliente de la venta.');
    return addressId;
  }

  // ─── Margen mínimo ───────────────────────────────────────────────────────
  async marginRules(actor: PosActor) {
    const [rules, brands, categories] = await Promise.all([
      this.db.query(
        `SELECT r.id, r.category_id, r.brand_id, r.min_percent::float min_percent, c.name category_name, b.name brand_name
         FROM pos_min_margin_rules r LEFT JOIN product_categories c ON c.id = r.category_id LEFT JOIN product_brands b ON b.id = r.brand_id
         WHERE r.company_id = $1 ORDER BY COALESCE(c.name, b.name)`,
        [actor.companyId],
      ),
      this.db.query('SELECT id, name FROM product_brands WHERE company_id = $1 ORDER BY name', [actor.companyId]),
      this.db.query('SELECT id, name FROM product_categories WHERE company_id = $1 ORDER BY name', [actor.companyId]),
    ]);
    return { rules: rules.rows, brands: brands.rows, categories: categories.rows };
  }

  async saveMarginRule(actor: PosActor, body: any) {
    const categoryId = typeof body?.category_id === 'string' && UUID.test(body.category_id) ? body.category_id : null;
    const brandId = typeof body?.brand_id === 'string' && UUID.test(body.brand_id) ? body.brand_id : null;
    if ((categoryId === null) === (brandId === null)) throw new BadRequestException('Elige una categoría o una marca.');
    const pct = Number(body?.min_percent);
    if (!Number.isFinite(pct) || pct < 0 || pct > 1000) throw new BadRequestException('El margen mínimo va de 0 a 1000 % sobre el costo.');
    const table = categoryId ? 'product_categories' : 'product_brands';
    const owner = await this.db.query(`SELECT name FROM ${table} WHERE id = $1 AND company_id = $2`, [categoryId ?? brandId, actor.companyId]);
    if (!owner.rowCount) throw new BadRequestException(categoryId ? 'La categoría no es de esta empresa.' : 'La marca no es de esta empresa.');
    const column = categoryId ? 'category_id' : 'brand_id';
    const before = (await this.db.query(`SELECT min_percent::float min_percent FROM pos_min_margin_rules WHERE company_id = $1 AND ${column} = $2`, [actor.companyId, categoryId ?? brandId])).rows[0] ?? null;
    const row = before
      ? (await this.db.query(`UPDATE pos_min_margin_rules SET min_percent = $3, updated_at = now() WHERE company_id = $1 AND ${column} = $2 RETURNING id`, [actor.companyId, categoryId ?? brandId, pct])).rows[0]
      : (await this.db.query(`INSERT INTO pos_min_margin_rules (company_id, ${column}, min_percent) VALUES ($1, $2, $3) RETURNING id`, [actor.companyId, categoryId ?? brandId, pct])).rows[0];
    await this.audit(actor, 'pos.margin_rule', 'pos_min_margin_rules', row.id, before, { [categoryId ? 'categoría' : 'marca']: owner.rows[0].name, min_percent: pct });
    return this.marginRules(actor);
  }

  async deleteMarginRule(actor: PosActor, id: string) {
    const row = (await this.db.query('DELETE FROM pos_min_margin_rules WHERE id = $1 AND company_id = $2 RETURNING *', [id, actor.companyId])).rows[0];
    if (!row) throw new NotFoundException('Regla no encontrada.');
    await this.audit(actor, 'pos.margin_rule', 'pos_min_margin_rules', id, { min_percent: Number(row.min_percent), category_id: row.category_id, brand_id: row.brand_id }, null);
    return this.marginRules(actor);
  }

  // ─── Tarjetas por adquirente ─────────────────────────────────────────────
  static async routes(client: { query: (t: string, p?: any[]) => Promise<any> }, companyId: string): Promise<CardRoute[]> {
    return (await client.query(
      `SELECT id, priority, card_brand, card_type, credit_mode, provider, payment_method_id, deferred_months, is_active
       FROM pos_card_routes WHERE company_id = $1 ORDER BY priority, created_at`,
      [companyId],
    )).rows.map((r: any) => ({ ...r, deferred_months: (r.deferred_months ?? []).map(Number) }));
  }

  async cardRoutes(actor: PosActor) {
    const routes = (await this.db.query(
      `SELECT r.id, r.priority, r.card_brand, r.card_type, r.credit_mode, r.provider, r.payment_method_id, r.deferred_months, r.is_active, r.notes,
              pm.name payment_method_name, pm.commission_percent::float commission_percent, ma.name money_account_name
       FROM pos_card_routes r LEFT JOIN payment_methods pm ON pm.id = r.payment_method_id LEFT JOIN money_accounts ma ON ma.id = pm.account_id
       WHERE r.company_id = $1 ORDER BY r.priority, r.created_at`,
      [actor.companyId],
    )).rows;
    const methods = (await this.db.query(
      `SELECT pm.id, pm.name, pm.commission_percent::float commission_percent, ma.name money_account_name
       FROM payment_methods pm LEFT JOIN money_accounts ma ON ma.id = pm.account_id
       WHERE pm.company_id = $1 AND pm.kind = 'card' AND pm.is_active ORDER BY pm.sort_order, pm.name`,
      [actor.companyId],
    )).rows;
    return { routes, methods };
  }

  private async readRoute(actor: PosActor, body: any) {
    const brand = body?.card_brand ? String(body.card_brand) : null;
    if (brand && !CARD_BRANDS.includes(brand as CardBrand)) throw new BadRequestException('Marca de tarjeta no válida.');
    const cardType = body?.card_type ? String(body.card_type) : null;
    if (cardType && !['credit', 'debit'].includes(cardType)) throw new BadRequestException('Tipo de tarjeta no válido.');
    const creditMode = body?.credit_mode ? String(body.credit_mode) : null;
    if (creditMode && !['current', 'deferred'].includes(creditMode)) throw new BadRequestException('Plazo no válido.');
    if (cardType === 'debit' && creditMode === 'deferred') throw new BadRequestException('La tarjeta de débito no se difiere.');
    const provider = String(body?.provider ?? '');
    if (!PROVIDERS.includes(provider)) throw new BadRequestException('Elige el adquirente (Datafast o Medianet).');
    const priority = Number(body?.priority ?? 100);
    if (!Number.isInteger(priority) || priority < 1 || priority > 999) throw new BadRequestException('La prioridad va de 1 a 999.');
    const months: number[] = Array.isArray(body?.deferred_months) ? [...new Set<number>(body.deferred_months.map(Number))].sort((a, b) => a - b) : [];
    if (months.some((m) => !Number.isInteger(m) || m < 2 || m > 48)) throw new BadRequestException('Los plazos diferidos van de 2 a 48 meses.');
    let methodId: string | null = null;
    if (body?.payment_method_id) {
      const m = await this.db.query(`SELECT id FROM payment_methods WHERE id = $1 AND company_id = $2 AND kind = 'card'`, [body.payment_method_id, actor.companyId]);
      if (!m.rowCount) throw new BadRequestException('La forma de pago debe ser una tarjeta de esta empresa.');
      methodId = body.payment_method_id;
    }
    const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 200) || null : null;
    return { brand, cardType, creditMode, provider, priority, months, methodId, notes, active: body?.is_active !== false };
  }

  async saveCardRoute(actor: PosActor, id: string | null, body: any) {
    const v = await this.readRoute(actor, body);
    let before: any = null;
    let routeId = id;
    if (id) {
      before = (await this.db.query('SELECT * FROM pos_card_routes WHERE id = $1 AND company_id = $2', [id, actor.companyId])).rows[0];
      if (!before) throw new NotFoundException('Regla no encontrada.');
      await this.db.query(
        `UPDATE pos_card_routes SET priority = $3, card_brand = $4, card_type = $5, credit_mode = $6, provider = $7, payment_method_id = $8,
                deferred_months = $9, is_active = $10, notes = $11, updated_at = now() WHERE id = $1 AND company_id = $2`,
        [id, actor.companyId, v.priority, v.brand, v.cardType, v.creditMode, v.provider, v.methodId, v.months, v.active, v.notes],
      );
    } else {
      routeId = (await this.db.query(
        `INSERT INTO pos_card_routes (company_id, priority, card_brand, card_type, credit_mode, provider, payment_method_id, deferred_months, is_active, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [actor.companyId, v.priority, v.brand, v.cardType, v.creditMode, v.provider, v.methodId, v.months, v.active, v.notes],
      )).rows[0].id;
    }
    await this.audit(actor, 'pos.card_route', 'pos_card_routes', routeId, before, {
      priority: v.priority, card_brand: v.brand, card_type: v.cardType, credit_mode: v.creditMode, provider: v.provider,
      payment_method_id: v.methodId, deferred_months: v.months, is_active: v.active,
    });
    return this.cardRoutes(actor);
  }

  async deleteCardRoute(actor: PosActor, id: string) {
    const row = (await this.db.query('DELETE FROM pos_card_routes WHERE id = $1 AND company_id = $2 RETURNING *', [id, actor.companyId])).rows[0];
    if (!row) throw new NotFoundException('Regla no encontrada.');
    await this.audit(actor, 'pos.card_route', 'pos_card_routes', id, row, null);
    return this.cardRoutes(actor);
  }
}
