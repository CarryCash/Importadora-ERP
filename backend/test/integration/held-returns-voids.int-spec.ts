import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * D53: ventas en espera en el servidor (número, vencimiento, quién la atiende, mercadería apartada),
 * devoluciones ampliadas (búsqueda sin ticket, motivos, estado del producto, reembolso por el mismo
 * medio, aviso de nota de crédito electrónica) y anulaciones con solicitud y aprobación.
 * Producto: $10 + IVA 15 % = $11.50.
 */
describe('POS: ventas en espera, devoluciones y anulaciones (D53)', () => {
  const MARK = `ZZH${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let relief: { userId: string; token: string };
  let boss: { userId: string; username: string; password: string; token: string };
  let product: string;
  let customer: string;
  let identification: string;
  const methods: Record<string, string> = {};

  const as = (who: { token: string }) => api(app, who.token);
  const sell = (who: { token: string }, body: object) =>
    request(app.getHttpServer()).post('/api/pos/sales').set('Authorization', `Bearer ${who.token}`).set('Idempotency-Key', randomUUID()).send(body);
  const items = (quantity = 1) => [{ product_id: product, quantity }];
  const cashSale = (who: { token: string }, quantity = 1, extra: object = {}) =>
    sell(who, { items: items(quantity), payments: [{ method: 'cash', payment_method_id: methods.cash, amount: 11.5 * quantity, tendered_amount: 11.5 * quantity }], ...extra });
  const cardSale = (who: { token: string }, quantity = 1, extra: object = {}) =>
    sell(who, {
      items: items(quantity),
      payments: [{ method: 'card', payment_method_id: methods.card, amount: 11.5 * quantity, card_last4: '4242', authorization_code: `A${randomUUID().slice(0, 8)}`, card_batch: '7' }],
      ...extra,
    });
  const hold = (who: { token: string }, quantity: number, extra: object = {}) =>
    as(who).post('/api/pos/held-sales', {
      cart: [{ key: 'k1', product: { id: product, name: `${MARK} Producto` }, quantity, discount: 0 }],
      items: items(quantity),
      customer_id: null,
      discount: 0,
      price_list_id: null,
      estimated_total: 11.5 * quantity,
      ...extra,
    });

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');
    relief = await createUserWithRole(app, pool, a, 'cajero');
    boss = await createUserWithRole(app, pool, a, 'jefe_ventas');

    const used = new Set((await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point));
    const points = Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).filter((p) => !used.has(p));
    const terminals: string[] = [];
    for (const [i, who] of [cashier, relief].entries()) {
      const t = (await api(app, a.token).post('/api/pos/terminals', { branch_id: a.branchId, code: `${MARK}${i}`, name: `Caja ${i}`, emission_point: points[i] })).body.id;
      terminals.push(t);
      expect((await api(app, a.token).put(`/api/pos/cashiers/${who.userId}/assignment`, { terminal_id: t })).status).toBe(200);
    }

    const code = `H${randomUUID().slice(0, 6)}`;
    const warehouse = (await pool.query(`INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`, [a.companyId, a.branchId, `${MARK} Bodega`, code])).rows[0].id;
    const location = (await pool.query(`INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Percha 1', true) RETURNING id`, [a.companyId, warehouse, `${code}-A1`])).rows[0].id;
    product = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, 15) RETURNING id`, [a.companyId, `${MARK} Producto`, `${MARK}-SKU`])).rows[0].id;
    const batch = (await pool.query(`INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 4) RETURNING id`, [product, `L-${MARK}`])).rows[0].id;
    await pool.query(`INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 100, 'available')`, [batch, warehouse, location]);
    identification = '1710034065';
    customer = (await pool.query(
      `INSERT INTO customers (company_id, name, code, identification_type, identification_number, is_active) VALUES ($1, $2, $3, 'cedula', $4, true) RETURNING id`,
      [a.companyId, `${MARK} Cliente`, `C-${MARK}`, identification],
    )).rows[0].id;
    const cash = (await pool.query(`SELECT id FROM payment_methods WHERE company_id = $1 AND kind = 'cash'`, [a.companyId])).rows[0];
    if (cash) methods.cash = cash.id;
    for (const [kind, sri] of [['cash', '01'], ['card', '19']]) {
      if (methods[kind]) continue;
      methods[kind] = (await pool.query(
        `INSERT INTO payment_methods (company_id, name, kind, sri_code, sort_order) VALUES ($1, $2, $3, $4, 999) RETURNING id`,
        [a.companyId, `${MARK} ${kind}`, kind, sri],
      )).rows[0].id;
    }

    for (const [i, who] of [cashier, relief].entries()) {
      expect((await as(who).post('/api/pos/sessions', { terminal_id: terminals[i], opening_float: 50 })).status).toBe(201);
    }
  });

  afterAll(async () => {
    await api(app, a.token).patch('/api/pos/settings', { hold_reserve_stock: false, hold_hours: 24 }).catch(() => undefined);
    await pool?.query('DELETE FROM payment_methods WHERE company_id = $1 AND name LIKE $2', [a?.companyId, `${MARK}%`]).catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  describe('ventas en espera', () => {
    it('se guarda con número ESP, la ve otro cajero de la sucursal y la cobra quien la retoma', async () => {
      const held = await hold(cashier, 2, { customer_id: customer, notes: 'Vuelve a las 4' });
      expect(held.status).toBe(201);
      expect(held.body.hold_number).toMatch(/^ESP-\d{4}-\d{6}$/);
      expect(held.body).toMatchObject({ status: 'held', customer_name: `${MARK} Cliente`, notes: 'Vuelve a las 4', units: 2, reserves_stock: false });

      const seen = (await as(relief).get('/api/pos/held-sales')).body.find((h: any) => h.id === held.body.id);
      expect(seen).toBeDefined();

      expect((await as(relief).post(`/api/pos/held-sales/${held.body.id}/resume`, {})).status).toBe(201);
      const busy = await as(cashier).post(`/api/pos/held-sales/${held.body.id}/resume`, {});
      expect(busy.status).toBe(409);
      expect(busy.body.message).toMatch(/La está atendiendo .*Confirma/);
      const taken = await as(cashier).post(`/api/pos/held-sales/${held.body.id}/resume`, { force: true });
      expect(taken.status).toBe(201);
      expect(taken.body.resumed_by).toBe(cashier.userId);

      // Solo quien la tiene en su caja la puede volver a guardar.
      expect((await hold(relief, 1, { id: held.body.id })).status).toBe(409);

      const sale = await cashSale(cashier, 2, { customer_id: customer, held_sale_id: held.body.id });
      expect(sale.status).toBe(201);
      const row = (await pool.query('SELECT status, sale_id, closed_by FROM pos_held_sales WHERE id = $1', [held.body.id])).rows[0];
      expect(row).toMatchObject({ status: 'sold', sale_id: sale.body.sale_id, closed_by: cashier.userId });
    });

    it('con «apartar mercadería» las unidades en espera no se venden a otro cliente', async () => {
      expect((await api(app, a.token).patch('/api/pos/settings', { hold_reserve_stock: true })).status).toBe(200);
      const stock = Number((await pool.query(`SELECT SUM(i.quantity) q FROM inventory i JOIN product_batches b ON b.id = i.batch_id WHERE b.product_id = $1 AND i.stock_status = 'available'`, [product])).rows[0].q);
      const held = await hold(cashier, stock - 1);
      expect(held.status).toBe(201);
      expect(held.body.reserves_stock).toBe(true);

      const tooMuch = await hold(relief, 2);
      expect(tooMuch.status).toBe(409);
      expect(tooMuch.body.message).toMatch(/quedan 1 libres/);

      const blocked = await cashSale(relief, 2);
      expect(blocked.status).toBe(400);
      expect(blocked.body.message).toMatch(/apartadas en ventas en espera/);

      const catalog = (await as(relief).get(`/api/pos/catalog?q=${MARK}`)).body.find((p: any) => p.id === product);
      expect(catalog).toMatchObject({ available: 1, reserved: stock - 1 });

      const discard = await as(relief).post(`/api/pos/held-sales/${held.body.id}/discard`, { reason: 'El cliente no volvió' });
      expect(discard.status).toBe(201);
      expect((await cashSale(relief, 2)).status).toBe(201);
      expect((await api(app, a.token).patch('/api/pos/settings', { hold_reserve_stock: false })).status).toBe(200);
    });

    it('vencida no se puede retomar y queda en el historial (nunca se borra)', async () => {
      const held = await hold(cashier, 1);
      await pool.query(`UPDATE pos_held_sales SET expires_at = now() - interval '1 second' WHERE id = $1`, [held.body.id]);
      expect((await as(cashier).get('/api/pos/held-sales')).body.some((h: any) => h.id === held.body.id)).toBe(false);
      const resume = await as(cashier).post(`/api/pos/held-sales/${held.body.id}/resume`, {});
      expect(resume.status).toBe(409);
      expect(resume.body.message).toMatch(/venció/);
      const day = new Date().toISOString().slice(0, 10);
      const history = await api(app, a.token).get(`/api/pos/held-sales/history?from=2000-01-01&to=2100-01-01&_=${day}`);
      expect(history.status).toBe(200);
      expect(history.body.find((h: any) => h.id === held.body.id)).toMatchObject({ status: 'expired' });
    });
  });

  describe('devoluciones', () => {
    it('busca sin ticket, usa motivos del catálogo, manda lo defectuoso a cuarentena y reversa en la tarjeta', async () => {
      const sale = await cardSale(cashier, 2, { customer_id: customer });
      expect(sale.status).toBe(201);

      const found = await as(cashier).get(`/api/pos/returns/search?q=${identification}`);
      expect(found.status).toBe(200);
      expect(found.body.some((s: any) => s.id === sale.body.sale_id)).toBe(true);

      const lookup = (await as(cashier).get(`/api/pos/returns/lookup?number=${sale.body.sale_number}`)).body;
      expect(lookup.refundable_by_method).toEqual({ card: 23, transfer: 0 });

      const reasons = (await as(cashier).get('/api/pos/reasons?kind=return')).body;
      const defect = reasons.find((r: any) => r.label === 'Producto defectuoso');
      expect(defect).toBeDefined();

      const auth = await as(cashier).post('/api/pos/authorizations', { username: boss.username, password: boss.password, action: 'return' });
      const base = {
        sale_id: sale.body.sale_id,
        reason_id: defect.id,
        reason: 'No enciende',
        items: [{ sale_item_id: lookup.lines[0].sale_item_id, quantity: 1, condition: 'defective' }],
        authorization_id: auth.body.authorization_id,
      };
      const noRef = await as(cashier).post('/api/pos/returns', { ...base, refund_method: 'card' });
      expect(noRef.status).toBe(400);

      const auth2 = await as(cashier).post('/api/pos/authorizations', { username: boss.username, password: boss.password, action: 'return' });
      const ok = await as(cashier).post('/api/pos/returns', { ...base, refund_method: 'card', refund_reference: `REV-${MARK}`, authorization_id: auth2.body.authorization_id });
      expect(ok.status).toBe(201);

      const receipt = (await as(cashier).get(`/api/pos/returns/${ok.body.id}`)).body;
      expect(receipt).toMatchObject({ refund_method: 'card', refund_reference: `REV-${MARK}`, requires_electronic_credit_note: false });
      expect(receipt.reason).toBe('Producto defectuoso: No enciende');
      expect(receipt.items[0].condition).toBe('defective');
      const stock = (await pool.query(
        `SELECT i.stock_status FROM inventory i JOIN product_batches b ON b.id = i.batch_id WHERE b.product_id = $1 AND i.stock_status <> 'available'`,
        [product],
      )).rows;
      expect(stock.length).toBeGreaterThan(0);

      const after = (await as(cashier).get(`/api/pos/returns/lookup?number=${sale.body.sale_number}`)).body;
      expect(after.refundable_by_method.card).toBe(11.5);
    });

    it('si la venta tuvo factura, la devolución queda marcada «requiere nota de crédito electrónica»', async () => {
      const sale = await cashSale(cashier, 1);
      // Toda venta tiene su registro «no emitida»; el aviso es solo si se emitió la factura electrónica.
      await pool.query(`UPDATE invoices SET status = 'authorized' WHERE sale_id = $1`, [sale.body.sale_id]);
      const lookup = (await as(cashier).get(`/api/pos/returns/lookup?number=${sale.body.sale_number}`)).body;
      const auth = await as(cashier).post('/api/pos/authorizations', { username: boss.username, password: boss.password, action: 'return' });
      const ret = await as(cashier).post('/api/pos/returns', {
        sale_id: sale.body.sale_id,
        refund_method: 'cash',
        reason: 'Cambio de opinión del cliente',
        items: [{ sale_item_id: lookup.lines[0].sale_item_id, quantity: 1, condition: 'sealed' }],
        authorization_id: auth.body.authorization_id,
      });
      expect(ret.status).toBe(201);
      expect((await as(cashier).get(`/api/pos/returns/${ret.body.id}`)).body.requires_electronic_credit_note).toBe(true);
      const history = (await api(app, a.token).get('/api/pos/returns/history?from=2000-01-01&to=2100-01-01')).body;
      expect(history.find((r: any) => r.id === ret.body.id)).toMatchObject({ requires_electronic_credit_note: true, conditions: 'sealed' });
    });
  });

  describe('anulaciones', () => {
    it('el cajero sin permiso deja la solicitud; el supervisor la aprueba con el reverso de la tarjeta', async () => {
      const sale = await cardSale(cashier, 1);
      expect((await as(cashier).post(`/api/pos/sales/${sale.body.sale_id}/void`, { reason: 'Error' })).status).toBe(403);

      const reasons = (await as(cashier).get('/api/pos/reasons?kind=void')).body;
      const wrong = reasons.find((r: any) => r.label === 'Error al registrar productos');
      const req = await as(cashier).post(`/api/pos/sales/${sale.body.sale_id}/void-request`, { reason_id: wrong.id, reason: 'Marqué otro modelo' });
      expect(req.status).toBe(201);
      expect(req.body.status).toBe('pending');
      expect((await as(cashier).post(`/api/pos/sales/${sale.body.sale_id}/void-request`, { reason: 'Otra vez' })).status).toBe(409);

      const mine = (await as(cashier).get(`/api/pos/sales/${sale.body.sale_id}`)).body;
      expect(mine.status).toBe('completed');

      const pending = (await as(boss).get('/api/pos/void-requests?status=pending')).body.find((r: any) => r.id === req.body.request_id);
      expect(pending).toMatchObject({ has_card: true, reason: 'Error al registrar productos: Marqué otro modelo' });

      const noReversal = await as(boss).post(`/api/pos/void-requests/${req.body.request_id}/approve`, {});
      expect(noReversal.status).toBe(400);
      expect(noReversal.body.message).toMatch(/reverso/);

      const approved = await as(boss).post(`/api/pos/void-requests/${req.body.request_id}/approve`, { card_reversal_reference: `RV-${MARK}` });
      expect(approved.status).toBe(201);
      const ticket = (await as(cashier).get(`/api/pos/sales/${sale.body.sale_id}`)).body;
      expect(ticket).toMatchObject({ status: 'cancelled', card_reversal_reference: `RV-${MARK}` });
      expect(ticket.voided_by_name).toMatch(/jefe_ventas/);
      expect(ticket.void_requested_by_name).toMatch(/cajero/);
    });

    it('el supervisor rechaza con motivo; el cajero ve el rechazo en su turno', async () => {
      const sale = await cashSale(cashier, 1);
      const req = await as(cashier).post(`/api/pos/sales/${sale.body.sale_id}/void-request`, { reason: 'El cliente desistió' });
      expect(req.body.status).toBe('pending');
      expect((await as(cashier).post(`/api/pos/void-requests/${req.body.request_id}/approve`, {})).status).toBe(403);
      expect((await as(boss).post(`/api/pos/void-requests/${req.body.request_id}/reject`, {})).status).toBe(400);
      expect((await as(boss).post(`/api/pos/void-requests/${req.body.request_id}/reject`, { notes: 'El producto ya salió' })).status).toBe(201);
      const sessionId = (await pool.query('SELECT cash_session_id FROM sales WHERE id = $1', [sale.body.sale_id])).rows[0].cash_session_id;
      const row = (await as(cashier).get(`/api/pos/sessions/${sessionId}/sales`)).body.find((s: any) => s.id === sale.body.sale_id);
      expect(row).toMatchObject({ status: 'completed', void_request_status: 'rejected', void_request_notes: 'El producto ya salió' });
    });

    it('con la clave del supervisor en la caja se anula en el acto', async () => {
      const sale = await cashSale(cashier, 1);
      const auth = await as(cashier).post('/api/pos/authorizations', { username: boss.username, password: boss.password, action: 'void' });
      expect(auth.status).toBe(201);
      const done = await as(cashier).post(`/api/pos/sales/${sale.body.sale_id}/void-request`, { reason: 'Cobro duplicado', authorization_id: auth.body.authorization_id });
      expect(done.status).toBe(201);
      expect(done.body.status).not.toBe('pending');
      const req = (await pool.query(`SELECT status, requested_by, decided_by FROM pos_void_requests WHERE sale_id = $1`, [sale.body.sale_id])).rows[0];
      expect(req).toMatchObject({ status: 'approved', requested_by: cashier.userId, decided_by: boss.userId });
      expect((await pool.query('SELECT status FROM sales WHERE id = $1', [sale.body.sale_id])).rows[0].status).toBe('cancelled');
    });
  });
});
