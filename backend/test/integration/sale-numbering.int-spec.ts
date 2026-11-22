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
 * D16 — Numeración de ventas por empresa, sucursal y año (Etapa 2.1).
 * Ver docs/pos/DISENO_POS.md §2.
 */
describe('Numeración de ventas (D16)', () => {
  const MARK = `ZZN${randomUUID().slice(0, 8)}`;
  const FORMAT = /^VTA-[A-Z0-9]{1,12}-\d{4}-\d{6}$/;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;
  let productA: string;
  let productB: string;

  /** Producto con stock disponible en una bodega física de la sucursal de la empresa. */
  const seedSellableProduct = async (company: TestCompany, units: number) => {
    const code = `N${randomUUID().slice(0, 6)}`;
    const warehouse = await pool.query(
      `INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`,
      [company.companyId, company.branchId, `${MARK} Bodega`, code],
    );
    const location = await pool.query(
      `INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Predeterminada', true) RETURNING id`,
      [company.companyId, warehouse.rows[0].id, `${code}-DEF`],
    );
    const product = await pool.query(
      `INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, 15) RETURNING id`,
      [company.companyId, `${MARK} Producto`, `${MARK}-${randomUUID().slice(0, 6)}`],
    );
    const batch = await pool.query(
      `INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2030-01-01', 4) RETURNING id`,
      [product.rows[0].id, `L-${randomUUID().slice(0, 8)}`],
    );
    await pool.query(
      `INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, $4, 'available')`,
      [batch.rows[0].id, warehouse.rows[0].id, location.rows[0].id, units],
    );
    return product.rows[0].id as string;
  };

  const lastSequence = async (company: TestCompany) =>
    Number(
      (
        await pool.query(
          'SELECT COALESCE(MAX(last_sequence), 0) n FROM sale_number_sequences WHERE company_id = $1',
          [company.companyId],
        )
      ).rows[0].n,
    );

  const sell = (company: TestCompany, productId: string) =>
    api(app, company.token).post('/api/sales', { items: [{ product_id: productId, quantity: 1 }] });

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
    productA = await seedSellableProduct(a, 20);
    productB = await seedSellableProduct(b, 5);
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('ventas simultáneas reciben números distintos y consecutivos, sin fallar', async () => {
    const before = await lastSequence(a);
    const responses = await Promise.all(Array.from({ length: 8 }, () => sell(a, productA)));

    expect(responses.map((response) => response.status)).toEqual(Array(8).fill(201));
    const numbers = responses.map((response) => response.body.sale_number as string);
    numbers.forEach((number) => expect(number).toMatch(FORMAT));
    expect(new Set(numbers).size).toBe(8);

    const sequences = numbers.map((number) => Number(number.slice(-6))).sort((x, y) => x - y);
    expect(sequences).toEqual(Array.from({ length: 8 }, (_, i) => before + i + 1));
    expect(await lastSequence(a)).toBe(before + 8);
  });

  it('cada empresa tiene su propia serie: las ventas de A no mueven la de B', async () => {
    const beforeA = await lastSequence(a);
    const beforeB = await lastSequence(b);

    const saleB = await sell(b, productB);
    expect(saleB.status).toBe(201);
    expect(saleB.body.sale_number).toMatch(FORMAT);
    expect(Number(saleB.body.sale_number.slice(-6))).toBe(beforeB + 1);

    expect(await lastSequence(a)).toBe(beforeA);
    expect(await lastSequence(b)).toBe(beforeB + 1);
  });

  it('sin fecha en la petición, la venta usa la fecha de negocio de la empresa (America/Guayaquil)', async () => {
    const response = await sell(a, productA);
    expect(response.status).toBe(201);
    const row = await pool.query(
      `SELECT to_char(s.sale_date, 'YYYY-MM-DD') sale_date,
              to_char((NOW() AT TIME ZONE c.timezone)::date, 'YYYY-MM-DD') today,
              s.sale_number
       FROM sales s JOIN companies c ON c.id = s.company_id WHERE s.id = $1`,
      [response.body.sale_id],
    );
    expect(row.rows[0].sale_date).toBe(row.rows[0].today);
    expect(row.rows[0].sale_number).toContain(`-${row.rows[0].today.slice(0, 4)}-`);
  });

  it('el número es único por empresa (restricción en base de datos)', async () => {
    const number = `VTA-T-${MARK}`;
    const insert = (company: TestCompany) =>
      pool.query(
        `INSERT INTO sales (company_id, branch_id, sale_number, sale_date, status, total_amount) VALUES ($1, $2, $3, CURRENT_DATE, 'completed', 1)`,
        [company.companyId, company.branchId, number],
      );
    await insert(a);
    await expect(insert(a)).rejects.toThrow(/sales_company_sale_number_key/);
    // El mismo número en otra empresa no choca (antes la restricción era global).
    await expect(insert(b)).resolves.toBeDefined();
  });
});
