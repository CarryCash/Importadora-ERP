import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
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
      `SELECT t.id, t.branch_id, b.name branch_name, t.code, t.name, t.emission_point, t.is_active, t.last_z_number,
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

  async updateTerminal(actor: PosActor, id: string, data: { name?: string; emission_point?: string; is_active?: boolean }) {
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
           is_active = COALESCE($5, is_active), updated_at = NOW()
         WHERE id = $1 AND company_id = $2 RETURNING *`,
        [id, actor.companyId, data.name ?? null, data.emission_point ?? null, data.is_active ?? null],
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

  async openSession(actor: PosActor, data: { terminal_id: string; opening_float: number; notes: string | null }) {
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
      const created = await client.query(
        `INSERT INTO cash_sessions(company_id, branch_id, terminal_id, cashier_id, opening_float, opening_notes, shift_ends_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7 * 3600)) RETURNING id`,
        [actor.companyId, terminal.rows[0].branch_id, data.terminal_id, actor.userId, data.opening_float, data.notes, shiftHours],
      );
      await this.audit(client, actor, 'pos.open', created.rows[0].id, {
        terminal: terminal.rows[0].code, opening_float: data.opening_float, shift_hours: shiftHours,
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

  async addMovement(actor: PosActor, sessionId: string, data: { movement_type: 'cash_in' | 'cash_out'; amount: number; reason: string }) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = await this.lockOwnOpenSession(client, actor, sessionId);
      if (data.movement_type === 'cash_out') {
        const expected = await this.expectedCash(client, session);
        if (data.amount > expected) throw new ConflictException(`El egreso supera el efectivo esperado en caja ($${expected.toFixed(2)}).`);
      }
      const created = await client.query(
        `INSERT INTO cash_movements(company_id, session_id, movement_type, amount, reason, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [actor.companyId, sessionId, data.movement_type, data.amount, data.reason, actor.userId],
      );
      await this.audit(client, actor, `pos.${data.movement_type}`, sessionId, { amount: data.amount, reason: data.reason });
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
  async closeSession(actor: PosActor, sessionId: string, data: { counted_cash: number; count_detail: Record<string, number> | null; notes: string | null }, forced: boolean) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = forced
        ? await this.lockOpenSession(client, actor, sessionId)
        : await this.lockOwnOpenSession(client, actor, sessionId);
      const expected = await this.expectedCash(client, session);
      const difference = round2(data.counted_cash - expected);
      if (difference !== 0 && !data.notes) throw new ConflictException(`Hay una diferencia de $${difference.toFixed(2)}; explica el motivo antes de cerrar.`);
      const z = await client.query(
        'UPDATE pos_terminals SET last_z_number = last_z_number + 1, updated_at = NOW() WHERE id = $1 AND company_id = $2 RETURNING last_z_number',
        [session.terminal_id, actor.companyId],
      );
      await client.query(
        `UPDATE cash_sessions SET status = 'closed', closed_at = NOW(), closed_by = $3, expected_cash = $4, counted_cash = $5,
           difference = $6, count_detail = $7::jsonb, closing_notes = $8, forced_close = $9, z_number = $10, updated_at = NOW()
         WHERE id = $1 AND company_id = $2`,
        [sessionId, actor.companyId, actor.userId, expected, data.counted_cash, difference,
          data.count_detail ? JSON.stringify(data.count_detail) : null, data.notes, forced, z.rows[0].last_z_number],
      );
      await this.audit(client, actor, forced ? 'pos.force_close' : 'pos.close', sessionId, {
        expected_cash: expected, counted_cash: data.counted_cash, difference, z_number: z.rows[0].last_z_number, notes: data.notes,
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
              s.z_number, s.forced_close, s.shift_ends_at, s.cashier_id, s.terminal_id, t.code terminal_code, t.name terminal_name, u.full_name cashier_name, b.name branch_name,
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
  async report(actor: PosActor, sessionId: string, ownOnly: boolean) {
    const header = await this.db.query(
      `SELECT s.*, t.code terminal_code, t.name terminal_name, t.emission_point, b.name branch_name, b.code branch_code,
              u.full_name cashier_name, cu.full_name closed_by_name
       FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users u ON u.id = s.cashier_id LEFT JOIN users cu ON cu.id = s.closed_by
       WHERE s.id = $1 AND s.company_id = $2 AND ($3::uuid IS NULL OR s.branch_id = $3) AND (NOT $4 OR s.cashier_id = $5)`,
      [sessionId, actor.companyId, actor.branchScope, ownOnly, actor.userId],
    );
    if (!header.rowCount) throw new NotFoundException('Sesión de caja no encontrada.');
    const session = header.rows[0];
    const [sales, payments, movements] = await Promise.all([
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
        `SELECT m.id, m.movement_type, m.amount, m.reason, m.created_at, u.full_name created_by_name
         FROM cash_movements m LEFT JOIN users u ON u.id = m.created_by
         WHERE m.session_id = $1 AND m.company_id = $2 ORDER BY m.created_at`,
        [sessionId, actor.companyId],
      ),
    ]);
    const cashIn = round2(movements.rows.filter((m) => m.movement_type === 'cash_in').reduce((sum, m) => sum + Number(m.amount), 0));
    const cashOut = round2(movements.rows.filter((m) => m.movement_type === 'cash_out').reduce((sum, m) => sum + Number(m.amount), 0));
    const cashSales = round2(Number(payments.rows.find((p) => p.method === 'cash')?.amount || 0));
    const expected = session.status === 'closed'
      ? Number(session.expected_cash)
      : round2(Number(session.opening_float) + cashSales + cashIn - cashOut);
    return {
      report_type: session.status === 'closed' ? 'Z' : 'X',
      session: {
        id: session.id, status: session.status, terminal_id: session.terminal_id, terminal_code: session.terminal_code,
        terminal_name: session.terminal_name, emission_point: session.emission_point, branch_name: session.branch_name,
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
        expected, counted: session.counted_cash === null ? null : Number(session.counted_cash),
        difference: session.difference === null ? null : Number(session.difference),
      },
      movements: movements.rows.map((m) => ({ ...m, amount: Number(m.amount) })),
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
  private async expectedCash(client: Client, session: { id: string; company_id: string; opening_float: string }) {
    const result = await client.query(
      `SELECT
         COALESCE((SELECT SUM(p.amount) FROM sale_payments p JOIN sales s ON s.id = p.sale_id
                   WHERE s.cash_session_id = $1 AND s.company_id = $2 AND s.status <> 'cancelled' AND p.method = 'cash'), 0)
       + COALESCE((SELECT SUM(CASE movement_type WHEN 'cash_in' THEN amount ELSE -amount END)
                   FROM cash_movements WHERE session_id = $1 AND company_id = $2), 0) AS delta`,
      [session.id, session.company_id],
    );
    return round2(Number(session.opening_float) + Number(result.rows[0].delta));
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
