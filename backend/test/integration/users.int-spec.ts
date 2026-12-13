import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { api, createPool, createTestApp, createUserWithRole, setupTwoCompanies, TestCompany } from './helpers';

/*
 * Usuarios y permisos (D42): el acceso lo deciden los permisos del rol (no listas fijas en el código),
 * los usuarios desactivados siguen en la lista y se pueden reactivar, nadie se desactiva a sí mismo y
 * el catálogo ya no tiene permisos de módulos retirados.
 */
describe('Usuarios y permisos', () => {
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
    await pool?.end();
    await app?.close();
  });

  it('cualquier rol ve y edita su propio perfil (antes solo cinco roles)', async () => {
    for (const role of ['jefe_inventario', 'cajero', 'contador']) {
      const u = await createUserWithRole(app, pool, a, role);
      const me = await api(app, u.token).get('/api/users/me');
      expect({ role, status: me.status }).toEqual({ role, status: 200 });
      // Sin users.read no ve al equipo.
      expect((await api(app, u.token).get('/api/users')).status).toBe(403);
    }
  });

  it('el desactivado sigue en la lista y se reactiva; nadie se desactiva a sí mismo', async () => {
    const asA = api(app, a.token);
    const u = await createUserWithRole(app, pool, a, 'jefe_inventario');
    const off = await asA.put(`/api/users/${u.userId}`, { is_active: false });
    expect(off.status).toBe(200);
    const list = (await asA.get('/api/users')).body as Array<{ id: string; is_active: boolean }>;
    expect(list.find((x) => x.id === u.userId)).toMatchObject({ is_active: false });
    // Con la sesión revocada y la cuenta desactivada, ya no entra.
    expect((await api(app, u.token).get('/api/users/me')).status).toBe(401);
    expect((await asA.put(`/api/users/${u.userId}`, { is_active: true })).status).toBe(200);

    const me = await pool.query('SELECT id FROM users WHERE username = $1', [a.username]);
    const self = await asA.put(`/api/users/${me.rows[0].id}`, { is_active: false });
    expect(self.status).toBe(400);
    expect(self.body.message).toMatch(/tu propio usuario/);
  });

  it('el catálogo solo tiene permisos en uso, agrupados por pantalla', async () => {
    const catalog = await pool.query('SELECT permission_key, module FROM permission_catalog');
    const keys = catalog.rows.map((r) => r.permission_key as string);
    for (const retired of ['tms.read', 'logistics.read', 'storage.read', 'returns.read', 'approvals.read', 'suppliers.evaluate', 'inventory.fifo.read']) {
      expect(keys).not.toContain(retired);
    }
    expect(keys).toEqual(expect.arrayContaining(['inventory.adjust', 'imports.write', 'pos.void', 'pos.discount', 'receiving.close']));
    expect(new Set(catalog.rows.map((r) => r.module))).toContain('Bodega');
    expect((await api(app, a.token).get('/api/security/approval-workflows')).status).toBe(404);
  });

  it('guardar la configuración no cambia el nombre comercial de la empresa (D43)', async () => {
    const before = (await pool.query('SELECT trade_name FROM companies WHERE id = $1', [a.companyId])).rows[0].trade_name;
    const saved = await api(app, a.token).patch('/api/company/settings', { companyName: 'Importadora ERP', logoDataUrl: '', brandColor: '#064035', actionColor: '#17365D', enabledModules: ['dashboard', 'logistics', 'imports'] });
    expect(saved.status).toBe(200);
    expect(saved.body.companyName).toBe(before);
    // D82: los módulos ya no se cambian aquí (van por Configuración → Funciones).
    expect(saved.body.features).toMatchObject({ suppliers: true, finance: true, imports: true });
    expect((await pool.query('SELECT trade_name FROM companies WHERE id = $1', [a.companyId])).rows[0].trade_name).toBe(before);
    expect((await api(app, a.token).patch('/api/company/settings', { enabledModules: ['tms'] })).status).toBe(400);
  });

  it('otra empresa no ve ni edita usuarios de A', async () => {
    const u = await createUserWithRole(app, pool, a, 'cajero');
    expect((await api(app, b.token).put(`/api/users/${u.userId}`, { full_name: `Intruso ${randomUUID().slice(0, 4)}` })).status).toBe(400);
    const list = (await api(app, b.token).get('/api/users')).body as Array<{ id: string }>;
    expect(list.some((x) => x.id === u.userId)).toBe(false);
  });
});
