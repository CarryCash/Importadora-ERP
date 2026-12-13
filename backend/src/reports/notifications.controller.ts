import { Controller, Get, Injectable, Post, Req } from '@nestjs/common';
import { Permissions } from '../auth/permissions.decorator';
import { BackupsService } from '../backups/backups.service';
import { DatabaseService } from '../database/database.service';

/*
 * Notificaciones del ERP y del negocio (2026-11-30).
 *   - Pendientes: situaciones que requieren atención mientras no se resuelvan.
 *   - Actividad: lo que pasó en los últimos 7 días (ventas anuladas, cierres con diferencia,
 *     descuentos autorizados, cambios de precios, tasas y empresa, clientes e importaciones…).
 * Se calculan desde los datos; cada usuario guarda hasta cuándo vio la actividad.
 */

type Severity = 'danger' | 'warning' | 'info' | 'success';

interface Pending { id: string; severity: Severity; title: string; detail?: string; href: string }
interface Activity { id: string; at: string; severity: Severity; title: string; detail?: string | null; href: string; actor?: string | null }

const money = (v: unknown) => `$${(Number(v) || 0).toLocaleString('es-EC', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const AUDIT_ACTIONS: Record<string, { title: string; href: string; severity: Severity }> = {
  'pos.auth': { title: 'Descuento autorizado por un supervisor', href: '/cash-registers', severity: 'warning' },
  'pos.assign': { title: 'Cambio de caja asignada a un cajero', href: '/cash-registers', severity: 'info' },
  'pos.hours': { title: 'Cambio de horas de turno de un cajero', href: '/cash-registers', severity: 'info' },
  'pos.settings': { title: 'Cambio de parámetros del POS', href: '/cash-registers', severity: 'info' },
  'pos.auth_fail': { title: 'Clave de supervisor incorrecta en una caja', href: '/cash-registers', severity: 'danger' },
  'product.bulkprc': { title: 'Cambio masivo de precios', href: '/products', severity: 'warning' },
  'product.bulkiva': { title: 'Cambio masivo de tarifa de IVA', href: '/products', severity: 'warning' },
  'iva.update': { title: 'Cambio en una tarifa de IVA', href: '/tax', severity: 'warning' },
  'tax.create': { title: 'Nuevo valor de parámetro tributario', href: '/tax', severity: 'warning' },
  'tax.update': { title: 'Cambio de parámetro tributario', href: '/tax', severity: 'warning' },
  'tax.delete': { title: 'Parámetro tributario eliminado', href: '/tax', severity: 'warning' },
  'company.update': { title: 'Cambio en los datos de la empresa', href: '/company', severity: 'info' },
  'branch.create': { title: 'Nueva sucursal', href: '/company', severity: 'info' },
  'branch.update': { title: 'Cambio en una sucursal', href: '/company', severity: 'info' },
  'paymethod.new': { title: 'Nueva forma de pago', href: '/company', severity: 'info' },
  'paymethod.edit': { title: 'Cambio en una forma de pago', href: '/company', severity: 'info' },
  'paymethod.del': { title: 'Forma de pago eliminada', href: '/company', severity: 'info' },
};

function auditDetail(action: string, changes: any): string | null {
  if (!changes || typeof changes !== 'object') return null;
  switch (action) {
    case 'pos.auth': return changes.max_percent ? `Hasta ${changes.max_percent} %` : null;
    case 'pos.force_close': return changes.reason ?? changes.notes ?? null;
    case 'pos.hours': return changes.shift_hours ? `${changes.shift_hours} h por turno` : 'Vuelve a las horas de la empresa';
    case 'product.bulkprc': return changes.mode === 'margin' ? `Margen ${changes.margin} % · ${changes.count} productos` : `${changes.percent > 0 ? '+' : ''}${changes.percent} % · ${changes.count} productos`;
    case 'product.bulkiva': return `${changes.count} productos a la tarifa ${changes.to}`;
    case 'iva.update': return [changes.code && `Código ${changes.code}`, changes.rate !== undefined && `${changes.rate} %`, changes.is_active === false && 'desactivada'].filter(Boolean).join(' · ') || null;
    case 'tax.create':
    case 'tax.update': return [changes.code, changes.value !== undefined && `${changes.value} %`, changes.valid_from && `desde ${changes.valid_from}`].filter(Boolean).join(' · ') || null;
    case 'branch.create':
    case 'branch.update': return [changes.name, changes.establishment_code && `establecimiento ${changes.establishment_code}`, changes.is_active === false && 'desactivada'].filter(Boolean).join(' · ') || null;
    case 'paymethod.new':
    case 'paymethod.edit': return [changes.name, changes.is_active === false && 'desactivada'].filter(Boolean).join(' · ') || null;
    default: return null;
  }
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly backups: BackupsService,
  ) {}

  async list(companyId: string, userId: string) {
    const q = (sql: string, params: unknown[] = [companyId]) => this.db.query(sql, params);
    const today = (await q(`SELECT to_char((now() AT TIME ZONE COALESCE(timezone, 'America/Guayaquil'))::date, 'YYYY-MM-DD') d FROM companies WHERE id = $1`)).rows[0]?.d;
    const state = await q('SELECT last_seen_at FROM user_notification_state WHERE company_id = $1 AND user_id = $2', [companyId, userId]);
    const lastSeen: Date | null = state.rows[0]?.last_seen_at ?? null;

    const [counts, expiredShifts, expiring, imports, overdue, lowStock, voided, closures, credit, customers, importsNew, audit] = await Promise.all([
      q(`SELECT
           (SELECT COUNT(*)::int FROM products p LEFT JOIN iva_tariffs t ON t.code = p.iva_code WHERE p.company_id = $1 AND p.archived_at IS NULL AND p.is_active AND (p.iva_code IS NULL OR NOT COALESCE(t.is_active, false))) iva_invalid,
           (SELECT COUNT(*)::int FROM products p WHERE p.company_id = $1 AND p.archived_at IS NULL AND p.is_active AND COALESCE(p.sale_price, p.price, 0) <= 0) no_price,
           (SELECT COUNT(*)::int FROM customer_credit_requests r WHERE r.company_id = $1 AND r.status = 'pending') credit_pending,
           (SELECT COUNT(*)::int FROM customers c WHERE c.company_id = $1 AND c.is_active AND c.identification_type = 'RUC' AND COALESCE(c.email, '') = '') ruc_no_email,
           (SELECT COUNT(DISTINCT u.id)::int FROM users u JOIN company_memberships m ON m.user_id = u.id AND m.company_id = $1 AND m.is_active
              JOIN company_user_roles ur ON ur.user_id = u.id AND ur.company_id = $1 AND ur.role_key = 'cajero'
              WHERE u.is_active AND NOT EXISTS (SELECT 1 FROM pos_cashier_assignments a WHERE a.company_id = $1 AND a.user_id = u.id)) cashiers_no_register,
           (SELECT (COALESCE(tax_id, '') = '' OR COALESCE(main_address, '') = '' OR COALESCE(email, '') = '') FROM companies WHERE id = $1) company_incomplete`),
      q(`SELECT s.id, t.code, u.full_name, s.shift_ends_at FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id LEFT JOIN users u ON u.id = s.cashier_id
         WHERE s.company_id = $1 AND s.status = 'open' AND s.shift_ends_at <= now() ORDER BY s.shift_ends_at`),
      q(`SELECT pr.name, b.batch_number, b.expiration_date - $2::date days, SUM(i.quantity)::numeric qty
         FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN products pr ON pr.id = b.product_id JOIN warehouses w ON w.id = i.warehouse_id
         WHERE w.company_id = $1 AND w.type = 'physical' AND i.quantity > 0 AND b.expiration_date <= $2::date + 15
         GROUP BY pr.name, b.batch_number, b.expiration_date ORDER BY b.expiration_date LIMIT 5`, [companyId, today]),
      q(`SELECT i.id, s.name supplier, i.bl_number, i.estimated_arrival - $2::date days FROM imports i JOIN suppliers s ON s.id = i.supplier_id
         WHERE i.company_id = $1 AND i.status NOT IN ('CANCELED', 'WAREHOUSE') AND i.estimated_arrival IS NOT NULL AND i.estimated_arrival <= $2::date + 2
         ORDER BY i.estimated_arrival LIMIT 5`, [companyId, today]),
      q(`SELECT COUNT(DISTINCT s.customer_id)::int customers, COALESCE(SUM(GREATEST(s.total_amount - COALESCE(pp.paid, 0), 0)), 0) amount
         FROM sales s LEFT JOIN (SELECT sale_id, SUM(amount) paid FROM sale_payments GROUP BY sale_id) pp ON pp.sale_id = s.id
         WHERE s.company_id = $1 AND s.status <> 'cancelled' AND s.payment_status <> 'paid' AND s.sale_date < $2::date`, [companyId, today]),
      q(`SELECT COUNT(*)::int n FROM (
           SELECT pr.id, pr.min_stock, COALESCE(SUM(i.quantity) FILTER (WHERE i.stock_status = 'available'), 0) available
           FROM products pr LEFT JOIN product_batches b ON b.product_id = pr.id LEFT JOIN inventory i ON i.batch_id = b.id
           WHERE pr.company_id = $1 AND pr.archived_at IS NULL AND pr.is_active AND COALESCE(pr.min_stock, 0) > 0
           GROUP BY pr.id) x WHERE available <= min_stock`),
      // ── Actividad de los últimos 7 días ──
      q(`SELECT s.id, s.voided_at at, s.sale_number, s.total_amount, s.void_reason, u.full_name actor FROM sales s LEFT JOIN users u ON u.id = s.voided_by
         WHERE s.company_id = $1 AND s.voided_at > now() - interval '7 days' ORDER BY s.voided_at DESC LIMIT 20`),
      q(`SELECT s.id, s.closed_at at, s.difference, s.forced_close, s.z_number, t.code, u.full_name cashier, cu.full_name actor
         FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id LEFT JOIN users u ON u.id = s.cashier_id LEFT JOIN users cu ON cu.id = s.closed_by
         WHERE s.company_id = $1 AND s.status = 'closed' AND s.closed_at > now() - interval '7 days' ORDER BY s.closed_at DESC LIMIT 30`),
      q(`SELECT r.id, COALESCE(r.reviewed_at, r.requested_at) at, r.status, r.requested_limit, r.requested_terms, c.name customer, c.id customer_id,
                COALESCE(ru.full_name, qu.full_name) actor
         FROM customer_credit_requests r JOIN customers c ON c.id = r.customer_id LEFT JOIN users qu ON qu.id = r.requested_by LEFT JOIN users ru ON ru.id = r.reviewed_by
         WHERE r.company_id = $1 AND COALESCE(r.reviewed_at, r.requested_at) > now() - interval '7 days' ORDER BY at DESC LIMIT 20`),
      q(`SELECT c.id, (c.created_at AT TIME ZONE 'UTC') at, c.name, c.identification_number FROM customers c
         WHERE c.company_id = $1 AND c.created_at > (now() AT TIME ZONE 'UTC') - interval '7 days' ORDER BY c.created_at DESC LIMIT 20`),
      q(`SELECT i.id, (i.created_at AT TIME ZONE 'UTC') created, (i.updated_at AT TIME ZONE 'UTC') updated, i.status, i.bl_number, i.total_cost, s.name supplier
         FROM imports i JOIN suppliers s ON s.id = i.supplier_id
         WHERE i.company_id = $1 AND GREATEST(i.created_at, COALESCE(i.updated_at, i.created_at)) > (now() AT TIME ZONE 'UTC') - interval '7 days'
         ORDER BY GREATEST(i.created_at, COALESCE(i.updated_at, i.created_at)) DESC LIMIT 20`),
      q(`SELECT a.id, a.created_at at, a.action, a.changes, u.full_name actor FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.company_id = $1 AND a.created_at > now() - interval '7 days' AND a.action = ANY($2::text[]) ORDER BY a.created_at DESC LIMIT 60`,
        [companyId, Object.keys(AUDIT_ACTIONS)]),
    ]);

    // ── Pendientes ──
    const c = counts.rows[0];
    const pending: Pending[] = [];
    for (const s of expiredShifts.rows) {
      pending.push({ id: `shift-${s.id}`, severity: 'danger', title: `Turno vencido sin cerrar en ${s.code}`, detail: `${s.full_name ?? 'Cajero'} debía cerrar su caja.`, href: '/cash-registers' });
    }
    for (const i of imports.rows) {
      const days = Number(i.days);
      pending.push({
        id: `import-${i.id}`,
        severity: days < 0 ? 'danger' : 'info',
        title: days < 0 ? `Importación atrasada ${-days} días` : days === 0 ? 'Importación llega hoy' : `Importación llega en ${days} días`,
        detail: `${i.supplier}${i.bl_number ? ` · BL ${i.bl_number}` : ''}. Prepara la recepción.`,
        href: `/imports/${i.id}`,
      });
    }
    for (const l of expiring.rows) {
      const days = Number(l.days);
      pending.push({ id: `lot-${l.name}-${l.batch_number}`, severity: days <= 0 ? 'danger' : 'warning', title: days <= 0 ? `Lote vencido: ${l.name}` : `Lote vence en ${days} días: ${l.name}`, detail: `Lote ${l.batch_number} · ${Number(l.qty)} unidades en bodega.`, href: '/inventory' });
    }
    if (Number(overdue.rows[0].amount) > 0) pending.push({ id: 'receivables-overdue', severity: 'danger', title: `${money(overdue.rows[0].amount)} vencidos por cobrar`, detail: `${overdue.rows[0].customers} clientes con facturas vencidas.`, href: '/customers' });
    if (c.credit_pending) pending.push({ id: 'credit-pending', severity: 'warning', title: `${c.credit_pending} solicitudes de crédito por aprobar`, href: '/customers' });
    if (Number(lowStock.rows[0].n)) pending.push({ id: 'low-stock', severity: 'warning', title: `${lowStock.rows[0].n} productos bajo el stock mínimo`, detail: 'Revisa compras o importaciones.', href: '/products' });
    if (c.iva_invalid) pending.push({ id: 'iva-invalid', severity: 'warning', title: `${c.iva_invalid} productos con IVA no vigente`, detail: 'Corrígelos en Productos → Corregir IVA no vigente.', href: '/products' });
    if (c.no_price) pending.push({ id: 'no-price', severity: 'warning', title: `${c.no_price} productos activos sin precio`, href: '/products' });
    if (c.cashiers_no_register) pending.push({ id: 'cashiers', severity: 'info', title: `${c.cashiers_no_register} cajeros sin caja asignada`, href: '/cash-registers' });
    if (c.ruc_no_email) pending.push({ id: 'ruc-email', severity: 'info', title: `${c.ruc_no_email} clientes con RUC sin correo`, detail: 'Sin correo no les llegará la factura electrónica.', href: '/customers' });
    if (c.company_incomplete) pending.push({ id: 'company', severity: 'info', title: 'Completa los datos tributarios de la empresa', href: '/company' });
    // Copias de seguridad (D88): solo las ve quien puede administrarlas.
    const isAdmin = (
      await q(
        `SELECT 1 FROM users u WHERE u.id = $2 AND (u.role IN ('admin', 'erp_admin')
            OR EXISTS (SELECT 1 FROM company_user_roles r WHERE r.company_id = $1 AND r.user_id = u.id AND r.role_key IN ('admin', 'erp_admin')))`,
        [companyId, userId],
      )
    ).rowCount;
    if (isAdmin) {
      for (const a of await this.backups.alerts()) pending.unshift({ id: a.id, severity: a.severity, title: a.title, detail: a.detail, href: '/settings?tab=backups' });
    }

    // ── Actividad ──
    const activity: Activity[] = [];
    for (const s of voided.rows) {
      activity.push({ id: `void-${s.id}`, at: s.at, severity: 'danger', title: `Venta ${s.sale_number} anulada (${money(s.total_amount)})`, detail: s.void_reason, href: '/cash-registers', actor: s.actor });
    }
    for (const s of closures.rows) {
      const diff = Number(s.difference ?? 0);
      activity.push({
        id: `close-${s.id}`,
        at: s.at,
        severity: s.forced_close ? 'danger' : diff !== 0 ? 'warning' : 'success',
        title: `${s.code} cerró turno${s.z_number ? ` (Z N.º ${s.z_number})` : ''}${diff !== 0 ? ` con ${diff > 0 ? 'sobrante' : 'faltante'} de ${money(Math.abs(diff))}` : ' cuadrada'}`,
        detail: `${s.cashier ?? 'Cajero'}${s.forced_close ? ' · cierre forzado' : ''}`,
        href: '/cash-registers',
        actor: s.actor,
      });
    }
    for (const r of credit.rows) {
      const label = r.status === 'pending' ? 'Solicitud de crédito' : r.status === 'approved' ? 'Crédito aprobado' : 'Crédito rechazado';
      activity.push({ id: `credit-${r.id}-${r.status}`, at: r.at, severity: r.status === 'pending' ? 'warning' : r.status === 'approved' ? 'success' : 'info', title: `${label}: ${r.customer}`, detail: `${money(r.requested_limit)} a ${r.requested_terms} días`, href: '/customers', actor: r.actor });
    }
    for (const cu of customers.rows) {
      activity.push({ id: `customer-${cu.id}`, at: cu.at, severity: 'info', title: `Nuevo cliente: ${cu.name}`, detail: cu.identification_number, href: '/customers' });
    }
    for (const i of importsNew.rows) {
      const received = i.status === 'WAREHOUSE';
      activity.push({
        id: `import-${i.id}-${i.status}`,
        at: received && i.updated ? i.updated : i.created,
        severity: received ? 'success' : 'info',
        title: received ? `Importación recibida: ${i.supplier}` : `Importación registrada: ${i.supplier}`,
        detail: `${i.bl_number ? `BL ${i.bl_number} · ` : ''}costo ${money(i.total_cost)}`,
        href: `/imports/${i.id}`,
      });
    }
    for (const a of audit.rows) {
      const meta = AUDIT_ACTIONS[a.action];
      if (!meta) continue;
      activity.push({ id: `audit-${a.id}`, at: a.at, severity: meta.severity, title: meta.title, detail: auditDetail(a.action, a.changes), href: meta.href, actor: a.actor });
    }
    activity.sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime());
    const items = activity.slice(0, 60).map((x) => ({ ...x, at: new Date(x.at).toISOString(), unread: !lastSeen || new Date(x.at) > new Date(lastSeen) }));

    return {
      pending,
      activity: items,
      unread_activity: items.filter((x) => x.unread).length,
      urgent: pending.filter((p) => p.severity === 'danger').length,
      last_seen_at: lastSeen,
    };
  }

  async markSeen(companyId: string, userId: string) {
    await this.db.query(
      `INSERT INTO user_notification_state(company_id, user_id, last_seen_at) VALUES ($1, $2, now())
       ON CONFLICT (company_id, user_id) DO UPDATE SET last_seen_at = now()`,
      [companyId, userId],
    );
    return { success: true };
  }
}

@Controller('api/notifications')
export class NotificationsController {
  constructor(private readonly service: NotificationsService) {}

  @Get() @Permissions('dashboard.read')
  list(@Req() req: any) {
    return this.service.list(req.user.company_id, req.user.sub);
  }

  @Post('seen') @Permissions('dashboard.read')
  seen(@Req() req: any) {
    return this.service.markSeen(req.user.company_id, req.user.sub);
  }
}
