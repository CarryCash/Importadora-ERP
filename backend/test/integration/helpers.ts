import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { json, urlencoded } from 'express';
import { randomUUID } from 'node:crypto';
import { Pool, types } from 'pg';
import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import { AppModule } from '../../src/app.module';

/** Empresa preexistente creada por las migraciones (espacio de trabajo heredado). */
export const COMPANY_A = '10000000-0000-4000-8000-000000000001';

export interface TestCompany {
  companyId: string;
  branchId: string;
  username: string;
  password: string;
  token: string;
}

/** Levanta la app Nest completa con la misma configuración HTTP que main.ts. */
export async function createTestApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication({ bodyParser: false });
  app.use(json({ limit: '2mb' }));
  app.use(urlencoded({ extended: true, limit: '2mb' }));
  await app.init();
  return app;
}

// Igual que DatabaseService (D54): NUMERIC como número.
types.setTypeParser(1700, (value: string) => parseFloat(value));

export function createPool() {
  return new Pool({
    host: process.env.DATABASE_HOST,
    port: Number(process.env.DATABASE_PORT),
    user: process.env.DATABASE_USER,
    password: process.env.DATABASE_PASSWORD,
    database: process.env.DATABASE_NAME,
  });
}

/**
 * Crea (o reutiliza) una empresa con su sucursal matriz, copia los roles y
 * permisos configurables de la empresa A y le asigna un usuario administrador.
 * Los nombres llevan un sufijo aleatorio para que cada ejecución sea independiente.
 */
async function ensureCompanyWithAdmin(
  pool: Pool,
  companyId: string | null,
  label: string,
): Promise<Omit<TestCompany, 'token'>> {
  const suffix = randomUUID().slice(0, 8);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let id = companyId;
    if (!id) {
      const created = await client.query(
        `INSERT INTO companies (slug, trade_name, legal_name)
         VALUES ($1, $2, $2) RETURNING id`,
        [`test-${label}-${suffix}`, `Empresa ${label} ${suffix}`],
      );
      id = created.rows[0].id as string;
      await client.query(
        `INSERT INTO company_roles (company_id, role_key, display_name, description, is_system)
         SELECT $1, role_key, display_name, description, is_system FROM company_roles WHERE company_id = $2`,
        [id, COMPANY_A],
      );
      await client.query(
        `INSERT INTO role_permissions (company_id, role, permission_key, allowed)
         SELECT $1, role, permission_key, allowed FROM role_permissions WHERE company_id = $2`,
        [id, COMPANY_A],
      );
      await client.query(
        `INSERT INTO branches (company_id, code, name) VALUES ($1, 'MATRIZ', 'Matriz')`,
        [id],
      );
    }
    const branch = await client.query(
      `SELECT id FROM branches WHERE company_id = $1 AND is_active ORDER BY created_at LIMIT 1`,
      [id],
    );
    const branchId = branch.rows[0].id as string;

    const username = `admin_${label}_${suffix}`;
    const password = `Prueba-${randomUUID()}`;
    const user = await client.query(
      `INSERT INTO users (username, password_hash, email, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, 'admin', true) RETURNING id`,
      [
        username,
        await bcrypt.hash(password, 4),
        `${username}@test.local`,
        `Admin ${label}`,
      ],
    );
    const userId = user.rows[0].id as string;
    await client.query(
      `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active)
       VALUES ($1, $2, 'admin', true, true)`,
      [id, userId],
    );
    await client.query(
      `INSERT INTO branch_memberships (branch_id, user_id) VALUES ($1, $2)`,
      [branchId, userId],
    );
    await client.query(
      `INSERT INTO company_user_roles (company_id, user_id, role_key, is_primary) VALUES ($1, $2, 'admin', true)`,
      [id, userId],
    );
    await client.query('COMMIT');
    return { companyId: id, branchId, username, password };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function login(
  app: INestApplication,
  username: string,
  password: string,
) {
  const response = await request(app.getHttpServer())
    .post('/api/auth/login')
    .send({ username, password });
  if (response.status >= 300) {
    throw new Error(
      `Login de ${username} falló (${response.status}): ${JSON.stringify(response.body)}`,
    );
  }
  return response.body.access_token as string;
}

/** Dos empresas independientes, cada una con un administrador autenticado. */
export async function setupTwoCompanies(app: INestApplication, pool: Pool) {
  const a = await ensureCompanyWithAdmin(pool, COMPANY_A, 'a');
  const b = await ensureCompanyWithAdmin(pool, null, 'b');
  // D82: la empresa A empieza cada archivo con todas las funciones encendidas (como antes de D82).
  await pool.query(`UPDATE company_settings SET settings = settings - 'enabledModules' - 'integrations' WHERE company_id = $1`, [a.companyId]);
  return {
    a: { ...a, token: await login(app, a.username, a.password) } as TestCompany,
    b: { ...b, token: await login(app, b.username, b.password) } as TestCompany,
  };
}

/**
 * Usuario adicional de una empresa con un único rol (por ejemplo 'cajero'),
 * asignado a la sucursal de la empresa. Devuelve su id y su token.
 */
export async function createUserWithRole(
  app: INestApplication,
  pool: Pool,
  company: Pick<TestCompany, 'companyId' | 'branchId'>,
  role: string,
) {
  const suffix = randomUUID().slice(0, 8);
  const username = `${role}_${suffix}`;
  const password = `Prueba-${randomUUID()}`;
  const client = await pool.connect();
  let userId: string;
  try {
    await client.query('BEGIN');
    const user = await client.query(
      `INSERT INTO users (username, password_hash, email, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, $5, true) RETURNING id`,
      [username, await bcrypt.hash(password, 4), `${username}@test.local`, `Usuario ${role} ${suffix}`, role],
    );
    userId = user.rows[0].id as string;
    await client.query(
      `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active) VALUES ($1, $2, $3, true, true)`,
      [company.companyId, userId, role],
    );
    await client.query(`INSERT INTO branch_memberships (branch_id, user_id) VALUES ($1, $2)`, [company.branchId, userId]);
    await client.query(
      `INSERT INTO company_user_roles (company_id, user_id, role_key, is_primary) VALUES ($1, $2, $3, true)`,
      [company.companyId, userId, role],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return { userId, username, password, token: await login(app, username, password) };
}

export function api(app: INestApplication, token: string) {
  const server = app.getHttpServer();
  return {
    get: (path: string) =>
      request(server).get(path).set('Authorization', `Bearer ${token}`),
    post: (path: string, body?: object) =>
      request(server)
        .post(path)
        .set('Authorization', `Bearer ${token}`)
        .send(body ?? {}),
    patch: (path: string, body?: object) =>
      request(server)
        .patch(path)
        .set('Authorization', `Bearer ${token}`)
        .send(body ?? {}),
    put: (path: string, body?: object) =>
      request(server)
        .put(path)
        .set('Authorization', `Bearer ${token}`)
        .send(body ?? {}),
  };
}

/**
 * Cuadre por forma de pago al cerrar (D59): declara lo que el sistema espera de cada forma que se cuadra,
 * como haría el cajero con el cierre del datáfono.
 */
export async function declareAll(client: ReturnType<typeof api>, sessionId: string) {
  const report = (await client.get(`/api/pos/sessions/${sessionId}/report`)).body;
  return Object.fromEntries(
    (report.methods ?? [])
      .filter((m: { reconcile: boolean }) => m.reconcile)
      .map((m: { payment_method_id: string; expected: number }) => [m.payment_method_id, m.expected]),
  );
}

/** Empresa nueva y vacía con su admin (pruebas de carga: no comparte datos con las demás suites). */
export async function setupFreshCompany(app: INestApplication, pool: Pool, label: string) {
  const company = await ensureCompanyWithAdmin(pool, null, label);
  return { ...company, token: await login(app, company.username, company.password) } as TestCompany;
}
