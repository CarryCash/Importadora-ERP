import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * Pantalla nueva del POS (D48): precio y nota por línea, costo y margen solo con permiso,
 * ficha rápida del producto. Producto de prueba: $10 + IVA 15 %, costo $4.
 */
describe('POS: precio, nota, margen y ficha del producto', () => {
  const MARK = `ZZP${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let product: string;

  const sell = (body: object) =>
    request(app.getHttpServer()).post('/api/pos/sales').set('Authorization', `Bearer ${cashier.token}`).set('Idempotency-Key', randomUUID()).send(body);
  const asCashier = () => api(app, cashier.token);
  const grant = (permission: string, allowed: boolean) =>
    pool.query(
      `INSERT INTO role_permissions (company_id, role, permission_key, allowed) VALUES ($1, 'cajero', $2, $3)
       ON CONFLICT (company_id, role, permission_key) DO UPDATE SET allowed = EXCLUDED.allowed`,
      [a.companyId, permission, allowed],
    );

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');

    const used = new Set((await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point));
    const point = Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).find((p) => !used.has(p));
    const terminal = (await api(app, a.token).post('/api/pos/terminals', { branch_id: a.branchId, code: MARK, name: 'Caja pantalla', emission_point: point })).body.id;

    const code = `P${randomUUID().slice(0, 6)}`;
    const warehouse = (await pool.query(`INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`, [a.companyId, a.branchId, `${MARK} Bodega`, code])).rows[0].id;
    const location = (await pool.query(`INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Percha 1', true) RETURNING id`, [a.companyId, warehouse, `${code}-A1`])).rows[0].id;
    product = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate, brand) VALUES ($1, $2, $3, 10, 15, 'Marca X') RETURNING id`, [a.companyId, `${MARK} Producto`, `${MARK}-SKU`])).rows[0].id;
    const batch = (await pool.query(`INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 4) RETURNING id`, [product, `L-${MARK}`])).rows[0].id;
    await pool.query(`INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 30, 'available')`, [batch, warehouse, location]);

    expect((await api(app, a.token).put(`/api/pos/cashiers/${cashier.userId}/assignment`, { terminal_id: terminal })).status).toBe(200);
    expect((await asCashier().post('/api/pos/sessions', { terminal_id: terminal, opening_float: 20 })).status).toBe(201);
  });

  afterAll(async () => {
    await grant('pos.margin', false).catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('el cajero no ve el costo; quien tiene pos.margin sí', async () => {
    const asCashierItem = (await asCashier().get(`/api/pos/catalog?q=${MARK}-SKU`)).body[0];
    expect(asCashierItem).toMatchObject({ id: product, brand: 'Marca X', available: 30 });
    expect(asCashierItem.unit_cost).toBeUndefined();
    const asAdminItem = (await api(app, a.token).get(`/api/pos/catalog?q=${MARK}-SKU`)).body[0];
    expect(asAdminItem.unit_cost).toBe(4);

    const preview = (await asCashier().post('/api/pos/sales/preview', { items: [{ product_id: product, quantity: 2 }], discount: 0, price_list_id: null })).body;
    expect(preview.total_amount).toBe(23);
    expect(preview.margin).toBeUndefined();
    await grant('pos.margin', true);
    const withMargin = (await asCashier().post('/api/pos/sales/preview', { items: [{ product_id: product, quantity: 2 }], discount: 0, price_list_id: null })).body;
    expect(withMargin).toMatchObject({ cost: 8, margin: 12, margin_percent: 60 });
    await grant('pos.margin', false);
  });

  it('ficha del producto: stock por ubicación en la sucursal de la caja', async () => {
    const card = await asCashier().get(`/api/pos/products/${product}`);
    expect(card.status).toBe(200);
    expect(card.body).toMatchObject({ name: `${MARK} Producto`, brand: 'Marca X', available: 30, sale_price: 10 });
    expect(card.body.locations).toEqual([expect.objectContaining({ warehouse: `${MARK} Bodega`, quantity: 30 })]);
    expect(card.body.unit_cost).toBeUndefined();
    expect((await api(app, a.token).get(`/api/pos/products/${product}`)).body.unit_cost).toBe(4);
  });

  it('D64/D71: en la caja no se cambian precios (los descuentos van con límite y supervisor); la nota sí sale en el ticket', async () => {
    const pay = { payments: [{ method: 'cash', amount: 10.35 }] };
    // Ni con el permiso pos.price: el precio sale de las listas y promociones del administrador.
    await grant('pos.price', true);
    const price = await sell({ items: [{ product_id: product, quantity: 1, unit_price: 8 }], ...pay });
    expect(price.status).toBe(403);
    expect(price.body.message).toMatch(/no se cambian precios/);
    await grant('pos.price', false);
    // D71: el descuento por línea y el general vuelven, sujetos al límite del puesto y al PIN del supervisor.
    expect((await asCashier().post('/api/pos/sales/preview', { items: [{ product_id: product, quantity: 1, discount: 5 }] })).status).toBe(201);
    expect((await asCashier().post('/api/pos/sales/preview', { items: [{ product_id: product, quantity: 1 }], discount: 5 })).status).toBe(201);

    // $10 + IVA 15 % = $11.50.
    const ok = await sell({ items: [{ product_id: product, quantity: 1, note: 'Color negro' }], payments: [{ method: 'cash', amount: 11.5 }] });
    expect(ok.status).toBe(201);
    const ticket = (await asCashier().get(`/api/pos/sales/${ok.body.sale_id}`)).body;
    expect(ticket.items[0].line_note).toBe('Color negro');
    // El ticket lleva el nombre y el correo de quien cobra (D64).
    expect(ticket).toMatchObject({ cashier_name: expect.any(String), cashier_email: expect.anything() });
  });

  it('el encabezado de la caja trae el nombre de la empresa', async () => {
    const current = (await asCashier().get('/api/pos/sessions/current')).body;
    expect(current.session.company_name).toBeTruthy();
  });
});
