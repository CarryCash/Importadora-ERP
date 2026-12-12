import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { api, createPool, createTestApp, setupFreshCompany, TestCompany } from './helpers';

/*
 * Contabilidad D77: estados financieros, cierre de mes con bloqueo, cierre de año y cuenta contable por
 * banco o procesadora. Usa una empresa propia y el año 2020 para no afectar a las demás pruebas.
 */
describe('Contabilidad: períodos, cierres y estados financieros (D77)', () => {
  const MARK = `ZZC${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let c: TestCompany;
  let acc: Record<string, string>;

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    c = await setupFreshCompany(app, pool, MARK);
    const r = await api(app, c.token).get('/api/accounting/accounts');
    expect(r.status).toBe(200);
    acc = Object.fromEntries(r.body.accounts.filter((x: any) => x.system_key).map((x: any) => [x.system_key, x.id]));
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  const manual = (date: string, lines: Array<[string, number, number]>) =>
    api(app, c.token).post('/api/accounting/journal', {
      entry_date: date,
      description: `${MARK} prueba`,
      lines: lines.map(([k, d, cr]) => ({ account_id: acc[k], debit: d, credit: cr })),
    });

  it('balance general y estado de resultados cuadran', async () => {
    expect((await manual('2020-01-10', [['cash', 1000, 0], ['equity_capital', 0, 1000]])).status).toBe(201);
    expect((await manual('2020-03-05', [['cash', 500, 0], ['sales', 0, 500]])).status).toBe(201);
    expect((await manual('2020-03-06', [['cogs', 200, 0], ['cash', 0, 200]])).status).toBe(201);
    expect((await manual('2020-04-01', [['expenses', 50, 0], ['cash', 0, 50]])).status).toBe(201);

    const is = await api(app, c.token).get('/api/accounting/income-statement?from=2020-01-01&to=2020-12-31');
    expect(is.status).toBe(200);
    expect(is.body.totals).toMatchObject({ income: 500, costs: 200, gross_profit: 300, expenses: 50, net_result: 250 });

    const bs = await api(app, c.token).get('/api/accounting/balance-sheet?to=2020-12-31');
    expect(bs.body.totals).toMatchObject({ assets: 1250, liabilities: 0, equity: 1000, open_result: 250, difference: 0 });
  });

  it('un mes cerrado no acepta asientos manuales; se reabre con motivo', async () => {
    const asC = api(app, c.token);
    expect((await asC.post('/api/accounting/periods/2020-03/close', {})).status).toBe(201);
    const blocked = await manual('2020-03-20', [['cash', 10, 0], ['sales', 0, 10]]);
    expect(blocked.status).toBe(409);
    expect((await asC.post('/api/accounting/periods/2020-03/reopen', { reason: 'no' })).status).toBe(400);
    expect((await asC.post('/api/accounting/periods/2020-03/reopen', { reason: 'Ajuste de auditoría' })).status).toBe(201);
    expect((await manual('2020-03-20', [['cash', 10, 0], ['sales', 0, 10]])).status).toBe(201);
  });

  it('el cierre de año exige los 12 meses y deja resultados en cero', async () => {
    const asC = api(app, c.token);
    expect((await asC.post('/api/accounting/years/2020/close', {})).status).toBe(409);
    for (let m = 1; m <= 12; m++) {
      expect((await asC.post(`/api/accounting/periods/2020-${String(m).padStart(2, '0')}/close`, {})).status).toBe(201);
    }
    const closed = await asC.post('/api/accounting/years/2020/close', {});
    expect(closed.status).toBe(201);
    expect(closed.body.net_result).toBe(260);

    const bs = await asC.get('/api/accounting/balance-sheet?to=2020-12-31');
    expect(bs.body.totals).toMatchObject({ assets: 1260, open_result: 0, difference: 0 });
    expect(bs.body.sections.equity.find((r: any) => r.code === '3.1.02.01')?.amount).toBe(260);
    // El estado de resultados del año sigue mostrando el resultado (no cuenta el asiento de cierre).
    const is = await asC.get('/api/accounting/income-statement?from=2020-01-01&to=2020-12-31');
    expect(is.body.totals.net_result).toBe(260);
    // Con el año cerrado no se reabre un mes.
    expect((await asC.post('/api/accounting/periods/2020-06/reopen', { reason: 'Corrección tardía' })).status).toBe(409);
    expect((await asC.post('/api/accounting/years/2020/revert', { reason: 'Revisión del contador' })).status).toBe(201);
    expect((await asC.get('/api/accounting/balance-sheet?to=2020-12-31')).body.totals.open_result).toBe(260);
  });

  it('cada banco o procesadora recibe una cuenta contable de activo', async () => {
    const asC = api(app, c.token);
    const bank = (
      await pool.query(`INSERT INTO accounting_accounts (company_id, code, name, account_type, normal_side, parent_code) VALUES ($1, '1.1.01.09', 'Banco prueba', 'asset', 'debit', '1.1.01') RETURNING id`, [c.companyId])
    ).rows[0].id;
    const money = (await pool.query(`INSERT INTO money_accounts (company_id, name, kind) VALUES ($1, $2, 'processor') RETURNING id`, [c.companyId, `${MARK} Datafast`])).rows[0].id;
    expect((await asC.patch(`/api/accounting/money-accounts/${money}/ledger`, { ledger_account_id: acc.sales })).status).toBe(400);
    expect((await asC.patch(`/api/accounting/money-accounts/${money}/ledger`, { ledger_account_id: bank })).status).toBe(200);
    const list = await asC.get('/api/accounting/payment-method-accounts');
    expect(list.body.money_accounts.find((m: any) => m.id === money)?.ledger_account_id).toBe(bank);
  });

  it('la revisión de tránsito responde y el ajuste exige cuentas de la empresa', async () => {
    const asC = api(app, c.token);
    const r = await asC.get('/api/accounting/transit-review');
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.items)).toBe(true);
    const bad = await asC.post('/api/accounting/transit-review/adjust', {
      lines: [
        { account_id: randomUUID(), debit: 5, credit: 0 },
        { account_id: acc.inventory_transit, debit: 0, credit: 5 },
      ],
    });
    expect(bad.status).toBe(400);
  });
});
