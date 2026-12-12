import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * Motor de precios (D50). Producto: $10 + IVA 15 %, marca propia.
 *  - Lista «Mayorista» asignada al cliente: $9 desde 1 u., $8.50 desde 12 u.
 *  - Promoción por marca: −20 % (=$8) desde 1 u.; gana el menor.
 */
describe('POS: motor de precios', () => {
  const MARK = `ZZM${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let product: string;
  let brand: string;
  let customer: string;
  let wholesale: string;
  let promo: string;

  const asCashier = () => api(app, cashier.token);
  const prices = async (body: object) => {
    const r = await asCashier().post('/api/pos/prices', body);
    expect(r.status).toBe(201);
    return r.body;
  };
  const newList = async (name: string, type: string, extra: Record<string, unknown> = {}) =>
    (await pool.query(
      `INSERT INTO product_price_lists (company_id, name, list_type, currency, rounding_rule, approval_status, is_active, starts_at, ends_at, branch_id)
       VALUES ($1, $2, $3, 'USD', 'cent', $4, true, $5, $6, $7) RETURNING id`,
      [a.companyId, `${MARK} ${name}`, type, extra.status ?? 'approved', extra.starts_at ?? null, extra.ends_at ?? null, extra.branch_id ?? null],
    )).rows[0].id;

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');

    const used = new Set((await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point));
    const point = Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).find((p) => !used.has(p));
    const terminal = (await api(app, a.token).post('/api/pos/terminals', { branch_id: a.branchId, code: MARK, name: 'Caja precios', emission_point: point })).body.id;

    const code = `M${randomUUID().slice(0, 6)}`;
    const warehouse = (await pool.query(`INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`, [a.companyId, a.branchId, `${MARK} Bodega`, code])).rows[0].id;
    const location = (await pool.query(`INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Percha 1', true) RETURNING id`, [a.companyId, warehouse, `${code}-A1`])).rows[0].id;
    brand = (await pool.query(`INSERT INTO product_brands (company_id, name) VALUES ($1, $2) RETURNING id`, [a.companyId, `${MARK} Marca`])).rows[0].id;
    product = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate, brand_id) VALUES ($1, $2, $3, 10, 15, $4) RETURNING id`, [a.companyId, `${MARK} Producto`, `${MARK}-SKU`, brand])).rows[0].id;
    const batch = (await pool.query(`INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 4) RETURNING id`, [product, `L-${MARK}`])).rows[0].id;
    await pool.query(`INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 100, 'available')`, [batch, warehouse, location]);

    wholesale = await newList('Mayorista', 'wholesale');
    await pool.query(
      `INSERT INTO product_price_rules (company_id, price_list_id, product_id, min_quantity, unit_price, discount_percent) VALUES ($1, $2, $3, 1, 9, 0), ($1, $2, $3, 12, 8.5, 0)`,
      [a.companyId, wholesale, product],
    );
    customer = (await pool.query(
      `INSERT INTO customers (company_id, name, code, identification_type, identification_number, is_active, price_list_id) VALUES ($1, $2, $3, 'cedula', '1710034065', true, $4) RETURNING id`,
      [a.companyId, `${MARK} Cliente`, `C-${MARK}`, wholesale],
    )).rows[0].id;

    expect((await api(app, a.token).put(`/api/pos/cashiers/${cashier.userId}/assignment`, { terminal_id: terminal })).status).toBe(200);
    expect((await asCashier().post('/api/pos/sessions', { terminal_id: terminal, opening_float: 20 })).status).toBe(201);
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('sin cliente: precio público; con cliente: su lista sola, con el siguiente escalón', async () => {
    const [anon] = await prices({ items: [{ product_id: product, quantity: 2 }] });
    expect(anon).toMatchObject({ unit_price: 10, base_price: 10, source: 'Precio público', price_list_id: null, next_tier: null });

    const [two, twelve] = await prices({ customer_id: customer, items: [{ product_id: product, quantity: 2 }, { product_id: product, quantity: 12 }] });
    expect(two).toMatchObject({ unit_price: 9, source: `${MARK} Mayorista`, price_list_id: wholesale, next_tier: { min_quantity: 12, unit_price: 8.5 } });
    expect(twelve).toMatchObject({ unit_price: 8.5, next_tier: null });
  });

  it('la promoción por marca aplica a todos y compite con el precio del cliente: gana el menor', async () => {
    promo = await newList('Promo', 'promotion');
    await pool.query(`INSERT INTO product_price_group_rules (company_id, price_list_id, brand_id, min_quantity, discount_percent) VALUES ($1, $2, $3, 1, 20)`, [a.companyId, promo, brand]);
    // Promociones vencidas o sin aprobar no cuentan.
    const expired = await newList('Vencida', 'promotion', { starts_at: '2020-01-01', ends_at: '2020-12-31' });
    const draft = await newList('Borrador', 'promotion', { status: 'pending' });
    for (const id of [expired, draft]) await pool.query(`INSERT INTO product_price_group_rules (company_id, price_list_id, brand_id, min_quantity, discount_percent) VALUES ($1, $2, $3, 1, 60)`, [a.companyId, id, brand]);

    const [anon] = await prices({ items: [{ product_id: product, quantity: 1 }] });
    expect(anon).toMatchObject({ unit_price: 8, source: `${MARK} Promo (−20 %)`, is_promotion: true, price_list_id: promo });

    const [few, many] = await prices({ customer_id: customer, items: [{ product_id: product, quantity: 2 }, { product_id: product, quantity: 12 }] });
    expect(few).toMatchObject({ unit_price: 8, is_promotion: true });
    expect(many).toMatchObject({ unit_price: 8, is_promotion: true });

    // La caja no ofrece las promociones para elegir: se aplican solas.
    const lists = (await asCashier().get(`/api/pos/price-lists?customer_id=${customer}`)).body;
    expect(lists.map((l: any) => l.id)).toContain(wholesale);
    expect(lists.map((l: any) => l.id)).not.toContain(promo);
  });

  it('la venta cobra el precio del motor y guarda de dónde salió', async () => {
    const sale = await request(app.getHttpServer())
      .post('/api/pos/sales')
      .set('Authorization', `Bearer ${cashier.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ customer_id: customer, items: [{ product_id: product, quantity: 2 }], payments: [{ method: 'cash', amount: 18.4, tendered_amount: 20 }] });
    expect(sale.status).toBe(201);
    expect(sale.body.total_amount).toBe(18.4);
    const line = (await pool.query('SELECT unit_price, list_unit_price_snapshot, price_list_id, price_source FROM sales_items WHERE sale_id = $1', [sale.body.sale_id])).rows[0];
    expect(Number(line.unit_price)).toBe(8);
    expect(Number(line.list_unit_price_snapshot)).toBe(10);
    expect(line.price_list_id).toBe(promo);
    expect(line.price_source).toBe(`${MARK} Promo (−20 %)`);

    const ticket = (await asCashier().get(`/api/pos/sales/${sale.body.sale_id}`)).body;
    expect(ticket.items[0]).toMatchObject({ price_source: `${MARK} Promo (−20 %)`, list_price: 10, unit_price: 8 });
  });

  it('si el cajero fuerza una lista, esa reemplaza la del cliente (la promoción sigue compitiendo)', async () => {
    await pool.query(`UPDATE product_price_lists SET is_active = false WHERE id = $1`, [promo]);
    const special = await newList('Especial', 'special');
    await pool.query(`INSERT INTO product_price_rules (company_id, price_list_id, product_id, min_quantity, unit_price, discount_percent) VALUES ($1, $2, $3, 1, 9.5, 0)`, [a.companyId, special, product]);
    const [forced] = await prices({ customer_id: customer, price_list_id: special, items: [{ product_id: product, quantity: 2 }] });
    expect(forced).toMatchObject({ unit_price: 9.5, price_list_id: special });
    const [auto] = await prices({ customer_id: customer, items: [{ product_id: product, quantity: 2 }] });
    expect(auto).toMatchObject({ unit_price: 9, price_list_id: wholesale });
  });

  it('el admin agrega descuentos por marca o categoría; la lista vuelve a pedir aprobación', async () => {
    const admin = api(app, a.token);
    const groups = (await admin.get('/api/product-pricing/groups')).body;
    expect(groups.brands.map((b: any) => b.id)).toContain(brand);

    expect((await admin.post(`/api/product-pricing/lists/${wholesale}/group-rules`, { brand_id: brand, discount_percent: 5 })).status).toBe(400); // supera el máximo de la lista (0 %)
    const saved = await admin.post(`/api/product-pricing/lists/${promo}/group-rules`, { brand_id: brand, min_quantity: 6, discount_percent: 30 });
    expect(saved.status).toBe(201);
    const list = (await pool.query('SELECT approval_status FROM product_price_lists WHERE id = $1', [promo])).rows[0];
    expect(list.approval_status).toBe('pending');
    const rules = (await admin.get(`/api/product-pricing/lists/${promo}/group-rules`)).body;
    expect(rules).toHaveLength(2);
    expect((await request(app.getHttpServer()).delete(`/api/product-pricing/lists/${promo}/group-rules/${saved.body.id}`).set('Authorization', `Bearer ${a.token}`)).status).toBe(200);
    expect((await admin.post(`/api/product-pricing/lists/${promo}/group-rules`, { brand_id: brand, category_id: brand, discount_percent: 5 })).status).toBe(400);
  });
});
