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
  declareAll,
} from './helpers';

/*
 * Etapa 2.3 — Venta, anulación, ticket y reportes del POS.
 * Ver docs/pos/DISENO_POS.md §3. Producto de prueba: $10 + IVA 15 % → $11,50 por unidad.
 */
describe('POS: ventas (Etapa 2.3)', () => {
  const MARK = `ZZS${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;
  let cashier: { userId: string; token: string };
  let otherCashier: { userId: string; token: string };
  let terminal: string;
  let session: string;
  let product: { id: string; sku: string; inventoryId: string };
  let cashSale: string;
  let mixedSale: string;
  let deliverySale: string;
  let deliveryCustomer: string;

  const stock = async () =>
    Number((await pool.query('SELECT quantity FROM inventory WHERE id = $1', [product.inventoryId])).rows[0].quantity);

  /** POST /api/pos/sales con una Idempotency-Key nueva (o la indicada; null = sin cabecera). */
  const sell = (token: string, body: object, key: string | null = randomUUID()) => {
    const req = request(app.getHttpServer()).post('/api/pos/sales').set('Authorization', `Bearer ${token}`);
    return (key ? req.set('Idempotency-Key', key) : req).send(body);
  };

  const unit = (quantity: number) => ({ product_id: product.id, quantity });

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');
    otherCashier = await createUserWithRole(app, pool, a, 'cajero');

    // Caja propia de la prueba (punto de emisión libre: la empresa A se reutiliza entre ejecuciones).
    const used = new Set((await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point));
    const point = Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).find((p) => !used.has(p));
    const created = await api(app, a.token).post('/api/pos/terminals', { branch_id: a.branchId, code: `${MARK}`, name: 'Caja ventas', emission_point: point });
    terminal = created.body.id;

    // Producto con 20 unidades disponibles en una bodega física de la sucursal.
    const code = `S${randomUUID().slice(0, 6)}`;
    const warehouse = await pool.query(
      `INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`,
      [a.companyId, a.branchId, `${MARK} Bodega`, code],
    );
    const location = await pool.query(
      `INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Predeterminada', true) RETURNING id`,
      [a.companyId, warehouse.rows[0].id, `${code}-DEF`],
    );
    const sku = `${MARK}-SKU`;
    const row = await pool.query(
      `INSERT INTO products (company_id, name, sku, barcode, sale_price, iva_rate) VALUES ($1, $2, $3, $4, 10, 15) RETURNING id`,
      [a.companyId, `${MARK} Producto`, sku, `${MARK}BAR`],
    );
    const batch = await pool.query(
      `INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2030-01-01', 4) RETURNING id`,
      [row.rows[0].id, `L-${randomUUID().slice(0, 8)}`],
    );
    const inventory = await pool.query(
      `INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 20, 'available') RETURNING id`,
      [batch.rows[0].id, warehouse.rows[0].id, location.rows[0].id],
    );
    product = { id: row.rows[0].id, sku, inventoryId: inventory.rows[0].id };

    // Cada cajero abre solo la caja que le asignó el administrador (D20).
    expect((await api(app, a.token).put(`/api/pos/cashiers/${cashier.userId}/assignment`, { terminal_id: terminal })).status).toBe(200);
    const opened = await api(app, cashier.token).post('/api/pos/sessions', { terminal_id: terminal, opening_float: 20 });
    expect(opened.status).toBe(201);
    session = opened.body.session.id;
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('sin caja abierta o sin Idempotency-Key no se vende', async () => {
    expect((await sell(otherCashier.token, { items: [unit(1)], payments: [{ method: 'cash', amount: 11.5 }] })).status).toBe(409);
    expect((await sell(cashier.token, { items: [unit(1)], payments: [{ method: 'cash', amount: 11.5 }] }, null)).status).toBe(400);
  });

  it('vende en efectivo con vuelto: la venta queda ligada a la caja y descuenta stock', async () => {
    const before = await stock();
    const response = await sell(cashier.token, { items: [unit(2)], payments: [{ method: 'cash', amount: 23, tendered_amount: 30 }] });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ total_amount: 23, payment_status: 'paid', change_given: 7, cash_session_id: session });
    expect(response.body.sale_number).toMatch(/^VTA-[A-Z0-9]+-\d{4}-\d{6}$/);
    cashSale = response.body.sale_id;

    const row = await pool.query('SELECT cash_session_id, pos_terminal_id, cashier_id FROM sales WHERE id = $1', [cashSale]);
    expect(row.rows[0]).toEqual({ cash_session_id: session, pos_terminal_id: terminal, cashier_id: cashier.userId });
    expect(await stock()).toBe(before - 2);
  });

  it('un reintento con la misma clave devuelve la misma venta; con otros datos se rechaza', async () => {
    const key = randomUUID();
    const body = { items: [unit(1)], payments: [{ method: 'card', amount: 11.5, reference: `VOUCHER-1-${MARK}` }] };
    const first = await sell(cashier.token, body, key);
    const before = await stock();
    const retry = await sell(cashier.token, body, key);
    expect(first.status).toBe(201);
    expect(retry.status).toBe(201);
    expect(retry.body.sale_id).toBe(first.body.sale_id);
    expect(retry.body.replayed).toBe(true);
    expect(await stock()).toBe(before);

    const changed = await sell(cashier.token, { ...body, items: [unit(2)] }, key);
    expect(changed.status).toBe(409);
    // Se anula para no alterar los totales de las pruebas siguientes.
    expect((await api(app, a.token).post(`/api/pos/sales/${first.body.sale_id}/void`, { reason: 'Prueba de idempotencia', card_reversal_reference: 'REV-1' })).status).toBe(201);
  });

  it('exige el pago completo y valida el efectivo entregado; si falla no queda nada registrado', async () => {
    const before = await stock();
    const sales = async () => Number((await pool.query('SELECT COUNT(*) c FROM sales WHERE cash_session_id = $1', [session])).rows[0].c);
    const count = await sales();
    expect((await sell(cashier.token, { items: [unit(1)], payments: [{ method: 'cash', amount: 5 }] })).status).toBe(400);
    expect((await sell(cashier.token, { items: [unit(1)], payments: [{ method: 'card', amount: 11.5, tendered_amount: 20 }] })).status).toBe(400);
    expect((await sell(cashier.token, { items: [unit(1)], payments: [{ method: 'cash', amount: 11.5, tendered_amount: 10 }] })).status).toBe(400);
    expect((await sell(cashier.token, { items: [unit(1)], payments: [] })).status).toBe(400);
    expect(await stock()).toBe(before);
    expect(await sales()).toBe(count);
  });

  it('la vista previa da el total exacto sin registrar nada ni consumir números', async () => {
    const before = await stock();
    const lastSequence = async () => Number((await pool.query(
      `SELECT COALESCE(MAX(last_sequence), 0) n FROM sale_number_sequences WHERE company_id = $1`, [a.companyId])).rows[0].n);
    const sequence = await lastSequence();
    const preview = await api(app, cashier.token).post('/api/pos/sales/preview', { items: [unit(3)] });
    expect(preview.status).toBe(201);
    expect(preview.body).toMatchObject({ subtotal: 30, discount_amount: 0, tax: 4.5, total_amount: 34.5, requires_authorization: false });
    expect(await stock()).toBe(before);
    expect(await lastSequence()).toBe(sequence);
    expect((await api(app, otherCashier.token).post('/api/pos/sales/preview', { items: [unit(1)] })).status).toBe(409);
  });

  it('acepta pagos mixtos', async () => {
    const response = await sell(cashier.token, { items: [unit(1)], payments: [{ method: 'cash', amount: 5 }, { method: 'card', amount: 6.5 }] });
    expect(response.status).toBe(201);
    expect(response.body.payment_status).toBe('paid');
    mixedSale = response.body.sale_id;
  });

  it('el ticket trae líneas, pagos, vuelto y factura interna; solo para el cajero o un supervisor', async () => {
    const ticket = await api(app, cashier.token).get(`/api/pos/sales/${cashSale}`);
    expect(ticket.status).toBe(200);
    expect(ticket.body).toMatchObject({ total_amount: 23, tax: 3, change_given: 7, customer_name: 'Consumidor final', terminal_code: MARK, status: 'completed' });
    expect(ticket.body.invoice_internal_number).toMatch(/^INT-/);
    // La hora del ticket es la real (sales.created_at guarda UTC sin zona; se devuelve con zona).
    expect(Math.abs(new Date(ticket.body.created_at).getTime() - Date.now())).toBeLessThan(5 * 60_000);
    expect(ticket.body.items[0]).toMatchObject({ quantity: 2, unit_price: 10, tax_rate: 15 });
    expect(ticket.body.payments).toHaveLength(1);
    expect(ticket.body.payments[0]).toMatchObject({ method: 'cash', amount: 23, tendered_amount: 30, change: 7, reference: null });

    expect((await api(app, otherCashier.token).get(`/api/pos/sales/${cashSale}`)).status).toBe(404);
    expect((await api(app, a.token).get(`/api/pos/sales/${cashSale}`)).status).toBe(200);
  });

  it('busca productos por código exacto con su stock, y clientes por nombre', async () => {
    const byBarcode = await api(app, cashier.token).get(`/api/pos/catalog?q=${MARK}BAR`);
    expect(byBarcode.status).toBe(200);
    expect(byBarcode.body[0]).toMatchObject({ id: product.id, exact_match: true, sale_price: 10, iva_rate: 15, available: await stock() });
    const byName = await api(app, cashier.token).get(`/api/pos/catalog?q=${MARK.toLowerCase()} prod`);
    expect(byName.body.map((p: { id: string }) => p.id)).toContain(product.id);

    expect((await api(app, cashier.token).get('/api/pos/customers?q=a')).body).toEqual([]);
    expect((await api(app, cashier.token).get('/api/pos/customers?q=consum')).status).toBe(200);
  });

  it('solo un supervisor anula, con motivo; el stock vuelve y la venta sale del efectivo esperado', async () => {
    const before = await stock();
    expect((await api(app, cashier.token).post(`/api/pos/sales/${mixedSale}/void`, { reason: 'x' })).status).toBe(403);
    expect((await api(app, a.token).post(`/api/pos/sales/${mixedSale}/void`, {})).status).toBe(400);
    const voided = await api(app, a.token).post(`/api/pos/sales/${mixedSale}/void`, { reason: 'Cliente desistió', card_reversal_reference: 'REV-2' });
    expect(voided.status).toBe(201);
    expect(await stock()).toBe(before + 1);

    const row = await pool.query('SELECT status, void_reason, voided_by FROM sales WHERE id = $1', [mixedSale]);
    expect(row.rows[0]).toMatchObject({ status: 'cancelled', void_reason: 'Cliente desistió' });
    expect(row.rows[0].voided_by).toBeTruthy();

    const report = await api(app, cashier.token).get(`/api/pos/sessions/${session}/report`);
    // Efectivo: fondo 20 + venta en efectivo 23 (la mixta anulada no cuenta).
    expect(report.body.cash).toMatchObject({ cash_sales: 23, expected: 43 });
    expect(report.body.sales).toMatchObject({ count: 1, total: 23, voided_count: 2 });
  });

  it('desde el back-office no se anula ni se cobra una venta del POS', async () => {
    expect((await api(app, a.token).patch(`/api/sales/${cashSale}/cancel`)).status).toBe(400);
    const payment = await api(app, a.token).post(`/api/sales/${cashSale}/payments`, { method: 'cash', amount: 1 });
    expect(payment.status).toBe(400);
    expect(payment.body.message).toMatch(/no admiten pagos posteriores/);
  });

  it('una venta «para entregar» pasa a Despacho con su dirección; tomada por bodega ya no se anula desde la caja (D37)', async () => {
    const delivery = { address: 'Av. Amazonas N34-12 y Japón', city: 'Quito', phone: '0991234567', notes: 'Portón negro' };
    const card = [{ method: 'card', amount: 11.5, reference: `VOUCHER-ENTREGA-${MARK}` }];
    const anonymous = await sell(cashier.token, { items: [unit(1)], payments: card, delivery });
    expect(anonymous.status).toBe(400);
    expect(anonymous.body.message).toMatch(/identifica al cliente/);

    const customer = await api(app, a.token).post('/api/customers', { name: `${MARK} Cliente entrega`, customer_type: 'natural', identification_type: 'cedula' });
    expect(customer.status).toBe(201);
    expect((await sell(cashier.token, { items: [unit(1)], payments: card, customer_id: customer.body.id, delivery: { ...delivery, address: 'x' } })).status).toBe(400);
    const sold = await sell(cashier.token, { items: [unit(1)], payments: card, customer_id: customer.body.id, delivery });
    expect(sold.status).toBe(201);
    deliverySale = sold.body.sale_id;
    deliveryCustomer = customer.body.id;
    expect(sold.body.delivery_required).toBe(true);

    const ticket = await api(app, cashier.token).get(`/api/pos/sales/${sold.body.sale_id}`);
    expect(ticket.body).toMatchObject({ delivery_required: true, delivery_address: delivery.address, delivery_city: 'Quito' });

    const pending = (await api(app, a.token).get('/api/bodega/dispatch/sales')).body as Array<{ sale_id: string; address: string; city: string; phone: string; delivery_notes: string; terminal_code: string }>;
    expect(pending.find((s) => s.sale_id === sold.body.sale_id)).toMatchObject({ address: delivery.address, city: 'Quito', phone: delivery.phone, delivery_notes: 'Portón negro', terminal_code: MARK });
    // Una venta de mostrador común no aparece.
    expect(pending.some((s) => s.sale_id === cashSale)).toBe(false);

    const order = await api(app, a.token).post('/api/bodega/dispatch/orders', { sale_id: sold.body.sale_id });
    expect(order.status).toBe(201);
    const saved = await pool.query('SELECT shipping_address, shipping_city, shipping_phone, notes FROM fulfillment_orders WHERE sale_id = $1', [sold.body.sale_id]);
    expect(saved.rows[0]).toEqual({ shipping_address: delivery.address, shipping_city: 'Quito', shipping_phone: delivery.phone, notes: 'Portón negro' });
    expect((await api(app, a.token).get('/api/bodega/dispatch/sales')).body.some((s: { sale_id: string }) => s.sale_id === sold.body.sale_id)).toBe(false);

    const voided = await api(app, a.token).post(`/api/pos/sales/${sold.body.sale_id}/void`, { reason: 'El cliente ya no quiere', card_reversal_reference: 'REV-3' });
    expect(voided.status).toBe(409);
    expect(voided.body.message).toMatch(/Bodega ya está preparando/);
  });

  it('la Z cuadra con la suma de ventas por forma de pago; luego no se anula ni se vende en esa caja', async () => {
    const closed = await api(app, cashier.token).post(`/api/pos/sessions/${session}/close`, {
      counted_cash: 43,
      declared: await declareAll(api(app, cashier.token), session),
    });
    expect(closed.status).toBe(201);
    expect(closed.body.report_type).toBe('Z');
    const byMethod = closed.body.payments_by_method.reduce((sum: number, p: { amount: number }) => sum + p.amount, 0);
    expect(byMethod).toBe(closed.body.sales.total);
    expect(closed.body.cash).toMatchObject({ expected: 43, counted: 43, difference: 0 });

    const voidAfterClose = await api(app, a.token).post(`/api/pos/sales/${cashSale}/void`, { reason: 'Tarde' });
    expect(voidAfterClose.status).toBe(409);
    expect(voidAfterClose.body.message).toMatch(/devolución/);
    expect((await sell(cashier.token, { items: [unit(1)], payments: [{ method: 'cash', amount: 11.5 }] })).status).toBe(409);
  });

  it('otra empresa no ve ni anula ventas del POS de A', async () => {
    expect((await api(app, b.token).get(`/api/pos/sales/${cashSale}`)).status).toBe(404);
    expect((await api(app, b.token).post(`/api/pos/sales/${cashSale}/void`, { reason: 'Intruso' })).status).toBe(404);
    expect((await api(app, b.token).get(`/api/pos/catalog?q=${MARK}BAR`)).body).toEqual([]);
  });

  describe('devoluciones y notas de crédito (D38)', () => {
    let returnSession: string;
    const asCashier = () => api(app, cashier.token);
    const authorize = async () => {
      const auth = await asCashier().post('/api/pos/authorizations', { username: a.username, password: a.password, action: 'return' });
      expect(auth.status).toBe(201);
      return auth.body.authorization_id as string;
    };

    beforeAll(async () => {
      const opened = await asCashier().post('/api/pos/sessions', { terminal_id: terminal, opening_float: 20 });
      expect(opened.status).toBe(201);
      returnSession = opened.body.session.id;
    });

    it('bodega anula un pedido que no salió: libera la reserva y la venta vuelve a «por despachar»', async () => {
      const order = await pool.query(`SELECT id FROM fulfillment_orders WHERE sale_id = $1 AND status <> 'cancelled'`, [deliverySale]);
      const asAdmin = api(app, a.token);
      expect((await asAdmin.post(`/api/bodega/dispatch/orders/${order.rows[0].id}/cancel`, { reason: 'x' })).status).toBe(400);
      const cancelled = await asAdmin.post(`/api/bodega/dispatch/orders/${order.rows[0].id}/cancel`, { reason: 'El cliente lo retira en el local' });
      expect(cancelled.status).toBe(201);
      const reserved = await pool.query(
        `SELECT COALESCE(SUM(i.quantity), 0)::int q FROM inventory i JOIN fulfillment_items fi ON fi.reserved_inventory_id = i.id WHERE fi.fulfillment_order_id = $1`,
        [order.rows[0].id],
      );
      expect(reserved.rows[0].q).toBe(0);
      const pending = (await asAdmin.get('/api/bodega/dispatch/sales')).body as Array<{ sale_id: string }>;
      expect(pending.some((s) => s.sale_id === deliverySale)).toBe(true);
    });

    it('devuelve en efectivo con la clave del supervisor; no deja devolver más de lo vendido', async () => {
      const lookup = await asCashier().get(`/api/pos/returns/lookup?number=${encodeURIComponent((await pool.query('SELECT sale_number FROM sales WHERE id = $1', [cashSale])).rows[0].sale_number)}`);
      expect(lookup.status).toBe(200);
      const line = lookup.body.lines[0];
      expect(line).toMatchObject({ quantity: 2, returnable: 2, unit_refund: 11.5 });

      const body = { sale_id: cashSale, refund_method: 'cash', reason: 'No le quedó al cliente', items: [{ sale_item_id: line.sale_item_id, quantity: 1, condition: 'good' }] };
      expect((await asCashier().post('/api/pos/returns', body)).status).toBe(403);
      expect((await asCashier().post('/api/pos/returns', { ...body, refund_method: 'credit_note', authorization_id: await authorize() })).status).toBe(400); // consumidor final

      const before = await stock();
      const done = await asCashier().post('/api/pos/returns', { ...body, authorization_id: await authorize() });
      expect(done.status).toBe(201);
      expect(done.body).toMatchObject({ refund_amount: 11.5, refund_method: 'cash', credit_note: null });
      expect(done.body.return_number).toMatch(/^RET-\d{4}-\d{6}$/);
      expect(await stock()).toBe(before + 1);
      const report = await asCashier().get(`/api/pos/sessions/${returnSession}/report`);
      expect(report.body.cash).toMatchObject({ cash_out: 11.5, expected: 8.5 });

      const again = await asCashier().post('/api/pos/returns', { ...body, items: [{ sale_item_id: line.sale_item_id, quantity: 2 }], authorization_id: await authorize() });
      expect(again.status).toBe(409);
      expect(again.body.message).toMatch(/solo quedan 1/);
      const receipt = await asCashier().get(`/api/pos/returns/${done.body.id}`);
      expect(receipt.body).toMatchObject({ refund_amount: 11.5, items: [expect.objectContaining({ quantity: 1, condition: 'opened' })] });
      expect((await api(app, b.token).get(`/api/pos/returns/${done.body.id}`)).status).toBe(404);
    });

    it('con nota de crédito lo dañado va a cuarentena y el saldo paga la próxima compra (y vuelve si se anula)', async () => {
      const lookup = await asCashier().get(`/api/pos/returns/lookup?number=${encodeURIComponent((await pool.query('SELECT sale_number FROM sales WHERE id = $1', [deliverySale])).rows[0].sale_number)}`);
      expect(lookup.body.blocked).toBeNull();
      const done = await asCashier().post('/api/pos/returns', {
        sale_id: deliverySale,
        refund_method: 'credit_note',
        reason: 'Llegó roto de fábrica',
        items: [{ sale_item_id: lookup.body.lines[0].sale_item_id, quantity: 1, condition: 'damaged' }],
        authorization_id: await authorize(),
      });
      expect(done.status).toBe(201);
      expect(done.body.credit_note.credit_number).toMatch(/^NC-\d{4}-\d{6}$/);
      const damaged = await pool.query(`SELECT i.quantity, i.stock_status FROM inventory i JOIN return_items ri ON ri.inventory_id = i.id WHERE ri.return_id = $1`, [done.body.id]);
      expect(damaged.rows[0]).toMatchObject({ stock_status: 'damaged' });

      const notes = (await asCashier().get(`/api/pos/customers/${deliveryCustomer}/credit-notes`)).body as Array<{ id: string; balance: number }>;
      expect(notes).toEqual([expect.objectContaining({ id: done.body.credit_note.id, balance: 11.5 })]);

      // Paga una compra con la nota (el saldo es del cliente: sin cliente no se acepta).
      const pay = [{ method: 'credit_note', amount: 11.5, credit_note_id: done.body.credit_note.id }];
      expect((await sell(cashier.token, { items: [unit(1)], payments: pay })).status).toBe(400);
      const paid = await sell(cashier.token, { items: [unit(1)], payments: pay, customer_id: deliveryCustomer });
      expect(paid.status).toBe(201);
      expect((await asCashier().get(`/api/pos/customers/${deliveryCustomer}/credit-notes`)).body).toEqual([]);
      expect((await sell(cashier.token, { items: [unit(1)], payments: pay, customer_id: deliveryCustomer })).status).toBe(400);

      // Si esa venta se anula, el saldo vuelve a la nota.
      expect((await api(app, a.token).post(`/api/pos/sales/${paid.body.sale_id}/void`, { reason: 'Error de caja', card_reversal_reference: 'REV-4' })).status).toBe(201);
      const restored = (await asCashier().get(`/api/pos/customers/${deliveryCustomer}/credit-notes`)).body as Array<{ balance: number }>;
      expect(restored[0].balance).toBe(11.5);
    });
  });
});
