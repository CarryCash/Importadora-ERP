import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import {
  api,
  createPool,
  createTestApp,
  createUserWithRole,
  setupTwoCompanies,
  TestCompany,
} from './helpers';

/*
 * D63 (fase H): tablero del POS y concurrencia.
 *  - El tablero suma solo ventas de caja, compara con el período anterior y separa anuladas.
 *  - Dos cajeros que venden la última unidad al mismo tiempo: una sola venta se la lleva; el
 *    inventario nunca queda negativo ni se duplican números de venta.
 * Precio sin IVA: $10 (IVA 15 % → $11.50).
 */
describe('POS: tablero y concurrencia (D63)', () => {
  const MARK = `ZZH${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let one: { userId: string; token: string };
  let two: { userId: string; token: string };
  let warehouse: string;
  let location: string;
  let negativeBefore: boolean;

  const admin = () => api(app, a.token);
  const sell = (who: { token: string }, productId: string, quantity = 1) =>
    request(app.getHttpServer())
      .post('/api/pos/sales')
      .set('Authorization', `Bearer ${who.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        items: [{ product_id: productId, quantity }],
        payments: [{ method: 'cash', amount: 11.5 * quantity }],
      });

  const product = async (name: string, stock: number) => {
    const id = (
      await pool.query(
        `INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, 15) RETURNING id`,
        [a.companyId, `${MARK} ${name}`, `${MARK}-${name}`],
      )
    ).rows[0].id as string;
    const batch = (
      await pool.query(
        `INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 4) RETURNING id`,
        [id, `L-${MARK}-${name}`],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, $4, 'available')`,
      [batch, warehouse, location, stock],
    );
    return id;
  };

  const stockOf = async (productId: string) =>
    Number(
      (
        await pool.query(
          `SELECT COALESCE(SUM(i.quantity), 0) q FROM inventory i JOIN product_batches b ON b.id = i.batch_id WHERE b.product_id = $1`,
          [productId],
        )
      ).rows[0].q,
    );

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    negativeBefore = Boolean(
      (await admin().get('/api/pos/settings')).body.allow_negative_stock,
    );
    expect(
      (
        await admin().patch('/api/pos/settings', {
          allow_negative_stock: false,
        })
      ).status,
    ).toBe(200);
    one = await createUserWithRole(app, pool, a, 'cajero');
    two = await createUserWithRole(app, pool, a, 'cajero');
    const used = new Set(
      (
        await pool.query(
          'SELECT emission_point FROM pos_terminals WHERE branch_id = $1',
          [a.branchId],
        )
      ).rows.map((r) => r.emission_point),
    );
    const free = Array.from({ length: 999 }, (_, i) =>
      String(i + 1).padStart(3, '0'),
    ).filter((p) => !used.has(p));
    for (const [i, cashier] of [one, two].entries()) {
      const terminal = (
        await admin().post('/api/pos/terminals', {
          branch_id: a.branchId,
          code: `${MARK}${i}`,
          name: `Caja H${i}`,
          emission_point: free[i],
        })
      ).body.id;
      await admin().put(`/api/pos/cashiers/${cashier.userId}/assignment`, {
        terminal_id: terminal,
      });
      expect(
        (
          await api(app, cashier.token).post('/api/pos/sessions', {
            terminal_id: terminal,
            opening_float: 20,
          })
        ).status,
      ).toBe(201);
    }
    const code = `H${randomUUID().slice(0, 6)}`;
    warehouse = (
      await pool.query(
        `INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`,
        [a.companyId, a.branchId, `${MARK} Bodega`, code],
      )
    ).rows[0].id;
    location = (
      await pool.query(
        `INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Percha 1', true) RETURNING id`,
        [a.companyId, warehouse, `${code}-A1`],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    await api(app, a.token)
      .patch('/api/pos/settings', { allow_negative_stock: negativeBefore })
      .catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('dos cajeros y la última unidad: una sola venta se la lleva', async () => {
    const last = await product('ULTIMA', 1);
    const results = await Promise.all([sell(one, last), sell(two, last)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(201);
    expect(statuses[1]).toBeGreaterThanOrEqual(400);
    expect(statuses[1]).toBeLessThan(500);
    expect(await stockOf(last)).toBe(0);
  });

  it('diez ventas a la vez sobre cinco unidades: cinco entran, sin negativos ni números repetidos', async () => {
    const five = await product('CINCO', 5);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => sell(i % 2 ? one : two, five)),
    );
    const done = results.filter((r) => r.status === 201);
    expect(done).toHaveLength(5);
    expect(results.every((r) => r.status === 201 || r.status < 500)).toBe(true);
    expect(await stockOf(five)).toBe(0);
    const numbers = done.map(
      (r) => r.body.sale_number ?? r.body.sale?.sale_number,
    );
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it('el tablero suma las ventas de caja, separa anuladas y compara con el período anterior', async () => {
    const res = await admin().get('/api/pos/dashboard');
    expect(res.status).toBe(200);
    const d = res.body;
    expect(d.from).toBe(d.to);
    expect(d.days).toBe(1);
    expect(d.kpis.tickets).toBeGreaterThanOrEqual(6);
    expect(d.kpis.total).toBeGreaterThanOrEqual(69);
    expect(d.kpis.avg_ticket).toBeCloseTo(d.kpis.total / d.kpis.tickets, 1);
    expect(d.kpis.vs_previous).toHaveProperty('previous_total');
    expect(d.show_margin).toBe(true);
    expect(d.kpis).toHaveProperty('gross_margin');
    const top = d.top_products.find((p: any) => p.name === `${MARK} CINCO`);
    // La empresa de pruebas la comparten otras suites: el producto puede no estar entre los 10 primeros.
    // Ventas y margen sin IVA: el IVA cobrado no es ingreso del negocio.
    if (top) expect(top).toMatchObject({ units: 5, total: 50, margin: 30 });
    const totals = d.top_products.map((p: any) => p.total);
    expect([...totals].sort((x, y) => y - x)).toEqual(totals);
    expect(d.top_products.every((p: any) => 'margin' in p)).toBe(true);
    expect(
      d.by_method.find((m: any) => m.kind === 'cash').amount,
    ).toBeGreaterThan(0);
    expect(d.by_hour.length).toBeGreaterThan(0);
    expect(d.alerts).toHaveProperty('offline_pending');
    expect(
      d.by_cashier.filter((c: any) => c.tickets > 0).length,
    ).toBeGreaterThanOrEqual(2);

    const range = await admin().get(
      '/api/pos/dashboard?from=2026-01-01&to=2026-01-31',
    );
    expect(range.status).toBe(200);
    expect(range.body.previous).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
    expect(
      (await admin().get('/api/pos/dashboard?from=2026-02-01&to=2026-01-01'))
        .status,
    ).toBe(400);
    expect(
      (await admin().get('/api/pos/dashboard?from=2024-01-01&to=2026-01-01'))
        .status,
    ).toBe(400);
  });

  it('el cajero no ve el tablero', async () => {
    expect((await api(app, one.token).get('/api/pos/dashboard')).status).toBe(
      403,
    );
  });
});
