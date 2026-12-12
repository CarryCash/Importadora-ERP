import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import {
  api,
  createPool,
  createTestApp,
  createUserWithRole,
  setupTwoCompanies,
  TestCompany,
  declareAll,
} from './helpers';

/*
 * Etapa 2.2 — Cajas, sesiones de caja y movimientos de efectivo (D12).
 * Ver docs/pos/DISENO_POS.md §3–4.
 */
describe('POS: cajas y sesiones (Etapa 2.2)', () => {
  const MARK = `ZZP${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;
  let cashier1: { userId: string; token: string };
  let cashier2: { userId: string; token: string };
  let terminal1: string;
  let terminal2: string;
  let session1: string;

  /** Venta registrada directamente en una sesión (la venta del POS llega en la Etapa 2.3). */
  const seedSale = async (sessionId: string, terminalId: string, total: number, payments: Array<[string, number]>, status = 'completed') => {
    const sale = await pool.query(
      `INSERT INTO sales (company_id, branch_id, sale_date, status, total_amount, payment_status, cash_session_id, pos_terminal_id, notes)
       VALUES ($1, $2, CURRENT_DATE, $3, $4, 'paid', $5, $6, $7) RETURNING id`,
      [a.companyId, a.branchId, status, total, sessionId, terminalId, MARK],
    );
    for (const [method, amount] of payments)
      await pool.query('INSERT INTO sale_payments (sale_id, method, amount) VALUES ($1, $2, $3)', [sale.rows[0].id, method, amount]);
    return sale.rows[0].id as string;
  };

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
    cashier1 = await createUserWithRole(app, pool, a, 'cajero');
    cashier2 = await createUserWithRole(app, pool, a, 'cajero');
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  describe('cajas', () => {
    it('el administrador crea cajas; el código y el punto de emisión no se repiten', async () => {
      const asA = api(app, a.token);
      // La empresa A se reutiliza entre ejecuciones: se eligen puntos de emisión libres.
      const used = new Set(
        (await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point),
      );
      const [ep1, ep2, ep3] = Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).filter((p) => !used.has(p));
      const t1 = await asA.post('/api/pos/terminals', { branch_id: a.branchId, code: `${MARK}-1`, name: 'Caja prueba 1', emission_point: ep1 });
      const t2 = await asA.post('/api/pos/terminals', { branch_id: a.branchId, code: `${MARK}-2`, name: 'Caja prueba 2', emission_point: ep2 });
      expect([t1.status, t2.status]).toEqual([201, 201]);
      terminal1 = t1.body.id;
      terminal2 = t2.body.id;

      expect((await asA.post('/api/pos/terminals', { branch_id: a.branchId, code: `${MARK}-1`, name: 'Repetida', emission_point: ep3 })).status).toBe(409);
      expect((await asA.post('/api/pos/terminals', { branch_id: a.branchId, code: `${MARK}-3`, name: 'Repetida', emission_point: ep1 })).status).toBe(409);
      expect((await asA.post('/api/pos/terminals', { branch_id: a.branchId, code: `${MARK}-4`, name: 'Mal punto', emission_point: '1' })).status).toBe(400);
    });

    it('sin caja asignada el cajero no ve cajas ni abre turno; el administrador le asigna una (D20)', async () => {
      const asCashier = api(app, cashier1.token);
      expect((await asCashier.get('/api/pos/terminals')).body).toEqual([]);
      const denied = await asCashier.post('/api/pos/sessions', { terminal_id: terminal1, opening_float: 10 });
      expect(denied.status).toBe(403);
      expect(denied.body.message).toMatch(/No tienes una caja asignada/);

      expect((await asCashier.put(`/api/pos/cashiers/${cashier1.userId}/assignment`, { terminal_id: terminal1 })).status).toBe(403);
      const asAdmin = api(app, a.token);
      expect((await asAdmin.put(`/api/pos/cashiers/${cashier1.userId}/assignment`, { terminal_id: terminal1 })).status).toBe(200);
      expect((await asAdmin.put(`/api/pos/cashiers/${cashier2.userId}/assignment`, { terminal_id: terminal2 })).status).toBe(200);
    });

    it('el cajero solo ve la caja que tiene asignada y no puede crear cajas (403)', async () => {
      const asCashier = api(app, cashier1.token);
      const list = await asCashier.get('/api/pos/terminals');
      expect(list.status).toBe(200);
      expect(list.body.map((t: { id: string }) => t.id)).toEqual([terminal1]);
      expect((await asCashier.post('/api/pos/terminals', { branch_id: a.branchId, code: `${MARK}-9`, name: 'X' })).status).toBe(403);
    });
  });

  describe('sesión de caja', () => {
    it('abre una sesión con fondo inicial; una sola por caja y una sola por cajero', async () => {
      const opened = await api(app, cashier1.token).post('/api/pos/sessions', { terminal_id: terminal1, opening_float: 50, notes: 'Turno mañana' });
      expect(opened.status).toBe(201);
      expect(opened.body.report_type).toBe('X');
      expect(opened.body.cash.expected).toBe(50);
      session1 = opened.body.session.id;

      // Otro cajero no abre una caja que no es la suya.
      const notOwn = await api(app, cashier2.token).post('/api/pos/sessions', { terminal_id: terminal1, opening_float: 10 });
      expect(notOwn.status).toBe(403);
      expect(notOwn.body.message).toMatch(/no es la caja que tienes asignada/);

      // Un supervisor puede abrir cualquier caja, pero no una que ya tiene turno abierto.
      const busyTerminal = await api(app, a.token).post('/api/pos/sessions', { terminal_id: terminal1, opening_float: 10 });
      expect(busyTerminal.status).toBe(409);
      expect(busyTerminal.body.message).toMatch(/ya tiene una sesión abierta/);

      // Si le cambian la caja con el turno abierto, no abre un segundo turno.
      const asAdmin = api(app, a.token);
      await asAdmin.put(`/api/pos/cashiers/${cashier1.userId}/assignment`, { terminal_id: terminal2 });
      const secondOwn = await api(app, cashier1.token).post('/api/pos/sessions', { terminal_id: terminal2, opening_float: 10 });
      await asAdmin.put(`/api/pos/cashiers/${cashier1.userId}/assignment`, { terminal_id: terminal1 });
      expect(secondOwn.status).toBe(409);
      expect(secondOwn.body.message).toMatch(/Ya tienes una sesión/);

      const current = await api(app, cashier1.token).get('/api/pos/sessions/current');
      expect(current.body.session.id).toBe(session1);
    });

    it('valida el fondo inicial', async () => {
      const asCashier = api(app, cashier2.token);
      expect((await asCashier.post('/api/pos/sessions', { terminal_id: terminal2, opening_float: -1 })).status).toBe(400);
      expect((await asCashier.post('/api/pos/sessions', { terminal_id: terminal2, opening_float: 10.555 })).status).toBe(400);
    });

    it('registra ingresos y egresos; un egreso no puede superar el efectivo esperado', async () => {
      const asCashier = api(app, cashier1.token);
      const path = `/api/pos/sessions/${session1}/movements`;
      expect((await asCashier.post(path, { movement_type: 'cash_in', amount: 10, reason: 'Cambio adicional' })).status).toBe(201);
      expect((await asCashier.post(path, { movement_type: 'cash_out', amount: 5, reason: 'Compra de fundas' })).status).toBe(201);
      expect((await asCashier.post(path, { movement_type: 'cash_out', amount: 1000, reason: 'Retiro' })).status).toBe(409);
      expect((await asCashier.post(path, { movement_type: 'cash_in', amount: 0, reason: 'Nada' })).status).toBe(400);
      expect((await asCashier.post(path, { movement_type: 'cash_in', amount: 1, reason: '  ' })).status).toBe(400);
    });

    it('el reporte X suma fondo + efectivo de ventas no anuladas + ingresos − egresos', async () => {
      await seedSale(session1, terminal1, 50, [['cash', 30], ['card', 20]]);
      await seedSale(session1, terminal1, 7, [['cash', 7]], 'cancelled');

      const report = await api(app, cashier1.token).get(`/api/pos/sessions/${session1}/report`);
      expect(report.status).toBe(200);
      expect(report.body.report_type).toBe('X');
      expect(report.body.sales).toEqual({ count: 1, total: 50, voided_count: 1, voided_total: 7 });
      expect(report.body.payments_by_method).toEqual([
        { method: 'card', count: 1, amount: 20 },
        { method: 'cash', count: 1, amount: 30 },
      ]);
      expect(report.body.cash).toMatchObject({ opening_float: 50, cash_sales: 30, cash_in: 10, cash_out: 5, expected: 85 });
    });

    it('otro cajero no ve ni opera la sesión ajena; un supervisor sí ve el reporte', async () => {
      const asOther = api(app, cashier2.token);
      expect((await asOther.get(`/api/pos/sessions/${session1}/report`)).status).toBe(404);
      expect((await asOther.post(`/api/pos/sessions/${session1}/movements`, { movement_type: 'cash_in', amount: 1, reason: 'x' })).status).toBe(404);
      expect((await asOther.post(`/api/pos/sessions/${session1}/close`, { counted_cash: 85 })).status).toBe(404);
      expect((await asOther.get('/api/pos/sessions')).status).toBe(403);

      const asAdmin = api(app, a.token);
      expect((await asAdmin.get(`/api/pos/sessions/${session1}/report`)).status).toBe(200);
      const list = await asAdmin.get('/api/pos/sessions?status=open');
      expect(list.body.map((s: { id: string }) => s.id)).toContain(session1);
    });

    it('al cerrar con diferencia exige el motivo y registra la Z', async () => {
      const asCashier = api(app, cashier1.token);
      const noReason = await asCashier.post(`/api/pos/sessions/${session1}/close`, { counted_cash: 80 });
      expect(noReason.status).toBe(409);

      const closed = await asCashier.post(`/api/pos/sessions/${session1}/close`, {
        counted_cash: 80,
        notes: 'Faltan $5, se revisa con el supervisor',
        declared: await declareAll(asCashier, session1),
      });
      expect(closed.status).toBe(201);
      expect(closed.body.report_type).toBe('Z');
      expect(closed.body.session.z_number).toBe(1);
      expect(closed.body.cash).toMatchObject({ expected: 85, counted: 80, difference: -5 });

      const audit = await pool.query(
        `SELECT changes FROM audit_logs WHERE action = 'pos.close' AND resource_id = $1`,
        [session1],
      );
      expect(audit.rows[0].changes).toMatchObject({ expected_cash: 85, counted_cash: 80, difference: -5, z_number: 1 });
    });

    it('una sesión cerrada es inmutable (API y base de datos)', async () => {
      const asCashier = api(app, cashier1.token);
      expect((await asCashier.post(`/api/pos/sessions/${session1}/movements`, { movement_type: 'cash_in', amount: 1, reason: 'Tarde' })).status).toBe(409);
      expect((await asCashier.post(`/api/pos/sessions/${session1}/close`, { counted_cash: 85 })).status).toBe(409);

      await expect(pool.query(`UPDATE cash_sessions SET counted_cash = 85 WHERE id = $1`, [session1])).rejects.toThrow(/está cerrada/);
      await expect(pool.query(`INSERT INTO cash_movements (company_id, session_id, movement_type, amount, reason) VALUES ($1, $2, 'cash_in', 1, 'x')`, [a.companyId, session1])).rejects.toThrow(/está cerrada/);
      await expect(pool.query(`UPDATE cash_movements SET amount = 1 WHERE session_id = $1`, [session1])).rejects.toThrow(/no se modifican/);
      await expect(seedSale(session1, terminal1, 1, [])).rejects.toThrow(/no admite ventas/);
    });

    it('el conteo por denominación calcula el total y la Z sigue la numeración de la caja', async () => {
      const asCashier = api(app, cashier1.token);
      const opened = await asCashier.post('/api/pos/sessions', { terminal_id: terminal1, opening_float: 25 });
      expect(opened.status).toBe(201);
      const id = opened.body.session.id;

      expect((await asCashier.post(`/api/pos/sessions/${id}/close`, { count_detail: { '3': 1 } })).status).toBe(400);
      expect((await asCashier.post(`/api/pos/sessions/${id}/close`, { count_detail: { '20': 1, '5': 1 }, counted_cash: 30 })).status).toBe(400);

      const closed = await asCashier.post(`/api/pos/sessions/${id}/close`, { count_detail: { '20': 1, '1': 4, '0.25': 4 } });
      expect(closed.status).toBe(201);
      expect(closed.body.cash).toMatchObject({ expected: 25, counted: 25, difference: 0 });
      expect(closed.body.session.z_number).toBe(2);
      expect(closed.body.session.count_detail).toEqual({ '20': 1, '1': 4, '0.25': 4 });
    });

    it('un supervisor fuerza el cierre de una sesión abandonada, con motivo', async () => {
      const opened = await api(app, cashier2.token).post('/api/pos/sessions', { terminal_id: terminal2, opening_float: 10 });
      expect(opened.status).toBe(201);
      const id = opened.body.session.id;

      expect((await api(app, cashier2.token).post(`/api/pos/sessions/${id}/force-close`, { counted_cash: 10, notes: 'x' })).status).toBe(403);
      expect((await api(app, a.token).post(`/api/pos/sessions/${id}/force-close`, { counted_cash: 10 })).status).toBe(400);
      const forced = await api(app, a.token).post(`/api/pos/sessions/${id}/force-close`, { counted_cash: 10, notes: 'El cajero se retiró sin cerrar' });
      expect(forced.status).toBe(201);
      expect(forced.body.session.forced_close).toBe(true);
      expect(forced.body.session.z_number).toBe(1);
    });
  });

  describe('aislamiento entre empresas', () => {
    it('B no puede usar, ver ni editar cajas y sesiones de A', async () => {
      const asB = api(app, b.token);
      expect((await asB.post('/api/pos/sessions', { terminal_id: terminal1, opening_float: 10 })).status).toBe(404);
      expect((await asB.get(`/api/pos/sessions/${session1}/report`)).status).toBe(404);
      expect((await asB.patch(`/api/pos/terminals/${terminal1}`, { name: 'Intruso' })).status).toBe(404);
      expect((await asB.post('/api/pos/terminals', { branch_id: a.branchId, code: `${MARK}-B`, name: 'Intrusa' })).status).toBe(404);

      const terminals = await asB.get('/api/pos/terminals');
      expect(terminals.body.map((t: { id: string }) => t.id)).not.toContain(terminal1);
      const sessions = await asB.get('/api/pos/sessions');
      expect(sessions.body.map((s: { id: string }) => s.id)).not.toContain(session1);
    });
  });
});
