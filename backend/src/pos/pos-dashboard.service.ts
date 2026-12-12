import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { PosPolicyService } from './pos-policy.service';
import { PosActor } from './pos.repository';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DAYS = 366;
/** Hora local de la venta (sales.created_at se guarda en UTC sin zona). */
const LOCAL = `(s.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Guayaquil')`;
const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Tablero del POS (D63): cómo vendieron las cajas en un período, comparado con el período anterior
 * de igual duración, y lo que necesita atención hoy. Solo ventas de caja (cash_session_id), sin anuladas
 * salvo en su propio indicador. El costo y el margen solo salen con el permiso pos.margin.
 */
@Injectable()
export class PosDashboardService {
  constructor(
    private readonly db: DatabaseService,
    private readonly policy: PosPolicyService,
  ) {}

  private async today(actor: PosActor) {
    const row = (await this.db.query(
      `SELECT to_char((now() AT TIME ZONE COALESCE(timezone, 'America/Guayaquil'))::date, 'YYYY-MM-DD') d FROM companies WHERE id = $1`,
      [actor.companyId],
    )).rows[0];
    return (row?.d as string) ?? new Date().toISOString().slice(0, 10);
  }

  async dashboard(actor: PosActor, query: any) {
    const today = await this.today(actor);
    const from = DAY.test(query?.from ?? '') ? query.from : today;
    const to = DAY.test(query?.to ?? '') ? query.to : from;
    if (to < from) throw new BadRequestException('La fecha final es anterior a la inicial.');
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
    if (days > MAX_DAYS) throw new BadRequestException('El período del tablero es de hasta un año.');
    // Sucursal: la del usuario si está limitado a una; si no, la que elija (o todas).
    const branch = actor.branchScope ?? (UUID.test(query?.branch_id ?? '') ? query.branch_id : null);
    const prevTo = new Date(Date.parse(from) - 86_400_000).toISOString().slice(0, 10);
    const prevFrom = new Date(Date.parse(from) - days * 86_400_000).toISOString().slice(0, 10);
    const margin = await this.policy.hasPermission(actor, 'pos.margin');

    const p = [actor.companyId, branch, from, to];
    const base = `s.company_id = $1 AND s.cash_session_id IS NOT NULL AND ($2::uuid IS NULL OR s.branch_id = $2)
      AND s.sale_date BETWEEN $3::date AND $4::date`;
    const ok = `${base} AND s.status <> 'cancelled'`;
    const q = (sql: string, params: unknown[] = p) => this.db.query(sql, params).then((r) => r.rows);
    const lineDiscount = `COALESCE((SELECT SUM(si.quantity * si.unit_price * si.discount / 100) FROM sales_items si WHERE si.sale_id = s.id), 0)`;

    const kpiSql = `SELECT COUNT(*)::int tickets, COALESCE(SUM(s.total_amount), 0)::float total, COALESCE(SUM(s.subtotal), 0)::float subtotal,
        COALESCE(SUM(s.tax), 0)::float tax, COALESCE(SUM(s.discount + ${lineDiscount}), 0)::float discounts,
        COUNT(*) FILTER (WHERE s.discount > 0 OR EXISTS (SELECT 1 FROM sales_items si WHERE si.sale_id = s.id AND si.discount > 0))::int discounted,
        COALESCE(SUM(s.cogs_total), 0)::float cogs, COALESCE(SUM(s.gross_margin), 0)::float gross_margin,
        COALESCE((SELECT SUM(si.quantity) FROM sales_items si JOIN sales s ON s.id = si.sale_id WHERE ${ok}), 0)::float units,
        COUNT(DISTINCT s.customer_id)::int customers
      FROM sales s WHERE ${ok}`;

    const [kpi, prev, voided, returns, byDay, byHour, byMethod, byCashier, topProducts, topCategories, alerts] = await Promise.all([
      q(kpiSql),
      q(kpiSql, [actor.companyId, branch, prevFrom, prevTo]),
      q(`SELECT COUNT(*)::int count, COALESCE(SUM(s.total_amount), 0)::float total FROM sales s WHERE ${base} AND s.status = 'cancelled'`),
      q(`SELECT COUNT(*)::int count, COALESCE(SUM(r.refund_amount), 0)::float total
         FROM returns r JOIN cash_sessions cs ON cs.id = r.cash_session_id
         WHERE r.company_id = $1 AND ($2::uuid IS NULL OR cs.branch_id = $2)
           AND (r.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Guayaquil')::date BETWEEN $3::date AND $4::date`),
      q(`SELECT to_char(s.sale_date, 'YYYY-MM-DD') AS day, COUNT(*)::int tickets, SUM(s.total_amount)::float total
         FROM sales s WHERE ${ok} GROUP BY s.sale_date ORDER BY s.sale_date`),
      q(`SELECT EXTRACT(ISODOW FROM ${LOCAL})::int AS dow, EXTRACT(HOUR FROM ${LOCAL})::int AS hour, COUNT(*)::int tickets, SUM(s.total_amount)::float total
         FROM sales s WHERE ${ok} GROUP BY 1, 2 ORDER BY 1, 2`),
      q(`SELECT COALESCE(pm.name, sp.method) name, sp.method kind, COUNT(DISTINCT s.id)::int tickets, SUM(sp.amount)::float amount
         FROM sales s JOIN sale_payments sp ON sp.sale_id = s.id LEFT JOIN payment_methods pm ON pm.id = sp.payment_method_id
         WHERE ${ok} GROUP BY 1, 2 ORDER BY amount DESC`),
      q(`WITH sold AS (
           SELECT s.cashier_id, COUNT(*) FILTER (WHERE s.status <> 'cancelled')::int tickets,
                  COALESCE(SUM(s.total_amount) FILTER (WHERE s.status <> 'cancelled'), 0)::float total,
                  COUNT(*) FILTER (WHERE s.status = 'cancelled')::int voided,
                  COALESCE(SUM(s.discount + ${lineDiscount}) FILTER (WHERE s.status <> 'cancelled'), 0)::float discounts
           FROM sales s WHERE ${base} GROUP BY s.cashier_id),
         sess AS (
           SELECT cs.cashier_id, COUNT(*)::int sessions, COALESCE(SUM(ABS(cs.difference)) FILTER (WHERE cs.status = 'closed'), 0)::float differences
           FROM cash_sessions cs WHERE cs.company_id = $1 AND ($2::uuid IS NULL OR cs.branch_id = $2)
             AND (cs.opened_at AT TIME ZONE 'America/Guayaquil')::date BETWEEN $3::date AND $4::date GROUP BY cs.cashier_id),
         drawer AS (
           SELECT e.user_id cashier_id, COUNT(*)::int manual_drawer FROM pos_drawer_events e LEFT JOIN pos_terminals t ON t.id = e.terminal_id
           WHERE e.company_id = $1 AND e.kind = 'manual' AND ($2::uuid IS NULL OR t.branch_id = $2)
             AND (e.created_at AT TIME ZONE 'America/Guayaquil')::date BETWEEN $3::date AND $4::date GROUP BY e.user_id)
         SELECT COALESCE(u.full_name, u.username, 'Sin cajero') name, COALESCE(sold.tickets, 0) tickets, COALESCE(sold.total, 0) total,
                COALESCE(sold.voided, 0) voided, COALESCE(sold.discounts, 0) discounts, COALESCE(sess.sessions, 0) sessions,
                COALESCE(sess.differences, 0) differences, COALESCE(drawer.manual_drawer, 0) manual_drawer
         FROM sold FULL JOIN sess ON sess.cashier_id = sold.cashier_id
           FULL JOIN drawer ON drawer.cashier_id = COALESCE(sold.cashier_id, sess.cashier_id)
           LEFT JOIN users u ON u.id = COALESCE(sold.cashier_id, sess.cashier_id, drawer.cashier_id)
         ORDER BY total DESC NULLS LAST LIMIT 50`),
      q(`SELECT p.id, p.name, p.sku, SUM(si.quantity)::float units, SUM(si.total_amount)::float total,
                SUM(si.quantity * COALESCE(b.unit_cost, 0))::float cost
         FROM sales s JOIN sales_items si ON si.sale_id = s.id JOIN product_batches b ON b.id = si.batch_id JOIN products p ON p.id = b.product_id
         WHERE ${ok} GROUP BY p.id, p.name, p.sku ORDER BY total DESC LIMIT 10`),
      q(`SELECT COALESCE(pc.name, NULLIF(p.category, ''), 'Sin categoría') name, SUM(si.quantity)::float units, SUM(si.total_amount)::float total
         FROM sales s JOIN sales_items si ON si.sale_id = s.id JOIN product_batches b ON b.id = si.batch_id JOIN products p ON p.id = b.product_id
         LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE ${ok} GROUP BY 1 ORDER BY total DESC LIMIT 8`),
      this.alerts(actor.companyId, branch),
    ]);

    const k = kpi[0];
    const pk = prev[0];
    const change = (now: number, before: number) => (before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);
    const avg = (t: number, n: number) => (n > 0 ? round2(t / n) : 0);
    return {
      from,
      to,
      days,
      previous: { from: prevFrom, to: prevTo },
      branch_id: branch,
      show_margin: margin,
      kpis: {
        total: round2(k.total),
        tickets: k.tickets,
        avg_ticket: avg(k.total, k.tickets),
        units: Math.round(k.units * 1000) / 1000,
        units_per_ticket: k.tickets ? Math.round((k.units / k.tickets) * 100) / 100 : 0,
        subtotal: round2(k.subtotal),
        tax: round2(k.tax),
        discounts: round2(k.discounts),
        discounted_tickets: k.discounted,
        customers: k.customers,
        voided_count: voided[0].count,
        voided_total: round2(voided[0].total),
        returns_count: returns[0].count,
        returns_total: round2(returns[0].total),
        ...(margin ? { cogs: round2(k.cogs), gross_margin: round2(k.gross_margin), margin_pct: k.subtotal > 0 ? Math.round((k.gross_margin / k.subtotal) * 1000) / 10 : null } : {}),
        vs_previous: {
          total: change(k.total, pk.total),
          tickets: change(k.tickets, pk.tickets),
          avg_ticket: change(avg(k.total, k.tickets), avg(pk.total, pk.tickets)),
          previous_total: round2(pk.total),
          previous_tickets: pk.tickets,
        },
      },
      by_day: byDay,
      by_hour: byHour,
      by_method: byMethod,
      by_cashier: byCashier.map((c: any) => ({ ...c, avg_ticket: avg(c.total, c.tickets), total: round2(c.total), discounts: round2(c.discounts), differences: round2(c.differences) })),
      top_products: topProducts.map((t: any) => {
        const { cost, ...rest } = t;
        return margin ? { ...rest, margin: round2(t.total - cost) } : rest;
      }),
      top_categories: topCategories,
      alerts,
    };
  }

  /** Lo que necesita atención ahora (no depende del período). */
  private async alerts(companyId: string, branch: string | null) {
    const p = [companyId, branch];
    const one = (sql: string) => this.db.query(sql, p).then((r) => Number(r.rows[0]?.n ?? 0));
    const [offline, shortages, voidRequests, overdueShifts, devicesDown, differences] = await Promise.all([
      one(`SELECT COUNT(*) n FROM pos_offline_sales o LEFT JOIN pos_terminals t ON t.id = o.terminal_id
           WHERE o.company_id = $1 AND o.status IN ('review', 'failed') AND ($2::uuid IS NULL OR t.branch_id = $2)`),
      one(`SELECT COUNT(*) n FROM pos_stock_shortages WHERE company_id = $1 AND status = 'pending' AND ($2::uuid IS NULL OR branch_id = $2)`),
      one(`SELECT COUNT(*) n FROM pos_void_requests v JOIN cash_sessions cs ON cs.id = v.session_id
           WHERE v.company_id = $1 AND v.status = 'pending' AND ($2::uuid IS NULL OR cs.branch_id = $2)`),
      one(`SELECT COUNT(*) n FROM cash_sessions WHERE company_id = $1 AND status = 'open' AND shift_ends_at < now() AND ($2::uuid IS NULL OR branch_id = $2)`),
      one(`SELECT COUNT(*) n FROM pos_devices d JOIN pos_terminals t ON t.id = d.terminal_id
           WHERE d.company_id = $1 AND d.is_active AND d.paired_at IS NOT NULL AND ($2::uuid IS NULL OR t.branch_id = $2)
             AND (d.last_seen_at IS NULL OR d.last_seen_at < now() - interval '180 seconds')
             AND EXISTS (SELECT 1 FROM cash_sessions cs WHERE cs.terminal_id = d.terminal_id AND cs.status = 'open')`),
      one(`SELECT COUNT(*) n FROM cash_sessions WHERE company_id = $1 AND status = 'closed' AND difference <> 0
             AND closed_at > now() - interval '7 days' AND ($2::uuid IS NULL OR branch_id = $2)`),
    ]);
    return { offline_pending: offline, stock_shortages: shortages, void_requests: voidRequests, overdue_shifts: overdueShifts, devices_down: devicesDown, recent_differences: differences };
  }
}
