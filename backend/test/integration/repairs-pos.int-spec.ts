import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { FeaturesGuard } from '../../src/company/features.guard';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * D89 + D91: el servicio técnico se cobra con la venta de la Caja. La cajera factura el DP o la revisión,
 * pulsa «Servicio» y la orden queda unida a esa venta. El saldo se factura con «Cobrar saldo» y solo entonces
 * se entrega reparado. Los servicios (revisión, mano de obra) se venden sin stock.
 */
describe('Servicio técnico desde la Caja (D89, D91)', () => {
  const MARK = `ZZR${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let terminal: string;
  let dp: string;
  let review: string;
  let balanceProduct: string;
  let customer: string;
  let dpOrder: any;
  let reviewOrder: any;
  let dpSale: string;
  const as = (who: { token: string }) => api(app, who.token);
  const sell = (body: object) =>
    request(app.getHttpServer()).post('/api/pos/sales').set('Authorization', `Bearer ${cashier.token}`).set('Idempotency-Key', randomUUID()).send(body);
  const cashFor = (amount: number) => [{ method: 'cash', amount, tendered_amount: amount }];

  const enable = async (on: boolean) => {
    await pool.query(`INSERT INTO company_settings (company_id, settings, updated_at) VALUES ($1, '{}'::jsonb, now()) ON CONFLICT (company_id) DO NOTHING`, [a.companyId]);
    await pool.query(
      `UPDATE company_settings SET settings = settings || jsonb_build_object('enabledModules', $2::jsonb) WHERE company_id = $1`,
      [a.companyId, JSON.stringify(['dashboard', 'customers', 'products', 'inventory', 'suppliers', 'finance', 'logistics', 'imports', ...(on ? ['repairs'] : [])])],
    );
    FeaturesGuard.invalidate(a.companyId);
  };

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');
    const used = new Set((await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point));
    const point = Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).find((p) => !used.has(p));
    terminal = (await api(app, a.token).post('/api/pos/terminals', { branch_id: a.branchId, code: MARK, name: 'Caja servicio técnico', emission_point: point })).body.id;
    expect((await api(app, a.token).put(`/api/pos/cashiers/${cashier.userId}/assignment`, { terminal_id: terminal })).status).toBe(200);

    const code = `R${randomUUID().slice(0, 6)}`;
    const warehouse = (await pool.query(`INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`, [a.companyId, a.branchId, `${MARK} Bodega`, code])).rows[0].id;
    const location = (await pool.query(`INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Predeterminada', true) RETURNING id`, [a.companyId, warehouse, `${code}-DEF`])).rows[0].id;
    dp = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 40, 15) RETURNING id`, [a.companyId, `Display Samsung A12 ${MARK}`, `${MARK}-DP`])).rows[0].id;
    const batch = (await pool.query(`INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 18) RETURNING id`, [dp, `L-${MARK}`])).rows[0].id;
    await pool.query(`INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 5, 'available')`, [batch, warehouse, location]);
    review = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate, product_type) VALUES ($1, $2, $3, 3, 15, 'service') RETURNING id`, [a.companyId, `Revisión ${MARK}`, `${MARK}-REV`])).rows[0].id;
    balanceProduct = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate, product_type) VALUES ($1, $2, $3, 1, 15, 'service') RETURNING id`, [a.companyId, `Servicio técnico ${MARK}`, `${MARK}-ST`])).rows[0].id;
    customer = (await pool.query(
      `INSERT INTO customers (company_id, code, name, identification_type, identification_number, phone, is_active) VALUES ($1, $2, $3, 'CEDULA', '1710034065', '0991234567', true) RETURNING id`,
      [a.companyId, `${MARK}-1`, `${MARK} María Torres`],
    )).rows[0].id;
    await enable(true);
    expect((await as(cashier).post('/api/pos/sessions', { terminal_id: terminal, opening_float: 20 })).status).toBe(201);
  });

  afterAll(async () => {
    await pool?.query(`UPDATE company_settings SET settings = settings - 'enabledModules' WHERE company_id = $1`, [a?.companyId]).catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('apagado: la caja no ve el servicio técnico', async () => {
    await enable(false);
    expect((await as(cashier).get('/api/pos/repairs/meta')).status).toBe(403);
    await enable(true);
    const meta = await as(cashier).get('/api/pos/repairs/meta');
    expect(meta.status).toBe(200);
    expect(meta.body.quick_jobs).toContain('Batería (BAT)');
    expect(meta.body.balance_product).toBeNull();
  });

  it('un servicio (revisión) se vende sin stock y sin quedar pendiente en bodega', async () => {
    const r = await sell({ items: [{ product_id: review, quantity: 1 }], payments: cashFor(3.45) });
    expect(r.status).toBe(201);
    expect(Number(r.body.total_amount)).toBe(3.45);
    expect((await pool.query(`SELECT COUNT(*)::int n FROM pos_stock_shortages WHERE sale_id = $1`, [r.body.sale_id])).rows[0].n).toBe(0);
  });

  it('botón «Servicio»: el DP facturado al cliente abre la orden ya pagada; el reintento no la duplica', async () => {
    const sale = await sell({ customer_id: customer, items: [{ product_id: dp, quantity: 1 }, { product_id: review, quantity: 1 }], payments: cashFor(49.45) });
    expect(sale.status).toBe(201);
    dpSale = sale.body.sale_id;
    const body = { sale_id: dpSale, product_ids: [dp], brand: 'Samsung', model: 'A12', job: 'Display Samsung A12', notes: 'Se cayó, no da imagen' };
    expect((await as(cashier).post('/api/pos/repairs', { ...body, job: '' })).status).toBe(400);
    expect((await as(cashier).post('/api/pos/repairs', { ...body, product_ids: [balanceProduct] })).status).toBe(400);
    expect((await as(cashier).post('/api/pos/repairs', { ...body, notes: 'pin 1234' })).status).toBe(400);
    const r = await as(cashier).post('/api/pos/repairs', body);
    expect(r.status).toBe(201);
    dpOrder = r.body;
    expect(dpOrder.number).toMatch(/^OS-\d{6}$/);
    expect(dpOrder).toMatchObject({ status: 'received', price: 46, paid: 46, balance: 0, customer_id: customer, device: 'Samsung A12' });
    expect(dpOrder.sales).toHaveLength(1);
    expect(dpOrder.sales[0]).toMatchObject({ kind: 'intake', amount: 46, sale_id: dpSale, voided: false });
    const again = await as(cashier).post('/api/pos/repairs', body);
    expect(again.body.id).toBe(dpOrder.id);
    const row = (await pool.query(`SELECT intake_source, privacy_informed FROM repair_orders WHERE id = $1`, [dpOrder.id])).rows[0];
    expect(row).toMatchObject({ intake_source: 'pos', privacy_informed: true });
  });

  it('revisión a consumidor final: pide el nombre; el técnico pone el precio y queda saldo', async () => {
    const sale = await sell({ items: [{ product_id: review, quantity: 1 }], payments: cashFor(3.45) });
    const body = { sale_id: sale.body.sale_id, product_ids: [review], brand: 'Xiaomi', model: 'Redmi Note 10', job: 'Revisión', notes: 'No carga' };
    expect((await as(cashier).post('/api/pos/repairs', body)).status).toBe(400);
    const r = await as(cashier).post('/api/pos/repairs', { ...body, customer_name: `${MARK} Pedro Ruiz` });
    expect(r.status).toBe(201);
    reviewOrder = r.body;
    expect(reviewOrder).toMatchObject({ price: 3.45, paid: 3.45, balance: 0, contact_phone: null });
    // El técnico revisa: pin de carga, $15 en total (la revisión se descuenta).
    expect((await api(app, a.token).patch(`/api/repairs/${reviewOrder.id}`, { estimated_price: 15 })).status).toBe(200);
    const d = (await as(cashier).get(`/api/pos/repairs/${reviewOrder.id}`)).body;
    expect(d).toMatchObject({ price: 15, paid: 3.45, balance: 11.55 });
    const found = await as(cashier).get(`/api/pos/repairs?q=${encodeURIComponent(`${MARK.toLowerCase()} pedro`)}`);
    expect(found.body.items.map((i: any) => i.number)).toEqual([reviewOrder.number]);
  });

  it('entregar reparado exige cobrar antes el saldo con la venta', async () => {
    for (const to of ['repairing', 'ready']) expect((await api(app, a.token).post(`/api/repairs/${reviewOrder.id}/status`, { status: to })).status).toBe(201);
    const early = await as(cashier).post(`/api/pos/repairs/${reviewOrder.id}/deliver`, { outcome: 'delivered', received_by_name: 'Pedro Ruiz' });
    expect(early.status).toBe(409);
    expect(early.body.message).toMatch(/Cobrar saldo/);

    const line = { product_id: balanceProduct, quantity: 1, repair_order_id: reviewOrder.id, repair_amount: 11.55 };
    // Sin producto configurado para el saldo, no se factura.
    expect((await sell({ items: [line], payments: cashFor(11.55) })).status).toBe(400);
    const current = (await api(app, a.token).get('/api/repairs/meta')).body;
    expect(current.service_products.map((p: any) => p.id)).toEqual(expect.arrayContaining([review, balanceProduct]));
    expect((await api(app, a.token).put('/api/repairs/settings', { ...current.settings, balanceProductId: dp })).status).toBe(400);
    expect((await api(app, a.token).put('/api/repairs/settings', { ...current.settings, balanceProductId: balanceProduct })).status).toBe(200);
    expect((await as(cashier).get('/api/pos/repairs/meta')).body.balance_product).toMatchObject({ id: balanceProduct });

    // No se cobra más que el saldo; la línea va sin pedir clave de precio.
    expect((await sell({ items: [{ ...line, repair_amount: 20 }], payments: cashFor(20) })).status).toBe(400);
    const preview = await as(cashier).post('/api/pos/sales/preview', { items: [line] });
    expect(preview.status).toBe(201);
    expect(preview.body.requires_price_authorization).toBe(false);
    expect(Math.abs(Number(preview.body.total_amount) - 11.55)).toBeLessThanOrEqual(0.01);
    const paid = await sell({ items: [line], payments: cashFor(Number(preview.body.total_amount)) });
    expect(paid.status).toBe(201);
    const d = (await as(cashier).get(`/api/pos/repairs/${reviewOrder.id}`)).body;
    expect(d.balance).toBe(0);
    expect(d.sales.map((s: any) => s.kind)).toEqual(['intake', 'payment']);

    const done = await as(cashier).post(`/api/pos/repairs/${reviewOrder.id}/deliver`, { outcome: 'delivered', received_by_name: 'Pedro Ruiz' });
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({ status: 'delivered', final_price: 15 });
    expect(done.body.warranty_expires_on).toBeTruthy();
    // Cerrada: ya no se le cobra nada.
    expect((await sell({ items: [line], payments: cashFor(11.55) })).status).toBe(409);
  });

  it('venta anulada deja de contar; la unión con la venta no se borra', async () => {
    await pool.query(`UPDATE sales SET voided_at = now(), void_reason = 'Prueba' WHERE id = $1`, [dpSale]);
    const d = (await as(cashier).get(`/api/pos/repairs/${dpOrder.id}`)).body;
    expect(d).toMatchObject({ paid: 0, balance: 46 });
    expect(d.sales[0].voided).toBe(true);
    expect((await pool.query(`DELETE FROM repair_sales WHERE order_id = $1`, [dpOrder.id]).catch((e) => e)).message).toMatch(/no se modifica ni se borra/);
    const erp = (await api(app, a.token).get(`/api/repairs/${dpOrder.id}`)).body;
    expect(erp.paid).toBe(0);
    expect(erp.sales).toHaveLength(1);
  });

  it('devuelto sin reparar: el precio final es lo ya facturado', async () => {
    const sale = await sell({ customer_id: customer, items: [{ product_id: review, quantity: 1 }], payments: cashFor(3.45) });
    const r = await as(cashier).post('/api/pos/repairs', { sale_id: sale.body.sale_id, product_ids: [review], brand: 'Huawei', model: 'P30', job: 'Revisión' });
    expect(r.status).toBe(201);
    const back = await as(cashier).post(`/api/pos/repairs/${r.body.id}/deliver`, { outcome: 'returned', received_by_name: 'María Torres' });
    expect(back.status).toBe(201);
    expect(back.body).toMatchObject({ status: 'returned', final_price: 3.45, balance: 0 });
    // Recepción sin venta (garantía): sin cobro.
    const free = await as(cashier).post('/api/pos/repairs', { customer_id: customer, brand: 'Samsung', model: 'A12', job: 'Garantía pantalla' });
    expect(free.status).toBe(201);
    expect(free.body).toMatchObject({ paid: 0, price: null, sales: [] });
    // Los equipos de la clienta salen juntos al buscarla.
    const found = await as(cashier).get(`/api/pos/repairs?q=${encodeURIComponent(`${MARK} María`)}`);
    expect(found.body.items.length).toBe(3);
  });

  it('la cajera no entra al ERP de servicio técnico; el técnico completa la revisión una vez', async () => {
    expect((await as(cashier).get('/api/repairs')).status).toBe(403);
    const check = { intake_checklist: { enciende: { r: 'ok', m: 'funcional' } }, imei: '356789012345678' };
    expect((await api(app, a.token).post(`/api/repairs/${dpOrder.id}/intake-review`, check)).status).toBe(201);
    expect((await api(app, a.token).post(`/api/repairs/${dpOrder.id}/intake-review`, check)).status).toBe(409);
    expect((await api(app, a.token).patch(`/api/repairs/${dpOrder.id}`, { pending_work: 'Llega la pantalla el jueves' })).status).toBe(200);
    expect((await as(cashier).get(`/api/pos/repairs/${dpOrder.id}`)).body.pending_work).toBe('Llega la pantalla el jueves');
  });
});
