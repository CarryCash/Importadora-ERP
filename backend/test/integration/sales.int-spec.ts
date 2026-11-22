import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import {
  api,
  createPool,
  createTestApp,
  setupTwoCompanies,
  TestCompany,
} from './helpers';

/*
 * Módulo de Ventas: rutas y aislamiento entre empresas.
 * Se revisa antes de la Etapa 2 porque el POS se construye sobre él.
 */
describe('Ventas', () => {
  const MARK = `ZZV${randomUUID().slice(0, 8)}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;
  let saleB: string;
  let productA: string;
  let customerA: string;

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));

    const asA = api(app, a.token);
    const product = await asA.post('/api/products', {
      name: `${MARK} Producto A`,
      sku: `${MARK}-A`,
      sale_price: 10,
    });
    productA = product.body.id;
    const customer = await asA.post('/api/customers', {
      name: `${MARK} Cliente A`,
      customer_type: 'natural',
      identification_type: 'cedula',
    });
    customerA = customer.body.id;

    const sale = await pool.query<{ id: string }>(
      `INSERT INTO sales (company_id, branch_id, sale_date, status, total_amount, payment_status, notes)
       VALUES ($1, $2, CURRENT_DATE, 'completed', 50, 'pending', $3) RETURNING id`,
      [b.companyId, b.branchId, `${MARK} Venta B`],
    );
    saleB = sale.rows[0].id;
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  describe('rutas', () => {
    // Antes respondían 500: GET /api/sales/:id capturaba "quotes" y "returns" como id.
    it.each([
      '/api/sales/quotes',
      '/api/sales/returns',
      '/api/sales/summary',
      '/api/sales',
    ])('%s responde 200', async (path) => {
      const response = await api(app, a.token).get(path);
      expect(response.status).toBe(200);
    });

    it('un id que no es UUID responde 400 (no 500)', async () => {
      const response = await api(app, a.token).get('/api/sales/no-es-un-uuid');
      expect(response.status).toBe(400);
    });
  });

  describe('aislamiento', () => {
    it('A no puede ver una venta de B', async () => {
      const response = await api(app, a.token).get(`/api/sales/${saleB}`);
      expect(response.status).toBe(404);
    });

    it('A no puede anular una venta de B', async () => {
      const response = await api(app, a.token).patch(
        `/api/sales/${saleB}/cancel`,
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      const row = await pool.query<{ status: string }>(
        'SELECT status FROM sales WHERE id = $1',
        [saleB],
      );
      expect(row.rows[0].status).toBe('completed');
    });

    it('A no puede registrar pagos en una venta de B', async () => {
      const response = await api(app, a.token).post(
        `/api/sales/${saleB}/payments`,
        {
          amount: 50,
          method: 'cash',
        },
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      const payments = await pool.query<{ count: string }>(
        'SELECT COUNT(*) FROM sale_payments WHERE sale_id = $1',
        [saleB],
      );
      expect(Number(payments.rows[0].count)).toBe(0);
    });

    it('B no puede cotizar un producto de A', async () => {
      const response = await api(app, b.token).post('/api/sales/quotes', {
        items: [{ product_id: productA, quantity: 1 }],
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });

    it('B no puede vender a un cliente de A', async () => {
      const response = await api(app, b.token).post('/api/sales', {
        customer_id: customerA,
        items: [{ product_id: productA, quantity: 1 }],
        payments: [{ method: 'cash', amount: 10 }],
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });
  });
});
