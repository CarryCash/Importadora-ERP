import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import request from 'supertest';
import {
  api,
  createPool,
  createTestApp,
  createUserWithRole,
  setupFreshCompany,
  TestCompany,
} from '../integration/helpers';

/*
 * Prueba de carga del POS (D63, fase H). Corre solo contra importadora_test (setup-env lo exige) y en
 * una empresa nueva, para no mezclar datos con las demás pruebas:
 *   npm run test:load                      (LOAD_LABEL=antes|despues para guardar el resultado)
 * Pasos:
 *   1. Catálogo de LOAD_PRODUCTS productos (5000) con stock.
 *   2. LOAD_SALES ventas reales por la API (200) con LOAD_CONCURRENCY pedidos a la vez (8) en 4 cajas.
 *   3. Historial: esas ventas se copian LOAD_COPIES veces (100 → ~20 000 ventas en 90 días).
 *   4. Mide 20 veces cada consulta de la caja y del ERP (p50 / p95 / máx.).
 * El resultado queda en test/load/results/<etiqueta>.json y se imprime en la consola.
 */
const N_PRODUCTS = Number(process.env.LOAD_PRODUCTS ?? 5000);
const N_SALES = Number(process.env.LOAD_SALES ?? 200);
const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY ?? 8);
const COPIES = Number(process.env.LOAD_COPIES ?? 100);
const RUNS = 20;
const LABEL = process.env.LOAD_LABEL ?? 'ultimo';

const pct = (values: number[], p: number) => {
  const sorted = [...values].sort((x, y) => x - y);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]);
};
const stats = (values: number[]) => ({ n: values.length, p50: pct(values, 50), p95: pct(values, 95), max: Math.round(Math.max(...values)) });

describe('POS: carga (D63)', () => {
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  const cashiers: Array<{ userId: string; token: string }> = [];
  const result: Record<string, unknown> = { label: LABEL, products: N_PRODUCTS, api_sales: N_SALES, concurrency: CONCURRENCY };

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    a = await setupFreshCompany(app, pool, 'carga');
    // Ventas a consumidor final de cualquier monto (la carga no identifica clientes).
    expect((await api(app, a.token).patch('/api/pos/settings', { final_consumer_max_amount: 1000000 })).status).toBe(200);
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('carga el catálogo, vende en paralelo, arma el historial y mide', async () => {
    const t0 = Date.now();
    // ─── 1. Catálogo ────────────────────────────────────────────────────
    const code = `LD${randomUUID().slice(0, 5)}`;
    const warehouse = (
      await pool.query(`INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, 'Bodega carga', $3, 'physical') RETURNING id`, [a.companyId, a.branchId, code])
    ).rows[0].id;
    const location = (
      await pool.query(`INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Percha', true) RETURNING id`, [a.companyId, warehouse, `${code}-A1`])
    ).rows[0].id;
    await pool.query(
      `INSERT INTO products (company_id, name, sku, barcode, sale_price, iva_rate)
       SELECT $1,
              (ARRAY['Tornillo','Cable','Foco','Tubo','Llave','Martillo','Pintura','Cinta','Brocha','Taladro'])[1 + g % 10] || ' ' ||
              (ARRAY['acero','cobre','PVC','LED','blanco','negro','rojo','3/8','1/2','galvanizado'])[1 + (g / 10) % 10] || ' ' || g,
              'LD-' || g, '789' || lpad(g::text, 10, '0'), 1 + g % 50, 15
       FROM generate_series(1, $2::int) g`,
      [a.companyId, N_PRODUCTS],
    );
    await pool.query(
      `INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost)
       SELECT id, 'LB-' || sku, '2099-12-31', sale_price * 0.6 FROM products WHERE company_id = $1`,
      [a.companyId],
    );
    await pool.query(
      `INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status)
       SELECT b.id, $2, $3, 100000, 'available' FROM product_batches b JOIN products p ON p.id = b.product_id WHERE p.company_id = $1`,
      [a.companyId, warehouse, location],
    );
    const products = (await pool.query(`SELECT id, sale_price::float price FROM products WHERE company_id = $1`, [a.companyId])).rows as Array<{ id: string; price: number }>;
    result.seed_catalog_ms = Date.now() - t0;

    // ─── 2. Ventas reales en paralelo ───────────────────────────────────
    for (let i = 0; i < 4; i++) {
      const cashier = await createUserWithRole(app, pool, a, 'cajero');
      const terminal = (await api(app, a.token).post('/api/pos/terminals', { branch_id: a.branchId, code: `C0${i + 1}`, name: `Caja ${i + 1}`, emission_point: String(i + 1).padStart(3, '0') })).body.id;
      await api(app, a.token).put(`/api/pos/cashiers/${cashier.userId}/assignment`, { terminal_id: terminal });
      expect((await api(app, cashier.token).post('/api/pos/sessions', { terminal_id: terminal, opening_float: 100 })).status).toBe(201);
      cashiers.push(cashier);
    }
    const saleTimes: number[] = [];
    const errors: Record<string, number> = {};
    let next = 0;
    const started = Date.now();
    const worker = async (w: number) => {
      while (next < N_SALES) {
        next++;
        const lines = Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => ({ p: products[Math.floor(Math.random() * products.length)], q: 1 + Math.floor(Math.random() * 3) }));
        const total = lines.reduce((s, l) => s + l.p.price * l.q * 1.15, 0);
        const t = Date.now();
        const res = await request(app.getHttpServer())
          .post('/api/pos/sales')
          .set('Authorization', `Bearer ${cashiers[w % cashiers.length].token}`)
          .set('Idempotency-Key', randomUUID())
          .send({ items: lines.map((l) => ({ product_id: l.p.id, quantity: l.q })), payments: [{ method: 'cash', amount: Math.round(total * 100) / 100, tendered_amount: Math.ceil(total) + 5 }] });
        saleTimes.push(Date.now() - t);
        if (res.status !== 201) errors[`${res.status} ${res.body?.message ?? ''}`.slice(0, 120)] = (errors[`${res.status} ${res.body?.message ?? ''}`.slice(0, 120)] ?? 0) + 1;
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, (_, w) => worker(w)));
    const elapsed = (Date.now() - started) / 1000;
    result.sales = { ...stats(saleTimes), per_second: Math.round((N_SALES / elapsed) * 10) / 10, errors };
    expect(Object.keys(errors)).toEqual([]);
    const dup = await pool.query(`SELECT sale_number FROM sales WHERE company_id = $1 GROUP BY sale_number HAVING COUNT(*) > 1`, [a.companyId]);
    expect(dup.rowCount).toBe(0);

    // ─── 3. Historial (copias de las ventas reales en 90 días) ──────────
    const t1 = Date.now();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `CREATE TEMP TABLE load_map ON COMMIT DROP AS
         SELECT s.id old_id, gen_random_uuid() new_id, g FROM sales s, generate_series(1, $2::int) g WHERE s.company_id = $1`,
        [a.companyId, COPIES],
      );
      await client.query(
        `INSERT INTO sales SELECT (jsonb_populate_record(NULL::sales, to_jsonb(s) || jsonb_build_object(
           'id', m.new_id, 'sale_number', s.sale_number || '-H' || m.g, 'receipt_number', NULL,
           'sale_date', (s.sale_date - (m.g % 90))::text,
           'created_at', (s.created_at - make_interval(days => m.g % 90, hours => (m.g * 7) % 10))::text))).*
         FROM sales s JOIN load_map m ON m.old_id = s.id`,
      );
      await client.query(
        `INSERT INTO sales_items SELECT (jsonb_populate_record(NULL::sales_items, to_jsonb(si) || jsonb_build_object('id', gen_random_uuid(), 'sale_id', m.new_id))).*
         FROM sales_items si JOIN load_map m ON m.old_id = si.sale_id`,
      );
      await client.query(
        `INSERT INTO sale_payments SELECT (jsonb_populate_record(NULL::sale_payments, to_jsonb(sp) || jsonb_build_object('id', gen_random_uuid(), 'sale_id', m.new_id))).*
         FROM sale_payments sp JOIN load_map m ON m.old_id = sp.sale_id`,
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    await pool.query('ANALYZE sales; ANALYZE sales_items; ANALYZE sale_payments; ANALYZE products; ANALYZE product_batches; ANALYZE inventory');
    result.history_sales = Number((await pool.query('SELECT COUNT(*) n FROM sales WHERE company_id = $1', [a.companyId])).rows[0].n);
    result.seed_history_ms = Date.now() - t1;

    // ─── 4. Mediciones ──────────────────────────────────────────────────
    const today = (await pool.query(`SELECT to_char((now() AT TIME ZONE 'America/Guayaquil')::date, 'YYYY-MM-DD') d`)).rows[0].d;
    const monthAgo = (await pool.query(`SELECT to_char((now() AT TIME ZONE 'America/Guayaquil')::date - 29, 'YYYY-MM-DD') d`)).rows[0].d;
    const anySale = (await pool.query(`SELECT id FROM sales WHERE company_id = $1 AND cash_session_id IS NOT NULL LIMIT 1`, [a.companyId])).rows[0].id;
    const cashier = cashiers[0];
    const checks: Array<[string, string, string]> = [
      ['caja · buscar por texto', cashier.token, '/api/pos/catalog?q=tornillo%20acero'],
      ['caja · buscar por código de barras', cashier.token, `/api/pos/catalog?q=789${'1234'.padStart(10, '0')}`],
      ['caja · ticket de una venta', cashier.token, `/api/pos/sales/${anySale}`],
      ['caja · catálogo sin conexión', cashier.token, '/api/pos/offline/catalog'],
      ['erp · ventas del día', a.token, `/api/pos/sales?from=${today}&to=${today}`],
      ['erp · reportes de caja (30 días)', a.token, `/api/pos/cash-reports?from=${monthAgo}&to=${today}`],
      ['erp · tablero (hoy)', a.token, '/api/pos/dashboard'],
      ['erp · tablero (30 días)', a.token, `/api/pos/dashboard?from=${monthAgo}&to=${today}`],
    ];
    const timings: Record<string, ReturnType<typeof stats>> = {};
    for (const [name, token, path] of checks) {
      const times: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        const t = Date.now();
        const res = await request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${token}`);
        times.push(Date.now() - t);
        expect(res.status).toBe(200);
      }
      timings[name] = stats(times.slice(2)); // las 2 primeras calientan la caché
    }
    result.endpoints = timings;

    const dir = resolve(__dirname, 'results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, `${LABEL}.json`), JSON.stringify({ ...result, at: new Date().toISOString() }, null, 2));
    console.log(`\nCarga del POS (${LABEL})\n${JSON.stringify(result, null, 2)}`);
  });
});
