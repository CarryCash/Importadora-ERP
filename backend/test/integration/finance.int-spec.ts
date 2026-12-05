import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * Finanzas, etapa 1 (D44): las deudas se crean solas desde compras nacionales, importaciones y sus
 * gastos, y gastos del negocio; se pagan con abonos; y el resumen de un período cuadra.
 */

function randomRuc() {
  for (;;) {
    const body = `179${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
    const sum = [4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((t, w, i) => t + Number(body[i]) * w, 0);
    const check = (11 - (sum % 11)) % 11;
    if (check < 10) return `${body}${check}001`;
  }
}
const invoice = () => `001-001-${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
const addDays = (date: string, days: number) => new Date(new Date(`${date}T12:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });

describe('Finanzas', () => {
  const MARK = `ZZF${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;
  let warehouse: string;
  let product: string;

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
    warehouse = (await pool.query(
      `INSERT INTO warehouses (company_id, branch_id, name, code, type, operating_type, is_active) VALUES ($1, $2, $3, $4, 'physical', 'principal', true) RETURNING id`,
      [a.companyId, a.branchId, `${MARK} Bodega`, `${MARK}W`],
    )).rows[0].id;
    product = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, 15) RETURNING id`, [a.companyId, `${MARK} Producto`, `${MARK}-SKU`])).rows[0].id;
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  const payable = async (sourceType: string, sourceId: string) =>
    (await pool.query('SELECT id, total, paid_amount, status, due_date::text due FROM payables WHERE source_type = $1 AND source_id = $2', [sourceType, sourceId])).rows[0];

  it('una compra nacional crea su deuda con IVA y vence según los días de crédito; se paga con abonos', async () => {
    const asA = api(app, a.token);
    const s = await asA.post('/api/supplier-admin/suppliers', { supplier_type: 'national', legal_name: `${MARK} Mayorista`, tax_id: randomRuc(), profile: { credit_days: 30 } });
    expect(s.status).toBe(201);
    const date = today();
    const r = await asA.post('/api/bodega/receiving/national', { supplier_id: s.body.id, invoice_number: invoice(), invoice_date: date, warehouse_id: warehouse, lines: [{ product_id: product, quantity: 10, unit_cost: 10 }] });
    expect(r.status).toBe(201);
    const debt = await payable('purchase', r.body.id);
    expect(debt).toMatchObject({ total: '115.00', status: 'open', due: addDays(date, 30) });

    expect((await asA.post(`/api/finance/payables/${debt.id}/payments`, { amount: 50, method: 'transfer' })).status).toBe(400); // sin comprobante
    expect((await asA.post(`/api/finance/payables/${debt.id}/payments`, { amount: 500, method: 'cash' })).status).toBe(409);
    const partial = await asA.post(`/api/finance/payables/${debt.id}/payments`, { amount: 50, method: 'transfer', reference: 'TRF-1' });
    expect(partial.status).toBe(201);
    expect(partial.body).toMatchObject({ status: 'partial', balance: 65 });
    const rest = await asA.post(`/api/finance/payables/${debt.id}/payments`, { amount: 65, method: 'cash' });
    expect(rest.body).toMatchObject({ status: 'paid', balance: 0 });

    const voided = await asA.post(`/api/finance/payments/${rest.body.payment_id}/void`, { reason: 'Pago repetido por error' });
    expect(voided.body).toMatchObject({ status: 'partial', balance: 65 });
    expect((await api(app, b.token).get(`/api/finance/payables/${debt.id}`)).status).toBe(404);
  });

  it('la importación debe la factura del exterior; su gasto también; con anticipo ya no se anula', async () => {
    const asA = api(app, a.token);
    const sup = await asA.post('/api/supplier-admin/suppliers', { supplier_type: 'international', legal_name: `${MARK} Factory`, country: 'China' });
    const imp = await asA.post('/api/imports', { supplier_id: sup.body.id, import_date: today(), incoterm: 'FOB', items: [{ product_id: product, quantity: 10, fob_unit_price: 20 }] });
    expect(imp.status).toBe(201);
    const id = imp.body.id as string;
    expect(await payable('import', id)).toMatchObject({ total: '200.00', status: 'open' });

    // Reliquidación con otro precio: la deuda cambia.
    const items = (await asA.get(`/api/imports/${id}`)).body.items as Array<{ id: string }>;
    expect((await asA.put(`/api/imports/${id}/liquidation`, { items: [{ id: items[0].id, fob_unit_price: 25 }] })).status).toBe(200);
    expect((await payable('import', id)).total).toBe('250.00');

    // Gasto de importación: su deuda; al quitarlo, la deuda se anula.
    const cost = await asA.post(`/api/import-admin/imports/${id}/costs`, { concept: 'customs_broker', amount: 100, iva_rate: 15, supplier_name: 'Agente XYZ' });
    expect(cost.status).toBe(201);
    const costId = cost.body.costs[0].id as string;
    expect(await payable('import_cost', costId)).toMatchObject({ total: '115.00', status: 'open' });
    expect((await asA.post(`/api/import-admin/imports/${id}/costs/${costId}/remove`, {})).status).toBe(201);
    expect((await payable('import_cost', costId)).status).toBe('void');

    // Anticipo al proveedor: la importación ya no se puede anular.
    const debt = await payable('import', id);
    expect((await asA.post(`/api/finance/payables/${debt.id}/payments`, { amount: 75, method: 'transfer', reference: 'SWIFT-1' })).status).toBe(201);
    const cancel = await asA.post(`/api/import-admin/imports/${id}/cancel`, { reason: 'Proveedor no despachó' });
    expect(cancel.status).toBe(409);
    expect(cancel.body.message).toMatch(/ya tiene pagos/);
  });

  it('los gastos del negocio quedan pagados o por pagar; el resumen del período cuadra', async () => {
    const asA = api(app, a.token);
    const day = '2001-03-15';
    // La empresa de prueba se reutiliza: se compara el resumen antes y después.
    const before = (await asA.get(`/api/finance/summary?from=${day}&to=${day}`)).body;
    const paid = await asA.post('/api/finance/expenses', { date: day, category: 'rent', description: 'Arriendo de bodega', amount: 400, iva_rate: 15, supplier_name: 'Inmobiliaria', paid_now: true, payment_method: 'transfer', payment_reference: 'TRF-9' });
    expect(paid.status).toBe(201);
    expect(await payable('expense', paid.body.id)).toMatchObject({ total: '460.00', status: 'paid' });
    const onCredit = await asA.post('/api/finance/expenses', { date: day, category: 'utilities', description: 'Luz', amount: 100, iva_rate: 0, paid_now: false, due_date: '2001-04-15' });
    expect(await payable('expense', onCredit.body.id)).toMatchObject({ total: '100.00', status: 'open', due: '2001-04-15' });

    // Con pagos no se anula; sin pagos sí.
    expect((await asA.post(`/api/finance/expenses/${paid.body.id}/void`, { reason: 'Registrado dos veces' })).status).toBe(409);
    const voided = await asA.post(`/api/finance/expenses/${onCredit.body.id}/void`, { reason: 'Registrado dos veces' });
    expect(voided.status).toBe(201);
    expect((await payable('expense', onCredit.body.id)).status).toBe('void');

    const summary = await asA.get(`/api/finance/summary?from=${day}&to=${day}`);
    expect(summary.status).toBe(200);
    const after = summary.body;
    const r2 = (n: number) => Math.round(n * 100) / 100;
    expect(r2(after.expenses - before.expenses)).toBe(400);
    expect(r2(after.net_profit - before.net_profit)).toBe(-400);
    expect(r2(after.paid_in_period - before.paid_in_period)).toBe(460);
    expect(r2(after.iva.purchases - before.iva.purchases)).toBe(60);
    const rent = (x: { expenses_by_category: Array<{ category: string; total: number }> }) => x.expenses_by_category.find((c) => c.category === 'rent')?.total ?? 0;
    expect(r2(rent(after) - rent(before))).toBe(400);
  });

  it('el acceso lo dan los permisos: el contador ve y registra, el cajero no', async () => {
    const contador = await createUserWithRole(app, pool, a, 'contador');
    const cajero = await createUserWithRole(app, pool, a, 'cajero');
    expect((await api(app, contador.token).get('/api/finance/summary')).status).toBe(200);
    expect((await api(app, contador.token).get('/api/finance/payables?view=overdue')).status).toBe(200);
    expect((await api(app, cajero.token).get('/api/finance/summary')).status).toBe(403);
    // Jefe de inventario no tenía Finanzas: ahora tampoco, pero ya no es por una lista fija sino por su rol.
    const jefe = await createUserWithRole(app, pool, a, 'jefe_inventario');
    expect((await api(app, jefe.token).get('/api/finance/expenses')).status).toBe(403);
  });
});
