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
 * D59: caja profesional. Cuentas de dinero; forma de pago con cuenta, comisión y cuadre al cierre;
 * el cierre exige declarar lo que se cuadra, guarda la foto por forma de pago y el ERP muestra lo que
 * debe llegar a cada cuenta. La clave de un supervisor solo vale en sus sucursales.
 * Producto: $10 + IVA 15 % = $11.50.
 */
describe('POS: caja profesional (D59)', () => {
  const MARK = `ZZK${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let boss: { userId: string; username: string; password: string };
  let terminal: string;
  let session: string;
  let product: string;
  let account: string;
  let card: string;
  let transfer: string;
  let otherBranch: string;

  const admin = () => api(app, a.token);
  const as = (who: { token: string }) => api(app, who.token);
  const sell = (body: object) =>
    request(app.getHttpServer())
      .post('/api/pos/sales')
      .set('Authorization', `Bearer ${cashier.token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');
    boss = await createUserWithRole(app, pool, a, 'jefe_ventas');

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
        name: 'Caja profesional',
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

    const code = `K${randomUUID().slice(0, 6)}`;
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
    product = (
      await pool.query(
        `INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, 15) RETURNING id`,
        [a.companyId, `${MARK} Producto`, `${MARK}-SKU`],
      )
    ).rows[0].id;
    const batch = (
      await pool.query(
        `INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 4) RETURNING id`,
        [product, `L-${MARK}`],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 100, 'available')`,
      [batch, warehouse, location],
    );
    otherBranch = (
      await pool.query(
        `INSERT INTO branches (company_id, code, name) VALUES ($1, $2, $3) RETURNING id`,
        [a.companyId, MARK.slice(0, 10), `${MARK} Otra sucursal`],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    await pool
      ?.query(
        `UPDATE payment_methods SET is_active = false WHERE company_id = $1 AND name LIKE $2`,
        [a?.companyId, `${MARK}%`],
      )
      .catch(() => undefined);
    await pool
      ?.query(
        `UPDATE money_accounts SET is_active = false WHERE company_id = $1 AND name LIKE $2`,
        [a?.companyId, `${MARK}%`],
      )
      .catch(() => undefined);
    await pool
      ?.query(`UPDATE branches SET is_active = false WHERE id = $1`, [
        otherBranch,
      ])
      .catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('el admin crea la cuenta de dinero y configura la forma de pago con cuenta, comisión y cuadre', async () => {
    expect(
      (
        await admin().post('/api/money-accounts', {
          name: `${MARK} Datafast`,
          kind: 'fortune',
        })
      ).status,
    ).toBe(400);
    const created = await admin().post('/api/money-accounts', {
      name: `${MARK} Datafast`,
      kind: 'processor',
      bank_name: 'Datafast',
      account_number: '2200-1234',
    });
    expect(created.status).toBe(201);
    account = created.body.id;
    expect(
      (
        await admin().post('/api/money-accounts', {
          name: `${MARK} Datafast`,
          kind: 'bank',
        })
      ).status,
    ).toBe(409);
    expect((await as(cashier).get('/api/money-accounts')).status).toBe(403);

    expect(
      (
        await admin().post('/api/payment-methods', {
          name: `${MARK} Tarjeta`,
          kind: 'card',
          sri_code: '19',
          commission_percent: 120,
        })
      ).status,
    ).toBe(400);
    const method = await admin().post('/api/payment-methods', {
      name: `${MARK} Tarjeta`,
      kind: 'card',
      sri_code: '19',
      sort_order: 1,
      account_id: account,
      commission_percent: 4.5,
      commission_fixed: 0.1,
    });
    expect(method.status).toBe(201);
    card = method.body.id;
    transfer = (
      await admin().post('/api/payment-methods', {
        name: `${MARK} Transferencia`,
        kind: 'transfer',
        sri_code: '20',
        sort_order: 2,
        account_id: account,
      })
    ).body.id;

    const all = (
      await admin().get('/api/payment-methods/all')
    ).body.methods.find((m: any) => m.id === card);
    expect(all).toMatchObject({
      account_id: account,
      account_name: `${MARK} Datafast`,
      commission_percent: 4.5,
      commission_fixed: 0.1,
      reconcile_at_close: true,
    });
    // La caja ve si se cuadra, pero no la cuenta ni la comisión.
    const forCashier = (
      await as(cashier).get('/api/payment-methods')
    ).body.methods.find((m: any) => m.id === card);
    expect(forCashier.reconcile_at_close).toBe(true);
    expect(forCashier).not.toHaveProperty('account_id');
    expect(forCashier).not.toHaveProperty('commission_percent');

    // Una cuenta que usan formas de pago activas no se desactiva.
    expect(
      (
        await admin().patch(`/api/money-accounts/${account}`, {
          is_active: false,
        })
      ).status,
    ).toBe(409);
  });

  it('el cierre exige declarar las formas que se cuadran y guarda el cuadre, la comisión y el neto', async () => {
    session = (
      await as(cashier).post('/api/pos/sessions', {
        terminal_id: terminal,
        opening_float: 20,
      })
    ).body.session.id;
    const item = [{ product_id: product, quantity: 1 }];
    for (const n of [1, 2]) {
      const sold = await sell({
        items: item,
        payments: [
          {
            method: 'card',
            payment_method_id: card,
            amount: 11.5,
            card_brand: 'Visa',
            card_last4: '4242',
            authorization_code: `A${n}${MARK}`,
            card_batch: '7',
          },
        ],
      });
      expect(sold.status).toBe(201);
    }
    expect(
      (
        await sell({
          items: item,
          payments: [
            {
              method: 'transfer',
              payment_method_id: transfer,
              amount: 11.5,
              bank_name: 'Banco Pichincha',
              reference: `TR-${MARK}`,
            },
          ],
        })
      ).status,
    ).toBe(201);

    const live = (await as(cashier).get(`/api/pos/sessions/${session}/report`))
      .body.methods;
    const liveCard = live.find((m: any) => m.payment_method_id === card);
    // 2 × $11.50 = $23.00; comisión 4.5 % + $0.10 × 2 = $1.235 → $1.24; neto $21.76.
    expect(liveCard).toMatchObject({
      reconcile: true,
      operations: 2,
      expected: 23,
      commission: 1.24,
      net: 21.76,
      account_name: `${MARK} Datafast`,
    });
    expect(
      live.find((m: any) => m.payment_method_id === transfer),
    ).toMatchObject({ reconcile: false, operations: 1, expected: 11.5 });

    const missing = await as(cashier).post(
      `/api/pos/sessions/${session}/close`,
      { counted_cash: 20 },
    );
    expect(missing.status).toBe(400);
    expect(missing.body.message).toMatch(/Declara el total/);

    // El datáfono dice $21.50: falta $1.50 y hay que justificarlo.
    const unexplained = await as(cashier).post(
      `/api/pos/sessions/${session}/close`,
      { counted_cash: 20, declared: { [card]: 21.5 } },
    );
    expect(unexplained.status).toBe(409);
    expect(unexplained.body.message).toMatch(/diferencia de \$-1\.50/);

    const closed = await as(cashier).post(
      `/api/pos/sessions/${session}/close`,
      {
        counted_cash: 20,
        declared: { [card]: 21.5 },
        notes: 'Un voucher quedó en el datáfono de la otra caja',
      },
    );
    expect(closed.status).toBe(201);
    const z = closed.body.methods;
    expect(z.find((m: any) => m.payment_method_id === card)).toMatchObject({
      expected: 23,
      declared: 21.5,
      difference: -1.5,
      commission: 1.17,
      net: 20.33,
    });
    expect(z.find((m: any) => m.payment_method_id === transfer)).toMatchObject({
      declared: null,
      difference: null,
      net: 11.5,
    });

    // La Z guardada no cambia si después se edita la forma de pago.
    await admin().patch(`/api/payment-methods/${card}`, {
      name: `${MARK} Tarjeta renombrada`,
      commission_percent: 10,
    });
    const again = (
      await admin().get(`/api/pos/sessions/${session}/report`)
    ).body.methods.find((m: any) => m.payment_method_id === card);
    expect(again).toMatchObject({
      name: `${MARK} Tarjeta`,
      commission: 1.17,
      net: 20.33,
    });
  });

  it('el ERP muestra el cuadre de cada cierre y lo que debe llegar a cada cuenta', async () => {
    const today = new Date().toLocaleDateString('en-CA', {
      timeZone: 'America/Guayaquil',
    });
    const report = (
      await admin().get(`/api/pos/cash-reports?from=${today}&to=${today}`)
    ).body;
    const rows = report.reconciliation.filter(
      (r: any) => r.session_id === session,
    );
    expect(rows.map((r: any) => r.method_name).sort()).toEqual([
      `${MARK} Tarjeta`,
      `${MARK} Transferencia`,
    ]);
    const toAccount = report.by_account.find(
      (r: any) => r.account_name === `${MARK} Datafast`,
    );
    expect(toAccount).toMatchObject({
      operations: 3,
      expected: 34.5,
      declared: 33,
      difference: -1.5,
      commission: 1.17,
      net: 31.83,
    });
  });

  it('la clave de un supervisor solo vale en las sucursales donde trabaja', async () => {
    const opened = await as(cashier).post('/api/pos/sessions', {
      terminal_id: terminal,
      opening_float: 10,
    });
    expect(opened.status).toBe(201);
    const authorize = () =>
      as(cashier).post('/api/pos/authorizations', {
        username: boss.username,
        password: boss.password,
        action: 'void',
      });
    expect((await authorize()).status).toBe(201);

    await pool.query(
      'UPDATE branch_memberships SET branch_id = $1 WHERE user_id = $2',
      [otherBranch, boss.userId],
    );
    try {
      const denied = await authorize();
      expect(denied.status).toBe(403);
      expect(denied.body.message).toMatch(/no trabaja en esta sucursal/);
    } finally {
      await pool.query(
        'UPDATE branch_memberships SET branch_id = $1 WHERE user_id = $2',
        [a.branchId, boss.userId],
      );
    }
    expect(
      (
        await as(cashier).post(
          `/api/pos/sessions/${opened.body.session.id}/close`,
          { counted_cash: 10 },
        )
      ).status,
    ).toBe(201);
  });
});
