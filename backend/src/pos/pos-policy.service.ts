import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { DatabaseService } from '../database/database.service';
import { PosActor } from './pos.repository';

export interface PosSettings {
  final_consumer_max_amount: number;
  final_consumer_source: string;
  cashier_max_discount_percent: number;
  shift_hours: number;
}

const AUTH_MINUTES = 5;
const MAX_FAILED_AUTH = 5;

/**
 * Política del POS (Etapa 2.6): parámetros por empresa (límite de consumidor final,
 * descuento máximo del cajero) y autorizaciones de supervisor de un solo uso.
 */
@Injectable()
export class PosPolicyService {
  constructor(private readonly db: DatabaseService) {}

  async settings(companyId: string, client: { query: (text: string, params?: any[]) => Promise<any> } = this.db): Promise<PosSettings> {
    const row = (await client.query(
      `INSERT INTO pos_settings(company_id) VALUES ($1) ON CONFLICT (company_id) DO UPDATE SET company_id = EXCLUDED.company_id
       RETURNING final_consumer_max_amount, final_consumer_source, cashier_max_discount_percent, shift_hours`,
      [companyId],
    )).rows[0];
    return {
      final_consumer_max_amount: Number(row.final_consumer_max_amount),
      final_consumer_source: row.final_consumer_source,
      cashier_max_discount_percent: Number(row.cashier_max_discount_percent),
      shift_hours: Number(row.shift_hours),
    };
  }

  async updateSettings(actor: PosActor, body: any) {
    const current = await this.settings(actor.companyId);
    const limit = body?.final_consumer_max_amount === undefined ? current.final_consumer_max_amount : Number(body.final_consumer_max_amount);
    const discount = body?.cashier_max_discount_percent === undefined ? current.cashier_max_discount_percent : Number(body.cashier_max_discount_percent);
    if (!Number.isFinite(limit) || limit < 0) throw new BadRequestException('El límite de consumidor final no es válido.');
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) throw new BadRequestException('El descuento máximo del cajero debe estar entre 0 y 100 %.');
    const shiftHours = body?.shift_hours === undefined ? current.shift_hours : Number(body.shift_hours);
    if (!Number.isFinite(shiftHours) || shiftHours < 1 || shiftHours > 24) throw new BadRequestException('El turno debe durar entre 1 y 24 horas.');
    const source = typeof body?.final_consumer_source === 'string' && body.final_consumer_source.trim() ? body.final_consumer_source.trim().slice(0, 500) : current.final_consumer_source;
    await this.db.query(
      `UPDATE pos_settings SET final_consumer_max_amount = $2, cashier_max_discount_percent = $3, final_consumer_source = $4,
              shift_hours = $6, updated_at = now(), updated_by = $5 WHERE company_id = $1`,
      [actor.companyId, limit, discount, source, actor.userId, shiftHours],
    );
    await this.audit(actor, 'pos.settings', { before: current, after: { final_consumer_max_amount: limit, cashier_max_discount_percent: discount, shift_hours: shiftHours } });
    return this.settings(actor.companyId);
  }

  /** Un supervisor escribe su usuario y clave en la caja; se emite una autorización de un solo uso. */
  async authorize(actor: PosActor, body: any) {
    const username = String(body?.username ?? '').trim();
    const password = String(body?.password ?? '');
    // Qué se autoriza: un descuento (hasta max_percent) o una devolución de cliente (D38).
    const action: 'discount' | 'return' = body?.action === 'return' ? 'return' : 'discount';
    const maxPercent = action === 'return' ? 0 : Number(body?.max_percent);
    if (!username || !password) throw new BadRequestException('Escribe el usuario y la clave del supervisor.');
    if (action === 'discount' && (!Number.isFinite(maxPercent) || maxPercent <= 0 || maxPercent > 100)) throw new BadRequestException('El descuento a autorizar no es válido.');
    const permission = action === 'return' ? 'pos.void' : 'pos.discount';

    const session = await this.db.query(
      `SELECT id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open'`,
      [actor.companyId, actor.userId],
    );
    if (!session.rowCount) throw new BadRequestException('Abre tu caja antes de pedir una autorización.');

    const failures = await this.db.query(
      `SELECT count(*)::int n FROM audit_logs WHERE company_id = $1 AND actor_id = $2 AND action = 'pos.auth_fail'
       AND created_at > now() - interval '10 minutes'`,
      [actor.companyId, actor.userId],
    );
    if (failures.rows[0].n >= MAX_FAILED_AUTH) throw new ForbiddenException('Demasiados intentos fallidos. Espera unos minutos.');

    const user = await this.db.query(
      `SELECT u.id, u.full_name, u.password_hash FROM users u
       JOIN company_memberships m ON m.user_id = u.id AND m.company_id = $1 AND m.is_active
       WHERE lower(u.username) = lower($2) AND u.is_active LIMIT 1`,
      [actor.companyId, username],
    );
    const supervisor = user.rows[0];
    const valid = supervisor && (await bcrypt.compare(password, supervisor.password_hash));
    if (!valid) {
      await this.audit(actor, 'pos.auth_fail', { username });
      throw new UnauthorizedException('Usuario o clave del supervisor incorrectos.');
    }
    const allowed = await this.db.query(
      `SELECT 1 FROM company_user_roles ur JOIN role_permissions rp ON rp.company_id = ur.company_id AND rp.role = ur.role_key
       WHERE ur.user_id = $1 AND ur.company_id = $2 AND rp.permission_key = $3 AND rp.allowed LIMIT 1`,
      [supervisor.id, actor.companyId, permission],
    );
    if (!allowed.rowCount) {
      await this.audit(actor, 'pos.auth_fail', { username, reason: `sin permiso ${permission}` });
      throw new ForbiddenException(action === 'return' ? 'Ese usuario no puede autorizar devoluciones.' : 'Ese usuario no puede autorizar descuentos.');
    }
    const auth = await this.db.query(
      `INSERT INTO pos_authorizations(company_id, session_id, supervisor_id, requested_by, action, max_percent, expires_at)
       VALUES ($1, $2, $3, $4, $7, $5, now() + make_interval(mins => $6)) RETURNING id, expires_at`,
      [actor.companyId, session.rows[0].id, supervisor.id, actor.userId, maxPercent, AUTH_MINUTES, action],
    );
    await this.audit(actor, 'pos.auth', { supervisor_id: supervisor.id, action, max_percent: maxPercent });
    return { authorization_id: auth.rows[0].id, supervisor_id: supervisor.id, supervisor_name: supervisor.full_name, action, max_percent: maxPercent, expires_at: auth.rows[0].expires_at };
  }

  /** Descuento efectivo máximo (%) de un carrito: combina el descuento de línea con el general. */
  static effectiveDiscount(body: any) {
    const general = Number(body?.discount ?? 0) || 0;
    const lines = Array.isArray(body?.items) ? body.items.map((item: any) => Number(item?.discount ?? 0) || 0) : [];
    const worst = Math.max(0, ...lines);
    return Math.round(100 * (1 - (1 - worst / 100) * (1 - general / 100)) * 100) / 100;
  }

  /**
   * Valida el descuento contra la política. Devuelve el id de la autorización usada (o null).
   * Debe llamarse dentro de la transacción de la venta: la autorización queda consumida con ella.
   */
  async checkDiscount(client: any, actor: PosActor, sessionId: string, body: any, settings: PosSettings, consume: boolean) {
    const effective = PosPolicyService.effectiveDiscount(body);
    if (effective < 0 || effective > 100) throw new BadRequestException('El descuento debe estar entre 0 y 100 %.');
    if (effective <= settings.cashier_max_discount_percent) return null;
    const authId = body?.authorization_id;
    if (typeof authId !== 'string' || !authId) {
      throw new ForbiddenException(`El descuento de ${effective} % supera tu límite de ${settings.cashier_max_discount_percent} %: pide la clave de un supervisor.`);
    }
    const auth = await client.query(
      `SELECT id, max_percent FROM pos_authorizations
       WHERE id = $1 AND company_id = $2 AND session_id = $3 AND requested_by = $4 AND action = 'discount'
         AND used_at IS NULL AND expires_at > now() FOR UPDATE`,
      [authId, actor.companyId, sessionId, actor.userId],
    );
    if (!auth.rowCount) throw new ForbiddenException('La autorización del supervisor venció o ya se usó. Pídela de nuevo.');
    if (effective > Number(auth.rows[0].max_percent)) {
      throw new ForbiddenException(`El supervisor autorizó hasta ${Number(auth.rows[0].max_percent)} %; el carrito tiene ${effective} %.`);
    }
    if (consume) await client.query('UPDATE pos_authorizations SET used_at = now() WHERE id = $1', [authId]);
    return authId as string;
  }

  /**
   * Autorización de supervisor para una devolución: vigente, sin usar, pedida por este usuario
   * en su caja abierta. Se consume dentro de la transacción de la devolución. Devuelve el supervisor.
   */
  async consumeReturnAuthorization(client: any, actor: PosActor, sessionId: string, authId: unknown) {
    if (typeof authId !== 'string' || !authId) throw new ForbiddenException('La devolución necesita la clave de un supervisor.');
    const auth = await client.query(
      `SELECT id, supervisor_id FROM pos_authorizations
       WHERE id = $1 AND company_id = $2 AND session_id = $3 AND requested_by = $4 AND action = 'return'
         AND used_at IS NULL AND expires_at > now() FOR UPDATE`,
      [authId, actor.companyId, sessionId, actor.userId],
    );
    if (!auth.rowCount) throw new ForbiddenException('La autorización del supervisor venció o ya se usó. Pídela de nuevo.');
    await client.query('UPDATE pos_authorizations SET used_at = now() WHERE id = $1', [authId]);
    return auth.rows[0].supervisor_id as string;
  }

  private async audit(actor: PosActor, action: string, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, status_code, changes) VALUES ($1, $2, $3, 'pos', 200, $4::jsonb)`,
      [actor.companyId, actor.userId, action, JSON.stringify(changes)],
    );
  }
}
