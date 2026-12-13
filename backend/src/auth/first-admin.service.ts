import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { DatabaseService } from '../database/database.service';
import { AuthService } from './auth.service';

const MIN_PASSWORD = 12;

/**
 * Primer administrador (D85). En una instalación nueva no hay ningún usuario: el login del ERP
 * ofrece crearlo. Solo funciona mientras la tabla de usuarios esté vacía (con bloqueo para que dos
 * pestañas no creen dos) y, por D84, solo desde la computadora de la oficina.
 */
@Injectable()
export class FirstAdminService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
  ) {}

  async needed() {
    const res = await this.db.query('SELECT NOT EXISTS (SELECT 1 FROM users) AS needed');
    return { needed: Boolean(res.rows[0]?.needed) };
  }

  async create(input: any, meta: { ip?: string; userAgent?: string }) {
    const username = String(input?.username ?? '').trim();
    const password = typeof input?.password === 'string' ? input.password : '';
    const fullName = String(input?.full_name ?? '').trim().slice(0, 150);
    const email = String(input?.email ?? '').trim().toLowerCase().slice(0, 150) || null;
    const businessName = String(input?.business_name ?? '').trim().slice(0, 120);
    if (!/^[a-zA-Z0-9._-]{3,50}$/.test(username)) throw new BadRequestException('El usuario debe tener de 3 a 50 letras, números, punto, guion o guion bajo.');
    if (password.length < MIN_PASSWORD) throw new BadRequestException(`La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`);
    if (!fullName) throw new BadRequestException('Escribe tu nombre.');
    if (!businessName) throw new BadRequestException('Escribe el nombre del negocio.');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('El correo no es válido.');

    const hash = await bcrypt.hash(password, 12);
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('importadora-first-admin'))");
      const users = await client.query('SELECT COUNT(*)::int AS count FROM users');
      if (users.rows[0].count !== 0) throw new ConflictException('El sistema ya tiene usuarios. Ingresa con tu usuario o pide acceso al administrador.');
      const company = await client.query('SELECT id FROM companies WHERE is_active = true ORDER BY created_at LIMIT 1');
      const companyId = company.rows[0]?.id;
      if (!companyId) throw new BadRequestException('La base de datos no tiene una empresa. Ejecuta la preparación de la base (init:db).');
      await client.query('UPDATE companies SET trade_name = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [companyId, businessName]);
      await client.query(
        `WITH created_user AS (
           INSERT INTO users (username, password_hash, email, full_name, role)
           VALUES ($1, $2, $3, $4, 'admin')
           RETURNING id
         ), membership AS (
           INSERT INTO company_memberships (company_id, user_id, role, is_default)
           SELECT $5, id, 'admin', true FROM created_user
         ), roles AS (
           INSERT INTO company_user_roles (company_id, user_id, role_key, is_primary)
           SELECT $5, id, 'admin', true FROM created_user ON CONFLICT DO NOTHING
         )
         INSERT INTO branch_memberships (branch_id, user_id)
         SELECT b.id, u.id FROM created_user u
         JOIN LATERAL (SELECT id FROM branches WHERE company_id = $5 AND is_active = true ORDER BY created_at LIMIT 1) b ON true
         ON CONFLICT DO NOTHING`,
        [username, hash, email, fullName, companyId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    // Entra directo: el ERP sigue con el asistente de configuración del negocio (D82).
    return this.auth.login(username, password, meta);
  }
}
