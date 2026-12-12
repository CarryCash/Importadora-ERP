import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * Buscador inteligente del POS (D49): códigos adicionales, marca y referencia, variantes,
 * series o IMEI (venta, anulación y devolución) y productos inactivos con permiso.
 */
describe('POS: buscador, variantes, series e inactivos', () => {
  const MARK = `ZZS${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let warehouse: string;
  let location: string;
  let plain: string;
  let parent: string;
  let phone: string;
  let inactive: string;

  const sell = (body: object) =>
    request(app.getHttpServer()).post('/api/pos/sales').set('Authorization', `Bearer ${cashier.token}`).set('Idempotency-Key', randomUUID()).send(body);
  const asCashier = () => api(app, cashier.token);
  const supervisor = async (action: string) =>
    (await asCashier().post('/api/pos/authorizations', { username: a.username, password: a.password, action })).body.authorization_id as string;
  const product = async (name: string, extra: Record<string, unknown> = {}) => {
    const cols = ['company_id', 'name', 'sku', 'sale_price', 'iva_rate', ...Object.keys(extra)];
    const values = [a.companyId, `${MARK} ${name}`, `${MARK}-${name.replace(/\s/g, '').toUpperCase()}`, 10, 15, ...Object.values(extra)];
    return (await pool.query(`INSERT INTO products (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, values)).rows[0].id as string;
  };
  const stock = async (productId: string, quantity: number) => {
    const batch = (await pool.query(`INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 4) RETURNING id`, [productId, `L-${randomUUID().slice(0, 8)}`])).rows[0].id;
    const inv = (await pool.query(`INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, $4, 'available') RETURNING id`, [batch, warehouse, location, quantity])).rows[0].id;
    return { batch, inv };
  };
  const serialStatus = async (serial: string) =>
    (await pool.query('SELECT status, inventory_id FROM inventory_unit_serials WHERE company_id = $1 AND serial_number = $2', [a.companyId, serial])).rows[0];

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');

    const used = new Set((await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point));
    const point = Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).find((p) => !used.has(p));
    const terminal = (await api(app, a.token).post('/api/pos/terminals', { branch_id: a.branchId, code: MARK, name: 'Caja buscador', emission_point: point })).body.id;
    const code = `S${randomUUID().slice(0, 6)}`;
    warehouse = (await pool.query(`INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`, [a.companyId, a.branchId, `${MARK} Bodega`, code])).rows[0].id;
    location = (await pool.query(`INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'Percha', true) RETURNING id`, [a.companyId, warehouse, `${code}-A`])).rows[0].id;

    plain = await product('Cable carga', { brand: `${MARK}Marca`, reference: `REF-${MARK}` });
    await stock(plain, 10);
    await pool.query(
      `INSERT INTO product_identifiers (company_id, product_id, identifier_type, value, normalized_value, is_primary) VALUES ($1, $2, 'supplier_reference', $3, $4, false)`,
      [a.companyId, plain, `alt-${MARK} 77`, `ALT${MARK}77`],
    );

    parent = await product('Camiseta');
    for (const size of ['S', 'M']) {
      const child = await product(`Camiseta ${size}`, { parent_product_id: parent });
      await stock(child, 3);
    }

    phone = await product('Celular', { tracking_type: 'lot_and_serial' });
    const { batch, inv } = await stock(phone, 2);
    for (const serial of [`IMEI${MARK}1`, `IMEI${MARK}2`]) {
      await pool.query(
        `INSERT INTO inventory_unit_serials (company_id, product_id, batch_id, inventory_id, serial_number, status) VALUES ($1, $2, $3, $4, $5, 'in_stock')`,
        [a.companyId, phone, batch, inv, serial],
      );
    }

    inactive = await product('Descontinuado', { is_active: false });
    await stock(inactive, 5);

    expect((await api(app, a.token).put(`/api/pos/cashiers/${cashier.userId}/assignment`, { terminal_id: terminal })).status).toBe(200);
    expect((await asCashier().post('/api/pos/sessions', { terminal_id: terminal, opening_float: 50 })).status).toBe(201);
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('encuentra por código adicional, referencia, marca y varias palabras', async () => {
    const byAlt = (await asCashier().get(`/api/pos/catalog?q=${encodeURIComponent(`alt-${MARK.toLowerCase()} 77`)}`)).body;
    expect(byAlt[0]).toMatchObject({ id: plain, exact_match: true });
    expect((await asCashier().get(`/api/pos/catalog?q=REF-${MARK}`)).body[0]).toMatchObject({ id: plain, exact_match: false });
    const byBrand = (await asCashier().get(`/api/pos/catalog?q=${MARK}Marca`)).body;
    expect(byBrand.map((p: { id: string }) => p.id)).toEqual([plain]);
    const words = (await asCashier().get(`/api/pos/catalog?q=${encodeURIComponent(`carga ${MARK}`)}`)).body;
    expect(words.map((p: { id: string }) => p.id)).toContain(plain);
    const filters = (await asCashier().get('/api/pos/catalog/filters')).body;
    expect(filters.brands).toContain(`${MARK}Marca`);
  });

  it('un producto con variantes muestra sus variantes', async () => {
    const found = (await asCashier().get(`/api/pos/catalog?q=${MARK}-CAMISETA`)).body;
    expect(found[0]).toMatchObject({ id: parent, variant_count: 2 });
    const variants = await asCashier().get(`/api/pos/products/${parent}/variants`);
    expect(variants.status).toBe(200);
    expect(variants.body.map((v: { name: string }) => v.name).sort()).toEqual([`${MARK} Camiseta M`, `${MARK} Camiseta S`]);
    expect(variants.body[0]).toMatchObject({ parent_product_id: parent, available: 3 });
  });

  it('series o IMEI: se buscan, se exigen al vender, y vuelven al anular o devolver', async () => {
    const bySerial = (await asCashier().get(`/api/pos/catalog?q=imei${MARK.toLowerCase()}2`)).body;
    expect(bySerial[0]).toMatchObject({ id: phone, exact_match: true, needs_serial: true, serial: `IMEI${MARK}2` });

    const pay = { payments: [{ method: 'cash', amount: 11.5 }] };
    const missing = await sell({ items: [{ product_id: phone, quantity: 1 }], ...pay });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toMatch(/escanea la serie/);
    expect((await sell({ items: [{ product_id: phone, quantity: 1, serials: ['NO-EXISTE'] }], ...pay })).status).toBe(400);

    const sold = await sell({ items: [{ product_id: phone, quantity: 1, serials: [`imei${MARK.toLowerCase()}2`] }], ...pay });
    expect(sold.status).toBe(201);
    expect(await serialStatus(`IMEI${MARK}2`)).toMatchObject({ status: 'sold', inventory_id: null });
    expect((await asCashier().get(`/api/pos/sales/${sold.body.sale_id}`)).body.items[0].serials).toBe(`IMEI${MARK}2`);
    // Ya vendida: no se puede vender otra vez.
    expect((await sell({ items: [{ product_id: phone, quantity: 1, serials: [`IMEI${MARK}2`] }], ...pay })).status).toBe(400);

    // Anular devuelve la serie a su ubicación.
    expect((await api(app, a.token).post(`/api/pos/sales/${sold.body.sale_id}/void`, { reason: 'Prueba de anulación' })).status).toBe(201);
    expect((await serialStatus(`IMEI${MARK}2`)).status).toBe('in_stock');

    // Devolver: la serie marcada vuelve al stock.
    const again = await sell({ items: [{ product_id: phone, quantity: 1, serials: [`IMEI${MARK}1`] }], ...pay });
    expect(again.status).toBe(201);
    const lookup = (await asCashier().get(`/api/pos/returns/lookup?number=${encodeURIComponent(again.body.sale_number)}`)).body;
    expect(lookup.lines[0].serials).toEqual([`IMEI${MARK}1`]);
    const body = {
      sale_id: again.body.sale_id, refund_method: 'cash', reason: 'Garantía de prueba', authorization_id: await supervisor('return'),
      items: [{ sale_item_id: lookup.lines[0].sale_item_id, quantity: 1, condition: 'good', serials: [`IMEI${MARK}1`] }],
    };
    expect((await asCashier().post('/api/pos/returns', body)).status).toBe(201);
    expect((await serialStatus(`IMEI${MARK}1`)).status).toBe('in_stock');
  });

  it('inactivos: no salen en la búsqueda rápida; la avanzada los muestra y venderlos pide supervisor', async () => {
    expect((await asCashier().get(`/api/pos/catalog?q=${MARK}-DESCONTINUADO`)).body).toEqual([]);
    const adv = (await asCashier().get(`/api/pos/catalog/advanced?q=${MARK}&inactive=true`)).body;
    expect(adv.items.find((p: { id: string }) => p.id === inactive)).toMatchObject({ is_active: false, available: 5 });
    expect((await asCashier().get(`/api/pos/catalog/advanced?q=${MARK}`)).body.items.some((p: { id: string }) => p.id === inactive)).toBe(false);

    const body = { items: [{ product_id: inactive, quantity: 1 }], payments: [{ method: 'cash', amount: 11.5 }] };
    expect((await asCashier().post('/api/pos/sales/preview', { ...body, discount: 0, price_list_id: null })).body.requires_inactive_authorization).toBe(true);
    const denied = await sell(body);
    expect(denied.status).toBe(403);
    expect(denied.body.message).toMatch(/inactivos/);
    expect((await sell({ ...body, inactive_authorization_id: await supervisor('inactive') })).status).toBe(201);
  });
});
