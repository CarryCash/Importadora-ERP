import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

/** Usuario autenticado tal como lo deja el AuthGuard en la petición. */
export type PosActor = { userId: string; companyId: string; branchScope: string | null };

type Client = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/**
 * Cajas, sesiones y movimientos de efectivo (D12, docs/pos/DISENO_POS.md §3).
 * Toda consulta se acota por empresa; las reglas de "una sesión abierta por caja y
 * por cajero" y la inmutabilidad de una sesión cerrada las garantiza además la base
 * de datos (índices únicos parciales y el trigger pos_guard_closed_session).
 */
@Injectable()
export class PosRepository {
  constructor(private readonly db: DatabaseService) {}

  async hasPermission(actor: PosActor, permission: string) {
    const result = await this.db.query(
      `SELECT 1 FROM company_user_roles ur
       JOIN role_permissions rp ON rp.company_id = ur.company_id AND rp.role = ur.role_key
       WHERE ur.user_id = $1 AND ur.company_id = $2 AND rp.permission_key = $3 AND rp.allowed LIMIT 1`,
      [actor.userId, actor.companyId, permission],
    );
    return Boolean(result.rowCount);
  }

  // ─── Cajas ────────────────────────────────────────────────────────────────
  /**
   * Cajas visibles. Un cajero solo ve la caja que tiene asignada; quien supervisa
   * (pos.supervise) o administra cajas (pos.terminals) ve todas las de su alcance.
   */
  async listTerminals(actor: PosActor) {
    const seeAll = (await this.hasPermission(actor, 'pos.supervise')) || (await this.hasPermission(actor, 'pos.terminals'));
    return (await this.db.query(
      `SELECT t.id, t.branch_id, b.name branch_name, t.code, t.name, t.emission_point, t.is_active, t.last_z_number, t.paper_width, t.print_copies, t.auto_print, t.default_mode,
              CASE WHEN $3 THEN t.opening_fund::float END opening_fund, (t.opening_fund IS NOT NULL) has_opening_fund,
              s.id open_session_id, s.cashier_id open_session_cashier_id, u.full_name open_session_cashier_name, s.opened_at open_session_opened_at,
              s.shift_ends_at open_session_shift_ends_at,
              (SELECT COALESCE(json_agg(json_build_object('user_id', a.user_id, 'full_name', au.full_name, 'username', au.username) ORDER BY au.full_name), '[]'::json)
               FROM pos_cashier_assignments a JOIN users au ON au.id = a.user_id WHERE a.terminal_id = t.id) assigned_cashiers
       FROM pos_terminals t JOIN branches b ON b.id = t.branch_id
       LEFT JOIN cash_sessions s ON s.terminal_id = t.id AND s.status = 'open'
       LEFT JOIN users u ON u.id = s.cashier_id
       WHERE t.company_id = $1 AND ($2::uuid IS NULL OR t.branch_id = $2)
         AND ($3 OR EXISTS (SELECT 1 FROM pos_cashier_assignments a WHERE a.company_id = t.company_id AND a.user_id = $4 AND a.terminal_id = t.id))
       ORDER BY b.name, t.code`,
      [actor.companyId, actor.branchScope, seeAll, actor.userId],
    )).rows;
  }

  // ─── Cajeros y asignación de caja ─────────────────────────────────────────
  /** Usuarios de la empresa que pueden vender en el POS, con su caja asignada y su turno abierto. */
  async listCashiers(actor: PosActor) {
    return (await this.db.query(
      `SELECT u.id user_id, u.username, u.full_name, u.is_active,
              array_agg(DISTINCT ur.role_key ORDER BY ur.role_key) roles,
              a.terminal_id, t.code terminal_code, t.name terminal_name, a.assigned_at,
              cs.shift_hours custom_shift_hours, COALESCE(cs.shift_hours, ps.shift_hours, 8)::numeric effective_shift_hours,
              s.id open_session_id, s.opened_at open_session_opened_at, s.shift_ends_at open_session_shift_ends_at, st.code open_session_terminal_code
       FROM users u
       JOIN company_memberships m ON m.user_id = u.id AND m.company_id = $1 AND m.is_active
       JOIN company_user_roles ur ON ur.user_id = u.id AND ur.company_id = $1
       JOIN role_permissions rp ON rp.company_id = ur.company_id AND rp.role = ur.role_key AND rp.permission_key = 'pos.access' AND rp.allowed
       LEFT JOIN pos_cashier_assignments a ON a.company_id = $1 AND a.user_id = u.id
       LEFT JOIN pos_cashier_settings cs ON cs.company_id = $1 AND cs.user_id = u.id
       LEFT JOIN pos_settings ps ON ps.company_id = $1
       LEFT JOIN pos_terminals t ON t.id = a.terminal_id
       LEFT JOIN cash_sessions s ON s.company_id = $1 AND s.cashier_id = u.id AND s.status = 'open'
       LEFT JOIN pos_terminals st ON st.id = s.terminal_id
       WHERE ($2::uuid IS NULL OR t.branch_id IS NULL OR t.branch_id = $2)
       GROUP BY u.id, a.terminal_id, t.code, t.name, a.assigned_at, cs.shift_hours, ps.shift_hours, s.id, s.opened_at, s.shift_ends_at, st.code
       ORDER BY u.full_name NULLS LAST, u.username`,
      [actor.companyId, actor.branchScope],
    )).rows.map((r) => ({
      ...r,
      custom_shift_hours: r.custom_shift_hours === null ? null : Number(r.custom_shift_hours),
      effective_shift_hours: Number(r.effective_shift_hours),
    }));
  }

  /** Horas de turno de un cajero (null = las de la empresa). Rige desde su próxima apertura. */
  async setCashierHours(actor: PosActor, userId: string, hours: number | null) {
    const member = await this.db.query('SELECT 1 FROM company_memberships WHERE company_id = $1 AND user_id = $2', [actor.companyId, userId]);
    if (!member.rowCount) throw new NotFoundException('Usuario no encontrado en esta empresa.');
    if (hours === null) {
      await this.db.query('DELETE FROM pos_cashier_settings WHERE company_id = $1 AND user_id = $2', [actor.companyId, userId]);
    } else {
      await this.db.query(
        `INSERT INTO pos_cashier_settings(company_id, user_id, shift_hours, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (company_id, user_id) DO UPDATE SET shift_hours = EXCLUDED.shift_hours, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [actor.companyId, userId, hours, actor.userId],
      );
    }
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'pos.hours', 'pos', $3, 200, $4::jsonb)`,
      [actor.companyId, actor.userId, userId, JSON.stringify({ shift_hours: hours })],
    );
    return { user_id: userId, shift_hours: hours };
  }

  async listBranches(actor: PosActor) {
    return (await this.db.query(
      `SELECT id, code, name FROM branches WHERE company_id = $1 AND is_active AND ($2::uuid IS NULL OR id = $2) ORDER BY name`,
      [actor.companyId, actor.branchScope],
    )).rows;
  }

  /** Elimina una caja que nunca tuvo turnos; si ya se usó, solo se puede desactivar (conserva su historial). */
  async deleteTerminal(actor: PosActor, id: string) {
    const used = await this.db.query('SELECT 1 FROM cash_sessions WHERE terminal_id = $1 LIMIT 1', [id]);
    if (used.rowCount) throw new ConflictException('Esta caja ya tiene turnos registrados: desactívala en lugar de eliminarla.');
    const result = await this.db.query(
      'DELETE FROM pos_terminals WHERE id = $1 AND company_id = $2 AND ($3::uuid IS NULL OR branch_id = $3) RETURNING code',
      [id, actor.companyId, actor.branchScope],
    );
    if (!result.rowCount) throw new NotFoundException('Caja no encontrada.');
    return { success: true, code: result.rows[0].code };
  }

  async setAssignment(actor: PosActor, userId: string, terminalId: string | null) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const cashier = await client.query(
        `SELECT 1 FROM company_memberships m
         JOIN company_user_roles ur ON ur.user_id = m.user_id AND ur.company_id = m.company_id
         JOIN role_permissions rp ON rp.company_id = ur.company_id AND rp.role = ur.role_key AND rp.permission_key = 'pos.access' AND rp.allowed
         WHERE m.company_id = $1 AND m.user_id = $2 AND m.is_active LIMIT 1`,
        [actor.companyId, userId],
      );
      if (!cashier.rowCount) throw new NotFoundException('Ese usuario no tiene acceso al POS en esta empresa.');
      if (terminalId === null) {
        await client.query('DELETE FROM pos_cashier_assignments WHERE company_id = $1 AND user_id = $2', [actor.companyId, userId]);
      } else {
        const terminal = await client.query(
          `SELECT code, is_active FROM pos_terminals WHERE id = $1 AND company_id = $2 AND ($3::uuid IS NULL OR branch_id = $3)`,
          [terminalId, actor.companyId, actor.branchScope],
        );
        if (!terminal.rowCount) throw new NotFoundException('Caja no encontrada.');
        if (!terminal.rows[0].is_active) throw new ConflictException('La caja está desactivada.');
        await client.query(
          `INSERT INTO pos_cashier_assignments(company_id, user_id, terminal_id, assigned_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (company_id, user_id) DO UPDATE SET terminal_id = EXCLUDED.terminal_id, assigned_by = EXCLUDED.assigned_by, assigned_at = now()`,
          [actor.companyId, userId, terminalId, actor.userId],
        );
      }
      await this.audit(client, actor, 'pos.assign', userId, { terminal_id: terminalId });
      await client.query('COMMIT');
      return { user_id: userId, terminal_id: terminalId };
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.translate(error);
    } finally {
      client.release();
    }
  }

  /** Fecha de negocio de la empresa (su zona horaria; en Ecuador, America/Guayaquil). */
  async businessDate(actor: PosActor): Promise<string> {
    const row = (await this.db.query(
      `SELECT to_char((now() AT TIME ZONE COALESCE(timezone, 'America/Guayaquil'))::date, 'YYYY-MM-DD') d FROM companies WHERE id = $1`,
      [actor.companyId],
    )).rows[0];
    return row?.d ?? new Date().toISOString().slice(0, 10);
  }

  /** Ventas del POS en un rango de fechas (vista del administrador), con totales por forma de pago. */
  async salesReport(actor: PosActor, filters: { from: string; to: string; terminal_id?: string; cashier_id?: string }) {
    const params = [actor.companyId, actor.branchScope, filters.from, filters.to, filters.terminal_id ?? null, filters.cashier_id ?? null];
    const where = `s.company_id = $1 AND s.cash_session_id IS NOT NULL AND ($2::uuid IS NULL OR s.branch_id = $2)
      AND s.sale_date BETWEEN $3::date AND $4::date AND ($5::uuid IS NULL OR s.pos_terminal_id = $5) AND ($6::uuid IS NULL OR s.cashier_id = $6)`;
    const [rows, byMethod] = await Promise.all([
      this.db.query(
        `SELECT s.id, s.sale_number, s.sale_date, (s.created_at AT TIME ZONE 'UTC') created_at, s.status, s.total_amount, s.discount,
                t.code terminal_code, u.full_name cashier_name, COALESCE(c.name, 'Consumidor final') customer_name, c.identification_number customer_identification,
                (SELECT string_agg(DISTINCT p.method, ',') FROM sale_payments p WHERE p.sale_id = s.id) methods
         FROM sales s JOIN pos_terminals t ON t.id = s.pos_terminal_id LEFT JOIN users u ON u.id = s.cashier_id LEFT JOIN customers c ON c.id = s.customer_id
         WHERE ${where} ORDER BY s.created_at DESC LIMIT 500`,
        params,
      ),
      this.db.query(
        `SELECT p.method, COUNT(DISTINCT s.id)::int count, COALESCE(SUM(p.amount), 0)::numeric amount
         FROM sales s JOIN sale_payments p ON p.sale_id = s.id WHERE ${where} AND s.status <> 'cancelled' GROUP BY p.method ORDER BY p.method`,
        params,
      ),
    ]);
    const sales = rows.rows.map((r) => ({ ...r, total_amount: Number(r.total_amount), discount: Number(r.discount), methods: r.methods ? String(r.methods).split(',') : [] }));
    const completed = sales.filter((s) => s.status !== 'cancelled');
    return {
      sales,
      totals: {
        count: completed.length,
        total: round2(completed.reduce((sum, s) => sum + s.total_amount, 0)),
        voided_count: sales.length - completed.length,
        by_method: byMethod.rows.map((m) => ({ method: m.method, count: m.count, amount: Number(m.amount) })),
      },
    };
  }

  /**
   * Reportes de caja (D52), por turnos abiertos en el rango: ventas por cajero, cobros por medio de pago
   * (ventas, deudas y anticipos), movimientos, diferencias, devoluciones, descuentos y anuladas.
   * Documentos internos: no reemplazan a los comprobantes tributarios.
   */
  async cashReports(actor: PosActor, filters: { from: string; to: string }) {
    const p = [actor.companyId, actor.branchScope, filters.from, filters.to];
    const sessions = `SELECT id FROM cash_sessions WHERE company_id = $1 AND ($2::uuid IS NULL OR branch_id = $2)
      AND (opened_at AT TIME ZONE 'America/Guayaquil')::date BETWEEN $3::date AND $4::date`;
    const q = (sql: string) => this.db.query(sql, p).then((r) => r.rows);
    const [byCashier, byMethod, movements, differences, returns, discounts, voided] = await Promise.all([
      q(`SELECT u.full_name cashier_name, COUNT(DISTINCT cs.id)::int sessions,
               COUNT(s.id) FILTER (WHERE s.status <> 'cancelled')::int sales_count,
               COALESCE(SUM(s.total_amount) FILTER (WHERE s.status <> 'cancelled'), 0)::float sales_total,
               COUNT(s.id) FILTER (WHERE s.status = 'cancelled')::int voided_count,
               (SELECT COALESCE(SUM(x.difference), 0)::float FROM cash_sessions x WHERE x.cashier_id = cs.cashier_id AND x.id IN (${sessions}) AND x.status = 'closed') difference
         FROM cash_sessions cs LEFT JOIN sales s ON s.cash_session_id = cs.id LEFT JOIN users u ON u.id = cs.cashier_id
         WHERE cs.id IN (${sessions}) GROUP BY cs.cashier_id, u.full_name ORDER BY sales_total DESC`),
      q(`SELECT kind, method, method_name, COUNT(*)::int count, SUM(amount)::float amount FROM (
           SELECT 'sale' kind, sp.method, pm.name method_name, sp.amount FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id
             LEFT JOIN payment_methods pm ON pm.id = sp.payment_method_id WHERE s.cash_session_id IN (${sessions}) AND s.status <> 'cancelled'
           UNION ALL
           SELECT 'collection', rp.method, pm.name, rp.amount FROM receivable_payments rp LEFT JOIN payment_methods pm ON pm.id = rp.payment_method_id
             WHERE rp.cash_session_id IN (${sessions}) AND rp.voided_at IS NULL AND rp.method <> 'return'
           UNION ALL
           SELECT 'advance', a.method, pm.name, a.amount FROM customer_advances a LEFT JOIN payment_methods pm ON pm.id = a.payment_method_id
             WHERE a.cash_session_id IN (${sessions})
           UNION ALL
           SELECT 'repair', rp.method, pm.name, rp.amount FROM repair_payments rp LEFT JOIN payment_methods pm ON pm.id = rp.payment_method_id
             WHERE rp.cash_session_id IN (${sessions})
         ) x GROUP BY kind, method, method_name ORDER BY kind, amount DESC`),
      q(`SELECT m.created_at, m.movement_type, m.amount::float, m.reason, m.reference, m.attachment_id, u.full_name created_by_name, au.full_name authorized_by_name, t.code terminal_code
         FROM cash_movements m JOIN cash_sessions cs ON cs.id = m.session_id JOIN pos_terminals t ON t.id = cs.terminal_id
         LEFT JOIN users u ON u.id = m.created_by LEFT JOIN users au ON au.id = m.authorized_by
         WHERE m.session_id IN (${sessions}) AND m.source = 'manual' AND m.reason NOT LIKE 'Devolución %' AND m.reason NOT LIKE 'Cobro %'
         ORDER BY m.created_at DESC LIMIT 500`),
      q(`SELECT cs.id, cs.closed_at, t.code terminal_code, cs.z_number, u.full_name cashier_name, cs.expected_cash::float, cs.counted_cash::float, cs.difference::float,
               COALESCE(cs.difference_reason, cs.closing_notes) reason, ap.full_name approved_by_name, cs.forced_close
         FROM cash_sessions cs JOIN pos_terminals t ON t.id = cs.terminal_id LEFT JOIN users u ON u.id = cs.cashier_id LEFT JOIN users ap ON ap.id = cs.difference_approved_by
         WHERE cs.id IN (${sessions}) AND cs.status = 'closed' AND cs.difference <> 0 ORDER BY cs.closed_at DESC`),
      q(`SELECT r.return_number, r.created_at, r.refund_amount::float, r.refund_method, r.reason, s.sale_number, u.full_name created_by_name
         FROM returns r LEFT JOIN sales s ON s.id = r.sale_id LEFT JOIN users u ON u.id = r.created_by
         WHERE r.cash_session_id IN (${sessions}) ORDER BY r.created_at DESC LIMIT 500`),
      q(`SELECT s.sale_number, s.created_at, u.full_name cashier_name, s.total_amount::float total,
               (s.discount + COALESCE((SELECT SUM(si.quantity * si.unit_price * si.discount / 100) FROM sales_items si WHERE si.sale_id = s.id), 0))::float discount,
               (SELECT string_agg(DISTINCT su.full_name, ', ') FROM pos_authorizations a JOIN users su ON su.id = a.supervisor_id WHERE a.sale_id = s.id AND a.action IN ('discount', 'price', 'below_cost')) authorized_by
         FROM sales s LEFT JOIN users u ON u.id = s.cashier_id
         WHERE s.cash_session_id IN (${sessions}) AND s.status <> 'cancelled'
           AND (s.discount > 0 OR EXISTS (SELECT 1 FROM sales_items si WHERE si.sale_id = s.id AND si.discount > 0))
         ORDER BY s.created_at DESC LIMIT 500`),
      q(`SELECT s.sale_number, s.voided_at, s.total_amount::float total, s.void_reason, u.full_name cashier_name, vu.full_name voided_by_name
         FROM sales s LEFT JOIN users u ON u.id = s.cashier_id LEFT JOIN users vu ON vu.id = s.voided_by
         WHERE s.cash_session_id IN (${sessions}) AND s.status = 'cancelled' ORDER BY s.voided_at DESC LIMIT 500`),
    ]);
    // Cuadre por forma de pago de las cajas cerradas (D59) y lo que debe llegar a cada cuenta.
    const [reconciliation, byAccount] = await Promise.all([
      q(`SELECT m.session_id, cs.closed_at, t.code terminal_code, cs.z_number, u.full_name cashier_name, m.method_name, m.kind,
               m.operations, m.expected::float, m.declared::float, m.difference::float, m.commission::float, m.net::float, m.account_name,
               COALESCE(cs.difference_reason, cs.closing_notes) reason
        FROM cash_session_methods m JOIN cash_sessions cs ON cs.id = m.session_id JOIN pos_terminals t ON t.id = cs.terminal_id
        LEFT JOIN users u ON u.id = cs.cashier_id
        WHERE m.company_id = $1 AND m.session_id IN (${sessions}) AND (m.operations > 0 OR m.declared <> 0)
        ORDER BY cs.closed_at DESC, m.method_name`),
      q(`SELECT COALESCE(m.account_name, 'Sin cuenta asignada') account_name, COUNT(DISTINCT m.session_id)::int sessions,
               SUM(m.operations)::int operations, COALESCE(SUM(m.expected), 0)::float expected,
               COALESCE(SUM(COALESCE(m.declared, m.expected)), 0)::float declared, COALESCE(SUM(m.commission), 0)::float commission,
               COALESCE(SUM(m.net), 0)::float net, COALESCE(SUM(m.difference), 0)::float difference
        FROM cash_session_methods m WHERE m.company_id = $1 AND m.session_id IN (${sessions}) AND (m.operations > 0 OR m.declared <> 0)
        GROUP BY 1 ORDER BY 1`),
    ]);
    // Aperturas que no cuadraron con el fondo fijo o con el relevo (D64).
    const openingDifferences = await q(
      `SELECT cs.id, cs.opened_at, t.code terminal_code, u.full_name cashier_name, cs.expected_opening::float, cs.opening_float::float,
              cs.opening_difference::float, cs.opening_notes, ap.full_name approved_by_name
       FROM cash_sessions cs JOIN pos_terminals t ON t.id = cs.terminal_id LEFT JOIN users u ON u.id = cs.cashier_id
       LEFT JOIN users ap ON ap.id = cs.opening_approved_by
       WHERE cs.id IN (${sessions}) AND cs.opening_difference <> 0 ORDER BY cs.opened_at DESC`,
    );
    return { opening_differences: openingDifferences, from: filters.from, to: filters.to, by_cashier: byCashier, by_method: byMethod, movements, differences, returns, discounts, voided, reconciliation, by_account: byAccount };
  }

  async createTerminal(actor: PosActor, data: { branch_id: string; code: string; name: string; emission_point: string }) {
    const branch = await this.db.query('SELECT id FROM branches WHERE id = $1 AND company_id = $2 AND is_active', [data.branch_id, actor.companyId]);
    if (!branch.rowCount) throw new NotFoundException('Sucursal no encontrada para esta empresa.');
    try {
      const created = await this.db.query(
        `INSERT INTO pos_terminals(company_id, branch_id, code, name, emission_point) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [actor.companyId, data.branch_id, data.code, data.name, data.emission_point],
      );
      return created.rows[0];
    } catch (error) {
      throw this.translate(error);
    }
  }

  async updateTerminal(actor: PosActor, id: string, data: { name?: string; emission_point?: string; is_active?: boolean; paper_width?: number; print_copies?: number; auto_print?: boolean; default_mode?: string; opening_fund?: number | null }) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const current = await client.query('SELECT * FROM pos_terminals WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, actor.companyId]);
      if (!current.rowCount) throw new NotFoundException('Caja no encontrada.');
      if (data.is_active === false) {
        const open = await client.query("SELECT 1 FROM cash_sessions WHERE terminal_id = $1 AND status = 'open'", [id]);
        if (open.rowCount) throw new ConflictException('La caja tiene una sesión abierta; ciérrala antes de desactivarla.');
      }
      const updated = await client.query(
        `UPDATE pos_terminals SET name = COALESCE($3, name), emission_point = COALESCE($4, emission_point),
           is_active = COALESCE($5, is_active), paper_width = COALESCE($6, paper_width), print_copies = COALESCE($7, print_copies),
           auto_print = COALESCE($8, auto_print), default_mode = COALESCE($9, default_mode),
           opening_fund = CASE WHEN $10 THEN $11::numeric ELSE opening_fund END, updated_at = NOW()
         WHERE id = $1 AND company_id = $2 RETURNING *`,
        [id, actor.companyId, data.name ?? null, data.emission_point ?? null, data.is_active ?? null, data.paper_width ?? null, data.print_copies ?? null, data.auto_print ?? null, data.default_mode ?? null,
          data.opening_fund !== undefined, data.opening_fund ?? null],
      );
      await client.query('COMMIT');
      return updated.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.translate(error);
    } finally {
      client.release();
    }
  }

  // ─── Sesiones ─────────────────────────────────────────────────────────────
  async currentSession(actor: PosActor) {
    const session = await this.db.query(
      `SELECT id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open'`,
      [actor.companyId, actor.userId],
    );
    return session.rowCount ? this.report(actor, session.rows[0].id, true) : null;
  }

  async openSession(
    actor: PosActor,
    data: {
      terminal_id: string; opening_float: number; opening_detail: Record<string, number> | null; notes: string | null; approve: ((branchId: string) => Promise<string>) | null;
      /** D79: turno abierto en la caja sin servidor; se registra con su id y hora, marcado para revisión. */
      offline?: { id: string; opened_at: string };
    },
  ) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const terminal = await client.query(
        `SELECT * FROM pos_terminals WHERE id = $1 AND company_id = $2 AND ($3::uuid IS NULL OR branch_id = $3) FOR UPDATE`,
        [data.terminal_id, actor.companyId, actor.branchScope],
      );
      if (!terminal.rowCount) throw new NotFoundException('Caja no encontrada en tu sucursal.');
      if (!terminal.rows[0].is_active) throw new ConflictException('La caja está desactivada.');
      // Cada cajero abre solo la caja que le asignó el administrador; un supervisor puede abrir cualquiera.
      if (!(await this.hasPermission(actor, 'pos.supervise'))) {
        const assignment = await client.query(
          'SELECT terminal_id FROM pos_cashier_assignments WHERE company_id = $1 AND user_id = $2',
          [actor.companyId, actor.userId],
        );
        if (!assignment.rowCount) throw new ForbiddenException('No tienes una caja asignada. Pide al administrador que te asigne una.');
        if (assignment.rows[0].terminal_id !== data.terminal_id) throw new ForbiddenException('Esa no es la caja que tienes asignada.');
      }
      // Turno: empieza al abrir y dura las horas que el admin fijó para este cajero
      // o, si no fijó ninguna, las de la empresa (8 por defecto).
      const settings = await client.query(
        `INSERT INTO pos_settings(company_id) VALUES ($1) ON CONFLICT (company_id) DO UPDATE SET company_id = EXCLUDED.company_id RETURNING shift_hours`,
        [actor.companyId],
      );
      const own = await client.query('SELECT shift_hours FROM pos_cashier_settings WHERE company_id = $1 AND user_id = $2', [actor.companyId, actor.userId]);
      const shiftHours = Number(own.rows[0]?.shift_hours ?? settings.rows[0].shift_hours);
      // Relevo (D52): si otro cajero le entregó esta caja al cerrar, la apertura queda ligada a esa entrega.
      const handover = (await client.query(
        `SELECT s.id, s.counted_cash FROM cash_sessions s WHERE s.company_id = $1 AND s.terminal_id = $2 AND s.status = 'closed' AND s.handover_to = $3
           AND NOT EXISTS (SELECT 1 FROM cash_sessions n WHERE n.handover_from_session = s.id)
         ORDER BY s.closed_at DESC LIMIT 1`,
        [actor.companyId, data.terminal_id, actor.userId],
      )).rows[0];
      // Conteo a ciegas (D64): el cajero no ve cuánto debería haber. Se espera lo que entregó el cajero
      // anterior en un relevo o, si no, el fondo fijo de la caja. Sin fondo fijo no hay nada que comparar.
      const expected = handover ? Number(handover.counted_cash) : terminal.rows[0].opening_fund === null ? null : Number(terminal.rows[0].opening_fund);
      const difference = expected === null ? null : Math.round((data.opening_float - expected) * 100) / 100;
      let approvedBy: string | null = null;
      if (difference && !data.offline) {
        if (!data.approve) {
          throw new ConflictException({
            statusCode: 409,
            code: 'opening_mismatch',
            message: 'Tu conteo no coincide con el fondo de esta caja. Vuelve a contar; si el conteo está bien, un supervisor debe aprobar la apertura con su clave.',
          });
        }
        approvedBy = await data.approve(terminal.rows[0].branch_id);
      }
      const created = data.offline
        ? await client.query(
            `INSERT INTO cash_sessions(id, opened_at, opened_offline, offline_synced_at, company_id, branch_id, terminal_id, cashier_id, opening_float, opening_notes, shift_ends_at,
                                       opening_detail, handover_from_session, expected_opening, opening_difference, opening_approved_by)
             VALUES ($13, $14::timestamptz, true, now(), $1, $2, $3, $4, $5, $6, $14::timestamptz + make_interval(secs => $7 * 3600), $8::jsonb, $9, $10, $11, $12) RETURNING id`,
            [actor.companyId, terminal.rows[0].branch_id, data.terminal_id, actor.userId, data.opening_float, data.notes, shiftHours,
              data.opening_detail ? JSON.stringify(data.opening_detail) : null, handover?.id ?? null, expected, difference, approvedBy, data.offline.id, data.offline.opened_at],
          )
        : await client.query(
            `INSERT INTO cash_sessions(company_id, branch_id, terminal_id, cashier_id, opening_float, opening_notes, shift_ends_at, opening_detail, handover_from_session,
                                       expected_opening, opening_difference, opening_approved_by)
             VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7 * 3600), $8::jsonb, $9, $10, $11, $12) RETURNING id`,
            [actor.companyId, terminal.rows[0].branch_id, data.terminal_id, actor.userId, data.opening_float, data.notes, shiftHours,
              data.opening_detail ? JSON.stringify(data.opening_detail) : null, handover?.id ?? null, expected, difference, approvedBy],
          );
      await this.audit(client, actor, data.offline ? 'pos.open_offline' : 'pos.open', created.rows[0].id, {
        terminal: terminal.rows[0].code, opening_float: data.opening_float, shift_hours: shiftHours,
        ...(data.offline ? { opened_at: data.offline.opened_at } : {}),
        ...(difference ? { expected_opening: expected, opening_difference: difference, approved_by: approvedBy } : {}),
      });
      await client.query('COMMIT');
      return this.report(actor, created.rows[0].id, true);
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.translate(error);
    } finally {
      client.release();
    }
  }

  /** Cajeros que pueden recibir la caja en un relevo (D52): activos, con permiso de abrir caja, sin turno abierto. */
  async handoverCandidates(actor: PosActor) {
    return (await this.db.query(
      `SELECT DISTINCT u.id user_id, COALESCE(u.full_name, u.username) full_name
       FROM users u JOIN company_memberships m ON m.user_id = u.id AND m.company_id = $1 AND m.is_active
       JOIN company_user_roles ur ON ur.user_id = u.id AND ur.company_id = $1
       JOIN role_permissions rp ON rp.company_id = ur.company_id AND rp.role = ur.role_key AND rp.permission_key = 'pos.session' AND rp.allowed
       WHERE u.id <> $2 AND u.is_active
         AND NOT EXISTS (SELECT 1 FROM cash_sessions s WHERE s.company_id = $1 AND s.cashier_id = u.id AND s.status = 'open')
       ORDER BY 2`,
      [actor.companyId, actor.userId],
    )).rows;
  }

  async pendingHandover(actor: PosActor) {
    const row = (await this.db.query(
      // Conteo a ciegas (D64): el que recibe no ve cuánto entregó el anterior; el servidor compara.
      `SELECT s.id session_id, s.closed_at, s.terminal_id, t.code terminal_code, u.full_name from_cashier
       FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id LEFT JOIN users u ON u.id = s.cashier_id
       WHERE s.company_id = $1 AND s.handover_to = $2 AND s.status = 'closed'
         AND NOT EXISTS (SELECT 1 FROM cash_sessions n WHERE n.handover_from_session = s.id)
       ORDER BY s.closed_at DESC LIMIT 1`,
      [actor.companyId, actor.userId],
    )).rows[0];
    return row ?? null;
  }

  async addMovement(actor: PosActor, sessionId: string, data: { movement_type: 'cash_in' | 'cash_out' | 'withdrawal' | 'expense' | 'payout'; amount: number; reason: string; reference: string | null; attachment_id: string | null; authorization_id: string | null }) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = await this.lockOwnOpenSession(client, actor, sessionId);
      if (data.movement_type !== 'cash_in') {
        const expected = await this.expectedCash(client, session);
        if (data.amount > expected) throw new ConflictException(`El egreso supera el efectivo esperado en caja ($${expected.toFixed(2)}).`);
      }
      if (data.attachment_id) {
        const att = await client.query('SELECT 1 FROM pos_attachments WHERE id = $1 AND company_id = $2', [data.attachment_id, actor.companyId]);
        if (!att.rowCount) throw new BadRequestException('El comprobante adjunto no existe.');
      }
      // Pago autorizado (D52): lo aprueba un supervisor con su clave (o lo hace un supervisor).
      let authorizedBy: string | null = null;
      if (data.movement_type === 'payout') {
        authorizedBy = (await this.hasPermission(actor, 'pos.supervise'))
          ? actor.userId
          : await this.consumeAuthorization(client, actor, sessionId, 'payout', data.authorization_id, 'Un pago desde la caja necesita la clave de un supervisor.');
      }
      const created = await client.query(
        `INSERT INTO cash_movements(company_id, session_id, movement_type, amount, reason, created_by, reference, attachment_id, authorized_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [actor.companyId, sessionId, data.movement_type, data.amount, data.reason, actor.userId, data.reference, data.attachment_id, authorizedBy],
      );
      await this.audit(client, actor, `pos.${data.movement_type}`, sessionId, { amount: data.amount, reason: data.reason, authorized_by: authorizedBy });
      await client.query('COMMIT');
      return created.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.translate(error);
    } finally {
      client.release();
    }
  }

  /**
   * Cierra la sesión: calcula el efectivo esperado, registra lo contado y la diferencia
   * y asigna el número Z correlativo de la caja. `forced` = cierre por un supervisor.
   */
  async closeSession(
    actor: PosActor,
    sessionId: string,
    data: {
      counted_cash: number; count_detail: Record<string, number> | null; notes: string | null;
      difference_authorization_id?: string | null; handover_to?: string | null;
      /** Lo que el cajero declara por forma de pago (cierre del datáfono, app, comprobantes): id → monto. */
      declared?: Record<string, number>;
    },
    forced: boolean,
  ) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = forced
        ? await this.lockOpenSession(client, actor, sessionId)
        : await this.lockOwnOpenSession(client, actor, sessionId);
      const expected = await this.expectedCash(client, session);
      const difference = round2(data.counted_cash - expected);
      if (difference !== 0 && !data.notes) throw new ConflictException(`Hay una diferencia de $${difference.toFixed(2)}; explica el motivo antes de cerrar.`);
      // Cuadre por forma de pago (D59): las que se cuadran exigen lo declarado (salvo cierre forzado por un supervisor).
      const declared = data.declared ?? {};
      const methods = (await this.methodTotals(client, actor.companyId, sessionId)).map((m) => {
        // Sin movimientos con esa forma de pago en el turno, no hay nada que declarar: cuenta como 0.
        const idle = m.operations === 0 && m.expected === 0;
        const value = declared[m.payment_method_id] ?? (idle ? 0 : undefined);
        if (m.reconcile && value === undefined && !forced) {
          throw new BadRequestException(`Declara el total de ${m.name} (cierre del datáfono, la app o los comprobantes).`);
        }
        const given = m.reconcile && value !== undefined ? round2(value) : null;
        const base = given ?? m.expected;
        const commission = base > 0 ? round2(base * m.pct / 100 + m.fixed * m.operations) : 0;
        return { ...m, declared: given, difference: given === null ? null : round2(given - m.expected), commission, net: round2(base - commission) };
      });
      const methodGap = methods.find((m) => m.difference !== null && m.difference !== 0);
      if (methodGap && !data.notes) {
        throw new ConflictException(`${methodGap.name} tiene una diferencia de $${methodGap.difference!.toFixed(2)}; explica el motivo antes de cerrar.`);
      }
      // Diferencia grande (D52): además de justificarla, la aprueba un supervisor. Cuenta la mayor (efectivo o forma de pago).
      let approvedBy: string | null = null;
      const largest = Math.max(Math.abs(difference), ...methods.map((m) => Math.abs(m.difference ?? 0)));
      if (largest !== 0) {
        const limit = Number((await client.query('SELECT difference_approval_amount FROM pos_settings WHERE company_id = $1', [actor.companyId])).rows[0]?.difference_approval_amount ?? 5);
        if (largest > limit + 0.001) {
          approvedBy = forced || (await this.hasPermission(actor, 'pos.supervise'))
            ? actor.userId
            : await this.consumeAuthorization(client, actor, sessionId, 'difference', data.difference_authorization_id ?? null,
              `La diferencia de $${largest.toFixed(2)} pasa de $${limit.toFixed(2)}: la aprueba un supervisor con su clave.`);
        }
      }
      // Relevo: el cajero que recibe la caja debe ser de la empresa y distinto.
      if (data.handover_to) {
        if (data.handover_to === session.cashier_id) throw new BadRequestException('Elige a otro cajero para entregarle la caja.');
        const member = await client.query(
          'SELECT 1 FROM company_memberships WHERE company_id = $1 AND user_id = $2 AND is_active', [actor.companyId, data.handover_to],
        );
        if (!member.rowCount) throw new BadRequestException('El cajero que recibe la caja no pertenece a la empresa.');
      }
      const z = await client.query(
        'UPDATE pos_terminals SET last_z_number = last_z_number + 1, updated_at = NOW() WHERE id = $1 AND company_id = $2 RETURNING last_z_number',
        [session.terminal_id, actor.companyId],
      );
      await client.query(
        `UPDATE cash_sessions SET status = 'closed', closed_at = NOW(), closed_by = $3, expected_cash = $4, counted_cash = $5,
           difference = $6, count_detail = $7::jsonb, closing_notes = $8, forced_close = $9, z_number = $10, updated_at = NOW(),
           difference_reason = $11, difference_approved_by = $12, handover_to = $13
         WHERE id = $1 AND company_id = $2`,
        [sessionId, actor.companyId, actor.userId, expected, data.counted_cash, difference,
          data.count_detail ? JSON.stringify(data.count_detail) : null, data.notes, forced, z.rows[0].last_z_number,
          difference !== 0 || methodGap ? data.notes : null, approvedBy, data.handover_to ?? null],
      );
      for (const m of methods) {
        await client.query(
          `INSERT INTO cash_session_methods(company_id, session_id, payment_method_id, method_name, kind, operations, expected, declared, difference,
                                            commission, net, account_id, account_name)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [actor.companyId, sessionId, m.payment_method_id, m.name, m.kind, m.operations, m.expected, m.declared, m.difference,
            m.commission, m.net, m.account_id, m.account_name],
        );
      }
      await this.audit(client, actor, forced ? 'pos.force_close' : 'pos.close', sessionId, {
        expected_cash: expected, counted_cash: data.counted_cash, difference, z_number: z.rows[0].last_z_number, notes: data.notes,
        methods: methods.map((m) => ({ name: m.name, expected: m.expected, declared: m.declared, difference: m.difference })),
      });
      await client.query('COMMIT');
      // En un cierre forzado el actor es el supervisor, no el cajero de la sesión.
      return this.report(actor, sessionId, !forced);
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.translate(error);
    } finally {
      client.release();
    }
  }

  async listSessions(actor: PosActor, filters: { status?: string; terminal_id?: string; from?: string; to?: string }) {
    return (await this.db.query(
      `SELECT s.id, s.status, s.opened_at, s.closed_at, s.opening_float, s.expected_cash, s.counted_cash, s.difference,
              s.z_number, s.forced_close, s.opened_offline, s.shift_ends_at, s.cashier_id, s.terminal_id, t.code terminal_code, t.name terminal_name, u.full_name cashier_name, b.name branch_name,
              COALESCE(v.sales_count, 0)::int sales_count, COALESCE(v.sales_total, 0)::numeric sales_total
       FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users u ON u.id = s.cashier_id
       LEFT JOIN LATERAL (
         SELECT COUNT(*) sales_count, SUM(total_amount) sales_total FROM sales WHERE cash_session_id = s.id AND status <> 'cancelled'
       ) v ON true
       WHERE s.company_id = $1 AND ($2::uuid IS NULL OR s.branch_id = $2)
         AND ($3::text IS NULL OR s.status = $3) AND ($4::uuid IS NULL OR s.terminal_id = $4)
         AND ($5::date IS NULL OR (s.opened_at AT TIME ZONE (SELECT timezone FROM companies WHERE id = $1))::date >= $5::date)
         AND ($6::date IS NULL OR (s.opened_at AT TIME ZONE (SELECT timezone FROM companies WHERE id = $1))::date <= $6::date)
       ORDER BY s.opened_at DESC LIMIT 300`,
      [actor.companyId, actor.branchScope, filters.status ?? null, filters.terminal_id ?? null, filters.from ?? null, filters.to ?? null],
    )).rows.map((row) => ({
      ...row,
      opening_float: Number(row.opening_float),
      expected_cash: row.expected_cash === null ? null : Number(row.expected_cash),
      counted_cash: row.counted_cash === null ? null : Number(row.counted_cash),
      difference: row.difference === null ? null : Number(row.difference),
      sales_total: Number(row.sales_total),
    }));
  }

  /**
   * Reporte X (sesión abierta) o Z (sesión cerrada). `own` = el actor es el cajero;
   * si no, debe tener pos.reports (lo valida el servicio).
   */
  /**
   * Cuadre por forma de pago (D59): lo que el sistema espera de cada forma de pago que no es efectivo
   * (ventas + cobros de deudas + anticipos − devoluciones por ese medio), su comisión y el neto que
   * debe llegar a la cuenta. Los pagos antiguos sin forma configurada se asignan a la primera de su tipo.
   */
  async methodTotals(client: Client, companyId: string, sessionId: string) {
    const rows = (await client.query(
      `WITH ops AS (
         SELECT p.payment_method_id pm, p.method kind, p.amount FROM sale_payments p JOIN sales s ON s.id = p.sale_id
         WHERE s.cash_session_id = $1 AND s.company_id = $2 AND s.status <> 'cancelled'
         UNION ALL
         SELECT payment_method_id, method, amount FROM receivable_payments
         WHERE cash_session_id = $1 AND company_id = $2 AND voided_at IS NULL AND method <> 'return'
         UNION ALL
         SELECT payment_method_id, method, amount FROM customer_advances WHERE cash_session_id = $1 AND company_id = $2
         UNION ALL
         SELECT payment_method_id, method, amount FROM repair_payments WHERE cash_session_id = $1 AND company_id = $2
         UNION ALL
         SELECT NULL, refund_method, -refund_amount FROM returns
         WHERE cash_session_id = $1 AND company_id = $2 AND refund_amount > 0
       ), mapped AS (
         SELECT COALESCE(o.pm, (SELECT m2.id FROM payment_methods m2 WHERE m2.company_id = $2 AND m2.kind = o.kind
                                ORDER BY m2.is_active DESC, m2.sort_order, m2.name LIMIT 1)) pm, o.amount
         FROM ops o WHERE o.kind NOT IN ('cash', 'credit_note', 'receivable', 'credit')
       )
       SELECT m.id, m.name, m.kind, m.reconcile_at_close, m.commission_percent::float pct, m.commission_fixed::float fixed,
              m.account_id, a.name account_name,
              COUNT(*) FILTER (WHERE x.amount > 0)::int operations, COALESCE(SUM(x.amount), 0)::float expected
       FROM mapped x JOIN payment_methods m ON m.id = x.pm LEFT JOIN money_accounts a ON a.id = m.account_id
       GROUP BY m.id, a.name
       UNION
       SELECT m.id, m.name, m.kind, m.reconcile_at_close, m.commission_percent::float, m.commission_fixed::float, m.account_id, a.name, 0, 0
       FROM payment_methods m LEFT JOIN money_accounts a ON a.id = m.account_id
       WHERE m.company_id = $2 AND m.is_active AND m.reconcile_at_close AND m.kind NOT IN ('cash', 'credit_note')
         AND NOT EXISTS (SELECT 1 FROM mapped x WHERE x.pm = m.id)`,
      [sessionId, companyId],
    )).rows;
    return rows
      .map((r) => {
        const expected = round2(Number(r.expected));
        const commission = expected > 0 ? round2(expected * Number(r.pct) / 100 + Number(r.fixed) * r.operations) : 0;
        return {
          payment_method_id: r.id as string, name: r.name as string, kind: r.kind as string, reconcile: Boolean(r.reconcile_at_close),
          operations: Number(r.operations), expected, commission, account_id: r.account_id as string | null, account_name: r.account_name as string | null,
          pct: Number(r.pct), fixed: Number(r.fixed),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async report(actor: PosActor, sessionId: string, ownOnly: boolean) {
    const header = await this.db.query(
      `SELECT s.*, t.code terminal_code, t.name terminal_name, t.emission_point, t.default_mode, b.name branch_name, b.code branch_code,
              u.full_name cashier_name, cu.full_name closed_by_name,
              (SELECT COALESCE(NULLIF(trade_name, ''), legal_name) FROM companies WHERE id = s.company_id) company_name
       FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users u ON u.id = s.cashier_id LEFT JOIN users cu ON cu.id = s.closed_by
       WHERE s.id = $1 AND s.company_id = $2 AND ($3::uuid IS NULL OR s.branch_id = $3) AND (NOT $4 OR s.cashier_id = $5)`,
      [sessionId, actor.companyId, actor.branchScope, ownOnly, actor.userId],
    );
    if (!header.rowCount) throw new NotFoundException('Sesión de caja no encontrada.');
    const session = header.rows[0];
    // Cuadre por forma de pago (D59): foto guardada al cerrar o, con la caja abierta, el cálculo en vivo.
    const methods = session.status === 'closed'
      ? (await this.db.query(
        `SELECT payment_method_id, method_name name, kind, (declared IS NOT NULL) reconcile, operations, expected::float, declared::float,
                difference::float, commission::float, net::float, account_name
         FROM cash_session_methods WHERE session_id = $1 AND company_id = $2 ORDER BY method_name`,
        [sessionId, actor.companyId],
      )).rows
      : (await this.methodTotals(this.db, actor.companyId, sessionId)).map((m) => ({
        payment_method_id: m.payment_method_id, name: m.name, kind: m.kind, reconcile: m.reconcile, operations: m.operations,
        expected: m.expected, declared: null, difference: null, commission: m.commission, net: round2(m.expected - m.commission), account_name: m.account_name,
      }));
    const [sales, payments, movements, authorizations, extra] = await Promise.all([
      this.db.query(
        `SELECT COUNT(*) FILTER (WHERE status <> 'cancelled')::int sales_count,
                COALESCE(SUM(total_amount) FILTER (WHERE status <> 'cancelled'), 0)::numeric sales_total,
                COUNT(*) FILTER (WHERE status = 'cancelled')::int voided_count,
                COALESCE(SUM(total_amount) FILTER (WHERE status = 'cancelled'), 0)::numeric voided_total
         FROM sales WHERE cash_session_id = $1 AND company_id = $2`,
        [sessionId, actor.companyId],
      ),
      this.db.query(
        `SELECT p.method, COUNT(*)::int count, COALESCE(SUM(p.amount), 0)::numeric amount
         FROM sale_payments p JOIN sales s ON s.id = p.sale_id
         WHERE s.cash_session_id = $1 AND s.company_id = $2 AND s.status <> 'cancelled'
         GROUP BY p.method ORDER BY p.method`,
        [sessionId, actor.companyId],
      ),
      this.db.query(
        `SELECT m.id, m.movement_type, m.amount, m.reason, m.created_at, u.full_name created_by_name, m.reference, m.attachment_id, au.full_name authorized_by_name,
                CASE WHEN m.source = 'manual' AND m.movement_type = 'cash_out' AND m.reason LIKE 'Devolución %' THEN 'refund'
                     WHEN m.source = 'manual' AND m.movement_type = 'cash_in' AND m.reason LIKE 'Cobro %' THEN 'collection'
                     ELSE m.source END AS source
         FROM cash_movements m LEFT JOIN users u ON u.id = m.created_by LEFT JOIN users au ON au.id = m.authorized_by
         WHERE m.session_id = $1 AND m.company_id = $2 ORDER BY m.created_at`,
        [sessionId, actor.companyId],
      ),
      // Lo que necesitó la clave de un supervisor en el turno (D51): descuentos, precios, bajo costo, crédito, devoluciones.
      this.db.query(
        `SELECT a.id, a.action, a.max_percent::float max_percent, a.used_at, u.full_name supervisor_name, s.sale_number
         FROM pos_authorizations a LEFT JOIN users u ON u.id = a.supervisor_id LEFT JOIN sales s ON s.id = a.sale_id
         WHERE a.session_id = $1 AND a.company_id = $2 AND a.used_at IS NOT NULL ORDER BY a.used_at`,
        [sessionId, actor.companyId],
      ),
      this.sessionExtras(sessionId, actor.companyId),
    ]);
    const sum = (pick: (m: any) => boolean) => round2(movements.rows.filter(pick).reduce((total, m) => total + Number(m.amount), 0));
    const cashIn = sum((m) => m.movement_type === 'cash_in');
    const cashOut = sum((m) => m.movement_type === 'cash_out');
    // Desglose del efectivo (D52): de dónde entró y por qué salió.
    const breakdown = {
      collections: sum((m) => m.movement_type === 'cash_in' && m.source === 'collection'),
      advances: sum((m) => m.movement_type === 'cash_in' && m.source === 'advance'),
      repairs: sum((m) => m.movement_type === 'cash_in' && m.source === 'repair'),
      other_in: sum((m) => m.movement_type === 'cash_in' && !['collection', 'advance', 'repair'].includes(m.source)),
      refunds: sum((m) => m.movement_type === 'cash_out' && m.source === 'refund'),
      other_out: sum((m) => m.movement_type === 'cash_out' && m.source !== 'refund'),
      withdrawals: sum((m) => m.movement_type === 'withdrawal'),
      expenses: sum((m) => m.movement_type === 'expense'),
      payouts: sum((m) => m.movement_type === 'payout'),
    };
    const cashSales = round2(Number(payments.rows.find((p) => p.method === 'cash')?.amount || 0));
    const expected = session.status === 'closed'
      ? Number(session.expected_cash)
      : round2(Number(session.opening_float) + cashSales + cashIn - cashOut - breakdown.withdrawals - breakdown.expenses - breakdown.payouts);
    return {
      report_type: session.status === 'closed' ? 'Z' : 'X',
      session: {
        id: session.id, status: session.status, terminal_id: session.terminal_id, terminal_code: session.terminal_code,
        terminal_name: session.terminal_name, emission_point: session.emission_point, default_mode: session.default_mode, branch_name: session.branch_name, company_name: session.company_name,
        cashier_id: session.cashier_id, cashier_name: session.cashier_name, opened_at: session.opened_at, shift_ends_at: session.shift_ends_at,
        shift_expired: session.status === 'open' && session.shift_ends_at !== null && new Date(session.shift_ends_at).getTime() <= Date.now(),
        opening_float: Number(session.opening_float), opening_notes: session.opening_notes,
        closed_at: session.closed_at, closed_by_name: session.closed_by_name, forced_close: session.forced_close,
        z_number: session.z_number, closing_notes: session.closing_notes, count_detail: session.count_detail,
      },
      sales: {
        count: sales.rows[0].sales_count, total: Number(sales.rows[0].sales_total),
        voided_count: sales.rows[0].voided_count, voided_total: Number(sales.rows[0].voided_total),
      },
      payments_by_method: payments.rows.map((p) => ({ method: p.method, count: p.count, amount: Number(p.amount) })),
      cash: {
        opening_float: Number(session.opening_float), cash_sales: cashSales, cash_in: cashIn, cash_out: cashOut,
        ...breakdown,
        expected, counted: session.counted_cash === null ? null : Number(session.counted_cash),
        difference: session.difference === null ? null : Number(session.difference),
      },
      movements: movements.rows.map((m) => ({ ...m, amount: Number(m.amount) })),
      authorizations: authorizations.rows,
      ...extra,
      opening_detail: session.opening_detail,
      difference_reason: session.difference_reason,
      methods,
    };
  }

  /**
   * Lo demás del turno (D52): arqueos parciales, incidencias, relevo, cobros de deudas y anticipos por medio,
   * devoluciones, descuentos concedidos y ventas anuladas.
   */
  private async sessionExtras(sessionId: string, companyId: string) {
    const [counts, incidents, people, collections, advances, returns, discounts, voided, repairs] = await Promise.all([
      this.db.query(
        `SELECT c.id, c.expected_cash::float, c.counted_cash::float, c.difference::float, c.notes, c.created_at, u.full_name created_by_name
         FROM cash_counts c LEFT JOIN users u ON u.id = c.created_by WHERE c.session_id = $1 AND c.company_id = $2 ORDER BY c.created_at`,
        [sessionId, companyId],
      ),
      this.db.query(
        `SELECT i.id, i.description, i.created_at, u.full_name created_by_name
         FROM cash_incidents i LEFT JOIN users u ON u.id = i.created_by WHERE i.session_id = $1 AND i.company_id = $2 ORDER BY i.created_at`,
        [sessionId, companyId],
      ),
      this.db.query(
        `SELECT ap.full_name difference_approved_by_name, ht.full_name handover_to_name, hf.full_name handover_from_name, f.counted_cash::float handover_from_amount
         FROM cash_sessions s LEFT JOIN users ap ON ap.id = s.difference_approved_by LEFT JOIN users ht ON ht.id = s.handover_to
         LEFT JOIN cash_sessions f ON f.id = s.handover_from_session LEFT JOIN users hf ON hf.id = f.cashier_id
         WHERE s.id = $1 AND s.company_id = $2`,
        [sessionId, companyId],
      ),
      this.db.query(
        `SELECT method, COUNT(*)::int count, SUM(amount)::float amount FROM receivable_payments
         WHERE cash_session_id = $1 AND company_id = $2 AND voided_at IS NULL AND method <> 'return' GROUP BY method ORDER BY method`,
        [sessionId, companyId],
      ),
      this.db.query(
        `SELECT method, COUNT(*)::int count, SUM(amount)::float amount FROM customer_advances
         WHERE cash_session_id = $1 AND company_id = $2 GROUP BY method ORDER BY method`,
        [sessionId, companyId],
      ),
      this.db.query(
        `SELECT COUNT(*)::int count, COALESCE(SUM(refund_amount), 0)::float total FROM returns WHERE cash_session_id = $1 AND company_id = $2`,
        [sessionId, companyId],
      ),
      this.db.query(
        `SELECT COUNT(DISTINCT s.id)::int count,
                COALESCE(SUM(si.quantity * si.unit_price * si.discount / 100), 0)::float lines,
                (SELECT COALESCE(SUM(discount), 0)::float FROM sales WHERE cash_session_id = $1 AND company_id = $2 AND status <> 'cancelled') general
         FROM sales s JOIN sales_items si ON si.sale_id = s.id
         WHERE s.cash_session_id = $1 AND s.company_id = $2 AND s.status <> 'cancelled' AND (si.discount > 0 OR s.discount > 0)`,
        [sessionId, companyId],
      ),
      this.db.query(
        `SELECT s.sale_number, s.total_amount::float total, s.void_reason, s.voided_at FROM sales s
         WHERE s.cash_session_id = $1 AND s.company_id = $2 AND s.status = 'cancelled' ORDER BY s.voided_at`,
        [sessionId, companyId],
      ),
      this.db.query(
        `SELECT method, COUNT(*)::int count, SUM(amount)::float amount FROM repair_payments
         WHERE cash_session_id = $1 AND company_id = $2 GROUP BY method ORDER BY method`,
        [sessionId, companyId],
      ),
    ]);
    const d = discounts.rows[0];
    return {
      counts: counts.rows,
      incidents: incidents.rows,
      handover: people.rows[0] ?? null,
      collections_by_method: collections.rows,
      advances_by_method: advances.rows,
      repairs_by_method: repairs.rows,
      returns: returns.rows[0],
      discounts: { sales: d.count, total: round2(Number(d.lines) + Number(d.general)) },
      voided_sales: voided.rows,
    };
  }

  // ─── Auxiliares ───────────────────────────────────────────────────────────
  private async lockOwnOpenSession(client: Client, actor: PosActor, sessionId: string) {
    const session = await client.query(
      'SELECT * FROM cash_sessions WHERE id = $1 AND company_id = $2 AND cashier_id = $3 FOR UPDATE',
      [sessionId, actor.companyId, actor.userId],
    );
    if (!session.rowCount) throw new NotFoundException('Sesión de caja no encontrada.');
    if (session.rows[0].status !== 'open') throw new ConflictException('La sesión de caja ya está cerrada.');
    return session.rows[0];
  }

  private async lockOpenSession(client: Client, actor: PosActor, sessionId: string) {
    const session = await client.query(
      'SELECT * FROM cash_sessions WHERE id = $1 AND company_id = $2 AND ($3::uuid IS NULL OR branch_id = $3) FOR UPDATE',
      [sessionId, actor.companyId, actor.branchScope],
    );
    if (!session.rowCount) throw new NotFoundException('Sesión de caja no encontrada.');
    if (session.rows[0].status !== 'open') throw new ConflictException('La sesión de caja ya está cerrada.');
    return session.rows[0];
  }

  /** Fondo + cobros en efectivo de ventas no anuladas + ingresos − egresos. */
  async expectedCash(client: Client, session: { id: string; company_id: string; opening_float: string }) {
    const result = await client.query(
      `SELECT
         COALESCE((SELECT SUM(p.amount) FROM sale_payments p JOIN sales s ON s.id = p.sale_id
                   WHERE s.cash_session_id = $1 AND s.company_id = $2 AND s.status <> 'cancelled' AND p.method = 'cash'), 0)
       + COALESCE((SELECT SUM(CASE movement_type WHEN 'cash_in' THEN amount ELSE -amount END) -- egreso, retiro, gasto y pago restan
                   FROM cash_movements WHERE session_id = $1 AND company_id = $2), 0) AS delta`,
      [session.id, session.company_id],
    );
    return round2(Number(session.opening_float) + Number(result.rows[0].delta));
  }

  /** Arqueo parcial (D52). */
  async partialCount(actor: PosActor, sessionId: string, data: { counted_cash: number; count_detail: Record<string, number> | null; notes: string | null }) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = await this.lockOwnOpenSession(client, actor, sessionId);
      const expected = await this.expectedCash(client, session);
      const difference = round2(data.counted_cash - expected);
      const row = (await client.query(
        `INSERT INTO cash_counts (company_id, session_id, expected_cash, counted_cash, difference, count_detail, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) RETURNING id, expected_cash::float, counted_cash::float, difference::float, created_at`,
        [actor.companyId, sessionId, expected, data.counted_cash, difference, data.count_detail ? JSON.stringify(data.count_detail) : null, data.notes, actor.userId],
      )).rows[0];
      await this.audit(client, actor, 'pos.count', sessionId, { expected, counted: data.counted_cash, difference });
      await client.query('COMMIT');
      return row;
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.translate(error);
    } finally {
      client.release();
    }
  }

  async addIncident(actor: PosActor, sessionId: string, description: string) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await this.lockOwnOpenSession(client, actor, sessionId);
      const row = (await client.query(
        'INSERT INTO cash_incidents (company_id, session_id, description, created_by) VALUES ($1, $2, $3, $4) RETURNING id, description, created_at',
        [actor.companyId, sessionId, description, actor.userId],
      )).rows[0];
      await this.audit(client, actor, 'pos.incident', sessionId, { description });
      await client.query('COMMIT');
      return row;
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.translate(error);
    } finally {
      client.release();
    }
  }

  /** Autorización de supervisor de un solo uso (pago autorizado, diferencia de cierre). Devuelve el supervisor. */
  private async consumeAuthorization(client: Client, actor: PosActor, sessionId: string, action: 'payout' | 'difference', authId: string | null, missing: string) {
    if (!authId) throw new ForbiddenException(missing);
    const auth = await client.query(
      `SELECT id, supervisor_id FROM pos_authorizations
       WHERE id = $1 AND company_id = $2 AND session_id = $3 AND requested_by = $4 AND action = $5 AND used_at IS NULL AND expires_at > now() FOR UPDATE`,
      [authId, actor.companyId, sessionId, actor.userId, action],
    );
    if (!auth.rowCount) throw new ForbiddenException('La autorización del supervisor venció o ya se usó. Pídela de nuevo.');
    await client.query('UPDATE pos_authorizations SET used_at = now() WHERE id = $1', [authId]);
    return auth.rows[0].supervisor_id as string;
  }

  /** audit_logs.action es VARCHAR(16): pos.open, pos.cash_in, pos.cash_out, pos.close, pos.force_close. */
  private async audit(client: Client, actor: PosActor, action: string, resourceId: string, changes: Record<string, unknown>) {
    await client.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes)
       VALUES ($1, $2, $3, 'cash_sessions', $4, 200, $5::jsonb)`,
      [actor.companyId, actor.userId, action, resourceId, JSON.stringify(changes)],
    );
  }

  /** Convierte las violaciones de reglas de la base de datos en mensajes claros. */
  private translate(error: any) {
    if (error?.code === '23505') {
      const messages: Record<string, string> = {
        cash_sessions_one_open_per_terminal: 'La caja ya tiene una sesión abierta.',
        cash_sessions_one_open_per_cashier: 'Ya tienes una sesión de caja abierta; ciérrala antes de abrir otra.',
        pos_terminals_company_id_code_key: 'Ya existe una caja con ese código.',
        pos_terminals_branch_id_emission_point_key: 'Ese punto de emisión ya está asignado a otra caja de la sucursal.',
      };
      return new ConflictException(messages[error.constraint] || 'El registro ya existe.');
    }
    if (error?.code === 'P0001') return new ConflictException(error.message);
    return error;
  }
}
