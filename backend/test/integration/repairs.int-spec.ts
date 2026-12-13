import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { FeaturesGuard } from '../../src/company/features.guard';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

// JPEG mínimo válido (1×1 px).
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

/* D87: servicio técnico. D88: evidencia sin firma, avisos con constancia, correcciones y garantía desde la entrega. */
describe('Servicio técnico (D87–D88)', () => {
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;
  let orderId: string;
  let intakeId: string;
  let findingId: string;

  const enable = (companyId: string, on: boolean) =>
    pool.query(
      `INSERT INTO company_settings (company_id, settings, updated_at) VALUES ($1, '{}'::jsonb, now()) ON CONFLICT (company_id) DO NOTHING;`,
      [companyId],
    ).then(() =>
      pool.query(
        `UPDATE company_settings SET settings = settings || jsonb_build_object('enabledModules', CASE WHEN $2 THEN '["dashboard","customers","products","inventory","suppliers","finance","logistics","imports","repairs"]'::jsonb ELSE '["dashboard","customers","products","inventory","suppliers","finance","logistics","imports"]'::jsonb END) WHERE company_id = $1`,
        [companyId, on],
      ),
    ).then(() => FeaturesGuard.invalidate(companyId));

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
    await enable(a.companyId, true);
  });

  afterAll(async () => {
    await pool?.query(`UPDATE company_settings SET settings = settings - 'enabledModules' - 'repairs' WHERE company_id = ANY($1)`, [[a?.companyId, b?.companyId]]).catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('apagado: el API responde 403', async () => {
    await enable(b.companyId, false);
    expect((await api(app, b.token).get('/api/repairs')).status).toBe(403);
  });

  it('recibe un equipo y registra al cliente nuevo con su WhatsApp', async () => {
    const meta = await api(app, a.token).get('/api/repairs/meta');
    expect(meta.status).toBe(200);
    expect(meta.body.checklist.length).toBeGreaterThan(5);
    expect(meta.body.settings.conditions).toMatch(/humedad/);
    expect(meta.body.settings.warrantyDays).toBe(7);
    expect(meta.body.settings.privacyNotice).toMatch(/Derechos/);
    expect(Object.keys(meta.body.check_results)).toEqual(['ok', 'falla', 'no_probado', 'no_accesible']);

    const bad = await api(app, a.token).post('/api/repairs', { brand: 'Samsung', model: 'A54', reported_issue: 'Pantalla', new_customer: { name: 'Ana' }, intake_checklist: { inventado: 'ok' } });
    expect(bad.status).toBe(400);
    // «Bien» en un punto funcional sin decir cómo se revisó
    const noMethod = await api(app, a.token).post('/api/repairs', { brand: 'Samsung', model: 'A54', reported_issue: 'Pantalla', new_customer: { name: 'Ana', phone: '0991112233' }, intake_checklist: { enciende: { r: 'ok' } } });
    expect(noMethod.status).toBe(400);
    // Nunca el PIN
    const pin = await api(app, a.token).post('/api/repairs', { brand: 'Samsung', model: 'A54', reported_issue: 'Pantalla', intake_notes: 'Clave: 1234', new_customer: { name: 'Ana', phone: '0991112233' } });
    expect(pin.status).toBe(400);
    expect(pin.body.message).toMatch(/PIN/);

    const phone = `09${String(Date.now()).slice(-8)}`;
    const res = await api(app, a.token).post('/api/repairs', {
      brand: 'Samsung', model: 'A54', imei: '356789012345678', color: 'Negro', accessories: 'Funda',
      reported_issue: 'Pantalla rota, no responde el táctil',
      intake_checklist: { enciende: { r: 'ok', m: 'funcional' }, pantalla: { r: 'falla', m: 'visual' }, humedad: { r: 'ok' }, carga: { r: 'no_accesible' } },
      test_accessories: 'Cargador del local 25 W',
      estimated_price: 85, advance: 20,
      privacy_informed: true,
      new_customer: { name: 'Cliente Reparación', phone },
    });
    expect(res.status).toBe(201);
    const created = await api(app, a.token).get(`/api/repairs/${res.body.id}`);
    expect(created.body.intake_checklist.humedad).toEqual({ r: 'ok', m: 'visual' });
    expect(created.body.privacy_informed).toBe(true);
    expect(created.body.privacy_notice_version).toBeGreaterThan(0);
    expect(created.body.warranty_days).toBe(7);
    expect(created.body.signature).toBeUndefined();
    expect(res.body.number).toMatch(/^OS-\d{6}$/);
    orderId = res.body.id;
    intakeId = res.body.intake_finding_id;

    const found = await api(app, a.token).get(`/api/repairs/customers?q=${encodeURIComponent('+593 ' + phone.slice(1))}`);
    expect(found.body.map((c: any) => c.name)).toContain('Cliente Reparación');
    const list = await api(app, a.token).get('/api/repairs?q=356789012345678');
    expect(list.body.items.map((o: any) => o.id)).toContain(orderId);
  });

  it('fotos: solo JPG/PNG reales; la otra empresa no las ve', async () => {
    const server = app.getHttpServer();
    const up = (buf: Buffer, name: string) =>
      request(server).post(`/api/repairs/${orderId}/findings/${intakeId}/photos`).set('Authorization', `Bearer ${a.token}`).attach('file', buf, name);
    expect((await up(Buffer.from('<svg/>'), 'x.jpg')).status).toBe(400);
    const ok = await up(JPEG, 'frente.jpg');
    expect(ok.status).toBe(201);
    const photo = await api(app, a.token).get(`/api/repairs/photos/${ok.body.id}`);
    expect(photo.status).toBe(200);
    expect(photo.headers['content-type']).toBe('image/jpeg');
    expect((await api(app, b.token).get(`/api/repairs/photos/${ok.body.id}`)).status).toBe(403); // b tiene la función apagada
    await enable(b.companyId, true);
    expect((await api(app, b.token).get(`/api/repairs/photos/${ok.body.id}`)).status).toBe(404);
    expect((await api(app, b.token).get(`/api/repairs/${orderId}`)).status).toBe(404);
  });

  it('hallazgo con aviso: espera aprobación, luego entrega con garantía', async () => {
    const f = await api(app, a.token).post(`/api/repairs/${orderId}/findings`, { kind: 'finding', title: 'Batería inflada', description: 'Se encontró al abrir', needs_approval: true });
    expect(f.status).toBe(201);
    findingId = f.body.id;
    let d = await api(app, a.token).get(`/api/repairs/${orderId}`);
    expect(d.body.status).toBe('waiting_approval');
    expect(d.body.whatsapp).toMatch(/^5939/);

    expect((await api(app, a.token).post(`/api/repairs/${orderId}/status`, { status: 'repairing' })).status).toBe(409);
    // Aviso registrado: guarda el PDF exacto con su versión y huella, el número de destino y quién.
    const n1 = await api(app, a.token).post(`/api/repairs/${orderId}/notices`, { method: 'whatsapp', topic: 'finding', finding_id: findingId, document: 'report' });
    expect(n1.status).toBe(201);
    expect(n1.body.destination).toMatch(/^5939/);
    expect(n1.body.document_version).toBe(1);
    const n2 = await api(app, a.token).post(`/api/repairs/${orderId}/notices`, { method: 'llamada', topic: 'finding', document: 'report', note: 'Se le explicó por teléfono' });
    expect(n2.body.document_version).toBe(2);
    const sent = await api(app, a.token).get(`/api/repairs/documents/${n1.body.document_id}`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect((sent.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    // Evidencia (captura) y confirmación aparte
    const shot = await request(app.getHttpServer()).post(`/api/repairs/${orderId}/notices/${n1.body.id}/photos`).set('Authorization', `Bearer ${a.token}`).attach('file', JPEG, 'chat.jpg');
    expect(shot.status).toBe(201);
    expect((await api(app, a.token).post(`/api/repairs/${orderId}/notices/${n1.body.id}/confirm`, { method: 'whatsapp' })).status).toBe(400);
    expect((await api(app, a.token).post(`/api/repairs/${orderId}/notices/${n1.body.id}/confirm`, { method: 'whatsapp', note: 'Respondió recibido' })).status).toBe(201);
    d = await api(app, a.token).get(`/api/repairs/${orderId}`);
    const notice = d.body.notices.find((x: any) => x.id === n1.body.id);
    expect(notice.confirmations).toHaveLength(1);
    expect(notice.photos).toHaveLength(1);
    expect(notice.document_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(d.body.notices.find((x: any) => x.id === n2.body.id).confirmations).toHaveLength(0);

    // Aprobación: medio y precio autorizado obligatorios; queda como registro con su evidencia.
    expect((await api(app, a.token).post(`/api/repairs/${orderId}/approval`, { approved: true, note: 'Aceptó' })).status).toBe(400);
    expect((await api(app, a.token).post(`/api/repairs/${orderId}/approval`, { approved: true, note: 'Aceptó', channel: 'whatsapp' })).status).toBe(400);
    const ap = await api(app, a.token).post(`/api/repairs/${orderId}/approval`, { approved: true, channel: 'whatsapp', note: 'Aceptó por WhatsApp cambiar batería', approved_price: 110 });
    expect(ap.body.status).toBe('repairing');
    expect(ap.body.finding_id).toBeTruthy();
    const apShot = await request(app.getHttpServer()).post(`/api/repairs/${orderId}/findings/${ap.body.finding_id}/photos`).set('Authorization', `Bearer ${a.token}`).attach('file', JPEG, 'aprobacion.jpg');
    expect(apShot.status).toBe(201);

    // Corrección: entrada nueva que apunta a la original.
    const corr = await api(app, a.token).post(`/api/repairs/${orderId}/findings`, { kind: 'correction', corrects_id: findingId, title: 'La batería es la original', description: 'Se revisó la etiqueta' });
    expect(corr.status).toBe(201);
    expect((await api(app, a.token).post(`/api/repairs/${orderId}/findings`, { kind: 'correction', title: 'x', description: 'y' })).status).toBe(400);
    await api(app, a.token).post(`/api/repairs/${orderId}/findings`, { kind: 'repair', title: 'Cambio de pantalla y batería' });
    expect((await api(app, a.token).post(`/api/repairs/${orderId}/deliver`, { received_by_name: 'Cliente', final_price: 110 })).status).toBe(409);
    expect((await api(app, a.token).post(`/api/repairs/${orderId}/status`, { status: 'ready' })).status).toBe(201);
    const del = await api(app, a.token).post(`/api/repairs/${orderId}/deliver`, { received_by_name: 'Cliente Reparación', final_price: 110, warranty_days: 7 });
    expect(del.body.status).toBe('delivered');
    // La garantía se cuenta desde la fecha de entrega (día de Ecuador), guardada aparte.
    const w = (
      await pool.query(
        `SELECT warranty_expires_on::text AS e, ((delivered_at AT TIME ZONE 'America/Guayaquil')::date + 7)::text AS expected, approval_channel, approved_price FROM repair_orders WHERE id = $1`,
        [orderId],
      )
    ).rows[0];
    expect(w.e).toBe(w.expected);
    expect(w.approval_channel).toBe('whatsapp');
    expect(Number(w.approved_price)).toBe(110);

    d = await api(app, a.token).get(`/api/repairs/${orderId}`);
    expect(d.body.findings.find((x: any) => x.id === findingId).notified_at).toBeTruthy();
    expect(d.body.events.map((e: any) => e.event)).toEqual(expect.arrayContaining(['created', 'photo', 'finding', 'notified', 'notice_confirmed', 'approved', 'correction', 'status']));
    expect(d.body.findings.map((x: any) => x.kind)).toEqual(expect.arrayContaining(['approval', 'correction']));
    expect((await api(app, a.token).patch(`/api/repairs/${orderId}`, { estimated_price: 1 })).status).toBe(409);
  });

  it('genera los tres PDF', async () => {
    for (const doc of ['intake', 'report', 'delivery']) {
      const r = await api(app, a.token).get(`/api/repairs/${orderId}/pdf/${doc}`).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toBe('application/pdf');
      expect((r.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    }
  });

  it('la prueba no se puede modificar ni borrar, ni siquiera desde la base', async () => {
    await expect(pool.query(`UPDATE repair_findings SET title = 'otra cosa' WHERE id = $1`, [findingId])).rejects.toThrow(/no se pueden modificar/);
    await expect(pool.query(`DELETE FROM repair_photos WHERE order_id = $1`, [orderId])).rejects.toThrow(/no se pueden borrar/);
    await expect(pool.query(`DELETE FROM repair_orders WHERE id = $1`, [orderId])).rejects.toThrow(/anúlalas/);
    await expect(pool.query(`UPDATE repair_findings SET notified_at = now() WHERE id = $1`, [findingId])).rejects.toThrow(/no se pueden modificar/);
    await expect(pool.query(`UPDATE repair_documents SET sha256 = repeat('0', 64) WHERE order_id = $1`, [orderId])).rejects.toThrow(/no se pueden modificar/);
    await expect(pool.query(`DELETE FROM repair_notices WHERE order_id = $1`, [orderId])).rejects.toThrow(/no se pueden borrar/);
  });

  it('un cajero sin permiso no entra', async () => {
    const cashier = await createUserWithRole(app, pool, a, 'cajero');
    expect((await api(app, cashier.token).get('/api/repairs')).status).toBe(403);
  });
});
