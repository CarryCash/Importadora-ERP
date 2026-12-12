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
 * D54–D56: presentaciones (código y precio de la caja), productos fraccionados (metros), etiquetas de
 * balanza, vender sin stock (pendiente, regularizar, anular), cotización → venta, vendedor distinto
 * del cajero, vender desde otra sucursal, garantía y plantillas/presentaciones desde el ERP.
 */
describe('POS: unidades, documentos y productividad (D54–D56)', () => {
  const MARK = `ZZU${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let boss: {
    userId: string;
    username: string;
    password: string;
    token: string;
  };
  let warehouse: string;
  let terminal: string;
  let location: string;
  let cashMethod: string;
  let customer: string;
  const products: Record<string, string> = {};

  const as = (who: { token: string }) => api(app, who.token);
  const admin = () => api(app, a.token);

  async function makeProduct(
    key: string,
    price: number,
    stock: number,
    extra: Record<string, unknown> = {},
  ) {
    const cols = [
      'company_id',
      'name',
      'sku',
      'sale_price',
      'iva_rate',
      ...Object.keys(extra),
    ];
    const vals = [
      a.companyId,
      `${MARK} ${key}`,
      `${MARK}-${key}`,
      price,
      15,
      ...Object.values(extra),
    ];
    const id = (
      await pool.query(
        `INSERT INTO products (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
        vals,
      )
    ).rows[0].id;
    if (stock > 0) await addStock(id, stock);
    products[key] = id;
    return id;
  }

  async function addStock(
    productId: string,
    quantity: number,
    wh = warehouse,
    loc = location,
  ) {
    const batch = (
      await pool.query(
        `INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 1) RETURNING id`,
        [productId, `L-${randomUUID().slice(0, 8)}`],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, $4, 'available')`,
      [batch, wh, loc, quantity],
    );
  }

  const stockOf = async (productId: string) =>
    Number(
      (
        await pool.query(
          `SELECT COALESCE(SUM(i.quantity), 0) q FROM inventory i JOIN product_batches b ON b.id = i.batch_id WHERE b.product_id = $1 AND i.stock_status = 'available'`,
          [productId],
        )
      ).rows[0].q,
    );

  /** Vista previa y cobro exacto en efectivo. */
  async function sell(
    input: Record<string, unknown>,
    who: { token: string } = cashier,
  ) {
    const body = { customer_id: customer, ...input };
    const preview = await as(who).post('/api/pos/sales/preview', body);
    if (preview.status !== 201) return { preview, sale: preview };
    const total = preview.body.total_amount;
    const sale = await request(app.getHttpServer())
      .post('/api/pos/sales')
      .set('Authorization', `Bearer ${who.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({
        ...body,
        payments: [
          {
            method: 'cash',
            payment_method_id: cashMethod,
            amount: total,
            tendered_amount: total,
          },
        ],
      });
    return { preview, sale };
  }

  const lines = async (saleId: string) =>
    (
      await pool.query(
        'SELECT quantity, input_quantity, unit_code_snapshot, unit_price, presentation_id, warranty_until::text, inventory_id FROM sales_items WHERE sale_id = $1',
        [saleId],
      )
    ).rows;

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
        code: `${MARK}`,
        name: 'Caja U',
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
    expect(
      (
        await admin().patch(`/api/pos/terminals/${terminal}`, {
          paper_width: 58,
          print_copies: 2,
          auto_print: true,
        })
      ).status,
    ).toBe(200);

    const code = `U${randomUUID().slice(0, 6)}`;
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

    cashMethod = (
      await pool.query(
        `SELECT id FROM payment_methods WHERE company_id = $1 AND kind = 'cash' LIMIT 1`,
        [a.companyId],
      )
    ).rows[0]?.id;
    if (!cashMethod) {
      cashMethod = (
        await pool.query(
          `INSERT INTO payment_methods (company_id, name, kind, sri_code, sort_order) VALUES ($1, $2, 'cash', '01', 999) RETURNING id`,
          [a.companyId, `${MARK} cash`],
        )
      ).rows[0].id;
    }
    customer = (
      await pool.query(
        `INSERT INTO customers (company_id, name, code, identification_type, identification_number, is_active) VALUES ($1, $2, $3, 'cedula', '1710034065', true) RETURNING id`,
        [a.companyId, `${MARK} Cliente`, `C-${MARK}`],
      )
    ).rows[0].id;
    expect(
      (
        await as(cashier).post('/api/pos/sessions', {
          terminal_id: terminal,
          opening_float: 50,
        })
      ).status,
    ).toBe(201);
  });

  afterAll(async () => {
    await admin()
      .patch('/api/pos/settings', {
        allow_negative_stock: false,
        scale_enabled: false,
      })
      .catch(() => undefined);
    await pool
      ?.query(
        'DELETE FROM payment_methods WHERE company_id = $1 AND name LIKE $2',
        [a?.companyId, `${MARK}%`],
      )
      .catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('presentación: su código agrega la caja, cobra su precio y descuenta 6 unidades', async () => {
    const id = await makeProduct('AGUA', 10, 50);
    const saved = await admin().put(
      `/api/product-admin/products/${id}/presentations`,
      {
        presentations: [
          {
            name: 'Caja x 6',
            factor: 6,
            barcode: `${MARK}-C6`,
            sale_price: 54,
          },
        ],
      },
    );
    expect(saved.status).toBe(200);
    const list = (
      await admin().get(`/api/product-admin/products/${id}/presentations`)
    ).body;
    const box = list.presentations[0];
    expect(box).toMatchObject({ name: 'Caja x 6', factor: 6, sale_price: 54 });

    const found = (await as(cashier).get(`/api/pos/catalog?q=${MARK}-C6`)).body;
    expect(found[0]).toMatchObject({
      id,
      exact_match: true,
      presentation_id: box.id,
    });

    const { preview, sale } = await sell({
      items: [
        { product_id: id, quantity: 2, discount: 0, presentation_id: box.id },
      ],
    });
    expect(preview.body.subtotal).toBeCloseTo(108, 2);
    expect(sale.status).toBe(201);
    const [line] = await lines(sale.body.sale_id);
    expect(line).toMatchObject({
      quantity: 12,
      input_quantity: 2,
      unit_code_snapshot: 'Caja x 6',
      presentation_id: box.id,
    });
    expect(await stockOf(id)).toBe(38);

    // Media caja no existe: la presentación se vende entera.
    expect(
      (
        await as(cashier).post('/api/pos/sales/preview', {
          items: [
            {
              product_id: id,
              quantity: 1.5,
              discount: 0,
              presentation_id: box.id,
            },
          ],
        })
      ).status,
    ).toBe(400);
  });

  it('fraccionado: 2,5 m de cable; un producto por unidad no acepta decimales', async () => {
    const cable = await makeProduct('CABLE', 2, 100, {
      allows_decimals: true,
      measure_unit: 'm',
    });
    const { preview, sale } = await sell({
      items: [{ product_id: cable, quantity: 2.5, discount: 0 }],
    });
    expect(preview.body.subtotal).toBeCloseTo(5, 2);
    expect(sale.status).toBe(201);
    const [line] = await lines(sale.body.sale_id);
    expect(line).toMatchObject({ quantity: 2.5, unit_code_snapshot: 'm' });
    expect(await stockOf(cable)).toBe(97.5);

    const bad = await as(cashier).post('/api/pos/sales/preview', {
      items: [{ product_id: products.AGUA, quantity: 1.5, discount: 0 }],
    });
    expect(bad.status).toBe(400);
  });

  it('etiqueta de balanza: el código trae el PLU y el peso', async () => {
    // PLU distinto en cada corrida (es único por empresa).
    const plu = String(10000 + Math.floor(Math.random() * 89999));
    const cheese = await makeProduct('QUESO', 8, 20, {
      allows_decimals: true,
      measure_unit: 'kg',
      scale_plu: plu,
    });
    expect(
      (
        await admin().patch('/api/pos/settings', {
          scale_enabled: true,
          scale_prefix: '27',
          scale_mode: 'weight',
        })
      ).status,
    ).toBe(200);
    const body = `27${plu}01250`; // 12 dígitos: prefijo 27, PLU, 1250 g
    const digits = body.split('').map(Number);
    const check =
      (10 - (digits.reduce((s, d, i) => s + d * (i % 2 ? 3 : 1), 0) % 10)) % 10;
    const found = (await as(cashier).get(`/api/pos/catalog?q=${body}${check}`))
      .body;
    expect(found[0]).toMatchObject({
      id: cheese,
      exact_match: true,
      scale_quantity: 1.25,
    });
  });

  it('vender sin stock: queda pendiente, se regulariza al llegar la mercadería y anular la venta la cancela', async () => {
    const id = await makeProduct('SINSTOCK', 10, 1);
    const blocked = await as(cashier).post('/api/pos/sales/preview', {
      items: [{ product_id: id, quantity: 3, discount: 0 }],
    });
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toMatch(/Stock insuficiente/);

    expect(
      (await admin().patch('/api/pos/settings', { allow_negative_stock: true }))
        .status,
    ).toBe(200);
    const { preview, sale } = await sell({
      items: [{ product_id: id, quantity: 3, discount: 0 }],
    });
    expect(preview.body.shortages).toEqual([
      { name: `${MARK} SINSTOCK`, quantity: 2 },
    ]);
    expect(sale.status).toBe(201);
    expect(await stockOf(id)).toBe(0);
    const pending = (
      await admin().get('/api/pos/stock-shortages?status=pending')
    ).body.find((x: any) => x.product_id === id);
    expect(pending).toMatchObject({ quantity: 2, status: 'pending' });
    const ticket = (
      await as(cashier).get(`/api/pos/sales/${sale.body.sale_id}`)
    ).body;
    expect(ticket.items.some((i: any) => i.pending_stock)).toBe(true);

    await addStock(id, 5);
    expect(
      (
        await admin().post(
          `/api/pos/stock-shortages/${pending.id}/regularize`,
          {},
        )
      ).status,
    ).toBe(201);
    expect(await stockOf(id)).toBe(3);
    expect(
      (
        await pool.query(
          'SELECT status FROM pos_stock_shortages WHERE id = $1',
          [pending.id],
        )
      ).rows[0].status,
    ).toBe('regularized');

    // Otra venta sin stock que se anula: lo pendiente queda anulado.
    const second = await sell({
      items: [{ product_id: id, quantity: 4, discount: 0 }],
    });
    expect(second.sale.status).toBe(201);
    const req = await as(cashier).post(
      `/api/pos/sales/${second.sale.body.sale_id}/void-request`,
      { reason: 'Error de cobro' },
    );
    expect([200, 201]).toContain(req.status);
    expect(
      (
        await as(boss).post(
          `/api/pos/void-requests/${req.body.request_id}/approve`,
          {},
        )
      ).status,
    ).toBe(201);
    const rows = (
      await pool.query(
        'SELECT status, notes FROM pos_stock_shortages WHERE sale_id = $1',
        [second.sale.body.sale_id],
      )
    ).rows;
    expect(rows).toEqual([{ status: 'cancelled', notes: 'Venta anulada' }]);
    expect(await stockOf(id)).toBe(3);
    expect(
      (
        await admin().patch('/api/pos/settings', {
          allow_negative_stock: false,
        })
      ).status,
    ).toBe(200);
  });

  it('cotización → venta: precios y descuento aprobados sin clave, vendedor distinto y queda convertida', async () => {
    const id = await makeProduct('COTIZ', 10, 20);
    const number = `COT-${MARK}`;
    const quote = (
      await pool.query(
        `INSERT INTO quotes (quote_number, user_id, status, subtotal, discount, tax, total_amount, company_id, branch_id, valid_until)
       VALUES ($1, $2, 'sent', 8, 0, 1.2, 9.2, $3, $4, CURRENT_DATE + 10) RETURNING id`,
        [number, boss.userId, a.companyId, a.branchId],
      )
    ).rows[0].id;
    await pool.query(
      `INSERT INTO quote_items (quote_id, product_id, quantity, unit_price, discount, total_amount, tax_rate, list_unit_price_snapshot) VALUES ($1, $2, 2, 10, 60, 8, 15, 10)`,
      [quote, id],
    );

    const found = await as(cashier).get(
      `/api/pos/quotes/lookup?number=${number.toLowerCase()}`,
    );
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({
      id: quote,
      quote_number: number,
      items: [{ product_id: id, quantity: 2, unit_price: 10, discount: 60 }],
    });
    expect(found.body.products[0].id).toBe(id);

    // Sin la cotización, 60 % de descuento pasa el límite del cajero (el del puesto se fija en 10 % durante la prueba).
    const settings = (await admin().get('/api/pos/settings')).body;
    const original = settings.cashier_max_discount_percent;
    const originalRole =
      settings.role_limits?.find((r: any) => r.role_key === 'cajero')
        ?.max_percent ?? null;
    expect(
      (
        await admin().patch('/api/pos/settings', {
          cashier_max_discount_percent: 10,
          role_limits: [{ role_key: 'cajero', max_percent: 10 }],
        })
      ).status,
    ).toBe(200);
    try {
      const plain = await as(cashier).post('/api/pos/sales/preview', {
        items: [{ product_id: id, quantity: 2, discount: 60 }],
      });
      expect(plain.body.requires_authorization).toBe(true);

      const sellers = (await as(cashier).get('/api/pos/sellers')).body;
      expect(sellers.some((s: any) => s.user_id === boss.userId)).toBe(true);

      const body = {
        items: [{ product_id: id, quantity: 2, discount: 60, unit_price: 10 }],
        quote_id: quote,
        seller_id: boss.userId,
      };
      const { preview, sale } = await sell(body);
      expect(preview.body.requires_authorization).toBe(false);
      expect(preview.body.requires_price_authorization).toBeFalsy();
      expect(sale.status).toBe(201);
      const row = (
        await pool.query(
          'SELECT seller_id, user_id, quote_id FROM sales WHERE id = $1',
          [sale.body.sale_id],
        )
      ).rows[0];
      // D71: la caja vuelve a asignar el vendedor de la venta (aquí, el de la cotización).
      expect(row).toMatchObject({
        seller_id: boss.userId,
        user_id: cashier.userId,
        quote_id: quote,
      });
      const q = (
        await pool.query(
          'SELECT status, converted_sale_id FROM quotes WHERE id = $1',
          [quote],
        )
      ).rows[0];
      expect(q).toEqual({
        status: 'converted',
        converted_sale_id: sale.body.sale_id,
      });
      const ticket = (
        await as(cashier).get(`/api/pos/sales/${sale.body.sale_id}`)
      ).body;
      expect(ticket).toMatchObject({
        quote_number: number,
        paper_width: 58,
        print_copies: 2,
        auto_print: true,
      });
      // D71: el ticket muestra el vendedor asignado.
      expect(ticket.seller_name).toMatch(/jefe_ventas/);

      const again = await as(cashier).get(
        `/api/pos/quotes/lookup?number=${number}`,
      );
      expect(again.status).toBe(409);
    } finally {
      await admin().patch('/api/pos/settings', {
        cashier_max_discount_percent: original,
        role_limits: [{ role_key: 'cajero', max_percent: originalRole }],
      });
    }
  });

  it('vender desde otra sucursal: sale de esa bodega y el ticket lo dice', async () => {
    const id = await makeProduct('OTRA', 10, 0);
    const branch = (
      await pool.query(
        `INSERT INTO branches (company_id, code, name) VALUES ($1, $2, $3) RETURNING id`,
        [a.companyId, `B${MARK}`.slice(0, 20), `${MARK} Norte`],
      )
    ).rows[0].id;
    const code = `N${randomUUID().slice(0, 6)}`;
    const wh = (
      await pool.query(
        `INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`,
        [a.companyId, branch, `${MARK} Bodega Norte`, code],
      )
    ).rows[0].id;
    const loc = (
      await pool.query(
        `INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'P1', true) RETURNING id`,
        [a.companyId, wh, `${code}-A1`],
      )
    ).rows[0].id;
    await addStock(id, 4, wh, loc);

    const where = (await as(cashier).get(`/api/pos/products/${id}/warehouses`))
      .body;
    expect(where).toEqual([
      expect.objectContaining({ warehouse_id: wh, here: false, quantity: 4 }),
    ]);

    expect(
      (
        await as(cashier).post('/api/pos/sales/preview', {
          items: [{ product_id: id, quantity: 1, discount: 0 }],
        })
      ).status,
    ).toBe(400);
    const { sale } = await sell({
      items: [{ product_id: id, quantity: 3, discount: 0, warehouse_id: wh }],
    });
    expect(sale.status).toBe(201);
    expect(await stockOf(id)).toBe(1);
    const ticket = (
      await as(cashier).get(`/api/pos/sales/${sale.body.sale_id}`)
    ).body;
    expect(ticket.items[0].other_warehouse).toBe(
      `${MARK} Bodega Norte · ${MARK} Norte`,
    );
  });

  it('garantía: la venta guarda hasta cuándo y se consulta por número de venta', async () => {
    const id = await makeProduct('CEL', 100, 3, { warranty_months: 12 });
    const { sale } = await sell({
      items: [{ product_id: id, quantity: 1, discount: 0 }],
    });
    expect(sale.status).toBe(201);
    const [line] = await lines(sale.body.sale_id);
    const expected = (
      await pool.query(
        // Fecha de negocio de Ecuador (de noche, en UTC ya es el día siguiente).
        `SELECT ((now() AT TIME ZONE 'America/Guayaquil')::date + INTERVAL '12 months')::date::text d`,
      )
    ).rows[0].d;
    expect(line.warranty_until).toBe(expected);
    const found = (
      await as(cashier).get(`/api/pos/warranty?q=${sale.body.sale_number}`)
    ).body;
    expect(found[0]).toMatchObject({
      product: `${MARK} CEL`,
      warranty_months: 12,
      in_warranty: true,
      warranty_until: expected,
    });
  });

  it('productos rápidos y plantillas por tipo de negocio', async () => {
    const id = await makeProduct('RAPIDO', 1, 10);
    expect(
      (
        await admin().patch(`/api/product-admin/products/${id}`, {
          pos_quick: true,
          warranty_months: 6,
          measure_unit: 'u',
        })
      ).status,
    ).toBe(200);
    expect(
      (await as(cashier).get('/api/pos/catalog/quick')).body.some(
        (p: any) => p.id === id,
      ),
    ).toBe(true);

    const seeded = (await admin().get('/api/product-admin/templates')).body;
    expect(seeded.length).toBeGreaterThanOrEqual(5);
    const created = await admin().post('/api/product-admin/templates', {
      name: `${MARK} Panadería`,
      business_type: 'Panadería',
      defaults: {
        measure_unit: 'u',
        allows_decimals: false,
        has_expiry: true,
        presentations: [{ name: 'Funda x 10', factor: 10 }],
      },
    });
    expect(created.status).toBe(201);
    expect(
      (
        await admin().patch(`/api/product-admin/templates/${created.body.id}`, {
          is_active: false,
        })
      ).status,
    ).toBe(200);
    const row = (await admin().get('/api/product-admin/templates')).body.find(
      (t: any) => t.id === created.body.id,
    );
    expect(row).toMatchObject({
      is_active: false,
      defaults: {
        has_expiry: true,
        presentations: [{ name: 'Funda x 10', factor: 10 }],
      },
    });
    const removed = await request(app.getHttpServer())
      .delete(`/api/product-admin/templates/${created.body.id}`)
      .set('Authorization', `Bearer ${a.token}`);
    expect(removed.status).toBe(200);
  });

  it('pantalla (D57): modo predeterminado de la caja y más vendidos de la sucursal', async () => {
    expect((await admin().patch(`/api/pos/terminals/${terminal}`, { default_mode: 'touch' })).status).toBe(200);
    expect((await admin().patch(`/api/pos/terminals/${terminal}`, { default_mode: 'tablet' })).status).toBe(400);
    const current = (await as(cashier).get('/api/pos/sessions/current')).body;
    expect(current.session.default_mode).toBe('touch');
    const listed = (await admin().get('/api/pos/terminals')).body.find((t: any) => t.id === terminal);
    expect(listed.default_mode).toBe('touch');

    const frequent = (await as(cashier).get('/api/pos/catalog/frequent')).body;
    expect(frequent.length).toBeGreaterThan(0);
    expect(frequent.some((p: any) => p.id === products.AGUA)).toBe(true);
    expect(frequent[0]).toHaveProperty('sale_price');
  });

  it('pantalla del cliente (D58): el admin configura el mensaje y la caja lo lee', async () => {
    const before = (await admin().get('/api/pos/settings')).body.display_message ?? '';
    try {
      const long = `  Bienvenido a la tienda ${'x'.repeat(200)}`;
      expect((await admin().patch('/api/pos/settings', { display_message: long })).status).toBe(200);
      const saved = (await as(cashier).get('/api/pos/settings')).body.display_message;
      expect(saved.startsWith('Bienvenido a la tienda')).toBe(true);
      expect(saved.length).toBeLessThanOrEqual(160);
    } finally {
      await admin().patch('/api/pos/settings', { display_message: before });
    }
  });
});
