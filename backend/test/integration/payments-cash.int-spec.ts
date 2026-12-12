import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * D52: cobros con datos de la operación (sin datos completos de tarjeta), operaciones duplicadas,
 * anticipos, apertura por denominación, movimientos con supervisor, arqueo, incidencias,
 * cierre con aprobación de diferencias, relevo de cajero y reportes de caja.
 * Producto: $10 + IVA 15 % = $11.50.
 */
describe('POS: cobros, anticipos, caja y turnos (D52)', () => {
  const MARK = `ZZP${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let relief: { userId: string; token: string };
  let boss: { userId: string; username: string; password: string; token: string };
  let terminal: string;
  let session: string;
  let product: string;
  let customer: string;
  const methods: Record<string, string> = {};

  const as = (who: { token: string }) => api(app, who.token);
  const sell = (who: { token: string }, body: object) =>
    request(app.getHttpServer()).post('/api/pos/sales').set('Authorization', `Bearer ${who.token}`).set('Idempotency-Key', randomUUID()).send(body);
  const item = [{ product_id: '', quantity: 1 }];
  const authorize = (action: string) =>
    as(cashier).post('/api/pos/authorizations', { username: boss.username, password: boss.password, action });

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');
    relief = await createUserWithRole(app, pool, a, 'cajero');
    boss = await createUserWithRole(app, pool, a, 'jefe_ventas');

    const used = new Set((await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point));
    const point = Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).find((p) => !used.has(p));
    terminal = (await api(app, a.token).post('/api/pos/terminals', { branch_id: a.branchId, code: MARK, name: 'Caja cobros', emission_point: point })).body.id;

    const code = `P${randomUUID().slice(0, 6)}`;
    const warehouse = (await pool.query(`INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`, [a.companyId, a.branchId, `${MARK} Bodega`, code])).rows[0].id;
    const location = (await pool.query(`INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Percha 1', true) RETURNING id`, [a.companyId, warehouse, `${code}-A1`])).rows[0].id;
    product = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, 15) RETURNING id`, [a.companyId, `${MARK} Producto`, `${MARK}-SKU`])).rows[0].id;
    item[0].product_id = product;
    const batch = (await pool.query(`INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 4) RETURNING id`, [product, `L-${MARK}`])).rows[0].id;
    await pool.query(`INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 100, 'available')`, [batch, warehouse, location]);
    customer = (await pool.query(
      `INSERT INTO customers (company_id, name, code, identification_type, identification_number, is_active) VALUES ($1, $2, $3, 'cedula', '1710034065', true) RETURNING id`,
      [a.companyId, `${MARK} Cliente`, `C-${MARK}`],
    )).rows[0].id;
    // La empresa tiene una sola forma de pago en efectivo: se usa la que exista.
    const cash = (await pool.query(`SELECT id FROM payment_methods WHERE company_id = $1 AND kind = 'cash'`, [a.companyId])).rows[0];
    if (cash) methods.cash = cash.id;
    for (const [kind, sri] of [['cash', '01'], ['card', '19'], ['transfer', '20'], ['deposit', '20']]) {
      if (methods[kind]) continue;
      methods[kind] = (await pool.query(
        `INSERT INTO payment_methods (company_id, name, kind, sri_code, sort_order) VALUES ($1, $2, $3, $4, 999) RETURNING id`,
        [a.companyId, `${MARK} ${kind}`, kind, sri],
      )).rows[0].id;
    }

    for (const who of [cashier, relief]) {
      expect((await api(app, a.token).put(`/api/pos/cashiers/${who.userId}/assignment`, { terminal_id: terminal })).status).toBe(200);
    }
  });

  afterAll(async () => {
    await pool?.query('DELETE FROM payment_methods WHERE company_id = $1 AND name LIKE $2', [a?.companyId, `${MARK}%`]).catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('abre la caja contando por denominación: el total debe cuadrar con el desglose', async () => {
    const wrong = await as(cashier).post('/api/pos/sessions', { terminal_id: terminal, opening_float: 50, opening_detail: { '20': 2 } });
    expect(wrong.status).toBe(400);
    const opened = await as(cashier).post('/api/pos/sessions', { terminal_id: terminal, opening_detail: { '20': 2, '5': 1, '1': 5 } });
    expect(opened.status).toBe(201);
    session = opened.body.session.id;
    expect(opened.body.session.opening_float).toBe(50);
    expect(opened.body.opening_detail).toEqual({ '20': 2, '5': 1, '1': 5 });
  });

  it('cada pago lleva los datos de su operación; nunca el número completo de la tarjeta', async () => {
    const pay = (payment: object) => sell(cashier, { items: item, payments: [{ amount: 11.5, ...payment }] });

    const noBank = await pay({ method: 'transfer', payment_method_id: methods.transfer, reference: `TR-${MARK}` });
    expect(noBank.status).toBe(400);
    expect(noBank.body.message).toMatch(/banco/i);

    const pan = await pay({ method: 'card', payment_method_id: methods.card, authorization_code: '4111 1111 1111 1111' });
    expect(pan.status).toBe(400);
    expect(pan.body.message).toMatch(/número completo/i);

    const card = await pay({ method: 'card', payment_method_id: methods.card, card_brand: 'Visa', card_last4: '4242', authorization_code: `A${MARK}`, card_batch: '12' });
    expect(card.status).toBe(201);
    const saved = (await pool.query('SELECT card_brand, card_last4, authorization_code, card_batch FROM sale_payments WHERE sale_id = $1', [card.body.sale_id])).rows[0];
    expect(saved).toMatchObject({ card_brand: 'Visa', card_last4: '4242', authorization_code: `A${MARK}`, card_batch: '12' });

    const transfer = await pay({ method: 'transfer', payment_method_id: methods.transfer, bank_name: 'Banco Pichincha', reference: `TR-${MARK}` });
    expect(transfer.status).toBe(201);
  });

  it('la misma transferencia o voucher no se registra dos veces; al anular la venta queda libre', async () => {
    const again = await sell(cashier, { items: item, payments: [{ method: 'transfer', payment_method_id: methods.transfer, amount: 11.5, bank_name: 'banco pichincha', reference: `tr ${MARK}` }] });
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/ya se registró en la venta/);

    const voucher = await sell(cashier, { items: item, payments: [{ method: 'card', payment_method_id: methods.card, amount: 11.5, card_last4: '4242', authorization_code: `A${MARK}`, card_batch: '12' }] });
    expect(voucher.status).toBe(409);

    // Depósito: otro banco, misma referencia → es otra operación.
    const deposit = await sell(cashier, { items: item, payments: [{ method: 'deposit', payment_method_id: methods.deposit, amount: 11.5, bank_name: 'Produbanco', reference: `TR-${MARK}` }] });
    expect(deposit.status).toBe(201);
    expect((await api(app, a.token).post(`/api/pos/sales/${deposit.body.sale_id}/void`, { reason: 'Prueba de anulación' })).status).toBe(201);
    const reused = await sell(cashier, { items: item, payments: [{ method: 'deposit', payment_method_id: methods.deposit, amount: 11.5, bank_name: 'Produbanco', reference: `TR-${MARK}` }] });
    expect(reused.status).toBe(201);
  });

  it('un anticipo queda como saldo a favor del cliente y se usa al cobrar', async () => {
    const advance = await as(cashier).post('/api/pos/advances', { customer_id: customer, amount: 20, payment_method_id: methods.cash, tendered_amount: 25, notes: 'Separa 2 unidades' });
    expect(advance.status).toBe(201);
    expect(advance.body).toMatchObject({ amount: 20, change: 5, balance: 20, method: 'cash' });
    expect(advance.body.advance_number).toMatch(/^AN-\d{4}-\d{6}$/);

    const notes = (await as(cashier).get(`/api/pos/customers/${customer}/credit-notes`)).body;
    const note = notes.find((n: any) => n.credit_number === advance.body.advance_number);
    expect(note).toMatchObject({ origin: 'advance', balance: 20 });

    const sale = await sell(cashier, { customer_id: customer, items: item, payments: [{ method: 'credit_note', amount: 11.5, credit_note_id: note.id }] });
    expect(sale.status).toBe(201);
    const left = (await as(cashier).get(`/api/pos/customers/${customer}/credit-notes`)).body.find((n: any) => n.id === note.id);
    expect(left.balance).toBe(8.5);

    const report = (await as(cashier).get(`/api/pos/sessions/${session}/report`)).body;
    expect(report.cash.advances).toBe(20);
    expect(report.advances_by_method).toEqual([{ method: 'cash', count: 1, amount: 20 }]);
  });

  it('retiros y gastos con motivo y respaldo; el pago autorizado pide supervisor', async () => {
    const file = await request(app.getHttpServer())
      .post('/api/pos/attachments')
      .set('Authorization', `Bearer ${cashier.token}`)
      .attach('file', Buffer.from('%PDF-1.4 prueba'), { filename: 'factura.pdf', contentType: 'application/pdf' });
    expect(file.status).toBe(201);

    expect((await as(cashier).post(`/api/pos/sessions/${session}/movements`, { movement_type: 'withdrawal', amount: 20, reason: 'Retiro a bóveda' })).status).toBe(201);
    expect((await as(cashier).post(`/api/pos/sessions/${session}/movements`, { movement_type: 'expense', amount: 3, reason: 'Fundas', reference: 'FAC-001', attachment_id: file.body.id })).status).toBe(201);

    const payout = { movement_type: 'payout', amount: 5, reason: 'Pago a transportista' };
    expect((await as(cashier).post(`/api/pos/sessions/${session}/movements`, payout)).status).toBe(403);
    const auth = await authorize('payout');
    expect(auth.status).toBe(201);
    expect((await as(cashier).post(`/api/pos/sessions/${session}/movements`, { ...payout, authorization_id: auth.body.authorization_id })).status).toBe(201);
    // La autorización es de un solo uso.
    expect((await as(cashier).post(`/api/pos/sessions/${session}/movements`, { ...payout, authorization_id: auth.body.authorization_id })).status).toBe(403);

    const report = (await as(cashier).get(`/api/pos/sessions/${session}/report`)).body;
    expect(report.cash).toMatchObject({ withdrawals: 20, expenses: 3, payouts: 5 });
    const expense = report.movements.find((m: any) => m.movement_type === 'expense');
    expect(expense).toMatchObject({ reference: 'FAC-001', attachment_id: file.body.id, source: 'manual' });
    expect(report.movements.find((m: any) => m.movement_type === 'payout').authorized_by_name).toBeTruthy();
  });

  it('arqueo parcial e incidencias quedan en el reporte del turno', async () => {
    const expected = (await as(cashier).get(`/api/pos/sessions/${session}/report`)).body.cash.expected;
    const count = await as(cashier).post(`/api/pos/sessions/${session}/counts`, { count_detail: { '20': 3 }, notes: 'Arqueo de media tarde' });
    expect(count.status).toBe(201);
    expect(count.body).toMatchObject({ expected_cash: expected, counted_cash: 60 });
    expect((await as(cashier).post(`/api/pos/sessions/${session}/incidents`, { description: 'Datáfono sin señal 10 minutos' })).status).toBe(201);
    expect((await as(cashier).post(`/api/pos/sessions/${session}/incidents`, { description: '' })).status).toBe(400);

    const report = (await as(cashier).get(`/api/pos/sessions/${session}/report`)).body;
    expect(report.counts).toHaveLength(1);
    expect(report.incidents[0].description).toBe('Datáfono sin señal 10 minutos');
    expect(report.voided_sales).toHaveLength(1);
  });

  it('una diferencia grande la aprueba un supervisor; el relevo pasa el efectivo al cajero que entra', async () => {
    const expected = (await as(cashier).get(`/api/pos/sessions/${session}/report`)).body.cash.expected;
    const short = Math.round((expected - 10) * 100) / 100; // faltan $10 (> $5)
    const close = (extra: object) => as(cashier).post(`/api/pos/sessions/${session}/close`, { counted_cash: short, ...extra });

    expect((await close({})).status).toBe(409); // sin justificación
    const noApproval = await close({ notes: 'Error al dar vuelto' });
    expect(noApproval.status).toBe(403);
    expect(noApproval.body.message).toMatch(/supervisor/);

    const auth = await authorize('difference');
    expect(auth.status).toBe(201);
    const closed = await close({ notes: 'Error al dar vuelto', difference_authorization_id: auth.body.authorization_id, handover_to: relief.userId });
    expect(closed.status).toBe(201);
    expect(closed.body.cash.difference).toBe(-10);
    expect(closed.body.difference_reason).toBe('Error al dar vuelto');
    expect(closed.body.handover).toMatchObject({ difference_approved_by_name: expect.any(String), handover_to_name: expect.any(String) });

    const pending = (await as(relief).get('/api/pos/sessions/handover')).body;
    expect(pending).toMatchObject({ session_id: session, terminal_id: terminal });
    expect(pending.counted_cash).toBeUndefined(); // conteo a ciegas (D64)
    // Si el que recibe cuenta otra cosa, la apertura necesita la clave de un supervisor.
    const wrong = await as(relief).post('/api/pos/sessions', { terminal_id: terminal, opening_float: short + 5 });
    expect(wrong.status).toBe(409);
    expect(wrong.body.code).toBe('opening_mismatch');
    const opened = await as(relief).post('/api/pos/sessions', { terminal_id: terminal, opening_float: short });
    expect(opened.status).toBe(201);
    expect(opened.body.handover).toMatchObject({ handover_from_amount: short, handover_from_name: expect.any(String) });
    expect((await as(relief).get('/api/pos/sessions/handover')).body?.session_id).toBeUndefined(); // ya la recibió
  });

  it('reportes de caja del ERP por rango de fechas', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guayaquil' }).format(new Date());
    expect((await as(cashier).get(`/api/pos/cash-reports?from=${today}&to=${today}`)).status).toBe(403);
    expect((await api(app, a.token).get(`/api/pos/cash-reports?from=${today}&to=2020-01-01`)).status).toBe(400);
    const r = await api(app, a.token).get(`/api/pos/cash-reports?from=${today}&to=${today}`);
    expect(r.status).toBe(200);
    expect(r.body.differences.some((d: any) => d.id === session && d.difference === -10 && d.approved_by_name)).toBe(true);
    expect(r.body.movements.some((m: any) => m.movement_type === 'payout' && m.authorized_by_name)).toBe(true);
    expect(r.body.by_method.some((m: any) => m.kind === 'advance' && m.method === 'cash')).toBe(true);
    expect(r.body.voided.length).toBeGreaterThan(0);
  });
});
