import { INestApplication } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import request from 'supertest';
import { queueWebhook } from '../../src/webhooks/webhook-outbox';
import { WebhooksService } from '../../src/webhooks/webhooks.service';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

function cedula() {
  const first = `17${Math.floor(Math.random() * 6)}${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
  const sum = [...first].reduce((t, d, i) => {
    let v = Number(d) * (i % 2 === 0 ? 2 : 1);
    if (v > 9) v -= 9;
    return t + v;
  }, 0);
  return first + String((10 - (sum % 10)) % 10);
}

interface Received {
  headers: IncomingMessage['headers'];
  body: string;
}

/*
 * D81: integraciones por webhooks. Un servidor HTTP local hace de «otro sistema»: recibe los avisos,
 * se comprueba la firma, y se simulan caídas para ver los reintentos.
 */
describe('Webhooks (D81)', () => {
  const MARK = `ZZW${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let service: WebhooksService;
  let server: Server;
  let url: string;
  let received: Received[] = [];
  let failNext = 0;

  const admin = () => api(app, a.token);
  const verify = (secret: string, r: Received) =>
    r.headers['x-erp-signature'] === `v1=${createHmac('sha256', secret).update(`${r.headers['x-erp-timestamp']}.${r.body}`).digest('hex')}`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        if (failNext > 0) {
          failNext--;
          res.writeHead(503).end('ocupado');
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');
    service = app.get(WebhooksService);
    // Destinos de corridas anteriores de la empresa A: fuera, para que no reciban estos eventos.
    await pool.query('DELETE FROM webhook_endpoints WHERE company_id = $1', [a.companyId]);
  });

  afterAll(async () => {
    await pool?.query('DELETE FROM webhook_endpoints WHERE company_id = $1', [a?.companyId]).catch(() => undefined);
    await pool?.end();
    await app?.close();
    await new Promise((resolve) => server?.close(resolve));
  });

  it('crea un destino: valida datos, muestra el secreto una sola vez y lo guarda cifrado', async () => {
    expect((await admin().post('/api/webhooks', { name: 'X', url, events: [] })).status).toBe(400);
    expect((await admin().post('/api/webhooks', { name: 'Tienda', url, events: ['nada'] })).status).toBe(400);
    expect((await admin().post('/api/webhooks', { name: 'Tienda', url: 'ftp://x', events: ['customer.created'] })).status).toBe(400);
    expect((await api(app, cashier.token).get('/api/webhooks')).status).toBe(403);

    const created = await admin().post('/api/webhooks', { name: `${MARK} Tienda`, url, events: ['customer.created', 'sale.created'] });
    expect(created.status).toBe(201);
    expect(created.body.secret).toMatch(/^whsec_/);
    const stored = (await pool.query('SELECT secret_encrypted FROM webhook_endpoints WHERE id = $1', [created.body.id])).rows[0].secret_encrypted;
    expect(stored).not.toContain(created.body.secret);
    const list = await admin().get('/api/webhooks');
    expect(list.body.endpoints[0].secret).toBeUndefined();
    expect(list.body.events.map((e: any) => e.key)).toContain('sri.document.authorized');
  });

  it('cliente nuevo → aviso firmado con los datos del cliente; la prueba «ping» también llega', async () => {
    received = [];
    const created = await admin().post('/api/webhooks', { name: `${MARK} CRM`, url, events: ['customer.created'] });
    const secret = created.body.secret as string;
    const ping = await admin().post(`/api/webhooks/${created.body.id}/test`);
    expect(ping.body).toMatchObject({ status: 'success', last_status_code: 200, event: 'ping' });

    const customer = await admin().post('/api/customers', { name: `${MARK} Cliente`, identification_type: 'CEDULA', identification_number: cedula(), party_type: 'natural', email: 'c@example.com' });
    expect(customer.status).toBe(201);
    await service.runDue();
    const mine = received.filter((r) => r.headers['x-erp-event'] === 'customer.created' && verify(secret, r));
    expect(mine).toHaveLength(1);
    const payload = JSON.parse(mine[0].body);
    expect(payload).toMatchObject({ event: 'customer.created', data: { id: customer.body.id, email: 'c@example.com' } });
    expect(mine[0].headers['x-erp-event-id']).toBe(payload.id);
    // El otro destino también lo recibe, con su propia firma y el mismo id de evento.
    const other = received.filter((r) => r.headers['x-erp-event'] === 'customer.created' && !verify(secret, r));
    expect(other).toHaveLength(1);
    expect(JSON.parse(other[0].body).id).toBe(payload.id);
  });

  it('si el destino falla se reintenta más tarde; el reintento manual lo entrega', async () => {
    received = [];
    failNext = 1;
    // Dos destinos reciben «customer.created»: el fallo simulado cae en el primero que se envíe.
    await queueWebhook(pool, a.companyId, 'customer.created', randomUUID(), { data: { prueba: true } });
    await service.runDue();
    const d = (await pool.query(
      `SELECT id, endpoint_id, status, attempts, last_status_code, next_attempt_at > now() + interval '50 seconds' later FROM webhook_deliveries
       WHERE company_id = $1 AND payload->'data'->>'prueba' = 'true' AND status <> 'success'`,
      [a.companyId],
    )).rows[0];
    const id = d.endpoint_id;
    expect(d).toMatchObject({ status: 'pending', attempts: 1, last_status_code: 503, later: true });
    expect((await admin().get(`/api/webhooks/deliveries?endpoint_id=${id}&status=pending`)).body.length).toBe(1);
    const retried = await admin().post(`/api/webhooks/deliveries/${d.id}/retry`);
    expect(retried.body).toMatchObject({ status: 'success', attempts: 1 });
  });

  it('el aviso va en la misma transacción: si se deshace, no se envía nada', async () => {
    const client = await pool.connect();
    const before = Number((await pool.query('SELECT COUNT(*) n FROM webhook_deliveries WHERE company_id = $1', [a.companyId])).rows[0].n);
    try {
      await client.query('BEGIN');
      await queueWebhook(client, a.companyId, 'customer.created', randomUUID(), { inTransaction: true, data: { x: 1 } });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    expect(Number((await pool.query('SELECT COUNT(*) n FROM webhook_deliveries WHERE company_id = $1', [a.companyId])).rows[0].n)).toBe(before);
  });

  it('venta de caja → «sale.created» con productos y pagos; apagado o sin suscripción no envía', async () => {
    // Caja, producto y turno mínimos.
    const used = new Set((await pool.query('SELECT emission_point FROM pos_terminals WHERE branch_id = $1', [a.branchId])).rows.map((r) => r.emission_point));
    const point = Array.from({ length: 999 }, (_, i) => String(i + 1).padStart(3, '0')).find((p) => !used.has(p));
    const terminal = (await admin().post('/api/pos/terminals', { branch_id: a.branchId, code: MARK, name: 'Caja webhooks', emission_point: point })).body.id;
    await admin().put(`/api/pos/cashiers/${cashier.userId}/assignment`, { terminal_id: terminal });
    const code = `W${randomUUID().slice(0, 6)}`;
    const wh = (await pool.query(`INSERT INTO warehouses (company_id, branch_id, name, code, type) VALUES ($1, $2, $3, $4, 'physical') RETURNING id`, [a.companyId, a.branchId, `${MARK} B`, code])).rows[0].id;
    const loc = (await pool.query(`INSERT INTO storage_locations (company_id, warehouse_id, code, name, is_default) VALUES ($1, $2, $3, 'P', true) RETURNING id`, [a.companyId, wh, `${code}-A`])).rows[0].id;
    const product = (await pool.query(`INSERT INTO products (company_id, name, sku, sale_price, iva_rate) VALUES ($1, $2, $3, 10, 15) RETURNING id`, [a.companyId, `${MARK} Producto`, `${MARK}-P`])).rows[0].id;
    const batch = (await pool.query(`INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, $2, '2099-12-31', 4) RETURNING id`, [product, `L-${MARK}`])).rows[0].id;
    await pool.query(`INSERT INTO inventory (batch_id, warehouse_id, storage_location_id, quantity, stock_status) VALUES ($1, $2, $3, 50, 'available')`, [batch, wh, loc]);
    expect((await api(app, cashier.token).post('/api/pos/sessions', { terminal_id: terminal, opening_float: 10 })).status).toBe(201);

    received = [];
    const sale = await request(app.getHttpServer()).post('/api/pos/sales').set('Authorization', `Bearer ${cashier.token}`).set('Idempotency-Key', randomUUID())
      .send({ items: [{ product_id: product, quantity: 2 }], payments: [{ method: 'cash', amount: 23, tendered_amount: 30 }] });
    expect(sale.status).toBe(201);
    await service.runDue();
    const hooks = received.filter((r) => r.headers['x-erp-event'] === 'sale.created').map((r) => JSON.parse(r.body));
    expect(hooks).toHaveLength(1); // solo «Tienda» está suscrito a ventas
    expect(hooks[0].data).toMatchObject({ id: sale.body.sale_id, sale_number: sale.body.sale_number, total: 23, channel: 'pos' });
    expect(hooks[0].data.items[0]).toMatchObject({ product_id: product, sku: `${MARK}-P`, quantity: 2, unit_price: 10 });
    expect(hooks[0].data.payments[0]).toMatchObject({ method: 'cash', amount: 23 });
    expect(hooks[0].data.items[0].unit_cost).toBeUndefined();

    // Apagado: no se encola.
    const tienda = (await pool.query(`SELECT id FROM webhook_endpoints WHERE company_id = $1 AND name = $2`, [a.companyId, `${MARK} Tienda`])).rows[0].id;
    expect((await admin().patch(`/api/webhooks/${tienda}`, { is_active: false })).body.is_active).toBe(false);
    received = [];
    await request(app.getHttpServer()).post('/api/pos/sales').set('Authorization', `Bearer ${cashier.token}`).set('Idempotency-Key', randomUUID())
      .send({ items: [{ product_id: product, quantity: 1 }], payments: [{ method: 'cash', amount: 11.5 }] });
    await service.runDue();
    expect(received.filter((r) => r.headers['x-erp-event'] === 'sale.created')).toHaveLength(0);
  });

  it('renovar el secreto invalida el anterior; eliminar borra el destino', async () => {
    const created = await admin().post('/api/webhooks', { name: `${MARK} Temporal`, url, events: ['payment.received'] });
    const rotated = await admin().post(`/api/webhooks/${created.body.id}/secret`);
    expect(rotated.body.secret).toMatch(/^whsec_/);
    expect(rotated.body.secret).not.toBe(created.body.secret);
    received = [];
    await admin().post(`/api/webhooks/${created.body.id}/test`);
    expect(verify(rotated.body.secret, received[0])).toBe(true);
    expect(verify(created.body.secret, received[0])).toBe(false);
    expect((await request(app.getHttpServer()).delete(`/api/webhooks/${created.body.id}`).set('Authorization', `Bearer ${a.token}`)).status).toBe(200);
    expect((await pool.query('SELECT 1 FROM webhook_endpoints WHERE id = $1', [created.body.id])).rowCount).toBe(0);
    const history = await admin().get('/api/config-history?module=integrations');
    expect(history.body.rows.some((r: any) => r.action === 'webhook.delete')).toBe(true);
  });
});
