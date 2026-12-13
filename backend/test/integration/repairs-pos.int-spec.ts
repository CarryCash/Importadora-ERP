import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { FeaturesGuard } from '../../src/company/features.guard';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * D89: la cajera recibe el equipo en la Caja (en lugar del papelito), cobra el abono, busca todos los equipos
 * del cliente y entrega cobrando el saldo. El técnico completa la revisión en el ERP. Los cobros cuadran en la caja.
 */
describe('Servicio técnico desde la Caja (D89)', () => {
  const MARK = `ZZR${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let terminal: string;
  let session: string;
  let cash: string;
  let transfer: string;
  let first: any;
  const as = (who: { token: string }) => api(app, who.token);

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
    cash = (await pool.query(`SELECT id FROM payment_methods WHERE company_id = $1 AND kind = 'cash' AND is_active ORDER BY sort_order LIMIT 1`, [a.companyId])).rows[0]?.id
      ?? (await pool.query(`INSERT INTO payment_methods (company_id, name, kind, sri_code, sort_order) VALUES ($1, $2, 'cash', '01', 999) RETURNING id`, [a.companyId, `${MARK} cash`])).rows[0].id;
    transfer = (await pool.query(`INSERT INTO payment_methods (company_id, name, kind, sri_code, sort_order) VALUES ($1, $2, 'transfer', '20', 999) RETURNING id`, [a.companyId, `${MARK} transfer`])).rows[0].id;
    await enable(true);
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
    expect((await as(cashier).get('/api/pos/repairs/meta')).status).toBe(200);
  });

  it('sin caja abierta no se cobra el abono', async () => {
    const r = await as(cashier).post('/api/pos/repairs', { customer_name: `${MARK} Juan Pérez`, brand: 'Samsung', model: 'A12', job: 'Pantalla (DP)', price: 45, paid: 20, payment: { payment_method_id: cash } });
    expect(r.status).toBe(409);
    const opened = await as(cashier).post('/api/pos/sessions', { terminal_id: terminal, opening_float: 20 });
    expect(opened.status).toBe(201);
    session = opened.body.session.id;
  });

  it('recibe el equipo con lo del papelito: sin teléfono, con abono en efectivo', async () => {
    const meta = await as(cashier).get('/api/pos/repairs/meta');
    expect(meta.body.quick_jobs).toContain('Batería (BAT)');
    expect((await as(cashier).post('/api/pos/repairs', { customer_name: 'X', brand: 'Samsung', model: 'A12', job: '' })).status).toBe(400);
    expect((await as(cashier).post('/api/pos/repairs', { customer_name: 'X', brand: 'Samsung', model: 'A12', job: 'DP', price: 10, paid: 20, payment: { payment_method_id: cash } })).status).toBe(400);
    expect((await as(cashier).post('/api/pos/repairs', { customer_name: 'X', brand: 'Samsung', model: 'A12', job: 'DP', notes: 'pin 1234' })).status).toBe(400);

    const r = await as(cashier).post('/api/pos/repairs', {
      customer_name: `${MARK} Juan Pérez`, brand: 'Samsung', model: 'A12', job: 'Pantalla (DP)', price: 45, paid: 20,
      payment: { payment_method_id: cash, tendered_amount: 20 },
    });
    expect(r.status).toBe(201);
    first = r.body;
    expect(first.number).toMatch(/^OS-\d{6}$/);
    expect(first).toMatchObject({ status: 'received', price: 45, paid: 20, balance: 25, contact_phone: null, device: 'Samsung A12', job: 'Pantalla (DP)' });
    expect(first.payments).toHaveLength(1);
    expect(first.received_by).toBeTruthy();
    const row = (await pool.query(`SELECT intake_source, intake_checklist, privacy_informed FROM repair_orders WHERE id = $1`, [first.id])).rows[0];
    expect(row).toMatchObject({ intake_source: 'pos', intake_checklist: {}, privacy_informed: true });
  });

  it('el mismo cliente deja otro equipo, cancelado por transferencia; al buscarlo salen los dos', async () => {
    const r = await as(cashier).post('/api/pos/repairs', {
      customer_id: first.customer_id, phone: '0991234567', brand: 'iPhone', model: '11', job: 'Batería (BAT)', price: 30, paid: 30,
      payment: { payment_method_id: transfer, bank_name: 'Banco Pichincha', reference: `TR-${MARK}` },
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ balance: 0, paid: 30, contact_phone: '0991234567' });
    for (const q of [`${MARK} Juan`, `${MARK.toLowerCase()} juan perez`, first.number, first.number.replace('OS-', '').replace(/^0+/, '')]) {
      const found = await as(cashier).get(`/api/pos/repairs?q=${encodeURIComponent(q)}`);
      expect(found.status).toBe(200);
      expect(found.body.items.map((i: any) => i.number).sort()).toEqual([first.number, r.body.number].sort());
    }
    // La misma transferencia no se registra dos veces.
    const dup = await as(cashier).post('/api/pos/repairs', {
      customer_id: first.customer_id, brand: 'iPhone', model: '12', job: 'Pin de carga', price: 15, paid: 15,
      payment: { payment_method_id: transfer, bank_name: 'Banco Pichincha', reference: `TR-${MARK}` },
    });
    expect(dup.status).toBe(409);
  });

  it('los cobros cuadran en la caja: efectivo esperado y forma de pago', async () => {
    const report = (await as(cashier).get(`/api/pos/sessions/${session}/report`)).body;
    expect(report.cash.repairs).toBe(20);
    expect(report.cash.expected).toBe(40);
    expect(report.repairs_by_method.map((m: any) => [m.method, m.amount])).toEqual(expect.arrayContaining([['cash', 20], ['transfer', 30]]));
    expect((await pool.query(`DELETE FROM repair_payments WHERE order_id = $1`, [first.id]).catch((e) => e)).message).toMatch(/no se pueden modificar/);
  });

  it('el técnico completa la revisión una sola vez en el ERP; la cajera no entra al ERP de servicio técnico', async () => {
    expect((await as(cashier).get('/api/repairs')).status).toBe(403);
    const list = await api(app, a.token).get(`/api/repairs?q=${first.number}`);
    expect(list.body.items[0]).toMatchObject({ intake_source: 'pos', intake_reviewed_at: null });
    const review = { intake_checklist: { enciende: { r: 'ok', m: 'funcional' }, pantalla: { r: 'falla', m: 'visual' } }, imei: '356789012345678', test_accessories: 'Cargador del local' };
    const r = await api(app, a.token).post(`/api/repairs/${first.id}/intake-review`, review);
    expect(r.status).toBe(201);
    const d = (await api(app, a.token).get(`/api/repairs/${first.id}`)).body;
    expect(d).toMatchObject({ status: 'diagnosing', imei: '356789012345678', test_accessories: 'Cargador del local', paid: 20 });
    expect(d.intake_reviewed_at).toBeTruthy();
    expect(d.findings.some((f: any) => f.title === 'Revisión al recibir (técnico)')).toBe(true);
    expect((await api(app, a.token).post(`/api/repairs/${first.id}/intake-review`, review)).status).toBe(409);
    expect((await api(app, a.token).patch(`/api/repairs/${first.id}`, { pending_work: 'Llega la pantalla el jueves' })).status).toBe(200);
    expect((await as(cashier).get(`/api/pos/repairs/${first.id}`)).body.pending_work).toBe('Llega la pantalla el jueves');
  });

  it('entrega en la Caja cobrando el saldo; solo reparado si está «Listo»', async () => {
    const early = await as(cashier).post(`/api/pos/repairs/${first.id}/deliver`, { outcome: 'delivered', final_price: 45, received_by_name: 'Juan', payment: { payment_method_id: cash } });
    expect(early.status).toBe(409);
    for (const to of ['repairing', 'ready']) expect((await api(app, a.token).post(`/api/repairs/${first.id}/status`, { status: to })).status).toBe(201);
    const noPay = await as(cashier).post(`/api/pos/repairs/${first.id}/deliver`, { outcome: 'delivered', final_price: 50, received_by_name: 'Juan Pérez' });
    expect(noPay.status).toBe(400);
    const done = await as(cashier).post(`/api/pos/repairs/${first.id}/deliver`, {
      outcome: 'delivered', final_price: 50, received_by_name: 'Juan Pérez', payment: { payment_method_id: cash, tendered_amount: 40 },
    });
    expect(done.status).toBe(201);
    expect(done.body).toMatchObject({ status: 'delivered', paid: 50, balance: 0 });
    expect(done.body.payments.map((p: any) => [p.kind, p.amount])).toEqual([['advance', 20], ['balance', 30]]);
    expect(done.body.warranty_expires_on).toBeTruthy();
    const report = (await as(cashier).get(`/api/pos/sessions/${session}/report`)).body;
    expect(report.cash.repairs).toBe(50);
    expect(report.cash.expected).toBe(70);
  });
});
