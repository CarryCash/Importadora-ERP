import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { DatabaseService } from '../database/database.service';
import { PosActor } from './pos.repository';
import { defaultShortcuts, effectiveShortcuts, validateShortcuts } from './pos-shortcuts';

export interface PosSettings {
  final_consumer_max_amount: number;
  final_consumer_source: string;
  cashier_max_discount_percent: number;
  shift_hours: number;
  /** Diferencia de cierre por encima de este valor: la aprueba un supervisor (D52). */
  difference_approval_amount: number;
  /** Horas que dura una venta en espera antes de vencer (D53). */
  hold_hours: number;
  /** Las ventas en espera apartan la mercadería (D53, opcional). */
  hold_reserve_stock: boolean;
  /** Vender sin stock: lo que falta queda pendiente de regularizar (D54, opcional). */
  allow_negative_stock: boolean;
  /** Etiquetas de balanza (D54): prefijo EAN-13 y si traen el peso o el importe. */
  scale_enabled: boolean;
  scale_prefix: string;
  scale_mode: 'weight' | 'price';
  /** Mensaje de la pantalla del cliente cuando la caja está libre (D58). */
  display_message: string;
  /** Días de validez del vale de cambio (D60). */
  exchange_voucher_days: number;
  /** Venta sin conexión (D61): permitida, tope por venta (0 = sin tope) y horas que vale el catálogo guardado. */
  offline_enabled: boolean;
  offline_max_amount: number;
  offline_catalog_hours: number;
  /** D79: sin conexión ampliado (crédito, vales, series y abrir la caja sin servidor). */
  offline_credit_enabled: boolean;
  offline_vouchers_enabled: boolean;
  offline_serials_enabled: boolean;
  offline_open_enabled: boolean;
  offline_open_hours: number;
  /** D79: atajos de la empresa (solo los que cambian respecto a los de fábrica). */
  shortcuts: Record<string, string>;
  /** D79: margen mínimo sobre el costo (0 = sin regla) y qué hace la caja si no se cumple. */
  min_margin_percent: number;
  min_margin_action: 'authorize' | 'block';
  /** D79: orden de las listas del cliente y cómo compite la promoción. */
  price_priority: PriceSource[];
  promotion_mode: 'lowest' | 'promotion' | 'customer';
}

export type PriceSource = 'customer' | 'assigned' | 'segment' | 'branch';
export const PRICE_SOURCES: PriceSource[] = ['customer', 'assigned', 'segment', 'branch'];
/** Orden válido: las cuatro fuentes, cada una una vez; si viene mal se usa el de fábrica. */
export function cleanPriority(raw: unknown): PriceSource[] {
  const list = Array.isArray(raw) ? raw.filter((x): x is PriceSource => PRICE_SOURCES.includes(x as PriceSource)) : [];
  return list.length === PRICE_SOURCES.length && new Set(list).size === list.length ? list : [...PRICE_SOURCES];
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
       RETURNING final_consumer_max_amount, final_consumer_source, cashier_max_discount_percent, shift_hours, difference_approval_amount, hold_hours, hold_reserve_stock,
                 allow_negative_stock, scale_enabled, scale_prefix, scale_mode, display_message, exchange_voucher_days,
                 offline_enabled, offline_max_amount, offline_catalog_hours, offline_credit_enabled, offline_vouchers_enabled, offline_serials_enabled,
                 offline_open_enabled, offline_open_hours, shortcuts, min_margin_percent, min_margin_action, price_priority, promotion_mode`,
      [companyId],
    )).rows[0];
    return {
      final_consumer_max_amount: Number(row.final_consumer_max_amount),
      final_consumer_source: row.final_consumer_source,
      cashier_max_discount_percent: Number(row.cashier_max_discount_percent),
      shift_hours: Number(row.shift_hours),
      difference_approval_amount: Number(row.difference_approval_amount),
      hold_hours: Number(row.hold_hours),
      hold_reserve_stock: Boolean(row.hold_reserve_stock),
      allow_negative_stock: Boolean(row.allow_negative_stock),
      scale_enabled: Boolean(row.scale_enabled),
      scale_prefix: row.scale_prefix,
      scale_mode: row.scale_mode === 'price' ? 'price' : 'weight',
      display_message: row.display_message ?? '',
      exchange_voucher_days: Number(row.exchange_voucher_days ?? 30),
      offline_enabled: row.offline_enabled !== false,
      offline_max_amount: Number(row.offline_max_amount ?? 300),
      offline_catalog_hours: Number(row.offline_catalog_hours ?? 24),
      offline_credit_enabled: row.offline_credit_enabled === true,
      offline_vouchers_enabled: row.offline_vouchers_enabled === true,
      offline_serials_enabled: row.offline_serials_enabled === true,
      offline_open_enabled: row.offline_open_enabled === true,
      offline_open_hours: Number(row.offline_open_hours ?? 72),
      shortcuts: row.shortcuts && typeof row.shortcuts === 'object' ? row.shortcuts : {},
      min_margin_percent: Number(row.min_margin_percent ?? 0),
      min_margin_action: row.min_margin_action === 'block' ? 'block' : 'authorize',
      price_priority: cleanPriority(row.price_priority),
      promotion_mode: row.promotion_mode === 'promotion' || row.promotion_mode === 'customer' ? row.promotion_mode : 'lowest',
    };
  }

  /**
   * Descuento máximo de una persona (D51): el mayor límite entre sus puestos. Un puesto sin límite propio
   * usa el general de la caja; los administradores sin límite propio, 100 %.
   */
  async discountLimit(companyId: string, userId: string, client: { query: (text: string, params?: any[]) => Promise<any> } = this.db, general?: number) {
    const base = general ?? (await this.settings(companyId, client)).cashier_max_discount_percent;
    const rows = (await client.query(
      `SELECT ur.role_key, l.max_percent FROM company_user_roles ur
       LEFT JOIN pos_discount_limits l ON l.company_id = ur.company_id AND l.role_key = ur.role_key
       WHERE ur.company_id = $1 AND ur.user_id = $2`,
      [companyId, userId],
    )).rows;
    if (!rows.length) return base;
    return Math.max(...rows.map((r: any) => (r.max_percent !== null ? Number(r.max_percent) : ['admin', 'erp_admin'].includes(r.role_key) ? 100 : base)));
  }

  /** Puestos de la empresa con su límite de descuento (null: usa el general). */
  async roleLimits(companyId: string) {
    return (await this.db.query(
      `SELECT r.role_key, r.display_name, l.max_percent::float max_percent
       FROM company_roles r LEFT JOIN pos_discount_limits l ON l.company_id = r.company_id AND l.role_key = r.role_key
       WHERE r.company_id = $1 ORDER BY l.max_percent DESC NULLS LAST, r.display_name`,
      [companyId],
    )).rows;
  }

  async updateSettings(actor: PosActor, body: any) {
    const current = await this.settings(actor.companyId);
    const limit = body?.final_consumer_max_amount === undefined ? current.final_consumer_max_amount : Number(body.final_consumer_max_amount);
    const discount = body?.cashier_max_discount_percent === undefined ? current.cashier_max_discount_percent : Number(body.cashier_max_discount_percent);
    if (!Number.isFinite(limit) || limit < 0) throw new BadRequestException('El límite de consumidor final no es válido.');
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) throw new BadRequestException('El descuento máximo del cajero debe estar entre 0 y 100 %.');
    const shiftHours = body?.shift_hours === undefined ? current.shift_hours : Number(body.shift_hours);
    if (!Number.isFinite(shiftHours) || shiftHours < 1 || shiftHours > 24) throw new BadRequestException('El turno debe durar entre 1 y 24 horas.');
    const approval = body?.difference_approval_amount === undefined ? current.difference_approval_amount : Number(body.difference_approval_amount);
    if (!Number.isFinite(approval) || approval < 0 || approval > 100000) throw new BadRequestException('El monto de diferencia que pide aprobación no es válido.');
    const holdHours = body?.hold_hours === undefined ? current.hold_hours : Number(body.hold_hours);
    if (!Number.isFinite(holdHours) || holdHours <= 0 || holdHours > 720) throw new BadRequestException('Las ventas en espera deben durar entre 1 hora y 30 días.');
    const reserve = body?.hold_reserve_stock === undefined ? current.hold_reserve_stock : body.hold_reserve_stock === true;
    const flag = (key: 'allow_negative_stock' | 'scale_enabled') => (body?.[key] === undefined ? current[key] : body[key] === true);
    const negative = flag('allow_negative_stock');
    const scaleEnabled = flag('scale_enabled');
    const scalePrefix = body?.scale_prefix === undefined ? current.scale_prefix : String(body.scale_prefix).trim();
    if (!/^2[1-9]$/.test(scalePrefix)) throw new BadRequestException('El prefijo de balanza va de 21 a 29 (el 20 lo usan los códigos internos).');
    const scaleMode = body?.scale_mode === undefined ? current.scale_mode : body.scale_mode === 'price' ? 'price' : 'weight';
    const displayMessage = body?.display_message === undefined ? current.display_message : String(body.display_message ?? '').trim().slice(0, 160);
    const voucherDays = body?.exchange_voucher_days === undefined ? current.exchange_voucher_days : Number(body.exchange_voucher_days);
    if (!Number.isInteger(voucherDays) || voucherDays < 1 || voucherDays > 365) throw new BadRequestException('El vale de cambio debe valer entre 1 y 365 días.');
    const offlineEnabled = body?.offline_enabled === undefined ? current.offline_enabled : body.offline_enabled === true;
    const offlineMax = body?.offline_max_amount === undefined ? current.offline_max_amount : Number(body.offline_max_amount);
    if (!Number.isFinite(offlineMax) || offlineMax < 0 || offlineMax > 1_000_000) throw new BadRequestException('El tope de venta sin conexión no es válido.');
    const offlineHours = body?.offline_catalog_hours === undefined ? current.offline_catalog_hours : Number(body.offline_catalog_hours);
    if (!Number.isInteger(offlineHours) || offlineHours < 1 || offlineHours > 168) throw new BadRequestException('El catálogo guardado debe valer entre 1 y 168 horas.');
    const bool = (key: 'offline_credit_enabled' | 'offline_vouchers_enabled' | 'offline_serials_enabled' | 'offline_open_enabled') => (body?.[key] === undefined ? current[key] : body[key] === true);
    const offlineCredit = bool('offline_credit_enabled');
    const offlineVouchers = bool('offline_vouchers_enabled');
    const offlineSerials = bool('offline_serials_enabled');
    const offlineOpen = bool('offline_open_enabled');
    const openHours = body?.offline_open_hours === undefined ? current.offline_open_hours : Number(body.offline_open_hours);
    if (!Number.isInteger(openHours) || openHours < 1 || openHours > 168) throw new BadRequestException('El permiso para abrir sin conexión debe valer entre 1 y 168 horas.');
    const shortcuts = body?.shortcuts === undefined ? current.shortcuts : validateShortcuts(body.shortcuts, defaultShortcuts());
    const minMargin = body?.min_margin_percent === undefined ? current.min_margin_percent : Number(body.min_margin_percent);
    if (!Number.isFinite(minMargin) || minMargin < 0 || minMargin > 1000) throw new BadRequestException('El margen mínimo va de 0 a 1000 % sobre el costo.');
    const marginAction = body?.min_margin_action === undefined ? current.min_margin_action : body.min_margin_action === 'block' ? 'block' : 'authorize';
    if (body?.price_priority !== undefined) {
      const list = Array.isArray(body.price_priority) ? body.price_priority : [];
      if (list.length !== PRICE_SOURCES.length || new Set(list).size !== list.length || list.some((x: unknown) => !PRICE_SOURCES.includes(x as PriceSource))) {
        throw new BadRequestException('El orden de precios debe incluir una vez cada fuente: cliente, lista asignada, tipo de cliente y sucursal.');
      }
    }
    const priority = body?.price_priority === undefined ? current.price_priority : (body.price_priority as PriceSource[]);
    const promotionMode = body?.promotion_mode === undefined ? current.promotion_mode : ['lowest', 'promotion', 'customer'].includes(body.promotion_mode) ? body.promotion_mode : current.promotion_mode;
    const source = typeof body?.final_consumer_source === 'string' && body.final_consumer_source.trim() ? body.final_consumer_source.trim().slice(0, 500) : current.final_consumer_source;
    await this.db.query(
      `UPDATE pos_settings SET final_consumer_max_amount = $2, cashier_max_discount_percent = $3, final_consumer_source = $4,
              shift_hours = $6, difference_approval_amount = $7, hold_hours = $8, hold_reserve_stock = $9,
              allow_negative_stock = $10, scale_enabled = $11, scale_prefix = $12, scale_mode = $13, display_message = $14, exchange_voucher_days = $15,
              offline_enabled = $16, offline_max_amount = $17, offline_catalog_hours = $18,
              offline_credit_enabled = $19, offline_vouchers_enabled = $20, offline_serials_enabled = $21, offline_open_enabled = $22, offline_open_hours = $23,
              shortcuts = $24::jsonb, min_margin_percent = $25, min_margin_action = $26, price_priority = $27::jsonb, promotion_mode = $28,
              updated_at = now(), updated_by = $5 WHERE company_id = $1`,
      [actor.companyId, limit, discount, source, actor.userId, shiftHours, approval, holdHours, reserve, negative, scaleEnabled, scalePrefix, scaleMode, displayMessage, voucherDays, offlineEnabled, offlineMax, offlineHours,
        offlineCredit, offlineVouchers, offlineSerials, offlineOpen, openHours, JSON.stringify(shortcuts), minMargin, marginAction, JSON.stringify(priority), promotionMode],
    );
    await this.audit(actor, 'pos.settings', { before: current, after: { final_consumer_max_amount: limit, cashier_max_discount_percent: discount, shift_hours: shiftHours, difference_approval_amount: approval, hold_hours: holdHours, hold_reserve_stock: reserve, allow_negative_stock: negative, scale_enabled: scaleEnabled, scale_prefix: scalePrefix, scale_mode: scaleMode, display_message: displayMessage, exchange_voucher_days: voucherDays, offline_enabled: offlineEnabled, offline_max_amount: offlineMax, offline_catalog_hours: offlineHours, offline_credit_enabled: offlineCredit, offline_vouchers_enabled: offlineVouchers, offline_serials_enabled: offlineSerials, offline_open_enabled: offlineOpen, offline_open_hours: openHours, shortcuts, min_margin_percent: minMargin, min_margin_action: marginAction, price_priority: priority, promotion_mode: promotionMode } });
    // Límites por puesto (D51): null quita el límite propio y el puesto vuelve al general.
    if (Array.isArray(body?.role_limits)) {
      const roles = new Set((await this.db.query('SELECT role_key FROM company_roles WHERE company_id = $1', [actor.companyId])).rows.map((r: any) => r.role_key));
      for (const entry of body.role_limits) {
        if (!roles.has(entry?.role_key)) throw new BadRequestException('Ese puesto no existe en la empresa.');
        if (entry.max_percent === null || entry.max_percent === undefined || entry.max_percent === '') {
          await this.db.query('DELETE FROM pos_discount_limits WHERE company_id = $1 AND role_key = $2', [actor.companyId, entry.role_key]);
          continue;
        }
        const pct = Number(entry.max_percent);
        if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new BadRequestException('Cada límite por puesto debe estar entre 0 y 100 %.');
        await this.db.query(
          `INSERT INTO pos_discount_limits (company_id, role_key, max_percent, updated_by, updated_at) VALUES ($1, $2, $3, $4, now())
           ON CONFLICT (company_id, role_key) DO UPDATE SET max_percent = EXCLUDED.max_percent, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [actor.companyId, entry.role_key, pct, actor.userId],
        );
      }
      await this.audit(actor, 'pos.disc_limits', { role_limits: body.role_limits });
    }
    return this.settings(actor.companyId);
  }

  /** Atajos efectivos de una caja (fábrica ← empresa ← caja). */
  async shortcutsFor(companyId: string, terminalId?: string | null) {
    const company = (await this.settings(companyId)).shortcuts;
    const terminal = terminalId
      ? (await this.db.query('SELECT shortcuts FROM pos_terminals WHERE id = $1 AND company_id = $2', [terminalId, companyId])).rows[0]?.shortcuts ?? null
      : null;
    return { effective: effectiveShortcuts(company, terminal), company, terminal };
  }

  /** Atajos propios de una caja; null vuelve a los de la empresa. */
  async saveTerminalShortcuts(actor: PosActor, terminalId: string, body: any) {
    const row = (await this.db.query('SELECT id, code, shortcuts FROM pos_terminals WHERE id = $1 AND company_id = $2', [terminalId, actor.companyId])).rows[0];
    if (!row) throw new BadRequestException('Caja no encontrada.');
    const company = (await this.settings(actor.companyId)).shortcuts;
    const value = body?.shortcuts === null ? null : validateShortcuts(body?.shortcuts, effectiveShortcuts(company, null));
    const stored = value && Object.keys(value).length ? value : null;
    await this.db.query('UPDATE pos_terminals SET shortcuts = $3::jsonb, updated_at = now() WHERE id = $1 AND company_id = $2', [terminalId, actor.companyId, stored ? JSON.stringify(stored) : null]);
    await this.audit(actor, 'pos.shortcuts', { terminal: row.code, before: row.shortcuts, after: stored });
    return this.shortcutsFor(actor.companyId, terminalId);
  }

  /**
   * Usuario y clave de un supervisor (D64: extraído de authorize para reutilizarlo en la apertura).
   * Revisa intentos fallidos, la clave, el permiso y que trabaje en la sucursal. Devuelve el supervisor.
   */
  async verifySupervisor(actor: PosActor, username: string, password: string, permission: string, branchId: string, denied: string) {
    if (!username || !password) throw new BadRequestException('Escribe el usuario y la clave del supervisor.');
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
      throw new ForbiddenException(denied);
    }
    // Permisos por sucursal (D59): la clave de un supervisor vale solo en las sucursales donde trabaja.
    // El administrador de la empresa (rol admin) autoriza en todas.
    const inBranch = await this.db.query(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM branch_memberships WHERE user_id = $1 AND branch_id = $3)
          OR EXISTS (SELECT 1 FROM company_user_roles WHERE user_id = $1 AND company_id = $2 AND role_key IN ('admin', 'erp_admin'))
          OR (NOT EXISTS (SELECT 1 FROM company_user_roles WHERE user_id = $1 AND company_id = $2)
              AND EXISTS (SELECT 1 FROM company_memberships WHERE user_id = $1 AND company_id = $2 AND role IN ('admin', 'erp_admin')))`,
      [supervisor.id, actor.companyId, branchId],
    );
    if (!inBranch.rowCount) {
      await this.audit(actor, 'pos.auth_fail', { username, reason: 'otra sucursal' });
      throw new ForbiddenException('Ese supervisor no trabaja en esta sucursal: su clave no vale aquí.');
    }
    return supervisor as { id: string; full_name: string };
  }

  /** Un supervisor escribe su usuario y clave en la caja; se emite una autorización de un solo uso. */
  async authorize(actor: PosActor, body: any) {
    const username = String(body?.username ?? '').trim();
    const password = String(body?.password ?? '');
    // Qué se autoriza: un descuento (hasta max_percent) o una devolución de cliente (D38).
    // Qué se autoriza: un descuento (hasta max_percent), una devolución (D38) o una venta a crédito
    // que pasa el cupo o de un cliente con deudas vencidas (D47).
    // D48: o un cambio de precio de venta en la caja.
    // D51: o vender bajo costo.
    // D52: o un pago desde la caja o una diferencia de cierre grande.
    // D67: o registrar a mano una tarjeta cuando el datáfono integrado no funciona (contingencia).
    const action: 'discount' | 'return' | 'credit' | 'price' | 'inactive' | 'below_cost' | 'payout' | 'difference' | 'void' | 'card_manual' =
      ['return', 'credit', 'price', 'inactive', 'below_cost', 'payout', 'difference', 'void', 'card_manual'].includes(body?.action) ? body.action : 'discount';
    const maxPercent = action === 'discount' ? Number(body?.max_percent) : 0;
    if (!username || !password) throw new BadRequestException('Escribe el usuario y la clave del supervisor.');
    if (action === 'discount' && (!Number.isFinite(maxPercent) || maxPercent <= 0 || maxPercent > 100)) throw new BadRequestException('El descuento a autorizar no es válido.');
    const permission = action === 'return' || action === 'void' ? 'pos.void' : action === 'credit' ? 'customers.credit.approve' : action === 'price' ? 'pos.price' : action === 'inactive' ? 'pos.inactive' : action === 'below_cost' ? 'pos.below_cost' : action === 'payout' || action === 'difference' || action === 'card_manual' ? 'pos.supervise' : 'pos.discount';

    const session = await this.db.query(
      `SELECT id, branch_id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open'`,
      [actor.companyId, actor.userId],
    );
    if (!session.rowCount) throw new BadRequestException('Abre tu caja antes de pedir una autorización.');

    const supervisor = await this.verifySupervisor(
      actor, username, password, permission, session.rows[0].branch_id,
      action === 'return' ? 'Ese usuario no puede autorizar devoluciones.' : action === 'credit' ? 'Ese usuario no puede autorizar ventas a crédito.' : action === 'price' ? 'Ese usuario no puede autorizar cambios de precio.' : action === 'inactive' ? 'Ese usuario no puede autorizar la venta de productos inactivos.' : action === 'below_cost' ? 'Ese usuario no puede autorizar ventas bajo costo.' : action === 'payout' ? 'Ese usuario no puede autorizar pagos desde la caja.' : action === 'difference' ? 'Ese usuario no puede aprobar diferencias de caja.' : action === 'void' ? 'Ese usuario no puede autorizar anulaciones.' : action === 'card_manual' ? 'Ese usuario no puede autorizar el registro manual de tarjetas.' : 'Ese usuario no puede autorizar descuentos.',
    );
    // Un supervisor solo autoriza descuentos hasta su propio límite (D51).
    if (action === 'discount') {
      const own = await this.discountLimit(actor.companyId, supervisor.id);
      if (maxPercent > own) {
        await this.audit(actor, 'pos.auth_fail', { username, reason: `límite ${own} %` });
        throw new ForbiddenException(`Ese usuario autoriza descuentos hasta ${own} %; el carrito tiene ${maxPercent} %.`);
      }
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
    const limit = await this.discountLimit(actor.companyId, actor.userId, client, settings.cashier_max_discount_percent);
    if (effective <= limit) return null;
    const authId = body?.authorization_id;
    if (typeof authId !== 'string' || !authId) {
      throw new ForbiddenException(`El descuento de ${effective} % supera tu límite de ${limit} %: pide la clave de un supervisor.`);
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

  /** Autorización de un solo uso de la acción indicada; se consume dentro de la transacción. Devuelve el supervisor. */
  async consumeAuthorization(client: any, actor: PosActor, sessionId: string, action: 'credit' | 'price' | 'inactive' | 'below_cost' | 'void' | 'card_manual', authId: unknown) {
    if (typeof authId !== 'string' || !authId) throw new ForbiddenException('Hace falta la clave de un supervisor.');
    const auth = await client.query(
      `SELECT id, supervisor_id FROM pos_authorizations
       WHERE id = $1 AND company_id = $2 AND session_id = $3 AND requested_by = $4 AND action = $5
         AND used_at IS NULL AND expires_at > now() FOR UPDATE`,
      [authId, actor.companyId, sessionId, actor.userId, action],
    );
    if (!auth.rowCount) throw new ForbiddenException('La autorización del supervisor venció o ya se usó. Pídela de nuevo.');
    await client.query('UPDATE pos_authorizations SET used_at = now() WHERE id = $1', [authId]);
    return auth.rows[0].supervisor_id as string;
  }

  /** ¿El usuario tiene este permiso en la empresa? (para lo que la caja muestra o deja hacer sin supervisor). */
  async hasPermission(actor: PosActor, permission: string, client: any = this.db) {
    const r = await client.query(
      `SELECT 1 FROM company_user_roles ur JOIN role_permissions rp ON rp.company_id = ur.company_id AND rp.role = ur.role_key
       WHERE ur.user_id = $1 AND ur.company_id = $2 AND rp.permission_key = $3 AND rp.allowed LIMIT 1`,
      [actor.userId, actor.companyId, permission],
    );
    return Boolean(r.rowCount);
  }

  private async audit(actor: PosActor, action: string, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, status_code, changes) VALUES ($1, $2, $3, 'pos', 200, $4::jsonb)`,
      [actor.companyId, actor.userId, action, JSON.stringify(changes)],
    );
  }
}
