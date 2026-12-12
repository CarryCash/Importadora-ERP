import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * Ventas a crédito y cuentas por cobrar (D47). Producto de prueba: $10 + IVA 15 % → $11,50 por unidad.
 * El cliente tiene un cupo de $50 a 30 días.
 */
describe('Ventas a crédito y Por cobrar', () => {
  const MARK = `ZZC${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;
  let cashier: { userId: string; token: string };
  let session: string;
  let product: string;
  let customer: string;
  let cashOnly: string;
  let first: { sale_id: string; receivable_id: string };
  let second: { sale_id: string; sale_number: string; receivable_id: string };

  const sell = (body: object) =>
    request(app.getHttpServer()).post('/api/pos/sales').set('Authorization', `Bearer ${cashier.token}`).set('Idempotency-Key', randomUUID()).send(body);
  const asCashier = () => api(app, cashier.token);
  const items = (quantity: number) => [{ product_id: product, quantity }];
  const setCredit = (on: boolean) =>
    pool.query(
      `INSERT INTO company_settings (company_id, settings) VALUES ($1, $2::jsonb)
       ON CONFLICT (company_id) DO UPDATE SET settings = company_settings.settings || EXCLUDED.settings`,
      [a.companyId, JSON.stringify({ creditSales: on })],
    );
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
  const inDays = (n: number) => new Date(new Date(`${today()}T12:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
  const receivable = async (id: string) =>
    (await pool.query('SELECT total, paid_amount, status, due_date::text due FROM receivables WHERE id = $1', [id])).rows[0];
  const supervisor = async (action: 'credit' | 'return') =>
    (await asCashier().post('/api/pos/authorizations', { username: a.username, password: a.password, action })).body.authorization_id as string;

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');

    const used = new Set((await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point));
    const point = Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).find((p) => !used.has(p));
    const terminal = (await api(app, a.token).post('/api/pos/terminals', { branch_id: a.branchId, code: MARK, name: 'Caja crédito', emission_point: point })).body.id;

    const code = `C${randomUUID().slice(0, 6)}`;
    const warehouse = (await pool.query(`INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`, [a.companyId, a.branchId, `${MARK} Bodega`, code])).rows[0].id;
    const location = (await pool.query(`INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Predeterminada', true) RETURNING id`, [a.companyId, warehouse, `${code}-DEF`])).rows[0].id;
    product = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, 15) RETURNING id`, [a.companyId, `${MARK} Producto`, `${MARK}-SKU`])).rows[0].id;
    const batch = (await pool.query(`INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 4) RETURNING id`, [product, `L-${MARK}`])).rows[0].id;
    await pool.query(`INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 50, 'available')`, [batch, warehouse, location]);

    customer = (await pool.query(
      `INSERT INTO customers (company_id, code, name, identification_type, identification_number, credit_limit, payment_terms, is_active) VALUES ($1, $2, $3, 'CEDULA', '1710034065', 50, 30, true) RETURNING id`,
      [a.companyId, `${MARK}-1`, `${MARK} Cliente con crédito`],
    )).rows[0].id;
    cashOnly = (await pool.query(
      `INSERT INTO customers (company_id, code, name, identification_type, identification_number, credit_limit, payment_terms, is_active) VALUES ($1, $2, $3, 'CEDULA', '0102030405', 0, 0, true) RETURNING id`,
      [a.companyId, `${MARK}-2`, `${MARK} Cliente de contado`],
    )).rows[0].id;

    expect((await api(app, a.token).put(`/api/pos/cashiers/${cashier.userId}/assignment`, { terminal_id: terminal })).status).toBe(200);
    session = (await asCashier().post('/api/pos/sessions', { terminal_id: terminal, opening_float: 20 })).body.session.id;
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('si la empresa no vende a crédito, no hay crédito', async () => {
    await setCredit(false);
    expect((await asCashier().get(`/api/pos/customers/${customer}/credit`)).body).toEqual({ enabled: false });
    const r = await sell({ customer_id: customer, items: items(1), payments: [], credit_amount: 11.5 });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/no vende a crédito/);
    expect((await api(app, a.token).get('/api/company/settings')).body.creditSales).toBe(false);
  });

  it('vende a crédito dentro del cupo: la deuda vence según el plazo del cliente', async () => {
    await setCredit(true);
    // Contado: $3 en efectivo y $20 a crédito.
    const r = await sell({ customer_id: customer, items: items(2), payments: [{ method: 'cash', amount: 3, tendered_amount: 3 }], credit_amount: 20 });
    expect(r.status).toBe(201);
    expect(r.body.credit).toMatchObject({ amount: 20, due_date: inDays(30), authorized_by: null });
    first = { sale_id: r.body.sale_id, receivable_id: r.body.credit.receivable_id };
    expect(await receivable(first.receivable_id)).toMatchObject({ total: 20.00, paid_amount: 0.00, status: 'open', due: inDays(30) });
    expect((await pool.query('SELECT payment_status FROM sales WHERE id = $1', [first.sale_id])).rows[0].payment_status).toBe('partial');
    expect((await asCashier().get(`/api/pos/customers/${customer}/credit`)).body).toMatchObject({ enabled: true, credit_limit: 50, used: 20, available: 30, overdue: 0 });

    // Sin cliente, cliente de contado, o lo pagado más el crédito no da el total.
    expect((await sell({ items: items(1), payments: [], credit_amount: 11.5 })).status).toBe(400);
    const contado = await sell({ customer_id: cashOnly, items: items(1), payments: [], credit_amount: 11.5 });
    expect(contado.status).toBe(400);
    expect(contado.body.message).toMatch(/cliente de contado/);
    expect((await sell({ customer_id: customer, items: items(1), payments: [], credit_amount: 5 })).status).toBe(400);
  });

  it('si pasa el cupo, hace falta la clave de un supervisor', async () => {
    const body = { customer_id: customer, items: items(3), payments: [], credit_amount: 34.5 };
    const denied = await sell(body);
    expect(denied.status).toBe(403);
    expect(denied.body.message).toMatch(/pasa el cupo disponible/);
    const ok = await sell({ ...body, credit_authorization_id: await supervisor('credit') });
    expect(ok.status).toBe(201);
    expect(ok.body.credit.authorized_by).toBeTruthy();
    expect((await pool.query('SELECT payment_status FROM sales WHERE id = $1', [ok.body.sale_id])).rows[0].payment_status).toBe('pending');
    second = { sale_id: ok.body.sale_id, sale_number: ok.body.sale_number, receivable_id: ok.body.credit.receivable_id };
  });

  it('se cobra en la caja: el efectivo entra al arqueo; no se cobra más que el saldo', async () => {
    const before = (await asCashier().get(`/api/pos/sessions/${session}/report`)).body.cash.expected;
    const paid = await asCashier().post(`/api/pos/receivables/${first.receivable_id}/collect`, { amount: 10, method: 'cash' });
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ status: 'partial', balance: 10 });
    expect(paid.body.payment_number).toMatch(/^COB-\d{4}-\d{6}$/);
    expect((await asCashier().get(`/api/pos/sessions/${session}/report`)).body.cash.expected).toBe(before + 10);
    expect((await asCashier().post(`/api/pos/receivables/${first.receivable_id}/collect`, { amount: 50, method: 'cash' })).status).toBe(409);
  });

  it('Finanzas cobra por transferencia y anula cobros de la oficina, no los de la caja', async () => {
    const asA = api(app, a.token);
    const list = await asA.get(`/api/finance/receivables?customer_id=${customer}`);
    expect(list.status).toBe(200);
    expect(list.body.items.map((r: { id: string }) => r.id).sort()).toEqual([first.receivable_id, second.receivable_id].sort());
    expect((await asA.post(`/api/finance/receivables/${first.receivable_id}/payments`, { amount: 10, method: 'transfer' })).status).toBe(400);
    const done = await asA.post(`/api/finance/receivables/${first.receivable_id}/payments`, { amount: 10, method: 'transfer', reference: 'TRF-77' });
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({ status: 'paid', balance: 0 });
    expect((await pool.query('SELECT payment_status FROM sales WHERE id = $1', [first.sale_id])).rows[0].payment_status).toBe('paid');

    const voided = await asA.post(`/api/finance/collections/${done.body.payment_id}/void`, { reason: 'Transferencia rebotada' });
    expect(voided.body).toMatchObject({ status: 'partial', balance: 10 });
    const atRegister = done.body.payments.find((p: { at_register: boolean }) => p.at_register);
    expect((await asA.post(`/api/finance/collections/${atRegister.id}/void`, { reason: 'Prueba de anulación' })).status).toBe(409);
    expect((await api(app, b.token).get(`/api/finance/receivables/${first.receivable_id}`)).status).toBe(404);
  });

  it('la devolución de una venta a crédito baja la deuda (no devuelve dinero que no se pagó)', async () => {
    const lookup = await asCashier().get(`/api/pos/returns/lookup?number=${second.sale_number}`);
    expect(lookup.body.receivable_balance).toBe(34.5);
    const line = lookup.body.lines[0].sale_item_id;
    const base = { sale_id: second.sale_id, reason: 'Producto defectuoso', items: [{ sale_item_id: line, quantity: 1 }] };
    const cash = await asCashier().post('/api/pos/returns', { ...base, refund_method: 'cash', authorization_id: await supervisor('return') });
    expect(cash.status).toBe(409);
    expect(cash.body.message).toMatch(/baja la deuda/);
    const ok = await asCashier().post('/api/pos/returns', { ...base, refund_method: 'receivable', authorization_id: await supervisor('return') });
    expect(ok.status).toBe(201);
    expect(await receivable(second.receivable_id)).toMatchObject({ paid_amount: 11.50, status: 'partial' });
  });

  it('con deudas vencidas hace falta supervisor aunque haya cupo; anular la venta anula su deuda si no tiene cobros', async () => {
    await pool.query(`UPDATE receivables SET due_date = $2 WHERE id = $1`, [second.receivable_id, inDays(-5)]);
    const credit = (await asCashier().get(`/api/pos/customers/${customer}/credit`)).body;
    expect(credit.overdue).toBe(23);
    const denied = await sell({ customer_id: customer, items: items(1), payments: [{ method: 'cash', amount: 11.5 - 1 }], credit_amount: 1 });
    expect(denied.status).toBe(403);
    expect(denied.body.message).toMatch(/vencido/);

    // Anular: la venta con cobros no; la que no tiene cobros sí, y su deuda queda anulada.
    expect((await api(app, a.token).post(`/api/pos/sales/${first.sale_id}/void`, { reason: 'Prueba de anulación' })).status).toBe(409);
    await pool.query(`UPDATE receivables SET due_date = $2 WHERE id = $1`, [second.receivable_id, inDays(30)]);
    const fresh = await sell({ customer_id: customer, items: items(1), payments: [], credit_amount: 11.5, credit_authorization_id: await supervisor('credit') });
    expect(fresh.status).toBe(201);
    expect((await api(app, a.token).post(`/api/pos/sales/${fresh.body.sale_id}/void`, { reason: 'Cliente se arrepintió' })).status).toBe(201);
    expect((await receivable(fresh.body.credit.receivable_id)).status).toBe('void');
  });

  it('el resumen y los reportes muestran lo que se debe y lo cobrado', async () => {
    const asA = api(app, a.token);
    const summary = (await asA.get(`/api/finance/summary?from=${today()}&to=${today()}`)).body;
    expect(summary.receivables.open).toBeGreaterThanOrEqual(33);
    expect(summary.collected_in_period).toBeGreaterThanOrEqual(10);
    expect(summary.credit_sales).toBe(true);
    const report = (await asA.get('/api/reports/accounts')).body;
    expect(report.receivables.rows.find((r: { key: string }) => r.key === customer)).toMatchObject({ total: 33, current: 33 });
    const detail = (await asA.get(`/api/customers/${customer}`)).body;
    expect(Number(detail.balance)).toBe(33);
  });
});
