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
} from './helpers';

/*
 * D61: venta sin conexión parcial. La caja vende con el catálogo guardado y envía la cola al volver
 * la conexión: cada venta se registra una sola vez; lo que no se validó queda «Por revisar» y lo que
 * no se puede registrar queda «No registrada» para el ERP.
 * Precios sin IVA: A $10, B $4 (IVA 15 %). Hay 100 unidades de cada uno.
 */
describe('POS: venta sin conexión (D61)', () => {
  const MARK = `ZZF${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let terminal: string;
  let session: string;
  let productA: string;
  let productB: string;
  let productC: string;

  const admin = () => api(app, a.token);
  const as = (who: { token: string }) => api(app, who.token);
  const queued = (sale: object, charged: number, extra: object = {}) => ({
    client_id: randomUUID(),
    session_id: session,
    offline_number: `${MARK}-SC-${Math.floor(Math.random() * 9999)}`,
    sold_at: new Date().toISOString(),
    charged_total: charged,
    sale,
    ...extra,
  });

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');
    const used = new Set(
      (
        await pool.query(
          'SELECT emission_point FROM pos_terminals WHERE branch_id = $1',
          [a.branchId],
        )
      ).rows.map((r) => r.emission_point),
    );
    const point = Array.from({ length: 999 }, (_, i) =>
      String(i + 1).padStart(3, '0'),
    ).find((p) => !used.has(p));
    terminal = (
      await admin().post('/api/pos/terminals', {
        branch_id: a.branchId,
        code: MARK,
        name: 'Caja sin conexión',
        emission_point: point,
      })
    ).body.id;
    expect(
      (
        await admin().put(`/api/pos/cashiers/${cashier.userId}/assignment`, {
          terminal_id: terminal,
        })
      ).status,
    ).toBe(200);
    const code = `F${randomUUID().slice(0, 6)}`;
    const warehouse = (
      await pool.query(
        `INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`,
        [a.companyId, a.branchId, `${MARK} Bodega`, code],
      )
    ).rows[0].id;
    const location = (
      await pool.query(
        `INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Percha 1', true) RETURNING id`,
        [a.companyId, warehouse, `${code}-A1`],
      )
    ).rows[0].id;
    const product = async (name: string, price: number) => {
      const id = (
        await pool.query(
          `INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, $4, 15) RETURNING id`,
          [a.companyId, `${MARK} ${name}`, `${MARK}-${name}`, price],
        )
      ).rows[0].id;
      const batch = (
        await pool.query(
          `INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 1) RETURNING id`,
          [id, `L-${MARK}-${name}`],
        )
      ).rows[0].id;
      await pool.query(
        `INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 100, 'available')`,
        [batch, warehouse, location],
      );
      return id as string;
    };
    productA = await product('A', 10);
    productB = await product('B', 4);
    productC = await product('C', 5);
    const opened = await as(cashier).post('/api/pos/sessions', {
      terminal_id: terminal,
      opening_float: 100,
    });
    expect(opened.status).toBe(201);
    session = (await as(cashier).get('/api/pos/sessions/current')).body.session
      .id;
  });

  afterAll(async () => {
    await pool
      ?.query(
        'UPDATE pos_settings SET offline_enabled = true WHERE company_id = $1',
        [a?.companyId],
      )
      .catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('la caja descarga el catálogo sin costos y el admin puede apagar el modo sin conexión', async () => {
    const res = await as(cashier).get('/api/pos/offline/catalog');
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    const a1 = res.body.products.find((p: any) => p.id === productA);
    expect(a1).toMatchObject({ sale_price: 10, iva_rate: 15, available: 100 });
    expect(a1.unit_cost).toBeUndefined();

    const off = await admin().patch('/api/pos/settings', {
      offline_enabled: false,
      offline_max_amount: 150,
      offline_catalog_hours: 12,
    });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({
      offline_enabled: false,
      offline_max_amount: 150,
      offline_catalog_hours: 12,
    });
    expect(
      (await as(cashier).get('/api/pos/offline/catalog')).body.enabled,
    ).toBe(false);
    expect(
      (await admin().patch('/api/pos/settings', { offline_catalog_hours: 0 }))
        .status,
    ).toBe(400);
    await admin().patch('/api/pos/settings', { offline_enabled: true });
  });

  it('una venta de la cola se registra una sola vez y su ticket trae el número provisional', async () => {
    const body = queued(
      {
        items: [
          { product_id: productA, quantity: 2, discount: 0, unit_price: 10 },
        ],
        customer_id: null,
        discount: 0,
        payments: [{ method: 'cash', amount: 23, tendered_amount: 30 }],
      },
      23,
    );
    const first = await as(cashier).post('/api/pos/offline/sales', body);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ status: 'synced', issues: [] });
    expect(first.body.sale_number).toBeTruthy();
    const again = await as(cashier).post('/api/pos/offline/sales', body);
    expect(again.body.sale_id).toBe(first.body.sale_id);
    const count = await pool.query(
      'SELECT COUNT(*)::int n FROM pos_offline_sales WHERE client_id = $1',
      [body.client_id],
    );
    expect(count.rows[0].n).toBe(1);
    const ticket = await as(cashier).get(
      `/api/pos/sales/${first.body.sale_id}`,
    );
    expect(ticket.body.offline_number).toBe(body.offline_number);
    expect(Number(ticket.body.total_amount)).toBe(23);
  });

  it('lo que la caja no pudo validar se registra igual y queda por revisar', async () => {
    // A con precio cambiado a $8 y 50 % de descuento; B 150 u. (solo hay 100).
    // Neto: 4 + 600 = 604; IVA 90.60; total 694.60.
    const body = queued(
      {
        items: [
          { product_id: productA, quantity: 1, discount: 50, unit_price: 8 },
          { product_id: productB, quantity: 150, discount: 0, unit_price: 4 },
        ],
        customer_id: null,
        discount: 0,
        payments: [{ method: 'cash', amount: 694.6 }],
      },
      694.6,
    );
    const res = await as(cashier).post('/api/pos/offline/sales', body);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('review');
    const text = res.body.issues.join(' | ');
    expect(text).toMatch(/Precios/);
    // El límite del cajero depende de su puesto en la empresa de prueba.
    const limit = (await as(cashier).get('/api/pos/settings')).body
      .my_discount_limit;
    if (limit < 50) expect(text).toMatch(/Descuento de 50 %/);
    expect(text).toMatch(/Sin stock/);
    expect(text).toMatch(/Consumidor final/);
    const shortage = await pool.query(
      `SELECT SUM(quantity)::float q FROM pos_stock_shortages WHERE sale_id = $1 AND status = 'pending'`,
      [res.body.sale_id],
    );
    expect(shortage.rows[0].q).toBe(50);

    const list = await admin().get('/api/pos/offline/sales?status=review');
    expect(
      list.body.rows.some((r: any) => r.offline_number === body.offline_number),
    ).toBe(true);
    const row = list.body.rows.find(
      (r: any) => r.offline_number === body.offline_number,
    );
    const reviewed = await admin().post(
      `/api/pos/offline/sales/${row.id}/review`,
      { note: 'Precio de feria autorizado' },
    );
    expect(reviewed.body.status).toBe('reviewed');
  });

  it('si se cobró unos centavos de más, el pago se ajusta al total', async () => {
    const res = await as(cashier).post(
      '/api/pos/offline/sales',
      queued(
        {
          items: [
            { product_id: productA, quantity: 1, discount: 0, unit_price: 10 },
          ],
          customer_id: null,
          discount: 0,
          payments: [{ method: 'cash', amount: 11.52, tendered_amount: 20 }],
        },
        11.52,
      ),
    );
    expect(res.body.status).toBe('synced');
    const paid = await pool.query(
      'SELECT SUM(amount)::float t FROM sale_payments WHERE sale_id = $1',
      [res.body.sale_id],
    );
    expect(paid.rows[0].t).toBe(11.5);
  });

  it('lo que no se puede registrar queda «No registrada»: se registra desde el ERP o se descarta con motivo', async () => {
    // Producto archivado mientras la caja estaba sin conexión.
    await pool.query('UPDATE products SET archived_at = now() WHERE id = $1', [
      productC,
    ]);
    const body = queued(
      {
        items: [
          { product_id: productC, quantity: 1, discount: 0, unit_price: 5 },
        ],
        customer_id: null,
        discount: 0,
        payments: [{ method: 'cash', amount: 5.75 }],
      },
      5.75,
    );
    const res = await as(cashier).post('/api/pos/offline/sales', body);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('failed');
    expect(res.body.error).toMatch(/archivado/);
    const pending = await admin().get('/api/pos/offline/sales');
    const row = pending.body.rows.find(
      (r: any) => r.offline_number === body.offline_number,
    );
    expect(row.status).toBe('failed');
    expect(pending.body.counts.failed).toBeGreaterThanOrEqual(1);
    const detail = await admin().get(`/api/pos/offline/sales/${row.id}`);
    expect(detail.body.items[0]).toMatchObject({ quantity: 1, unit_price: 5 });

    // Sigue archivado: registrarla falla y sigue pendiente.
    expect(
      (await admin().post(`/api/pos/offline/sales/${row.id}/retry`)).status,
    ).toBe(400);
    await pool.query('UPDATE products SET archived_at = NULL WHERE id = $1', [
      productC,
    ]);
    const retried = await admin().post(
      `/api/pos/offline/sales/${row.id}/retry`,
    );
    expect(retried.status).toBe(201);
    expect(retried.body.sale_number).toBeTruthy();
    const after = await pool.query(
      'SELECT status, sale_id, attempts FROM pos_offline_sales WHERE id = $1',
      [row.id],
    );
    expect(after.rows[0]).toMatchObject({ status: 'review', attempts: 3 });

    // Pago con vale: no se permite sin conexión → No registrada → se descarta con motivo.
    const bad = queued(
      {
        items: [
          { product_id: productA, quantity: 1, discount: 0, unit_price: 10 },
        ],
        customer_id: null,
        discount: 0,
        payments: [{ method: 'credit_note', amount: 11.5 }],
      },
      11.5,
    );
    const failed = await as(cashier).post('/api/pos/offline/sales', bad);
    expect(failed.body.status).toBe('failed');
    const id = (
      await pool.query(
        'SELECT id FROM pos_offline_sales WHERE client_id = $1',
        [bad.client_id],
      )
    ).rows[0].id;
    expect(
      (
        await admin().post(`/api/pos/offline/sales/${id}/discard`, {
          reason: 'no',
        })
      ).status,
    ).toBe(400);
    const discarded = await admin().post(
      `/api/pos/offline/sales/${id}/discard`,
      { reason: 'El cliente pagó en efectivo; se registró a mano' },
    );
    expect(discarded.body.status).toBe('discarded');
    // Reenviarla no la registra de nuevo.
    expect(
      (await as(cashier).post('/api/pos/offline/sales', bad)).body.status,
    ).toBe('discarded');
  });

  it('el cajero no ve la revisión del ERP ni registra ventas de otra caja', async () => {
    expect((await as(cashier).get('/api/pos/offline/sales')).status).toBe(403);
    const other = await as(cashier).post(
      '/api/pos/offline/sales',
      queued(
        {
          items: [
            { product_id: productA, quantity: 1, discount: 0, unit_price: 10 },
          ],
          customer_id: null,
          discount: 0,
          payments: [{ method: 'cash', amount: 11.5 }],
        },
        11.5,
        { session_id: randomUUID() },
      ),
    );
    expect(other.body.status).toBe('failed');
  });
});
