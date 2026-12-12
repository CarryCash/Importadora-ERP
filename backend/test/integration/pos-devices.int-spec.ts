import { INestApplication } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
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
 * D62: hardware del POS. El admin crea el agente de una caja y recibe un código de un solo uso;
 * el agente lo canjea por su secreto y firma con él sus avisos; la caja recibe un pase firmado para
 * hablarle al agente; las aperturas del cajón quedan registradas (la manual, con motivo).
 */
describe('POS: hardware de la caja (D62)', () => {
  const MARK = `ZZG${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let terminal: string;
  let deviceId: string;
  let secret: string;

  const admin = () => api(app, a.token);
  const as = (who: { token: string }) => api(app, who.token);
  const anon = () => request(app.getHttpServer());
  const sign = (id: string, key: string, ts = Math.floor(Date.now() / 1000)) =>
    `${id}.${ts}.${createHmac('sha256', key).update(`${id}.${ts}`).digest('hex')}`;
  const config = {
    agent_port: 17800,
    printer: { mode: 'network', host: '192.168.1.50', port: 9100, cut: true },
    drawer: { enabled: true, open_on_cash: true, pin: 0 },
    scale: { enabled: false },
  };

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
        name: 'Caja con hardware',
        emission_point: point,
      })
    ).body.id;
    await admin().put(`/api/pos/cashiers/${cashier.userId}/assignment`, {
      terminal_id: terminal,
    });
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('valida la configuración: el cajón necesita ticketera directa', async () => {
    const bad = await admin().post('/api/pos/devices', {
      terminal_id: terminal,
      config: { ...config, printer: { mode: 'browser' } },
    });
    expect(bad.status).toBe(400);
    const noHost = await admin().post('/api/pos/devices', {
      terminal_id: terminal,
      config: { ...config, printer: { mode: 'network', host: 'no es ip!' } },
    });
    expect(noHost.status).toBe(400);
  });

  it('se crea con código de un solo uso, se vincula y el aviso exige la firma', async () => {
    const created = await admin().post('/api/pos/devices', {
      terminal_id: terminal,
      name: 'PC caja G',
      config,
    });
    expect(created.status).toBe(201);
    expect(created.body.pairing_code).toMatch(/^[A-Z0-9]{10}$/);
    deviceId = created.body.id;

    const dup = await admin().post('/api/pos/devices', {
      terminal_id: terminal,
      config,
    });
    expect(dup.status).toBe(409);

    const paired = await anon()
      .post('/api/pos/devices/pair')
      .send({
        code: created.body.pairing_code,
        hostname: 'CAJA-G',
        version: '1.0.0',
      });
    expect(paired.status).toBe(200);
    expect(paired.body).toMatchObject({
      device_id: deviceId,
      terminal: { code: MARK },
      config: { printer: { mode: 'network', host: '192.168.1.50' } },
    });
    secret = paired.body.secret;
    const stored = (
      await pool.query(
        'SELECT secret_ciphertext FROM pos_devices WHERE id = $1',
        [deviceId],
      )
    ).rows[0].secret_ciphertext;
    expect(stored).not.toContain(secret);

    const again = await anon()
      .post('/api/pos/devices/pair')
      .send({ code: created.body.pairing_code });
    expect(again.status).toBe(401);

    const beat = await anon()
      .post('/api/pos/devices/heartbeat')
      .set('x-device-signature', sign(deviceId, secret))
      .send({ version: '1.0.1', status: { printer: 'ok' } });
    expect(beat.status).toBe(200);
    expect(beat.body.config.drawer.enabled).toBe(true);

    const forged = await anon()
      .post('/api/pos/devices/heartbeat')
      .set('x-device-signature', sign(deviceId, 'otra-clave'))
      .send({});
    expect(forged.status).toBe(401);
    const old = await anon()
      .post('/api/pos/devices/heartbeat')
      .set(
        'x-device-signature',
        sign(deviceId, secret, Math.floor(Date.now() / 1000) - 900),
      )
      .send({});
    expect(old.status).toBe(401);

    const list = await admin().get('/api/pos/devices');
    const row = list.body.find((d: any) => d.id === deviceId);
    expect(row).toMatchObject({
      online: true,
      agent_version: '1.0.1',
      hostname: 'CAJA-G',
    });
  });

  it('la caja abierta recibe un pase firmado con el secreto del agente', async () => {
    expect(
      (await as(cashier).get('/api/pos/devices/mine')).body.device,
    ).toBeNull();
    const opened = await as(cashier).post('/api/pos/sessions', {
      terminal_id: terminal,
      opening_float: 50,
    });
    expect(opened.status).toBe(201);
    const mine = await as(cashier).get('/api/pos/devices/mine');
    expect(mine.status).toBe(200);
    expect(mine.body.device).toMatchObject({
      id: deviceId,
      agent_url: 'http://127.0.0.1:17800',
    });
    const [id, exp, mac] = mine.body.ticket.split('.');
    expect(id).toBe(deviceId);
    expect(Number(exp)).toBeGreaterThan(Date.now() / 1000 + 3600);
    expect(mac).toBe(
      createHmac('sha256', secret).update(`${id}.${exp}`).digest('hex'),
    );
  });

  it('registra las aperturas del cajón: la manual exige motivo', async () => {
    const noReason = await as(cashier).post('/api/pos/devices/drawer-events', {
      kind: 'manual',
    });
    expect(noReason.status).toBe(400);
    expect(
      (
        await as(cashier).post('/api/pos/devices/drawer-events', {
          kind: 'manual',
          reason: `${MARK} cambio de billete`,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await as(cashier).post('/api/pos/devices/drawer-events', {
          kind: 'sale',
          opened: false,
        })
      ).status,
    ).toBe(201);
    const events = await admin().get(
      '/api/pos/devices/drawer-events?kind=manual',
    );
    expect(events.status).toBe(200);
    expect(
      events.body.find((e: any) => e.reason === `${MARK} cambio de billete`),
    ).toMatchObject({
      kind: 'manual',
      opened: true,
      terminal_code: MARK,
    });
  });

  it('el cajero no administra dispositivos y al desvincular el agente deja de valer', async () => {
    expect((await as(cashier).get('/api/pos/devices')).status).toBe(403);
    const code = await admin().post(`/api/pos/devices/${deviceId}/code`, {});
    expect(code.status).toBe(201);
    expect(code.body.pairing_code).toMatch(/^[A-Z0-9]{10}$/);
    expect(
      (
        await anon()
          .delete(`/api/pos/devices/${deviceId}`)
          .set('Authorization', `Bearer ${a.token}`)
      ).status,
    ).toBe(200);
    const beat = await anon()
      .post('/api/pos/devices/heartbeat')
      .set('x-device-signature', sign(deviceId, secret))
      .send({});
    expect(beat.status).toBe(401);
    expect(
      (await as(cashier).get('/api/pos/devices/mine')).body.device,
    ).toBeNull();
    const pair = await anon()
      .post('/api/pos/devices/pair')
      .send({ code: code.body.pairing_code });
    expect(pair.status).toBe(401);
  });
});
