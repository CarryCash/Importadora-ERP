import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import {
  api,
  createPool,
  createTestApp,
  setupTwoCompanies,
  TestCompany,
} from './helpers';

/*
 * Prueba de humo de la infraestructura: la app arranca contra importadora_test,
 * dos empresas pueden iniciar sesión y la sesión queda ligada a su empresa.
 */
describe('Autenticación por empresa', () => {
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

  it('cada administrador obtiene un token de su propia empresa', () => {
    expect(a.token).toEqual(expect.any(String));
    expect(b.token).toEqual(expect.any(String));
    expect(a.companyId).not.toBe(b.companyId);
  });

  it('rechaza peticiones sin token', async () => {
    const response = await api(app, '').get('/api/customers');
    expect(response.status).toBe(401);
  });

  it('acepta peticiones autenticadas de ambas empresas', async () => {
    expect((await api(app, a.token).get('/api/customers')).status).toBe(200);
    expect((await api(app, b.token).get('/api/customers')).status).toBe(200);
  });
});
