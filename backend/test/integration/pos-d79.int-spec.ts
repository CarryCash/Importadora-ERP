import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { PosOfflineService } from '../../src/pos/pos-offline.service';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * D79: pendientes menores del POS. Atajos configurables, historial de configuración, dirección del
 * cliente en la venta, margen mínimo y orden de precios, adquirentes por tarjeta y sin conexión ampliado
 * (crédito, vales, series y apertura de la caja sin servidor).
 * Producto: $10 + IVA 15 % → $11,50; costo $4.
 */
describe('POS: pendientes menores (D79)', () => {
  const MARK = `ZZM${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let offlineCashier: { userId: string; token: string };
  let terminal: string;
  let terminal2: string;
  let session: string;
  let product: string;
  let customer: string;
  let original: Record<string, unknown>;

  const admin = () => api(app, a.token);
  const as = (who: { token: string }) => api(app, who.token);
  const sell = (token: string, body: object) =>
    request(app.getHttpServer()).post('/api/pos/sales').set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send(body);
  const freePoint = async () => {
    const used = new Set((await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point));
    return Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).find((p) => !used.has(p));
  };

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');
    offlineCashier = await createUserWithRole(app, pool, a, 'cajero');
    terminal = (await admin().post('/api/pos/terminals', { branch_id: a.branchId, code: MARK, name: 'Caja D79', emission_point: await freePoint() })).body.id;
    terminal2 = (await admin().post('/api/pos/terminals', { branch_id: a.branchId, code: `${MARK}B`, name: 'Caja D79 B', emission_point: await freePoint() })).body.id;
    await admin().put(`/api/pos/cashiers/${cashier.userId}/assignment`, { terminal_id: terminal });
    await admin().put(`/api/pos/cashiers/${offlineCashier.userId}/assignment`, { terminal_id: terminal2 });

    const code = `M${randomUUID().slice(0, 6)}`;
    const warehouse = (await pool.query(
      `INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`,
      [a.companyId, a.branchId, `${MARK} Bodega`, code],
    )).rows[0].id;
    const location = (await pool.query(
      `INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Percha', true) RETURNING id`,
      [a.companyId, warehouse, `${code}-A`],
    )).rows[0].id;
    product = (await pool.query(
      `INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, 15) RETURNING id`,
      [a.companyId, `${MARK} Producto`, `${MARK}-P`],
    )).rows[0].id;
    const batch = (await pool.query(
      `INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 4) RETURNING id`,
      [product, `L-${MARK}`],
    )).rows[0].id;
    await pool.query(
      `INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 100, 'available')`,
      [batch, warehouse, location],
    );
    customer = (await pool.query(
      `INSERT INTO customers (company_id, code, name, identification_type, identification_number, credit_limit, payment_terms, is_active)
       VALUES ($1, $2, $3, 'CEDULA', '1710034065', 50, 30, true) RETURNING id`,
      [a.companyId, `${MARK}C`, `${MARK} Cliente`],
    )).rows[0].id;

    original = (await admin().get('/api/pos/settings')).body;
    // Descuentos libres para el cajero: así lo que frena la venta es el margen.
    await admin().patch('/api/pos/settings', { cashier_max_discount_percent: 100 });
    const opened = await as(cashier).post('/api/pos/sessions', { terminal_id: terminal, opening_float: 20 });
    expect(opened.status).toBe(201);
    session = opened.body.session.id;
  });

  afterAll(async () => {
    await admin()?.patch('/api/pos/settings', {
      cashier_max_discount_percent: original?.cashier_max_discount_percent,
      shortcuts: {},
      min_margin_percent: 0,
      min_margin_action: 'authorize',
      price_priority: ['customer', 'assigned', 'segment', 'branch'],
      promotion_mode: 'lowest',
      offline_credit_enabled: false,
      offline_vouchers_enabled: false,
      offline_serials_enabled: false,
      offline_open_enabled: false,
    }).catch(() => undefined);
    await pool?.query('DELETE FROM pos_card_routes WHERE company_id = $1 AND notes = $2', [a?.companyId, MARK]).catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('atajos: la empresa cambia una tecla, la caja pisa otra y no se repiten', async () => {
    const saved = await admin().patch('/api/pos/settings', { shortcuts: { search: 'F6' } });
    expect(saved.status).toBe(200);
    expect(saved.body.shortcuts).toEqual({ search: 'F6' });
    expect((await admin().patch('/api/pos/settings', { shortcuts: { search: 'F5' } })).status).toBe(400);

    expect((await admin().put(`/api/pos/terminals/${terminal}/shortcuts`, { shortcuts: { charge: 'F6' } })).status).toBe(400);
    expect((await admin().put(`/api/pos/terminals/${terminal}/shortcuts`, { shortcuts: { charge: 'Ctrl+b' } })).status).toBe(200);

    const mine = await as(cashier).get(`/api/pos/settings?terminal_id=${terminal}`);
    expect(mine.body.shortcuts_effective).toMatchObject({ search: 'F6', charge: 'Ctrl+b', help: 'F1' });
    const other = await as(cashier).get(`/api/pos/settings?terminal_id=${terminal2}`);
    expect(other.body.shortcuts_effective.charge).toBe('F9');
  });

  it('historial: el cambio de configuración se ve con su antes y después', async () => {
    const res = await admin().get('/api/config-history?module=pos&limit=50');
    expect(res.status).toBe(200);
    const row = res.body.rows.find((r: any) => r.action === 'pos.settings' && r.changes.some((c: any) => c.field === 'shortcuts'));
    expect(row).toBeTruthy();
    expect(row.changes.find((c: any) => c.field === 'shortcuts').after).toEqual({ search: 'F6' });
    expect((await as(cashier).get('/api/config-history')).status).toBe(403);
  });

  it('orden de precios: se guarda limpio y rechaza fuentes que no existen', async () => {
    const ok = await admin().patch('/api/pos/settings', { price_priority: ['branch', 'customer', 'assigned', 'segment'], promotion_mode: 'customer' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ price_priority: ['branch', 'customer', 'assigned', 'segment'], promotion_mode: 'customer' });
    expect((await admin().patch('/api/pos/settings', { price_priority: ['branch', 'nada'] })).status).toBe(400);
  });

  it('margen mínimo: bloquea o pide autorización según la empresa', async () => {
    // 5 % de descuento: $9,50 sobre costo $4 = 137,5 % de margen (sobre el costo); se exige 150 %.
    const body = { items: [{ product_id: product, quantity: 1, discount: 5 }], payments: [{ method: 'cash', amount: 10.93 }] };
    await admin().patch('/api/pos/settings', { min_margin_percent: 150, min_margin_action: 'block' });
    const blocked = await sell(cashier.token, body);
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toMatch(/margen mínimo/);

    await admin().patch('/api/pos/settings', { min_margin_action: 'authorize' });
    const ask = await sell(cashier.token, body);
    expect(ask.status).toBe(403);
    expect(ask.body.message).toMatch(/margen mínimo/);

    // Sin descuento no se revisa (precio de lista).
    expect((await sell(cashier.token, { items: [{ product_id: product, quantity: 1 }], payments: [{ method: 'cash', amount: 11.5 }] })).status).toBe(201);
    await admin().patch('/api/pos/settings', { min_margin_percent: 0 });
  });

  it('dirección: la caja agrega una y la venta la lleva en el ticket', async () => {
    const added = await as(cashier).post(`/api/pos/customers/${customer}/addresses`, { street: 'Av. Amazonas', street_number: 'N24-10', intersection: 'Colón', city: 'Quito' });
    expect(added.status).toBe(201);
    const list = await as(cashier).get(`/api/pos/customers/${customer}/addresses`);
    expect(list.body.addresses.some((x: any) => x.id === added.body.id)).toBe(true);

    const sale = await sell(cashier.token, { customer_id: customer, customer_address_id: added.body.id, items: [{ product_id: product, quantity: 1 }], payments: [{ method: 'cash', amount: 11.5 }] });
    expect(sale.status).toBe(201);
    const row = await pool.query('SELECT customer_address_id FROM sales WHERE id = $1', [sale.body.sale_id]);
    expect(row.rows[0].customer_address_id).toBe(added.body.id);
    const ticket = await as(cashier).get(`/api/pos/sales/${sale.body.sale_id}`);
    expect(ticket.body.customer_address).toMatch(/Amazonas N24-10 y Colón, Quito/);

    // Una dirección de otro cliente no se acepta.
    const other = await sell(cashier.token, { items: [{ product_id: product, quantity: 1 }], customer_address_id: added.body.id, payments: [{ method: 'cash', amount: 11.5 }] });
    expect(other.status).toBe(400);
  });

  it('tarjetas: la regla elige el adquirente y la caja avisa si no tiene ese datáfono', async () => {
    expect((await admin().post('/api/pos/config/card-routes', { provider: 'otro' })).status).toBe(400);
    expect((await admin().post('/api/pos/config/card-routes', { provider: 'datafast', card_type: 'debit', credit_mode: 'deferred' })).status).toBe(400);
    const route = await admin().post('/api/pos/config/card-routes', { provider: 'medianet', card_brand: 'diners', priority: 5, deferred_months: [3, 6], notes: MARK });
    expect(route.status).toBe(201);
    const preview = await as(cashier).get('/api/pos/card/route?card_brand=diners&card_type=credit');
    expect(preview.body).toMatchObject({ routing: true, ready: true, provider: 'medianet', deferred_months: [3, 6] });
    expect(preview.body.error).toMatch(/Medianet/);
    const none = await as(cashier).get('/api/pos/card/route?card_brand=visa&card_type=credit');
    expect(none.body.error).toMatch(/No hay un adquirente/);
    const routeId = route.body.routes.find((r: any) => r.notes === MARK).id;
    expect((await request(app.getHttpServer()).delete(`/api/pos/config/card-routes/${routeId}`).set('Authorization', `Bearer ${a.token}`)).status).toBe(200);
    expect((await as(cashier).get('/api/pos/card/route?card_brand=visa&card_type=credit')).body).toEqual({ routing: false });
  });

  it('sin conexión: crédito y vales solo si la empresa los activa; el vale usado queda pendiente', async () => {
    const queued = (sale: object, charged: number) => ({
      client_id: randomUUID(), session_id: session, offline_number: `${MARK}-${Math.floor(Math.random() * 9999)}`,
      sold_at: new Date().toISOString(), charged_total: charged, sale,
    });
    const credit = { items: [{ product_id: product, quantity: 1, discount: 0, unit_price: 10 }], customer_id: customer, discount: 0, payments: [], credit_amount: 11.5 };
    const refused = await as(cashier).post('/api/pos/offline/sales', queued(credit, 11.5));
    expect(refused.body.status).toBe('failed');
    expect(refused.body.error).toMatch(/crédito/);

    await admin().patch('/api/pos/settings', { offline_credit_enabled: true, offline_vouchers_enabled: true, offline_open_enabled: true, offline_open_hours: 24 });
    const catalog = await as(cashier).get('/api/pos/offline/catalog');
    expect(catalog.body).toMatchObject({ offline_credit: true, offline_vouchers: true });
    expect(catalog.body.open_grant.terminal_id).toBe(terminal);

    const ok = await as(cashier).post('/api/pos/offline/sales', queued(credit, 11.5));
    expect(ok.status).toBe(201);
    expect(['synced', 'review']).toContain(ok.body.status);
    const receivable = await pool.query('SELECT total::float total FROM receivables WHERE sale_id = $1', [ok.body.sale_id]);
    expect(receivable.rows[0].total).toBe(11.5);

    // Vale ya usado en otra caja: no se descuenta y la venta queda con saldo pendiente, por revisar.
    const note = (await pool.query(
      `INSERT INTO customer_credit_notes (company_id, customer_id, credit_number, amount, balance, status) VALUES ($1, $2, $3, 20, 0, 'used') RETURNING id`,
      [a.companyId, customer, `${MARK}V`],
    )).rows[0].id;
    const voucher = await as(cashier).post('/api/pos/offline/sales', queued({
      items: [{ product_id: product, quantity: 1, discount: 0, unit_price: 10 }], customer_id: customer, discount: 0,
      payments: [{ method: 'credit_note', credit_note_id: note, amount: 11.5, reference: `${MARK}V` }],
    }, 11.5));
    expect(voucher.body.status).toBe('review');
    expect(voucher.body.issues.join(' ')).toMatch(/ya se usó/);
    const sale = await pool.query('SELECT payment_status FROM sales WHERE id = $1', [voucher.body.sale_id]);
    expect(sale.rows[0].payment_status).not.toBe('paid');
  });

  it('abrir sin servidor: el turno se registra con su id, una sola vez y marcado', async () => {
    const id = randomUUID();
    const openedAt = new Date(Date.now() - 60_000).toISOString();
    const grant = PosOfflineService.signGrant({ c: a.companyId, u: offlineCashier.userId, t: terminal2, exp: Date.now() + 3_600_000 });
    const body = { session_id: id, terminal_id: terminal2, opened_at: openedAt, opening_float: 15, grant };

    expect((await as(offlineCashier).post('/api/pos/offline/sessions', { ...body, terminal_id: terminal })).status).toBe(403);
    expect((await as(cashier).post('/api/pos/offline/sessions', body)).status).toBe(403);
    const created = await as(offlineCashier).post('/api/pos/offline/sessions', body);
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ status: 'created', session_id: id });
    expect((await as(offlineCashier).post('/api/pos/offline/sessions', body)).body.status).toBe('exists');

    const row = (await pool.query('SELECT opened_offline, offline_synced_at, opening_float::float f, opened_at FROM cash_sessions WHERE id = $1', [id])).rows[0];
    expect(row.opened_offline).toBe(true);
    expect(row.offline_synced_at).toBeTruthy();
    expect(row.f).toBe(15);
    expect(new Date(row.opened_at).toISOString()).toBe(openedAt);

    // Las ventas de la cola apuntan a ese turno.
    const sale = await as(offlineCashier).post('/api/pos/offline/sales', {
      client_id: randomUUID(), session_id: id, offline_number: `${MARK}-OPEN`, sold_at: new Date().toISOString(), charged_total: 11.5,
      sale: { items: [{ product_id: product, quantity: 1, discount: 0, unit_price: 10 }], customer_id: null, discount: 0, payments: [{ method: 'cash', amount: 11.5 }] },
    });
    expect(['synced', 'review']).toContain(sale.body.status);
    const list = await admin().get(`/api/pos/sessions?terminal_id=${terminal2}`);
    const shift = (list.body.rows ?? list.body).find((s: any) => s.id === id);
    expect(shift.opened_offline).toBe(true);

    // Permiso vencido: no se acepta.
    const late = PosOfflineService.signGrant({ c: a.companyId, u: offlineCashier.userId, t: terminal2, exp: Date.now() - 120_000 });
    expect((await as(offlineCashier).post('/api/pos/offline/sessions', { ...body, session_id: randomUUID(), grant: late })).status).toBe(403);
  });
});
