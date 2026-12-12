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
 * D60: posventa y comercial. Combos y cupones que aplica la caja, cambio de producto con vale,
 * producto defectuoso a su bodega e historial del cliente.
 * Precios sin IVA: A $10, B $4 (IVA 15 %).
 */
describe('POS: posventa y comercial (D60)', () => {
  const MARK = `ZZE${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let boss: { userId: string; username: string; password: string };
  let terminal: string;
  let productA: string;
  let productB: string;
  let customer: string;
  let combo: string;
  let defectiveWarehouse: string;

  const admin = () => api(app, a.token);
  const as = (who: { token: string }) => api(app, who.token);
  const sell = (body: object) =>
    request(app.getHttpServer())
      .post('/api/pos/sales')
      .set('Authorization', `Bearer ${cashier.token}`)
      .set('Idempotency-Key', randomUUID())
      .send(body);
  const preview = (body: object) =>
    as(cashier).post('/api/pos/sales/preview', body);
  const authorize = (action: string) =>
    as(cashier).post('/api/pos/authorizations', {
      username: boss.username,
      password: boss.password,
      action,
    });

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
        name: 'Caja comercial',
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

    const code = `E${randomUUID().slice(0, 6)}`;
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
    customer = (
      await pool.query(
        `INSERT INTO customers (company_id, name, code, identification_type, identification_number, is_active) VALUES ($1, $2, $3, 'cedula', '1710034065', true) RETURNING id`,
        [a.companyId, `${MARK} Cliente`, `C-${MARK}`],
      )
    ).rows[0].id;
    // Bodega de productos dañados o defectuosos (D60).
    const dcode = `D${randomUUID().slice(0, 6)}`;
    defectiveWarehouse = (
      await pool.query(
        `INSERT INTO warehouses (company_id, branch_id, name, code, type, operating_type) VALUES ($1, $2, $3, $4, 'physical', 'danada') RETURNING id`,
        [a.companyId, a.branchId, `${MARK} Defectuosos`, dcode],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Defectuosos', true)`,
      [a.companyId, defectiveWarehouse, `${dcode}-D1`],
    );

    expect(
      (
        await as(cashier).post('/api/pos/sessions', {
          terminal_id: terminal,
          opening_float: 100,
        })
      ).status,
    ).toBe(201);
  });

  afterAll(async () => {
    await pool
      ?.query('UPDATE warehouses SET is_active = false WHERE id = $1', [
        defectiveWarehouse,
      ])
      .catch(() => undefined);
    await pool
      ?.query(
        'UPDATE pos_combos SET is_active = false WHERE company_id = $1 AND name LIKE $2',
        [a?.companyId, `${MARK}%`],
      )
      .catch(() => undefined);
    await pool
      ?.query(
        'UPDATE pos_coupons SET is_active = false WHERE company_id = $1 AND code LIKE $2',
        [a?.companyId, `${MARK}%`],
      )
      .catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('combo: el juego completo se cobra al precio del combo y el ahorro sale en la vista previa', async () => {
    const tooExpensive = await admin().post('/api/pos/combos', {
      name: `${MARK} Combo`,
      price: 14,
      items: [
        { product_id: productA, quantity: 1 },
        { product_id: productB, quantity: 1 },
      ],
    });
    expect(tooExpensive.status).toBe(400);
    const created = await admin().post('/api/pos/combos', {
      name: `${MARK} Combo`,
      price: 12,
      items: [
        { product_id: productA, quantity: 1 },
        { product_id: productB, quantity: 1 },
      ],
    });
    expect(created.status).toBe(201);
    combo = created.body.id;
    expect(
      (await as(cashier).get('/api/pos/combos')).body.some(
        (c: any) => c.id === combo,
      ),
    ).toBe(true);

    // 2 A + 1 B: un juego ($14 → $12) y una A suelta. Sin IVA: 24 − 2 = 22; con IVA: 25.30.
    const p = await preview({
      items: [
        { product_id: productA, quantity: 2 },
        { product_id: productB, quantity: 1 },
      ],
      payments: [],
    });
    expect(p.status).toBe(201);
    expect(Number(p.body.total_amount)).toBeCloseTo(25.3, 2);
    expect(p.body.promotions).toEqual([
      expect.objectContaining({
        kind: 'combo',
        name: `${MARK} Combo`,
        times: 1,
        amount: 2.3,
      }),
    ]);
    // El combo no pide clave de supervisor.
    expect(p.body.requires_authorization).toBe(false);

    const sold = await sell({
      items: [
        { product_id: productA, quantity: 2 },
        { product_id: productB, quantity: 1 },
      ],
      payments: [{ method: 'cash', amount: 25.3 }],
    });
    expect(sold.status).toBe(201);
    expect(Number(sold.body.total_amount)).toBeCloseTo(25.3, 2);
    const saved = (
      await pool.query(
        'SELECT kind, combo_id, amount::float FROM pos_sale_promotions WHERE sale_id = $1',
        [sold.body.sale_id],
      )
    ).rows;
    expect(saved).toEqual([{ kind: 'combo', combo_id: combo, amount: 2.3 }]);
    await admin().patch(`/api/pos/combos/${combo}`, {
      name: `${MARK} Combo`,
      price: 12,
      is_active: false,
      items: [
        { product_id: productA, quantity: 1 },
        { product_id: productB, quantity: 1 },
      ],
    });
  });

  it('cupón: % o monto, compra mínima, usos máximos y por cliente; al anular la venta vuelve a quedar libre', async () => {
    expect(
      (
        await admin().post('/api/pos/coupons', {
          code: 'con espacio',
          name: 'Mal',
          discount_type: 'percent',
          value: 10,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await admin().post('/api/pos/coupons', {
          code: `${MARK}P`,
          name: 'Diez por ciento',
          discount_type: 'percent',
          value: 10,
          min_purchase: 20,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await admin().post('/api/pos/coupons', {
          code: `${MARK}P`,
          name: 'Repetido',
          discount_type: 'percent',
          value: 5,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await admin().post('/api/pos/coupons', {
          code: `${MARK}M`,
          name: 'Cinco dólares',
          discount_type: 'amount',
          value: 5,
          max_uses: 1,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await admin().post('/api/pos/coupons', {
          code: `${MARK}C`,
          name: 'Uno por cliente',
          discount_type: 'percent',
          value: 5,
          max_uses_per_customer: 1,
        })
      ).status,
    ).toBe(201);

    const twoA = [{ product_id: productA, quantity: 2 }];
    // 2 A = $23.00 con IVA; −10 % = $20.70.
    const pct = await preview({
      items: twoA,
      payments: [],
      coupon_code: `${MARK.toLowerCase()}p`,
    });
    expect(Number(pct.body.total_amount)).toBeCloseTo(20.7, 2);
    expect(pct.body.promotions[0]).toMatchObject({
      kind: 'coupon',
      amount: 2.3,
    });
    const small = await preview({
      items: [{ product_id: productB, quantity: 1 }],
      payments: [],
      coupon_code: `${MARK}P`,
    });
    expect(small.status).toBe(400);
    expect(small.body.message).toMatch(/compra mínima/);

    // $5 menos del total: $23.00 → $18.00.
    const first = await sell({
      items: twoA,
      payments: [{ method: 'cash', amount: 18 }],
      coupon_code: `${MARK}M`,
    });
    expect(first.status).toBe(201);
    expect(Number(first.body.total_amount)).toBeCloseTo(18, 2);
    const again = await sell({
      items: twoA,
      payments: [{ method: 'cash', amount: 18 }],
      coupon_code: `${MARK}M`,
    });
    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/veces permitidas/);

    const auth = await authorize('void');
    expect(
      (
        await as(cashier).post(
          `/api/pos/sales/${first.body.sale_id}/void-request`,
          {
            reason: 'Cliente se arrepintió',
            authorization_id: auth.body.authorization_id,
          },
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await sell({
          items: twoA,
          payments: [{ method: 'cash', amount: 18 }],
          coupon_code: `${MARK}M`,
        })
      ).status,
    ).toBe(201);

    const anonymous = await preview({
      items: twoA,
      payments: [],
      coupon_code: `${MARK}C`,
    });
    expect(anonymous.status).toBe(400);
    expect(anonymous.body.message).toMatch(/identificar al cliente/);
    expect(
      (
        await sell({
          items: twoA,
          customer_id: customer,
          payments: [{ method: 'cash', amount: 21.85 }],
          coupon_code: `${MARK}C`,
        })
      ).status,
    ).toBe(201);
    const twice = await preview({
      items: twoA,
      customer_id: customer,
      payments: [],
      coupon_code: `${MARK}C`,
    });
    expect(twice.status).toBe(400);

    const list = (await admin().get('/api/pos/coupons')).body.find(
      (c: any) => c.code === `${MARK}M`,
    );
    expect(list).toMatchObject({ uses: 1, discounted: 5 });
  });

  it('cambio de producto: la devolución deja un vale que paga la venta nueva; el saldo sigue en el vale', async () => {
    const sale = await sell({
      items: [{ product_id: productA, quantity: 1 }],
      payments: [{ method: 'cash', amount: 11.5 }],
    });
    expect(sale.status).toBe(201);
    const lookup = (
      await as(cashier).get(
        `/api/pos/returns/lookup?number=${sale.body.sale_number}`,
      )
    ).body;
    const auth = await authorize('return');
    const ret = await as(cashier).post('/api/pos/returns', {
      sale_id: sale.body.sale_id,
      reason: 'Quiere otro modelo',
      refund_method: 'exchange',
      authorization_id: auth.body.authorization_id,
      items: [
        {
          sale_item_id: lookup.lines[0].sale_item_id,
          quantity: 1,
          condition: 'sealed',
        },
      ],
    });
    expect(ret.status).toBe(201);
    expect(ret.body.refund_method).toBe('exchange');
    expect(ret.body.credit_note).toMatchObject({ bearer: true });
    const number = ret.body.credit_note.credit_number;

    const voucher = (await as(cashier).get(`/api/pos/vouchers/${number}`)).body;
    expect(voucher).toMatchObject({
      balance: 11.5,
      bearer: true,
      origin: 'exchange',
    });
    // Sin efectivo de la caja: el cambio no saca dinero.
    expect(
      (
        await pool.query(
          `SELECT COUNT(*)::int n FROM cash_movements WHERE reason LIKE $1`,
          [`%${ret.body.return_number}%`],
        )
      ).rows[0].n,
    ).toBe(0);

    // Se lleva B ($4.60) a consumidor final y paga con el vale: quedan $6.90.
    const exchange = await sell({
      items: [{ product_id: productB, quantity: 1 }],
      payments: [
        { method: 'credit_note', credit_note_id: voucher.id, amount: 4.6 },
      ],
    });
    expect(exchange.status).toBe(201);
    expect(
      (await as(cashier).get(`/api/pos/vouchers/${number}`)).body.balance,
    ).toBe(6.9);

    await pool.query(
      `UPDATE customer_credit_notes SET expires_at = now() - interval '1 day' WHERE id = $1`,
      [voucher.id],
    );
    expect((await as(cashier).get(`/api/pos/vouchers/${number}`)).status).toBe(
      409,
    );
    const expired = await sell({
      items: [{ product_id: productB, quantity: 1 }],
      payments: [
        { method: 'credit_note', credit_note_id: voucher.id, amount: 4.6 },
      ],
    });
    expect(expired.status).toBe(400);
    expect(expired.body.message).toMatch(/vencido/);
  });

  it('lo defectuoso va a la bodega de productos defectuosos; lo dañado, a cuarentena', async () => {
    const sale = await sell({
      items: [{ product_id: productB, quantity: 2 }],
      customer_id: customer,
      payments: [{ method: 'cash', amount: 9.2 }],
    });
    const lookup = (
      await as(cashier).get(
        `/api/pos/returns/lookup?number=${sale.body.sale_number}`,
      )
    ).body;
    const auth = await authorize('return');
    const ret = await as(cashier).post('/api/pos/returns', {
      sale_id: sale.body.sale_id,
      reason: 'No enciende',
      refund_method: 'credit_note',
      authorization_id: auth.body.authorization_id,
      items: [
        {
          sale_item_id: lookup.lines[0].sale_item_id,
          quantity: 1,
          condition: 'defective',
        },
      ],
    });
    expect(ret.status).toBe(201);
    const where = (
      await pool.query(
        `SELECT ri.disposition, i.warehouse_id FROM return_items ri JOIN inventory i ON i.id = ri.inventory_id WHERE ri.return_id = $1`,
        [ret.body.id],
      )
    ).rows[0];
    expect(where).toEqual({
      disposition: 'repair',
      warehouse_id: defectiveWarehouse,
    });
  });

  it('historial del cliente: compras, total, ticket promedio y productos que más compra', async () => {
    const history = await as(cashier).get(
      `/api/pos/customers/${customer}/history`,
    );
    expect(history.status).toBe(200);
    expect(history.body.summary.sales).toBeGreaterThanOrEqual(2);
    expect(history.body.summary.total).toBeGreaterThan(0);
    expect(history.body.products.map((p: any) => p.id)).toEqual(
      expect.arrayContaining([productA, productB]),
    );
    expect(history.body.summary.credit_balance).toBeCloseTo(4.6, 2);
    expect(history.body.sales[0]).toHaveProperty('sale_number');
  });

  it('el admin fija los días de validez del vale de cambio', async () => {
    expect(
      (await admin().patch('/api/pos/settings', { exchange_voucher_days: 0 }))
        .status,
    ).toBe(400);
    expect(
      (await admin().patch('/api/pos/settings', { exchange_voucher_days: 15 }))
        .status,
    ).toBe(200);
    expect(
      (await as(cashier).get('/api/pos/settings')).body.exchange_voucher_days,
    ).toBe(15);
    await admin().patch('/api/pos/settings', { exchange_voucher_days: 30 });
  });
});
