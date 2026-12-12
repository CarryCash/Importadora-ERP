import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { api, createPool, createTestApp, setupFreshCompany, TestCompany } from './helpers';

/*
 * Tesorería D78: depósito de efectivo, importación del estado de cuenta sin duplicados, cuadre automático y
 * manual con ajuste, partida solo del banco, cierre y reapertura de la conciliación y flujo de caja.
 */
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

describe('Tesorería: conciliación bancaria y flujo de caja (D78)', () => {
  const MARK = `ZZT${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let c: TestCompany;
  let acc: Record<string, string>;
  let bankLedger: string;
  let money: string;
  const day = today();
  const period = day.slice(0, 7);
  const mapping = { header_rows: 1, date: 0, description: 1, reference: 2, amount: null, debit: 3, credit: 4, balance: 5, date_format: 'dmy', decimal: '.' };
  const rows = [
    ['Fecha', 'Concepto', 'Documento', 'Débito', 'Crédito', 'Saldo'],
    [dmy(day), 'DEPOSITO EFECTIVO', 'P-1001', '', '300.00', '300.00'],
    [dmy(day), 'COMISION MANTENIMIENTO', '', '2.50', '', '297.50'],
    [dmy(day), 'LIQUIDACION TARJETAS', 'L-77', '', '49.00', '346.50'],
  ];

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    c = await setupFreshCompany(app, pool, MARK);
    const r = await api(app, c.token).get('/api/accounting/accounts');
    acc = Object.fromEntries(r.body.accounts.filter((x: any) => x.system_key).map((x: any) => [x.system_key, x.id]));
    bankLedger = (
      await pool.query(`INSERT INTO accounting_accounts (company_id, code, name, account_type, normal_side, parent_code) VALUES ($1, '1.1.01.05', 'Banco prueba cta. cte.', 'asset', 'debit', '1.1.01') RETURNING id`, [c.companyId])
    ).rows[0].id;
    money = (await pool.query(`INSERT INTO money_accounts (company_id, name, kind, ledger_account_id) VALUES ($1, $2, 'bank', $3) RETURNING id`, [c.companyId, `${MARK} Banco`, bankLedger])).rows[0].id;
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('el depósito de efectivo sale de Caja y entra al banco', async () => {
    const asC = api(app, c.token);
    expect((await asC.post('/api/treasury/deposits', { money_account_id: money, deposit_date: day, amount: 300 })).status).toBe(400);
    const d = await asC.post('/api/treasury/deposits', { money_account_id: money, deposit_date: day, amount: 300, reference: 'P-1001' });
    expect(d.status).toBe(201);
    const e = (await pool.query(`SELECT l.account_id, l.debit::float d, l.credit::float c FROM journal_entries j JOIN journal_entry_lines l ON l.entry_id = j.id WHERE j.source_type = 'cash_deposit' AND j.source_id = $1`, [d.body.id])).rows;
    expect(e).toEqual(expect.arrayContaining([{ account_id: bankLedger, d: 300, c: 0 }, { account_id: acc.cash, d: 0, c: 300 }]));
    expect((await asC.post('/api/treasury/deposits', { money_account_id: money, deposit_date: day, amount: 50, reference: 'P-1002' })).status).toBe(201);
    expect((await asC.post('/api/treasury/deposits', { money_account_id: money, deposit_date: day, amount: 100, reference: 'P-1003' })).status).toBe(201);
  });

  it('importa el estado de cuenta, cuadra solo lo seguro y no duplica al reimportar', async () => {
    const asC = api(app, c.token);
    const prev = await asC.post('/api/treasury/statements/preview', { money_account_id: money, mapping, rows });
    expect(prev.body).toMatchObject({ total: 3, error_count: 0, sum: 346.5 });
    const imp = await asC.post('/api/treasury/statements/import', { money_account_id: money, mapping, rows, file_name: 'dic.xlsx' });
    expect(imp.status).toBe(201);
    expect(imp.body).toMatchObject({ added: 3, duplicated: 0, auto_matched: 1 });
    const again = await asC.post('/api/treasury/statements/import', { money_account_id: money, mapping, rows, file_name: 'dic.xlsx' });
    expect(again.body).toMatchObject({ added: 0, duplicated: 3 });
    const acct = (await asC.get('/api/treasury/accounts')).body.find((a: any) => a.id === money);
    expect(acct.mapping.debit).toBe(3);
  });

  it('cuadra a mano con ajuste y registra la partida que solo está en el banco', async () => {
    const asC = api(app, c.token);
    const ws = (await asC.get(`/api/treasury/workspace?money_account_id=${money}&period=${period}`)).body;
    const fee = ws.lines.find((l: any) => l.amount === -2.5);
    const card = ws.lines.find((l: any) => l.amount === 49);
    const dep50 = ws.unmatched_items.find((i: any) => i.amount === 50);
    expect(dep50).toBeTruthy();
    const bad = await asC.post(`/api/treasury/lines/${card.id}/match`, { items: [{ type: dep50.item_type, id: dep50.item_id }] });
    expect(bad.status).toBe(400);
    const ok = await asC.post(`/api/treasury/lines/${card.id}/match`, {
      items: [{ type: dep50.item_type, id: dep50.item_id }],
      adjustments: [{ account_id: acc.expenses, amount: -1, description: 'Comisión tarjeta' }],
    });
    expect(ok.status).toBe(201);
    expect(ok.body.entry_id).toBeTruthy();
    expect((await asC.post(`/api/treasury/lines/${fee.id}/post`, { account_id: bankLedger })).status).toBe(400);
    expect((await asC.post(`/api/treasury/lines/${fee.id}/post`, { account_id: acc.expenses, description: 'Mantenimiento de cuenta' })).status).toBe(201);
    // Deshacer y volver a cuadrar deja el asiento reversado y uno nuevo.
    expect((await asC.post(`/api/treasury/lines/${fee.id}/undo`, {})).status).toBe(201);
    expect((await asC.post(`/api/treasury/lines/${fee.id}/post`, { account_id: acc.expenses })).status).toBe(201);
  });

  it('la conciliación cuadra con el depósito en tránsito, se cierra y bloquea el mes', async () => {
    const asC = api(app, c.token);
    const rec = (await asC.get(`/api/treasury/reconciliation?money_account_id=${money}&period=${period}`)).body;
    // Libros: 300 + 50 + 100 − 1 − 2,50 = 446,50. Banco: 346,50. En tránsito: depósito de 100.
    expect(rec).toMatchObject({ statement_balance: 346.5, book_balance: 446.5, pending_book: 100, pending_bank: 0, difference: 0 });
    const closed = await asC.post('/api/treasury/reconciliation/close', { money_account_id: money, period });
    expect(closed.status).toBe(201);
    expect((await asC.post('/api/treasury/lines', { money_account_id: money, line_date: day, amount: 5, description: 'tarde' })).status).toBe(409);
    expect((await asC.post(`/api/treasury/reconciliation/${closed.body.id}/reopen`, { reason: 'Revisión del contador' })).status).toBe(201);
    expect((await asC.post('/api/treasury/lines', { money_account_id: money, line_date: day, amount: 5, description: 'tarde' })).status).toBe(201);
    // La línea manual no trae saldo: sin escribir el saldo real del estado queda una diferencia.
    const after = (await asC.get(`/api/treasury/reconciliation?money_account_id=${money}&period=${period}`)).body;
    expect(after).toMatchObject({ pending_bank: 5, difference: 5 });
    const typed = (await asC.get(`/api/treasury/reconciliation?money_account_id=${money}&period=${period}&statement_balance=351.5`)).body;
    expect(typed.difference).toBe(0);
  });

  it('flujo de caja: saldo de hoy, gastos fijos, escenarios y saldo mínimo', async () => {
    const asC = api(app, c.token);
    expect((await asC.post('/api/treasury/cashflow/recurring', { name: 'Arriendo', direction: 'out', amount: 400, frequency: 'monthly', day_of: 28 })).status).toBe(201);
    expect((await asC.post('/api/treasury/cashflow/adjustments', { name: 'Cobro grande', direction: 'in', amount: 1000, flow_date: day })).status).toBe(201);
    expect((await asC.patch('/api/treasury/cashflow/settings', { min_balance: 5000 })).status).toBe(200);
    const w = (await asC.get('/api/treasury/cashflow?mode=week')).body;
    expect(w.buckets).toHaveLength(13);
    // Caja quedó en −450 (depósitos sin ventas) y el banco en 446,50: saldo de hoy −3,50.
    expect(w.opening).toBe(-3.5);
    expect(w.buckets[0].income).toBe(1000);
    expect(w.first_below_min).toBeTruthy();
    const m = (await asC.get('/api/treasury/cashflow?mode=month')).body;
    expect(m.buckets).toHaveLength(6);
    expect(m.flows.filter((f: any) => f.source === 'recurring').length).toBeGreaterThanOrEqual(5);
  });
});
