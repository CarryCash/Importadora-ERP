import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/** Cédula ecuatoriana válida (provincia 17, dígito verificador módulo 10) con 6 dígitos al azar. */
function cedula() {
  const base = `17${String(Math.floor(Math.random() * 10))}${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`.slice(0, 9);
  const first = base.slice(0, 2) + String(Math.min(Number(base[2]), 5)) + base.slice(3);
  const sum = [...first].reduce((t, d, i) => {
    let v = Number(d) * (i % 2 === 0 ? 2 : 1);
    if (v > 9) v -= 9;
    return t + v;
  }, 0);
  return first + String((10 - (sum % 10)) % 10);
}

/*
 * D80: protección de datos (LOPDP). Aviso y consentimiento, exportar, anonimizar y solicitudes.
 */
describe('Protección de datos (D80)', () => {
  const MARK = `ZZP${randomUUID().slice(0, 6).toUpperCase()}`;
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let cashier: { userId: string; token: string };
  let original: any;

  const admin = () => api(app, a.token);
  const newCustomer = async (extra: object = {}) => {
    const res = await admin().post('/api/customers', {
      name: `${MARK} Cliente ${Math.floor(Math.random() * 999)}`, identification_type: 'CEDULA', identification_number: cedula(),
      party_type: 'natural', email: 'titular@example.com', phone: '0999999999', address: 'Av. Siempre Viva 123', city: 'Quito', province: 'Pichincha', ...extra,
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a } = await setupTwoCompanies(app, pool));
    cashier = await createUserWithRole(app, pool, a, 'cajero');
    original = (await admin().get('/api/privacy/settings')).body;
  });

  afterAll(async () => {
    await admin()?.put('/api/privacy/settings', { response_days: original?.response_days ?? 15 }).catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('el admin guarda el aviso; cambiar el texto sube la versión; el cajero no lo cambia', async () => {
    const first = await admin().put('/api/privacy/settings', { notice_text: `Aviso ${MARK} v1`, contact_email: 'datos@example.com', response_days: 15 });
    expect(first.status).toBe(200);
    const again = await admin().put('/api/privacy/settings', { notice_text: `Aviso ${MARK} v2` });
    expect(again.body.notice_version).toBe(first.body.notice_version + 1);
    expect((await admin().put('/api/privacy/settings', { response_days: 0 })).status).toBe(400);
    expect((await api(app, cashier.token).put('/api/privacy/settings', { notice_text: 'x' })).status).toBe(403);
    const history = await admin().get('/api/config-history?module=privacy');
    expect(history.body.rows.some((r: any) => r.action === 'privacy.settings')).toBe(true);
  });

  it('al registrar se guarda el aviso informado y la autorización comercial, con su historial', async () => {
    const id = await newCustomer({ privacy_notice: true, marketing_consent: true });
    const info = (await admin().get(`/api/privacy/customers/${id}`)).body;
    expect(info.privacy_notice_at).toBeTruthy();
    expect(info.marketing_consent).toBe(true);
    expect(info.consents.map((c: any) => c.kind).sort()).toEqual(['marketing', 'privacy_notice']);

    const off = await admin().put(`/api/privacy/customers/${id}/consent`, { marketing_consent: false, channel: 'email' });
    expect(off.body.marketing_consent).toBe(false);
    expect(off.body.consents[0]).toMatchObject({ kind: 'marketing', granted: false, channel: 'email' });

    // Desde la caja queda con canal «caja».
    const pos = await api(app, cashier.token).post('/api/pos/customers', { identification_type: 'CEDULA', identification_number: cedula(), name: `${MARK} Caja`, privacy_notice: true });
    expect(pos.status).toBe(201);
    const fromPos = (await admin().get(`/api/privacy/customers/${pos.body.id}`)).body;
    expect(fromPos.consents[0]).toMatchObject({ kind: 'privacy_notice', channel: 'pos' });
  });

  it('exporta todos los datos del cliente y lo deja en la auditoría', async () => {
    const id = await newCustomer();
    const res = await admin().get(`/api/privacy/customers/${id}/export`);
    expect(res.status).toBe(200);
    expect(res.body.datos.cliente.email).toBe('titular@example.com');
    expect(res.body.datos.contactos.length).toBe(1);
    expect(res.body.datos.direcciones.length).toBe(1);
    expect(Array.isArray(res.body.datos.ventas)).toBe(true);
    expect((await api(app, cashier.token).get(`/api/privacy/customers/${id}/export`)).status).toBe(403);
    const log = await pool.query(`SELECT 1 FROM audit_logs WHERE action = 'privacy.export' AND resource_id = $1`, [id]);
    expect(log.rowCount).toBe(1);
  });

  it('anonimizar: sin comprobantes borra todo; con comprobantes conserva nombre e identificación; con saldo no se puede', async () => {
    const clean = await newCustomer();
    expect((await admin().post(`/api/privacy/customers/${clean}/anonymize`, { reason: 'x' })).status).toBe(400);
    const done = await admin().post(`/api/privacy/customers/${clean}/anonymize`, { reason: 'Solicitud del titular por correo' });
    expect(done.status).toBe(201);
    expect(done.body.keeps_tax_data).toBe(false);
    const row = (await pool.query('SELECT name, identification_number, email, phone, address, is_active, anonymized_at FROM customers WHERE id = $1', [clean])).rows[0];
    expect(row).toMatchObject({ identification_number: null, email: null, phone: null, address: null, is_active: false });
    expect(row.name).toMatch(/^Cliente anonimizado CLI-/);
    const contact = (await pool.query('SELECT full_name, email, phone FROM customer_contacts WHERE customer_id = $1', [clean])).rows[0];
    expect(contact).toEqual({ full_name: '(anonimizado)', email: null, phone: null });
    expect((await admin().patch(`/api/customers/${clean}`, { phone: '0988888888' })).status).toBe(409);
    expect((await admin().post(`/api/privacy/customers/${clean}/anonymize`, { reason: 'Otra vez por error' })).status).toBe(409);

    // Con un vale usado (comprobante) se conserva la identidad; con saldo de vale no se puede.
    const kept = await newCustomer();
    const ident = (await pool.query('SELECT identification_number FROM customers WHERE id = $1', [kept])).rows[0].identification_number;
    await pool.query(`INSERT INTO customer_credit_notes (company_id, customer_id, credit_number, amount, balance, status) VALUES ($1, $2, $3, 5, 5, 'open')`, [a.companyId, kept, `${MARK}A`]);
    const blocked = await admin().post(`/api/privacy/customers/${kept}/anonymize`, { reason: 'Solicitud del titular' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toMatch(/vales o notas de crédito/);
    await pool.query(`UPDATE customer_credit_notes SET balance = 0, status = 'used' WHERE credit_number = $1 AND company_id = $2`, [`${MARK}A`, a.companyId]);
    const ok = await admin().post(`/api/privacy/customers/${kept}/anonymize`, { reason: 'Solicitud del titular' });
    expect(ok.body).toEqual({ anonymized: true, keeps_tax_data: true });
    const keptRow = (await pool.query('SELECT identification_number, email FROM customers WHERE id = $1', [kept])).rows[0];
    expect(keptRow).toEqual({ identification_number: ident, email: null });
  });

  it('solicitudes: vencen según el plazo, el retiro del consentimiento se aplica y se responden una vez', async () => {
    const id = await newCustomer({ marketing_consent: true });
    await admin().put('/api/privacy/settings', { response_days: 10 });
    const received = '2026-12-01T15:00:00.000Z';
    const created = await admin().post('/api/privacy/requests', { kind: 'withdrawal', requester_name: 'Titular de prueba', customer_id: id, channel: 'email', received_at: received });
    expect(created.status).toBe(201);
    expect(new Date(created.body.due_at).toISOString()).toBe('2026-12-11T15:00:00.000Z');
    expect(created.body.overdue).toBe(true);
    expect((await admin().get(`/api/privacy/customers/${id}`)).body.marketing_consent).toBe(false);

    expect((await admin().post('/api/privacy/requests', { kind: 'nada', requester_name: 'Titular' })).status).toBe(400);
    expect((await admin().patch(`/api/privacy/requests/${created.body.id}`, { resolution: 'ok' })).status).toBe(400);
    const resolved = await admin().patch(`/api/privacy/requests/${created.body.id}`, { status: 'done', resolution: 'Se retiró la autorización comercial.' });
    expect(resolved.body.status).toBe('done');
    expect((await admin().patch(`/api/privacy/requests/${created.body.id}`, { resolution: 'Otra respuesta' })).status).toBe(404);
    const open = await admin().get('/api/privacy/requests?status=open');
    expect(open.body.some((r: any) => r.id === created.body.id)).toBe(false);
  });
});
