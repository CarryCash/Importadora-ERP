import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * Reportes (D46): ventas sin IVA con devoluciones y costo de cada lote, inventario valorizado,
 * compras del período y cuentas por antigüedad; cada sección según los permisos del área.
 */

function randomRuc() {
  for (;;) {
    const body = `179${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
    const sum = [4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((t, w, i) => t + Number(body[i]) * w, 0);
    const check = (11 - (sum % 11)) % 11;
    if (check < 10) return `${body}${check}001`;
  }
}
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });

describe('Reportes', () => {
  const MARK = `ZZR${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;
  let branch: string;
  let category: string;
  let product: string;
  let supplier: string;
  let customer: string;

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
    const asA = api(app, a.token);
    // Local propio para que las ventas de otras pruebas no se mezclen.
    branch = (await pool.query(`INSERT INTO branches (company_id, code, name) VALUES ($1, $2, $3) RETURNING id`, [a.companyId, MARK, `${MARK} Local`])).rows[0].id;
    category = (await pool.query(`INSERT INTO product_categories (company_id, name) VALUES ($1, $2) RETURNING id`, [a.companyId, `${MARK} Categoría`])).rows[0].id;
    product = (await pool.query(
      `INSERT INTO products (company_id, name, sku, sale_price, iva_rate, category_id, min_stock, has_expiry) VALUES ($1, $2, $3, 10, 15, $4, 50, true) RETURNING id`,
      [a.companyId, `${MARK} Producto`, `${MARK}-SKU`, category],
    )).rows[0].id;
    const warehouse = (await pool.query(
      `INSERT INTO warehouses (company_id, branch_id, name, code, type, operating_type, is_active) VALUES ($1, $2, $3, $4, 'physical', 'principal', true) RETURNING id`,
      [a.companyId, a.branchId, `${MARK} Bodega`, `${MARK}W`],
    )).rows[0].id;

    // Compra nacional de 20 unidades a $6 (vence en 30 días).
    const s = await asA.post('/api/supplier-admin/suppliers', { supplier_type: 'national', legal_name: `${MARK} Mayorista`, tax_id: randomRuc(), profile: { credit_days: 30 } });
    supplier = s.body.id;
    const r = await asA.post('/api/bodega/receiving/national', {
      supplier_id: supplier, invoice_number: `001-001-${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`, invoice_date: today(), warehouse_id: warehouse,
      lines: [{ product_id: product, quantity: 20, unit_cost: 6, expiration_date: inDays(30) }],
    });
    expect(r.status).toBe(201);
    const batch = (await pool.query('SELECT id FROM product_batches WHERE product_id = $1', [product])).rows[0].id;

    customer = (await pool.query(`INSERT INTO customers (company_id, code, name, identification_number, payment_terms) VALUES ($1, $2, $2, '1710034065', 30) RETURNING id`, [a.companyId, `${MARK} Cliente`])).rows[0].id;
    const sale = async (date: string, qty: number, price: number, discount: number, paid: boolean, customerId: string | null) => {
      const subtotal = qty * price;
      const tax = Math.round(subtotal * (1 - discount / 100) * 15) / 100;
      const total = Math.round((subtotal * (1 - discount / 100) + tax) * 100) / 100;
      const id = (await pool.query(
        `INSERT INTO sales (company_id, branch_id, sale_date, status, subtotal, discount, tax, total_amount, payment_status, customer_id)
         VALUES ($1, $2, $3, 'completed', $4, $5, $6, $7, $8, $9) RETURNING id`,
        [a.companyId, branch, date, subtotal, discount, tax, total, paid ? 'paid' : 'pending', customerId],
      )).rows[0].id;
      await pool.query(
        `INSERT INTO sales_items (sale_id, batch_id, quantity, unit_price, total_amount, tax_rate, tax_amount, input_quantity, unit_code_snapshot, conversion_factor_snapshot, list_unit_price_snapshot, price_currency_snapshot)
         VALUES ($1, $2, $3, $4, $5, 15, $6, $7, 'UND', 1, $4, 'USD')`,
        [id, batch, qty, price, subtotal, tax, qty],
      );
      if (paid) await pool.query(`INSERT INTO sale_payments (sale_id, method, amount) VALUES ($1, 'cash', $2)`, [id, total]);
      return id;
    };
    // Venta 1: 10 u. a $10 con 10 % de descuento → $90 sin IVA, costo $60. Venta 2 (a crédito): 2 u. a $20 → $40, costo $12.
    const sale1 = await sale('2001-06-10', 10, 10, 10, true, null);
    const sale2 = await sale('2001-06-11', 2, 20, 0, false, customer);
    // Su deuda (D47): $46 a 30 días.
    await pool.query(
      `INSERT INTO receivables (company_id, customer_id, sale_id, document_number, document_date, due_date, total) VALUES ($1, $2, $3, $4, '2001-06-11', '2001-07-11', 46)`,
      [a.companyId, customer, sale2, `${MARK}-V2`],
    );
    // Devolución de 2 u. de la venta 1: $20.70 con IVA → $18 sin IVA, costo $12.
    const ret = (await pool.query(
      `INSERT INTO returns (company_id, sale_id, direction, return_number, reason, refund_amount, created_at) VALUES ($1, $2, 'customer', $3, 'Prueba', 20.7, '2001-06-12 12:00') RETURNING id`,
      [a.companyId, sale1, `${MARK}-R`],
    )).rows[0].id;
    await pool.query(`INSERT INTO return_items (return_id, quantity, product_id, batch_id, refund_amount) VALUES ($1, 2, $2, $3, 20.7)`, [ret, product, batch]);
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  const june = `from=2001-06-01&to=2001-06-30`;

  it('ventas: sin IVA, descontadas las devoluciones, con el costo de cada lote y el margen', async () => {
    const res = await api(app, a.token).get(`/api/reports/sales?${june}&group=product&branch_id=${branch}`);
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0]).toMatchObject({ key: product, code: `${MARK}-SKU`, units: 10, gross: 130, returns: 18, net: 112, cost: 60, margin: 52 });
    expect(res.body.totals).toMatchObject({ sales: 2, net: 112, cost: 60, margin: 52, margin_percent: 46.43 });
    expect(res.body.payments).toEqual([{ method: 'Efectivo', total: 103.5, sales: 1 }]);

    const byDay = await api(app, a.token).get(`/api/reports/sales?${june}&group=day&branch_id=${branch}`);
    expect(byDay.body.rows.map((r: { key: string; net: number }) => [r.key, r.net])).toEqual([['2001-06-10', 90], ['2001-06-11', 40], ['2001-06-12', -18]]);
    const byCategory = await api(app, a.token).get(`/api/reports/sales?${june}&group=category&branch_id=${branch}`);
    expect(byCategory.body.rows[0]).toMatchObject({ key: category, label: `${MARK} Categoría`, net: 112 });
    expect((await api(app, a.token).get(`/api/reports/sales?from=2001-06-30&to=2001-06-01`)).status).toBe(400);
  });

  it('inventario: valorizado, bajo el mínimo, por vencer y sin movimiento', async () => {
    const asA = api(app, a.token);
    const valued = await asA.get(`/api/reports/inventory?view=valued&category_id=${category}`);
    expect(valued.body.rows).toEqual([expect.objectContaining({ product_id: product, units: 20, value: 120, unit_cost: 6, last_sale: '2001-06-11' })]);
    const low = await asA.get(`/api/reports/inventory?view=low_stock&category_id=${category}`);
    expect(low.body.rows).toEqual([expect.objectContaining({ product_id: product, min_stock: 50, units: 20, missing: 30 })]);
    const expiring = await asA.get(`/api/reports/inventory?view=expiring&days=60&category_id=${category}`);
    expect(expiring.body.rows).toEqual([expect.objectContaining({ product_id: product, units: 20, days_left: 30 })]);
    expect((await asA.get(`/api/reports/inventory?view=expiring&days=10&category_id=${category}`)).body.rows).toHaveLength(0);
    const still = await asA.get(`/api/reports/inventory?view=no_movement&days=90&category_id=${category}`);
    expect(still.body.rows.map((r: { product_id: string }) => r.product_id)).toEqual([product]);
  });

  it('compras y cuentas: la compra del día, lo que se debe al proveedor y lo que debe el cliente', async () => {
    const asA = api(app, a.token);
    const purchases = await asA.get(`/api/reports/purchases?from=${today()}&to=${today()}&group=supplier`);
    expect(purchases.body.rows.find((r: { key: string }) => r.key === supplier)).toMatchObject({ national: 120, national_documents: 1, national_units: 20, total: 120 });
    const accounts = await asA.get('/api/reports/accounts');
    expect(accounts.body.payables.rows.find((r: { key: string }) => r.key === supplier)).toMatchObject({ total: 138, current: 138 });
    expect(accounts.body.receivables.rows.find((r: { key: string }) => r.key === customer)).toMatchObject({ total: 46, d60_plus: 46 });
    // Otra empresa no ve nada de esto.
    const other = await api(app, b.token).get('/api/reports/accounts');
    expect(other.body.receivables.rows.find((r: { key: string }) => r.key === customer)).toBeUndefined();
  });

  it('cada sección según los permisos del área', async () => {
    const cajero = await createUserWithRole(app, pool, a, 'cajero');
    expect((await api(app, cajero.token).get('/api/reports/access')).status).toBe(403);
    const jefe = await createUserWithRole(app, pool, a, 'jefe_inventario');
    const access = await api(app, jefe.token).get('/api/reports/access');
    expect(access.status).toBe(200);
    expect(access.body.sections).toMatchObject({ inventory: true, sales: false, accounts: false });
    expect((await api(app, jefe.token).get('/api/reports/inventory')).status).toBe(200);
    expect((await api(app, jefe.token).get('/api/reports/sales')).status).toBe(403);
    expect((await api(app, jefe.token).get('/api/reports/accounts')).status).toBe(403);
  });
});
