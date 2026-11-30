import { Controller, Get, Injectable, Req } from '@nestjs/common';
import { Permissions } from '../auth/permissions.decorator';
import { DatabaseService } from '../database/database.service';

/*
 * Inicio de una importadora/distribuidora ecuatoriana (2026-11-30).
 * Todas las fechas se calculan con la zona horaria de la empresa (America/Guayaquil).
 */

const num = (v: unknown) => Number(v ?? 0) || 0;

@Injectable()
export class DashboardOverviewService {
  constructor(private readonly db: DatabaseService) {}

  async overview(companyId: string) {
    const q = (sql: string, params: unknown[] = [companyId]) => this.db.query(sql, params);
    const today = (await q(
      `SELECT to_char((now() AT TIME ZONE COALESCE(timezone, 'America/Guayaquil'))::date, 'YYYY-MM-DD') d FROM companies WHERE id = $1`,
    )).rows[0]?.d as string;
    const p = [companyId, today];

    const [salesToday, salesYesterday, salesMonth, last7, topProducts, cash, receivables, inventory, expiring, imports, importIva, alerts] = await Promise.all([
      q(`SELECT COUNT(*)::int count, COALESCE(SUM(total_amount),0) total, COALESCE(SUM(tax),0) tax FROM sales
         WHERE company_id = $1 AND sale_date = $2::date AND status <> 'cancelled'`, p),
      q(`SELECT COALESCE(SUM(total_amount),0) total FROM sales WHERE company_id = $1 AND sale_date = $2::date - 1 AND status <> 'cancelled'`, p),
      q(`SELECT COUNT(*)::int count, COALESCE(SUM(total_amount),0) total, COALESCE(SUM(tax),0) tax, COALESCE(SUM(subtotal - discount),0) net,
                COALESCE(SUM(gross_margin),0) margin
         FROM sales WHERE company_id = $1 AND sale_date >= date_trunc('month', $2::date) AND sale_date <= $2::date AND status <> 'cancelled'`, p),
      q(`SELECT to_char(d::date, 'YYYY-MM-DD') AS day, COALESCE(SUM(s.total_amount),0) total, COUNT(s.id)::int count
         FROM generate_series($2::date - 6, $2::date, interval '1 day') d
         LEFT JOIN sales s ON s.company_id = $1 AND s.sale_date = d::date AND s.status <> 'cancelled'
         GROUP BY d ORDER BY d`, p),
      q(`SELECT pr.id, pr.name, pr.sku, SUM(si.quantity)::numeric units, SUM(si.total_amount)::numeric total
         FROM sales s JOIN sales_items si ON si.sale_id = s.id JOIN product_batches b ON b.id = si.batch_id JOIN products pr ON pr.id = b.product_id
         WHERE s.company_id = $1 AND s.sale_date >= date_trunc('month', $2::date) AND s.sale_date <= $2::date AND s.status <> 'cancelled'
         GROUP BY pr.id ORDER BY total DESC LIMIT 5`, p),
      q(`SELECT COUNT(*) FILTER (WHERE status = 'open')::int open,
                COUNT(*) FILTER (WHERE status = 'open' AND shift_ends_at IS NOT NULL AND shift_ends_at <= now())::int expired,
                COALESCE(SUM(difference) FILTER (WHERE status = 'closed' AND (closed_at AT TIME ZONE (SELECT timezone FROM companies WHERE id = $1))::date = $2::date), 0) differences_today,
                COUNT(*) FILTER (WHERE status = 'closed' AND difference <> 0 AND (closed_at AT TIME ZONE (SELECT timezone FROM companies WHERE id = $1))::date = $2::date)::int with_difference_today
         FROM cash_sessions WHERE company_id = $1`, p),
      q(`SELECT COALESCE(SUM(GREATEST(s.total_amount - COALESCE(pp.paid,0), 0)),0) total,
                COALESCE(SUM(GREATEST(s.total_amount - COALESCE(pp.paid,0), 0)) FILTER (WHERE s.sale_date < $2::date), 0) overdue,
                COUNT(DISTINCT s.customer_id) FILTER (WHERE s.total_amount - COALESCE(pp.paid,0) > 0.005)::int customers
         FROM sales s LEFT JOIN (SELECT sale_id, SUM(amount) paid FROM sale_payments GROUP BY sale_id) pp ON pp.sale_id = s.id
         WHERE s.company_id = $1 AND s.status <> 'cancelled' AND s.payment_status <> 'paid'`, p),
      q(`WITH stock AS (
           SELECT pr.id, pr.min_stock, COALESCE(SUM(i.quantity) FILTER (WHERE i.stock_status = 'available'), 0) available,
                  COALESCE(SUM(i.quantity * b.unit_cost), 0) value
           FROM products pr
           LEFT JOIN product_batches b ON b.product_id = pr.id
           LEFT JOIN inventory i ON i.batch_id = b.id AND i.quantity > 0
             AND EXISTS (SELECT 1 FROM warehouses w WHERE w.id = i.warehouse_id AND w.company_id = $1 AND w.type = 'physical')
           WHERE pr.company_id = $1 AND pr.archived_at IS NULL AND pr.is_active
           GROUP BY pr.id)
         SELECT COALESCE(SUM(value),0) value, COUNT(*)::int products,
                COUNT(*) FILTER (WHERE available <= 0)::int out_of_stock,
                COUNT(*) FILTER (WHERE available > 0 AND available <= COALESCE(min_stock, 0))::int low_stock
         FROM stock`),
      q(`SELECT pr.name, b.batch_number, to_char(b.expiration_date, 'YYYY-MM-DD') expiration_date, SUM(i.quantity)::numeric quantity
         FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN products pr ON pr.id = b.product_id JOIN warehouses w ON w.id = i.warehouse_id
         WHERE w.company_id = $1 AND w.type = 'physical' AND i.quantity > 0 AND b.expiration_date <= $2::date + 60 AND b.expiration_date < '2099-01-01'
         GROUP BY pr.name, b.batch_number, b.expiration_date ORDER BY b.expiration_date LIMIT 6`, p),
      q(`SELECT i.id, i.bl_number, i.tracking_number, i.status, to_char(i.estimated_arrival, 'YYYY-MM-DD') estimated_arrival, i.total_cost, i.country, s.name supplier_name,
                (SELECT COALESCE(SUM(expected_quantity - received_quantity),0) FROM import_items ii WHERE ii.import_id = i.id)::numeric pending_units
         FROM imports i JOIN suppliers s ON s.id = i.supplier_id
         WHERE i.company_id = $1 AND i.status NOT IN ('CANCELED', 'WAREHOUSE')
         ORDER BY i.estimated_arrival NULLS LAST LIMIT 5`),
      q(`SELECT COALESCE(SUM(iva_cost),0) iva FROM imports WHERE company_id = $1 AND status <> 'CANCELED'
         AND import_date >= date_trunc('month', $2::date) AND import_date <= $2::date`, p),
      q(`SELECT
           (SELECT COUNT(*)::int FROM products p WHERE p.company_id = $1 AND p.archived_at IS NULL AND p.is_active AND COALESCE(p.sale_price, p.price, 0) <= 0) products_no_price,
           (SELECT COUNT(*)::int FROM products p LEFT JOIN iva_tariffs t ON t.code = p.iva_code
              WHERE p.company_id = $1 AND p.archived_at IS NULL AND p.is_active AND (p.iva_code IS NULL OR NOT COALESCE(t.is_active, false))) products_iva_invalid,
           (SELECT COUNT(*)::int FROM customers c WHERE c.company_id = $1 AND c.is_active AND c.identification_type = 'RUC' AND COALESCE(c.email, '') = '') customers_ruc_no_email,
           (SELECT COUNT(DISTINCT u.id)::int FROM users u
              JOIN company_memberships m ON m.user_id = u.id AND m.company_id = $1 AND m.is_active
              JOIN company_user_roles ur ON ur.user_id = u.id AND ur.company_id = $1 AND ur.role_key = 'cajero'
              WHERE u.is_active AND NOT EXISTS (SELECT 1 FROM pos_cashier_assignments a WHERE a.company_id = $1 AND a.user_id = u.id)) cashiers_without_register,
           (SELECT COUNT(*)::int FROM customer_credit_requests r WHERE r.company_id = $1 AND r.status = 'pending') credit_requests_pending,
           (SELECT (COALESCE(tax_id, '') = '' OR COALESCE(main_address, '') = '' OR COALESCE(email, '') = '') FROM companies WHERE id = $1) company_incomplete`),
    ]);

    const monthNet = num(salesMonth.rows[0].net);
    return {
      today,
      sales: {
        today: { count: salesToday.rows[0].count, total: num(salesToday.rows[0].total), tax: num(salesToday.rows[0].tax) },
        yesterday_total: num(salesYesterday.rows[0].total),
        month: {
          count: salesMonth.rows[0].count,
          total: num(salesMonth.rows[0].total),
          tax: num(salesMonth.rows[0].tax),
          net: monthNet,
          margin: num(salesMonth.rows[0].margin),
          margin_percent: monthNet > 0 ? Math.round((num(salesMonth.rows[0].margin) / monthNet) * 1000) / 10 : null,
        },
        last7: last7.rows.map((r) => ({ day: r.day, total: num(r.total), count: r.count })),
        top_products: topProducts.rows.map((r) => ({ ...r, units: num(r.units), total: num(r.total) })),
      },
      cash: {
        open: cash.rows[0].open,
        expired: cash.rows[0].expired,
        differences_today: num(cash.rows[0].differences_today),
        with_difference_today: cash.rows[0].with_difference_today,
      },
      receivables: { total: num(receivables.rows[0].total), overdue: num(receivables.rows[0].overdue), customers: receivables.rows[0].customers },
      inventory: {
        value: num(inventory.rows[0].value),
        products: inventory.rows[0].products,
        out_of_stock: inventory.rows[0].out_of_stock,
        low_stock: inventory.rows[0].low_stock,
        expiring: expiring.rows.map((r) => ({ ...r, quantity: num(r.quantity) })),
      },
      imports: {
        in_transit: imports.rows.map((r) => ({ ...r, total_cost: num(r.total_cost), pending_units: num(r.pending_units) })),
        iva_credit_month: num(importIva.rows[0].iva),
      },
      alerts: alerts.rows[0],
    };
  }
}

@Controller('api/dashboard')
export class DashboardOverviewController {
  constructor(private readonly service: DashboardOverviewService) {}

  @Get('overview') @Permissions('dashboard.read')
  overview(@Req() req: any) {
    return this.service.overview(req.user.company_id);
  }
}
