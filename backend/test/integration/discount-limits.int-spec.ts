import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * POS etapa 5 (D51): límite de descuento por puesto, techo del supervisor y venta bajo costo.
 * Producto: $10 + IVA 15 %, costo $4.
 */
describe('POS: límites de descuento por puesto (la caja ya no descuenta a mano, D64)', () => {
  const MARK = `ZZD${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let boss: { userId: string; username: string; password: string; token: string };
  let product: string;
  let brand: string;

  const asCashier = () => api(app, cashier.token);
  const limits = (role_limits: object[]) => api(app, a.token).patch('/api/pos/settings', { role_limits });
  const authorize = (who: { username: string; password: string }, action: string, max_percent?: number) =>
    asCashier().post('/api/pos/authorizations', { username: who.username, password: who.password, action, max_percent });

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');
    boss = await createUserWithRole(app, pool, a, 'jefe_ventas');

    const used = new Set((await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point));
    const point = Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).find((p) => !used.has(p));
    const terminal = (await api(app, a.token).post('/api/pos/terminals', { branch_id: a.branchId, code: MARK, name: 'Caja descuentos', emission_point: point })).body.id;

    const code = `D${randomUUID().slice(0, 6)}`;
    const warehouse = (await pool.query(`INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`, [a.companyId, a.branchId, `${MARK} Bodega`, code])).rows[0].id;
    const location = (await pool.query(`INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Percha 1', true) RETURNING id`, [a.companyId, warehouse, `${code}-A1`])).rows[0].id;
    brand = (await pool.query(`INSERT INTO product_brands (company_id, name) VALUES ($1, $2) RETURNING id`, [a.companyId, `${MARK} Marca`])).rows[0].id;
    product = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate, brand_id) VALUES ($1, $2, $3, 10, 15, $4) RETURNING id`, [a.companyId, `${MARK} Producto`, `${MARK}-SKU`, brand])).rows[0].id;
    const batch = (await pool.query(`INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 4) RETURNING id`, [product, `L-${MARK}`])).rows[0].id;
    await pool.query(`INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 100, 'available')`, [batch, warehouse, location]);

    expect((await api(app, a.token).put(`/api/pos/cashiers/${cashier.userId}/assignment`, { terminal_id: terminal })).status).toBe(200);
    expect((await asCashier().post('/api/pos/sessions', { terminal_id: terminal, opening_float: 20 })).status).toBe(201);
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('cada puesto tiene su límite; el cajero ve el suyo y la vista previa lo usa', async () => {
    expect((await limits([{ role_key: 'cajero', max_percent: 10 }, { role_key: 'jefe_ventas', max_percent: 15 }])).status).toBe(200);
    expect((await limits([{ role_key: 'no_existe', max_percent: 10 }])).status).toBe(400);
    expect((await limits([{ role_key: 'cajero', max_percent: 120 }])).status).toBe(400);

    const settings = (await asCashier().get('/api/pos/settings')).body;
    expect(settings.my_discount_limit).toBe(10);
    expect(settings.role_limits).toEqual(expect.arrayContaining([expect.objectContaining({ role_key: 'cajero', max_percent: 10 })]));

    // D71: la caja vuelve a dar descuentos; dentro del límite del puesto no pide supervisor, por encima sí.
    const within = await asCashier().post('/api/pos/sales/preview', { items: [{ product_id: product, quantity: 1, discount: 8 }] });
    expect(within.status).toBe(201);
    expect(within.body.requires_authorization).toBe(false);
    const above = await asCashier().post('/api/pos/sales/preview', { items: [{ product_id: product, quantity: 1, discount: 12 }] });
    expect(above.body.requires_authorization).toBe(true);
  });

  it('el supervisor solo autoriza hasta su propio límite', async () => {
    const tooMuch = await authorize(boss, 'discount', 20);
    expect(tooMuch.status).toBe(403);
    expect(tooMuch.body.message).toMatch(/hasta 15 %/);
    expect((await authorize(boss, 'discount', 14)).status).toBe(201);
  });

  it('una promoción aprobada bajo costo no pide clave (ya la autorizó el admin) y Precios la avisa', async () => {
    const promo = (await pool.query(
      `INSERT INTO product_price_lists (company_id, name, list_type, currency, rounding_rule, approval_status, is_active) VALUES ($1, $2, 'promotion', 'USD', 'cent', 'approved', true) RETURNING id`,
      [a.companyId, `${MARK} Liquidación`],
    )).rows[0].id;
    await pool.query(`INSERT INTO product_price_group_rules (company_id, price_list_id, brand_id, min_quantity, discount_percent) VALUES ($1, $2, $3, 1, 70)`, [a.companyId, promo, brand]);
    const preview = (await asCashier().post('/api/pos/sales/preview', { items: [{ product_id: product, quantity: 1 }] })).body;
    expect(preview).toMatchObject({ total_amount: 3.45, below_cost: [], requires_below_cost_authorization: false });

    const rules = (await api(app, a.token).get(`/api/product-pricing/lists/${promo}/group-rules`)).body;
    expect(rules[0].below_cost_count).toBe(1);
    await pool.query('UPDATE product_price_lists SET is_active = false WHERE id = $1', [promo]);
  });
});
