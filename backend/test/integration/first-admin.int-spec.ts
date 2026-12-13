import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createPool, createTestApp, setupTwoCompanies } from './helpers';

/* D85: el alta del primer administrador solo existe con el sistema vacío. */
describe('Primer administrador (D85)', () => {
  let app: INestApplication;
  let pool: Pool;

  beforeAll(async () => {
    app = await createTestApp();
    pool = createPool();
    await setupTwoCompanies(app, pool); // asegura que haya usuarios
  });

  afterAll(async () => {
    await pool?.end();
    await app?.close();
  });

  it('con usuarios existentes no se ofrece ni se permite', async () => {
    const status = await request(app.getHttpServer()).get('/api/setup/first-admin');
    expect(status.status).toBe(200);
    expect(status.body).toEqual({ needed: false });

    const before = await pool.query('SELECT COUNT(*)::int AS n FROM users');
    const res = await request(app.getHttpServer()).post('/api/setup/first-admin').send({
      business_name: 'Intruso', full_name: 'Intruso', username: 'intruso_fa', password: 'una-clave-bien-larga',
    });
    expect(res.status).toBe(409);
    const after = await pool.query('SELECT COUNT(*)::int AS n FROM users');
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('valida los datos antes de tocar la base', async () => {
    const res = await request(app.getHttpServer()).post('/api/setup/first-admin').send({
      business_name: 'X', full_name: 'X', username: 'ok_user', password: 'corta',
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/12 caracteres/);
  });
});
