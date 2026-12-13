import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/* D82: tipo de negocio, funciones que se apagan de verdad y asistente inicial. */
describe('Funciones por empresa (D82)', () => {
  let app: INestApplication;
  let pool: Pool;
  let a: TestCompany;
  let b: TestCompany;

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    ({ a, b } = await setupTwoCompanies(app, pool));
  });

  afterAll(async () => {
    await pool?.query(`UPDATE company_settings SET settings = settings - 'enabledModules' - 'integrations' - 'businessType' - 'setupCompletedAt' WHERE company_id = $1`, [a?.companyId]).catch(() => undefined);
    await pool?.end();
    await app?.close();
  });

  it('muestra catálogo, tipos y el estado actual', async () => {
    const res = await api(app, a.token).get('/api/company/features');
    expect(res.status).toBe(200);
    expect(res.body.types.map((t: any) => t.key)).toEqual(['importadora', 'distribuidora', 'pequeno', 'tecnico', 'personalizado']);
    expect(res.body.features).toMatchObject({ suppliers: true, logistics: true, imports: true });
  });

  it('negocio pequeño: Bodega e Importaciones quedan bloqueadas por dentro; al volver, los datos siguen', async () => {
    const before = await api(app, a.token).get('/api/bodega/warehouses');
    expect(before.status).toBe(200);
    const small = (await api(app, a.token).get('/api/company/features')).body.types.find((t: any) => t.key === 'pequeno').features;
    const saved = await api(app, a.token).put('/api/company/features', { businessType: 'pequeno', features: small, completeSetup: true });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ businessType: 'pequeno', features: { logistics: false, imports: false, creditSales: false } });
    expect(saved.body.setupCompletedAt).toBeTruthy();

    const blocked = await api(app, a.token).get('/api/bodega/transfers');
    expect(blocked.status).toBe(403);
    expect(blocked.body.message).toMatch(/Bodega.*apagada/);
    expect((await api(app, a.token).get('/api/imports')).status).toBe(403);
    expect((await api(app, a.token).get('/api/bodega/warehouses')).status).toBe(200); // lo usa Equipo
    expect((await api(app, a.token).get('/api/supplier-admin/suppliers')).status).toBe(200);
    // La otra empresa no se ve afectada.
    expect((await api(app, b.token).get('/api/bodega/transfers')).status).not.toBe(403);
    const settings = await api(app, a.token).get('/api/company/settings');
    expect(settings.body.enabledModules).not.toContain('logistics');
    expect(settings.body.creditSales).toBe(false);

    const back = await api(app, a.token).put('/api/company/features', { businessType: 'importadora', features: { logistics: true, imports: true, creditSales: true } });
    expect(back.status).toBe(200);
    expect(back.body.setupCompletedAt).toBe(saved.body.setupCompletedAt);
    expect((await api(app, a.token).get('/api/bodega/warehouses')).body.length).toBe(before.body.length);
    expect((await api(app, a.token).get('/api/bodega/transfers')).status).toBe(200);
  });

  it('revisa dependencias, valores y permisos; el cambio queda en el historial', async () => {
    expect((await api(app, a.token).put('/api/company/features', { businessType: 'personalizado', features: { logistics: false } })).body.message).toMatch(/Importaciones.*Bodega/);
    expect((await api(app, a.token).put('/api/company/features', { businessType: 'otro', features: {} })).status).toBe(400);
    expect((await api(app, a.token).put('/api/company/features', { businessType: 'personalizado', features: { nomina: true } })).status).toBe(400);
    expect((await api(app, a.token).put('/api/company/features', { businessType: 'personalizado', features: { finance: 'si' } })).status).toBe(400);
    const cashier = await createUserWithRole(app, pool, a, 'cajero');
    expect((await api(app, cashier.token).put('/api/company/features', { businessType: 'pequeno', features: {} })).status).toBe(403);

    expect((await api(app, a.token).put('/api/company/features', { businessType: 'personalizado', features: { integrations: false } })).status).toBe(200);
    expect((await api(app, a.token).get('/api/webhooks')).status).toBe(403);
    await api(app, a.token).put('/api/company/features', { businessType: 'importadora', features: { integrations: true } });
    expect((await api(app, a.token).get('/api/webhooks')).status).toBe(200);
    const history = await api(app, a.token).get('/api/config-history?module=features');
    expect(history.body.rows.some((r: any) => r.action === 'company.features')).toBe(true);
  });
});
