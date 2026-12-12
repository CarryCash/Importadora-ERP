import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { DatabaseService } from '../database/database.service';
import { PosActor, PosRepository } from './pos.repository';
import { PosSalesService } from './pos-sales.service';
import { PosCatalogService } from './pos-catalog.service';
import { PosPolicyService } from './pos-policy.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Status = 'synced' | 'review' | 'reviewed' | 'failed' | 'discarded';

/**
 * Venta sin conexión parcial (D61).
 *  - La caja descarga el catálogo (sin costos) y lo guarda en el equipo; si se cae la conexión vende con
 *    él (contado, sin crédito ni vales ni series) y deja cada venta en una cola local con su identificador.
 *  - Al volver la conexión envía la cola: cada venta se registra una sola vez (el identificador es la clave
 *    de idempotencia). Lo que no se pudo validar en la caja queda «Por revisar»; lo que no se puede
 *    registrar queda «No registrada» con el motivo, guardada aquí para que el ERP la registre o la descarte.
 *  - La caja no se cierra con ventas en la cola (lo controla la caja).
 */
@Injectable()
export class PosOfflineService {
  constructor(
    private readonly db: DatabaseService,
    private readonly sales: PosSalesService,
    private readonly catalogService: PosCatalogService,
    private readonly policy: PosPolicyService,
    private readonly repo: PosRepository,
  ) {}

  // ─── Permiso para abrir la caja sin servidor (D79) ───────────────────────
  private static secret() {
    return `${process.env.JWT_SECRET ?? ''}:pos-offline-open`;
  }

  /** Permiso firmado: esta persona puede abrir esta caja sin servidor hasta exp. */
  static signGrant(payload: { c: string; u: string; t: string; exp: number }) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', PosOfflineService.secret()).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  static readGrant(token: unknown): { c: string; u: string; t: string; exp: number } | null {
    if (typeof token !== 'string' || token.length > 600 || !token.includes('.')) return null;
    const [body, sig] = token.split('.');
    const expected = createHmac('sha256', PosOfflineService.secret()).update(body).digest('base64url');
    const a = Buffer.from(sig ?? '');
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      return typeof payload?.c === 'string' && typeof payload?.u === 'string' && typeof payload?.t === 'string' && Number.isFinite(payload?.exp) ? payload : null;
    } catch {
      return null;
    }
  }

  /** Lo que la caja guarda para trabajar sin conexión, además del catálogo (D79). */
  private async extras(actor: PosActor, settings: Awaited<ReturnType<PosPolicyService['settings']>>) {
    const session = (await this.db.query(
      `SELECT s.id, s.branch_id, s.terminal_id FROM cash_sessions s WHERE s.company_id = $1 AND s.cashier_id = $2 AND s.status = 'open' LIMIT 1`,
      [actor.companyId, actor.userId],
    )).rows[0];
    const out: Record<string, unknown> = {
      offline_credit: settings.offline_credit_enabled,
      offline_vouchers: settings.offline_vouchers_enabled,
      offline_serials: settings.offline_serials_enabled,
    };
    if (settings.offline_credit_enabled && (await this.sales.creditSalesEnabled(actor.companyId))) {
      out.credit_customers = (await this.db.query(
        `SELECT c.id, COALESCE(NULLIF(c.business_name, ''), c.name) name, c.identification_number,
                GREATEST(COALESCE(c.credit_limit, 0) - COALESCE(SUM(r.total - r.paid_amount), 0), 0)::float available
         FROM customers c
         LEFT JOIN receivables r ON r.customer_id = c.id AND r.company_id = c.company_id AND r.status IN ('open', 'partial')
         WHERE c.company_id = $1 AND COALESCE(c.is_active, true) AND COALESCE(c.credit_limit, 0) > 0
         GROUP BY c.id
         HAVING NOT COALESCE(bool_or(r.due_date < (now() AT TIME ZONE 'America/Guayaquil')::date AND r.total - r.paid_amount > 0.005), false)
            AND COALESCE(c.credit_limit, 0) - COALESCE(SUM(r.total - r.paid_amount), 0) > 0.005
         ORDER BY 2 LIMIT 5000`,
        [actor.companyId],
      )).rows;
    }
    if (settings.offline_vouchers_enabled) {
      out.vouchers = (await this.db.query(
        `SELECT n.id, n.credit_number, n.balance::float balance, n.customer_id, n.expires_at, COALESCE(NULLIF(c.business_name, ''), c.name) customer_name
         FROM customer_credit_notes n LEFT JOIN customers c ON c.id = n.customer_id
         WHERE n.company_id = $1 AND n.status = 'open' AND n.balance > 0 AND (n.expires_at IS NULL OR n.expires_at > now())
         ORDER BY n.created_at DESC LIMIT 5000`,
        [actor.companyId],
      )).rows;
    }
    if (settings.offline_serials_enabled && session) {
      out.serials = (await this.db.query(
        `SELECT s.product_id, s.serial_number serial FROM inventory_unit_serials s
         JOIN inventory i ON i.id = s.inventory_id JOIN warehouses w ON w.id = i.warehouse_id
         WHERE s.company_id = $1 AND s.status = 'in_stock' AND w.type = 'physical' AND w.branch_id = $2 LIMIT 20000`,
        [actor.companyId, session.branch_id],
      )).rows;
    }
    if (settings.offline_open_enabled && session) {
      const exp = Date.now() + settings.offline_open_hours * 3_600_000;
      out.open_grant = { token: PosOfflineService.signGrant({ c: actor.companyId, u: actor.userId, t: session.terminal_id, exp }), terminal_id: session.terminal_id, expires_at: new Date(exp).toISOString() };
    }
    return out;
  }

  /**
   * Turno abierto en la caja sin servidor (D79). Llega cuando vuelve la conexión, con el permiso firmado que
   * la caja guardó. Se registra con el mismo id (las ventas de la cola apuntan a él) y su hora real, marcado
   * «abierto sin conexión». Si el conteo no cuadraba con el fondo fijo queda la diferencia para revisar.
   */
  async syncSession(actor: PosActor, body: any) {
    const id = String(body?.session_id ?? '');
    if (!UUID.test(id)) throw new BadRequestException('El turno sin conexión no trae un identificador válido.');
    const existing = (await this.db.query('SELECT id, cashier_id FROM cash_sessions WHERE id = $1 AND company_id = $2', [id, actor.companyId])).rows[0];
    if (existing) {
      if (existing.cashier_id !== actor.userId) throw new ConflictException('Ese turno es de otro cajero.');
      return { status: 'exists', session_id: id };
    }
    const grant = PosOfflineService.readGrant(body?.grant);
    if (!grant || grant.c !== actor.companyId || grant.u !== actor.userId) throw new ForbiddenException('El permiso para abrir sin conexión no es válido para este cajero.');
    const terminalId = String(body?.terminal_id ?? '');
    if (grant.t !== terminalId) throw new ForbiddenException('El permiso para abrir sin conexión es de otra caja.');
    const openedAt = new Date(String(body?.opened_at ?? ''));
    if (Number.isNaN(openedAt.getTime()) || openedAt.getTime() > Date.now() + 10 * 60_000) throw new BadRequestException('La hora de apertura no es válida.');
    if (openedAt.getTime() > grant.exp) throw new ForbiddenException('El permiso para abrir sin conexión ya había vencido cuando se abrió la caja.');
    const settings = await this.policy.settings(actor.companyId);
    if (!settings.offline_open_enabled) throw new ForbiddenException('La empresa no permite abrir la caja sin servidor.');
    const amount = Math.round(Number(body?.opening_float) * 100) / 100;
    if (!Number.isFinite(amount) || amount < 0) throw new BadRequestException('El fondo inicial no es válido.');
    const detail = body?.opening_detail && typeof body.opening_detail === 'object' ? body.opening_detail : null;
    const notes = ['Abierta sin conexión.', typeof body?.notes === 'string' ? body.notes.trim().slice(0, 400) : ''].filter(Boolean).join(' ');
    try {
      await this.repo.openSession(actor, { terminal_id: terminalId, opening_float: amount, opening_detail: detail, notes, approve: null, offline: { id, opened_at: openedAt.toISOString() } });
    } catch (error) {
      if ((error as { code?: string })?.code === '23505') {
        throw new ConflictException('Mientras estabas sin conexión otra persona abrió esta caja (o tú abriste otra): avisa al supervisor para cuadrar las ventas guardadas.');
      }
      throw error;
    }
    return { status: 'created', session_id: id };
  }

  /** Paquete para vender sin conexión: catálogo y parámetros. */
  async catalog(actor: PosActor) {
    const settings = await this.policy.settings(actor.companyId);
    if (!settings.offline_enabled) return { enabled: false };
    return { enabled: true, ...(await this.catalogService.offlineCatalog(actor)), ...(await this.extras(actor, settings)) };
  }

  /** Recibe una venta de la cola. Responde siempre con su estado; solo un fallo del servidor la deja en la cola. */
  async sync(actor: PosActor, roles: string[], body: any) {
    const clientId = String(body?.client_id ?? '');
    if (!UUID.test(clientId)) throw new BadRequestException('La venta sin conexión no trae un identificador válido.');
    const sessionId = String(body?.session_id ?? '');
    if (!UUID.test(sessionId)) throw new BadRequestException('La venta sin conexión no trae su caja.');
    const offlineNumber = String(body?.offline_number ?? '').trim().slice(0, 40);
    if (!offlineNumber) throw new BadRequestException('La venta sin conexión no trae su número provisional.');
    const sale = body?.sale;
    if (!sale || typeof sale !== 'object') throw new BadRequestException('La venta sin conexión no trae el detalle.');
    const charged = Math.round(Number(body?.charged_total) * 100) / 100;
    if (!Number.isFinite(charged) || charged < 0) throw new BadRequestException('El total cobrado no es válido.');
    const soldAt = new Date(String(body?.sold_at ?? ''));
    if (Number.isNaN(soldAt.getTime())) throw new BadRequestException('La hora de la venta sin conexión no es válida.');

    const existing = await this.find(actor.companyId, clientId);
    if (existing) return this.answer(existing);

    const payload = { ...sale, sold_at: soldAt.toISOString() };
    try {
      const result = await this.sales.createOfflineSale(actor, roles, payload, sessionId, clientId);
      const issues: string[] = result.issues ?? [];
      await this.db.query(
        `INSERT INTO pos_offline_sales(company_id, client_id, offline_number, cash_session_id, cashier_id, terminal_id, sold_at, charged_total, payload, status, sale_id, issues, synced_at)
         SELECT $1, $2, $3, s.id, s.cashier_id, s.terminal_id, $4, $5, $6::jsonb, $7, $8, $9::jsonb, now() FROM cash_sessions s WHERE s.id = $10
         ON CONFLICT (company_id, client_id) DO NOTHING`,
        [actor.companyId, clientId, offlineNumber, soldAt.toISOString(), charged, JSON.stringify(payload), issues.length ? 'review' : 'synced', result.sale_id, JSON.stringify(issues), sessionId],
      );
    } catch (error) {
      // Un error del servidor (base caída…) no se guarda: la caja la vuelve a enviar.
      if (!(error instanceof HttpException) || error.getStatus() >= 500) throw error;
      await this.db.query(
        `INSERT INTO pos_offline_sales(company_id, client_id, offline_number, cash_session_id, cashier_id, terminal_id, sold_at, charged_total, payload, status, error)
         VALUES ($1, $2, $3, (SELECT id FROM cash_sessions WHERE id = $4 AND company_id = $1), $5,
                 (SELECT terminal_id FROM cash_sessions WHERE id = $4 AND company_id = $1), $6, $7, $8::jsonb, 'failed', $9)
         ON CONFLICT (company_id, client_id) DO NOTHING`,
        [actor.companyId, clientId, offlineNumber, sessionId, actor.userId, soldAt.toISOString(), charged, JSON.stringify(payload), error.message],
      );
    }
    return this.answer(await this.find(actor.companyId, clientId));
  }

  private async find(companyId: string, clientId: string) {
    return (await this.db.query(
      `SELECT o.id, o.status, o.sale_id, o.issues, o.error, s.sale_number FROM pos_offline_sales o LEFT JOIN sales s ON s.id = o.sale_id
       WHERE o.company_id = $1 AND o.client_id = $2`,
      [companyId, clientId],
    )).rows[0] ?? null;
  }

  private answer(row: any) {
    return { status: row.status as Status, sale_id: row.sale_id, sale_number: row.sale_number ?? null, issues: row.issues ?? [], error: row.error ?? null };
  }

  // ─── ERP: Cajas → Ventas sin conexión ────────────────────────────────────
  async list(actor: PosActor, status?: string) {
    const filter = ['pending', 'synced', 'review', 'reviewed', 'failed', 'discarded', 'all'].includes(String(status)) ? String(status) : 'pending';
    const rows = (await this.db.query(
      `SELECT o.id, o.offline_number, o.status, o.sold_at, o.received_at, o.charged_total::float charged_total, o.issues, o.error,
              o.resolution_note, o.resolved_at, ru.full_name resolved_by_name, o.attempts,
              s.id sale_id, s.sale_number, s.total_amount::float total_amount, cs.status session_status,
              COALESCE(u.full_name, u.username) cashier_name, t.code terminal_code, b.name branch_name
       FROM pos_offline_sales o
       LEFT JOIN sales s ON s.id = o.sale_id LEFT JOIN cash_sessions cs ON cs.id = o.cash_session_id
       LEFT JOIN users u ON u.id = o.cashier_id LEFT JOIN pos_terminals t ON t.id = o.terminal_id
       LEFT JOIN branches b ON b.id = cs.branch_id LEFT JOIN users ru ON ru.id = o.resolved_by
       WHERE o.company_id = $1 AND ($2::uuid IS NULL OR cs.branch_id = $2)
         AND ($3 = 'all' OR ($3 = 'pending' AND o.status IN ('review', 'failed')) OR o.status = $3)
       ORDER BY o.sold_at DESC LIMIT 300`,
      [actor.companyId, actor.branchScope, filter],
    )).rows;
    const counts = (await this.db.query(
      `SELECT o.status, COUNT(*)::int n FROM pos_offline_sales o LEFT JOIN cash_sessions cs ON cs.id = o.cash_session_id
       WHERE o.company_id = $1 AND ($2::uuid IS NULL OR cs.branch_id = $2) GROUP BY o.status`,
      [actor.companyId, actor.branchScope],
    )).rows;
    return { rows, counts: Object.fromEntries(counts.map((c: any) => [c.status, c.n])) };
  }

  /** Detalle con lo que se vendió (para decidir si se registra o se descarta). */
  async detail(actor: PosActor, id: string) {
    const row = await this.row(actor, id);
    const items: any[] = Array.isArray(row.payload?.items) ? row.payload.items : [];
    const names = new Map(
      (await this.db.query('SELECT id, name, sku FROM products WHERE company_id = $1 AND id = ANY($2::uuid[])', [actor.companyId, items.map((i) => i.product_id).filter((x) => UUID.test(String(x)))])).rows.map(
        (p: any) => [p.id, p],
      ),
    );
    return {
      ...row,
      charged_total: Number(row.charged_total),
      items: items.map((i) => ({ name: names.get(i.product_id)?.name ?? 'Producto desconocido', sku: names.get(i.product_id)?.sku ?? null, quantity: Number(i.quantity), unit_price: Number(i.unit_price ?? 0), discount: Number(i.discount ?? 0) })),
      payments: (Array.isArray(row.payload?.payments) ? row.payload.payments : []).map((p: any) => ({ method: p.method, amount: Number(p.amount), reference: p.reference ?? null })),
    };
  }

  /**
   * Registra una venta «No registrada» después de corregir la causa (producto, referencia…). Se registra
   * a nombre de su cajero y en su caja, aunque esté cerrada (queda anotado).
   */
  async retry(actor: PosActor, id: string) {
    const row = await this.row(actor, id);
    if (row.status !== 'failed') throw new ConflictException('Solo se registra de nuevo una venta «No registrada».');
    if (!row.cashier_id || !row.cash_session_id) throw new ConflictException('La venta no tiene su caja o su cajero: descártala con el motivo.');
    const roles = (await this.db.query('SELECT role_key FROM company_user_roles WHERE company_id = $1 AND user_id = $2', [actor.companyId, row.cashier_id])).rows.map((r: any) => r.role_key);
    const cashier: PosActor = { userId: row.cashier_id, companyId: actor.companyId, branchScope: null };
    try {
      const result = await this.sales.createOfflineSale(cashier, roles, row.payload, row.cash_session_id, row.client_id, true);
      const issues = [...(result.issues ?? []), `Registrada desde el ERP por quien resolvió (antes: ${row.error ?? 'error'}).`];
      await this.db.query(
        `UPDATE pos_offline_sales SET status = 'review', sale_id = $2, issues = $3::jsonb, attempts = attempts + 1, synced_at = now(), error = NULL WHERE id = $1`,
        [id, result.sale_id, JSON.stringify(issues)],
      );
      await this.audit(actor, 'pos.off_retry', id, { sale_id: result.sale_id, offline_number: row.offline_number });
      return { status: 'review', sale_id: result.sale_id, sale_number: result.sale_number };
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() >= 500) throw error;
      await this.db.query('UPDATE pos_offline_sales SET attempts = attempts + 1, error = $2 WHERE id = $1', [id, error.message]);
      throw error;
    }
  }

  /** Descarta una venta «No registrada» con el motivo (ej. ya se registró a mano). No se borra. */
  async discard(actor: PosActor, id: string, reason: unknown) {
    const note = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
    if (note.length < 5) throw new BadRequestException('Explica por qué se descarta (mínimo 5 letras).');
    const row = await this.row(actor, id);
    if (row.status !== 'failed') throw new ConflictException('Solo se descarta una venta «No registrada».');
    await this.db.query(`UPDATE pos_offline_sales SET status = 'discarded', resolved_by = $2, resolved_at = now(), resolution_note = $3 WHERE id = $1`, [id, actor.userId, note]);
    await this.audit(actor, 'pos.off_discard', id, { offline_number: row.offline_number, reason: note });
    return { status: 'discarded' };
  }

  /** Marca como revisada una venta registrada con observaciones. */
  async review(actor: PosActor, id: string, note: unknown) {
    const text = typeof note === 'string' ? note.trim().slice(0, 500) : '';
    const row = await this.row(actor, id);
    if (row.status !== 'review') throw new ConflictException('Esa venta no está por revisar.');
    await this.db.query(`UPDATE pos_offline_sales SET status = 'reviewed', resolved_by = $2, resolved_at = now(), resolution_note = $3 WHERE id = $1`, [id, actor.userId, text || null]);
    await this.audit(actor, 'pos.off_review', id, { offline_number: row.offline_number, note: text });
    return { status: 'reviewed' };
  }

  private async row(actor: PosActor, id: string) {
    const row = (await this.db.query(
      `SELECT o.* FROM pos_offline_sales o LEFT JOIN cash_sessions cs ON cs.id = o.cash_session_id
       WHERE o.id = $1 AND o.company_id = $2 AND ($3::uuid IS NULL OR cs.branch_id = $3)`,
      [id, actor.companyId, actor.branchScope],
    )).rows[0];
    if (!row) throw new NotFoundException('Venta sin conexión no encontrada.');
    return row;
  }

  private async audit(actor: PosActor, action: string, id: string, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'pos_offline_sales', $4, 200, $5::jsonb)`,
      [actor.companyId, actor.userId, action, id, JSON.stringify(changes)],
    );
  }
}
