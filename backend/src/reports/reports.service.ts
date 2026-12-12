import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

/*
 * Reportes (D46, 2026-12-06, aprobado por el propietario).
 * Una pantalla con cuatro secciones; cada una pide «Ver reportes» y además el permiso del área,
 * así nadie ve aquí lo que no ve en su pantalla:
 *   - Ventas (sales.read): por día, mes, producto, categoría, vendedor, cliente o local; sin IVA,
 *     descontadas las devoluciones, con el costo real de cada lote y el margen.
 *   - Inventario (inventory.read): valorizado a costo, sin movimiento, por vencer y bajo el mínimo.
 *   - Compras (suppliers.read o imports.read): compras nacionales e importaciones del período.
 *   - Cuentas (finance.read): por pagar y por cobrar, por antigüedad.
 * Reemplaza los reportes anteriores, que ninguna pantalla usaba y leían tablas ya retiradas.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => Number(v ?? 0) || 0;
const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
const RETURN_DAY = `(r.created_at AT TIME ZONE 'America/Guayaquil')::date`;

export const SECTIONS = {
  sales: ['sales.read'],
  inventory: ['inventory.read'],
  purchases: ['suppliers.read', 'imports.read'],
  accounts: ['finance.read'],
  pos: ['pos.reports'],
} as const;
export type Section = keyof typeof SECTIONS;

/** Cómo agrupar las ventas. `day` recibe la fecha de la venta o de la devolución. */
const SALES_GROUPS: Record<string, { label: string; key: (day: string) => string; name: (day: string) => string; code?: string }> = {
  day: { label: 'Día', key: (d) => `${d}::text`, name: (d) => `to_char(${d}, 'DD/MM/YYYY')` },
  month: { label: 'Mes', key: (d) => `to_char(${d}, 'YYYY-MM')`, name: (d) => `to_char(${d}, 'MM/YYYY')` },
  product: { label: 'Producto', key: () => 'p.id::text', name: () => 'p.name', code: 'p.sku' },
  category: { label: 'Categoría', key: () => `COALESCE(pc.id::text, NULLIF(btrim(p.category), ''), 'none')`, name: () => `COALESCE(pc.name, NULLIF(btrim(p.category), ''), 'Sin categoría')` },
  seller: { label: 'Vendedor', key: () => `COALESCE(COALESCE(s.seller_id, s.user_id)::text, 'none')`, name: () => `COALESCE(u.full_name, u.username, 'Sin vendedor')` },
  customer: { label: 'Cliente', key: () => `COALESCE(s.customer_id::text, 'none')`, name: () => `COALESCE(NULLIF(c.business_name, ''), c.name, 'Consumidor final')`, code: 'c.identification_number' },
  branch: { label: 'Local', key: () => `COALESCE(s.branch_id::text, 'none')`, name: () => `COALESCE(br.name, 'Sin local')` },
};
const SALES_JOINS = `JOIN products p ON p.id = b.product_id
  LEFT JOIN product_categories pc ON pc.id = p.category_id
  LEFT JOIN users u ON u.id = COALESCE(s.seller_id, s.user_id)
  LEFT JOIN customers c ON c.id = s.customer_id
  LEFT JOIN branches br ON br.id = s.branch_id`;

const PAYMENT_LABELS: Record<string, string> = {
  cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia', deposit: 'Depósito', mobile_payment: 'Pago móvil', cheque: 'Cheque', other: 'Otro', credit_note: 'Nota de crédito',
};

@Injectable()
export class ReportsService {
  constructor(private readonly db: DatabaseService) {}

  /** Secciones que el usuario puede ver (además de «Ver reportes»). */
  async access(companyId: string, userId: string) {
    const keys = new Set(
      (await this.db.query(
        `SELECT DISTINCT rp.permission_key FROM company_user_roles ur
         JOIN role_permissions rp ON rp.company_id = ur.company_id AND rp.role = ur.role_key AND rp.allowed
         WHERE ur.user_id = $1 AND ur.company_id = $2`,
        [userId, companyId],
      )).rows.map((r) => r.permission_key as string),
    );
    return Object.fromEntries(Object.entries(SECTIONS).map(([s, need]) => [s, need.some((k) => keys.has(k))])) as Record<Section, boolean>;
  }

  async assertSection(companyId: string, userId: string, section: Section) {
    if (!(await this.access(companyId, userId))[section]) throw new ForbiddenException('No tienes permiso para ver esta sección de reportes.');
  }

  private period(q: any) {
    const today = todayEc();
    const from = DATE.test(String(q?.from ?? '')) ? String(q.from) : `${today.slice(0, 8)}01`;
    const to = DATE.test(String(q?.to ?? '')) ? String(q.to) : today;
    if (to < from) throw new BadRequestException('La fecha final es anterior a la inicial.');
    return { from, to, today };
  }

  async filters(companyId: string) {
    const [branches, warehouses, categories] = await Promise.all([
      this.db.query('SELECT id, name FROM branches WHERE company_id = $1 ORDER BY name', [companyId]),
      this.db.query('SELECT id, name FROM warehouses WHERE company_id = $1 AND is_active ORDER BY name', [companyId]),
      this.db.query('SELECT id, name FROM product_categories WHERE company_id = $1 AND is_active ORDER BY name', [companyId]),
    ]);
    return { branches: branches.rows, warehouses: warehouses.rows, categories: categories.rows };
  }

  // ─── Ventas ──────────────────────────────────────────────────────────────
  async sales(companyId: string, q: any) {
    const { from, to } = this.period(q);
    const groupBy = SALES_GROUPS[q?.group] ? String(q.group) : 'product';
    const g = SALES_GROUPS[groupBy];
    const params: unknown[] = [companyId, from, to];
    let branch = '';
    if (q?.branch_id) {
      if (!UUID.test(String(q.branch_id))) throw new BadRequestException('Local no válido.');
      params.push(q.branch_id);
      branch = ` AND s.branch_id = $${params.length}`;
    }
    const code = g.code ? `${g.code}` : 'NULL::text';
    const [sold, returned, payments] = await Promise.all([
      this.db.query(
        `SELECT ${g.key('s.sale_date')} k, ${g.name('s.sale_date')} label, ${code} code,
                COUNT(DISTINCT s.id)::int sales, COALESCE(SUM(si.quantity), 0)::int units,
                COALESCE(SUM(si.total_amount * (1 - COALESCE(s.discount, 0) / 100)), 0) net,
                COALESCE(SUM(si.quantity * COALESCE(b.unit_cost, 0)), 0) cost
         FROM sales_items si JOIN sales s ON s.id = si.sale_id JOIN product_batches b ON b.id = si.batch_id ${SALES_JOINS}
         WHERE s.company_id = $1 AND s.status = 'completed' AND s.sale_date BETWEEN $2 AND $3${branch}
         GROUP BY 1, 2, 3`, params),
      // Devoluciones de clientes en el período: su parte sin IVA (proporcional a la venta) y su costo.
      this.db.query(
        `SELECT ${g.key(RETURN_DAY)} k, ${g.name(RETURN_DAY)} label, ${code} code,
                COALESCE(SUM(ri.quantity), 0)::int units,
                COALESCE(SUM(CASE WHEN s.total_amount > 0 THEN COALESCE(ri.refund_amount, 0) * (s.total_amount - s.tax) / s.total_amount ELSE 0 END), 0) net,
                COALESCE(SUM(ri.quantity * COALESCE(b.unit_cost, 0)), 0) cost
         FROM return_items ri JOIN returns r ON r.id = ri.return_id JOIN sales s ON s.id = r.sale_id
         JOIN product_batches b ON b.id = ri.batch_id ${SALES_JOINS}
         WHERE r.company_id = $1 AND r.direction = 'customer' AND ${RETURN_DAY} BETWEEN $2 AND $3${branch}
         GROUP BY 1, 2, 3`, params),
      this.db.query(
        `SELECT COALESCE(pm.name, sp.method) method, sp.method kind, COALESCE(SUM(sp.amount), 0) total, COUNT(DISTINCT s.id)::int sales
         FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id LEFT JOIN payment_methods pm ON pm.id = sp.payment_method_id
         WHERE s.company_id = $1 AND s.status = 'completed' AND s.sale_date BETWEEN $2 AND $3${branch}
         GROUP BY 1, 2 ORDER BY 3 DESC`, params),
    ]);

    const rows = new Map<string, { key: string; label: string; code: string | null; sales: number; units: number; gross: number; returns: number; net: number; cost: number }>();
    const row = (r: any) => {
      let x = rows.get(r.k);
      if (!x) rows.set(r.k, (x = { key: r.k, label: r.label, code: r.code ?? null, sales: 0, units: 0, gross: 0, returns: 0, net: 0, cost: 0 }));
      return x;
    };
    for (const r of sold.rows) {
      const x = row(r);
      x.sales += r.sales; x.units += r.units; x.gross += num(r.net); x.cost += num(r.cost);
    }
    for (const r of returned.rows) {
      const x = row(r);
      x.units -= r.units; x.returns += num(r.net); x.cost -= num(r.cost);
    }
    const list = [...rows.values()].map((x) => {
      const net = r2(x.gross - x.returns);
      const cost = r2(x.cost);
      const margin = r2(net - cost);
      return { ...x, gross: r2(x.gross), returns: r2(x.returns), net, cost, margin, margin_percent: net > 0 ? r2((margin / net) * 100) : 0 };
    });
    if (groupBy === 'day' || groupBy === 'month') list.sort((a, b) => a.key.localeCompare(b.key));
    else list.sort((a, b) => b.net - a.net);

    const t = list.reduce((acc, r) => ({ units: acc.units + r.units, gross: acc.gross + r.gross, returns: acc.returns + r.returns, net: acc.net + r.net, cost: acc.cost + r.cost }), { units: 0, gross: 0, returns: 0, net: 0, cost: 0 });
    const salesCount = (await this.db.query(
      `SELECT COUNT(*)::int n FROM sales s WHERE s.company_id = $1 AND s.status = 'completed' AND s.sale_date BETWEEN $2 AND $3${branch}`, params,
    )).rows[0].n as number;
    const net = r2(t.net);
    const margin = r2(net - t.cost);
    return {
      period: { from, to },
      group: groupBy,
      group_label: g.label,
      groups: Object.entries(SALES_GROUPS).map(([value, x]) => ({ value, label: x.label })),
      totals: {
        sales: salesCount, units: t.units, gross: r2(t.gross), returns: r2(t.returns), net, cost: r2(t.cost), margin,
        margin_percent: net > 0 ? r2((margin / net) * 100) : 0,
        average_ticket: salesCount ? r2(t.gross / salesCount) : 0,
      },
      payments: payments.rows.map((p) => ({ method: PAYMENT_LABELS[p.method] ?? p.method, total: r2(num(p.total)), sales: p.sales })),
      rows: list,
    };
  }

  // ─── Inventario ──────────────────────────────────────────────────────────
  async inventory(companyId: string, q: any) {
    const view = ['valued', 'no_movement', 'expiring', 'low_stock'].includes(q?.view) ? String(q.view) : 'valued';
    const today = todayEc();
    const params: unknown[] = [companyId];
    const where: string[] = [];
    if (q?.warehouse_id) {
      if (!UUID.test(String(q.warehouse_id))) throw new BadRequestException('Bodega no válida.');
      params.push(q.warehouse_id);
      where.push(`w.id = $${params.length}`);
    }
    if (q?.category_id) {
      if (!UUID.test(String(q.category_id))) throw new BadRequestException('Categoría no válida.');
      params.push(q.category_id);
      where.push(`p.category_id = $${params.length}`);
    }
    const extra = where.length ? ` AND ${where.join(' AND ')}` : '';
    const days = Math.min(Math.max(Math.floor(Number(q?.days) || (view === 'expiring' ? 60 : 90)), 1), 3650);

    if (view === 'expiring') {
      params.push(today, days);
      const rows = (await this.db.query(
        `SELECT p.id product_id, p.sku, p.name product, b.batch_number, b.expiration_date::text expiration_date, w.name warehouse,
                (b.expiration_date - $${params.length - 1}::date) days_left, SUM(i.quantity)::int units, SUM(i.quantity * COALESCE(b.unit_cost, 0)) value
         FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id AND w.company_id = $1
         JOIN product_batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id
         WHERE i.quantity > 0 AND p.has_expiry AND b.expiration_date < DATE '2099-01-01'
           AND b.expiration_date <= $${params.length - 1}::date + $${params.length}::int${extra}
         GROUP BY p.id, p.sku, p.name, b.id, b.batch_number, b.expiration_date, w.name
         ORDER BY b.expiration_date, p.name`, params)).rows;
      const list = rows.map((r) => ({ ...r, value: r2(num(r.value)) }));
      return { view, days, rows: list, totals: { units: list.reduce((s, r) => s + r.units, 0), value: r2(list.reduce((s, r) => s + r.value, 0)), expired: list.filter((r) => r.days_left < 0).length } };
    }

    if (view === 'low_stock') {
      const wh = q?.warehouse_id ? ` AND w.id = $${params.indexOf(q.warehouse_id) + 1}` : '';
      const cat = q?.category_id ? ` AND p.category_id = $${params.indexOf(q.category_id) + 1}` : '';
      const rows = (await this.db.query(
        `SELECT p.id product_id, p.sku, p.name product, COALESCE(pc.name, NULLIF(btrim(p.category), ''), 'Sin categoría') category,
                p.min_stock, COALESCE(st.units, 0)::int units
         FROM products p LEFT JOIN product_categories pc ON pc.id = p.category_id
         LEFT JOIN LATERAL (
           SELECT SUM(i.quantity) units FROM inventory i JOIN product_batches b ON b.id = i.batch_id
           JOIN warehouses w ON w.id = i.warehouse_id AND w.company_id = $1
           WHERE b.product_id = p.id AND i.quantity > 0${wh}
         ) st ON true
         WHERE p.company_id = $1 AND p.archived_at IS NULL AND COALESCE(p.min_stock, 0) > 0${cat}
           AND COALESCE(st.units, 0) < p.min_stock
         ORDER BY p.min_stock - COALESCE(st.units, 0) DESC, p.name`, params)).rows;
      const list = rows.map((r) => ({ ...r, missing: r.min_stock - r.units }));
      return { view, rows: list, totals: { products: list.length, missing: list.reduce((s, r) => s + r.missing, 0) } };
    }

    // Valorizado y sin movimiento: existencias por producto a costo de cada lote, con su última venta.
    params.push(today);
    const rows = (await this.db.query(
      `SELECT p.id product_id, p.sku, p.name product, COALESCE(pc.name, NULLIF(btrim(p.category), ''), 'Sin categoría') category,
              SUM(i.quantity)::int units, SUM(i.quantity * COALESCE(b.unit_cost, 0)) value,
              ls.last_sale::text last_sale, ($${params.length}::date - ls.last_sale) days_since_sale
       FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id AND w.company_id = $1
       JOIN product_batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id
       LEFT JOIN product_categories pc ON pc.id = p.category_id
       LEFT JOIN LATERAL (
         SELECT MAX(s.sale_date) last_sale FROM sales_items si JOIN sales s ON s.id = si.sale_id JOIN product_batches b2 ON b2.id = si.batch_id
         WHERE b2.product_id = p.id AND s.company_id = $1 AND s.status = 'completed'
       ) ls ON true
       WHERE i.quantity > 0${extra}
       GROUP BY p.id, p.sku, p.name, pc.name, p.category, ls.last_sale
       ORDER BY 6 DESC`, params)).rows;
    let list = rows.map((r) => ({ ...r, value: r2(num(r.value)), unit_cost: r.units ? r2(num(r.value) / r.units) : 0 }));
    if (view === 'no_movement') list = list.filter((r) => r.days_since_sale === null || r.days_since_sale >= days);
    return { view, days: view === 'no_movement' ? days : undefined, rows: list, totals: { products: list.length, units: list.reduce((s, r) => s + r.units, 0), value: r2(list.reduce((s, r) => s + r.value, 0)) } };
  }

  // ─── Compras e importaciones ─────────────────────────────────────────────
  async purchases(companyId: string, q: any) {
    const { from, to } = this.period(q);
    const groupBy = ['supplier', 'product', 'month'].includes(q?.group) ? String(q.group) : 'supplier';
    const keys: Record<string, { natKey: string; natName: string; impKey: string; impName: string; code: string }> = {
      supplier: { natKey: `COALESCE(g.supplier_id::text, 'none')`, natName: `COALESCE(s.name, 'Sin proveedor')`, impKey: `COALESCE(im.supplier_id::text, 'none')`, impName: `COALESCE(s.name, 'Sin proveedor')`, code: 's.tax_id' },
      product: { natKey: 'p.id::text', natName: 'p.name', impKey: 'p.id::text', impName: 'p.name', code: 'p.sku' },
      month: { natKey: `to_char(g.supplier_invoice_date, 'YYYY-MM')`, natName: `to_char(g.supplier_invoice_date, 'MM/YYYY')`, impKey: `to_char(im.import_date, 'YYYY-MM')`, impName: `to_char(im.import_date, 'MM/YYYY')`, code: 'NULL::text' },
    };
    const k = keys[groupBy];
    const p = [companyId, from, to];
    const [national, imported] = await Promise.all([
      this.db.query(
        `SELECT ${k.natKey} k, ${k.natName} label, ${k.code} code, COUNT(DISTINCT g.id)::int documents,
                COALESCE(SUM(gi.received_quantity), 0)::int units, COALESCE(SUM(gi.received_quantity * COALESCE(gi.unit_cost, 0)), 0) amount
         FROM goods_receipt_items gi JOIN goods_receipts g ON g.id = gi.receipt_id
         JOIN products p ON p.id = gi.product_id LEFT JOIN suppliers s ON s.id = g.supplier_id
         WHERE g.company_id = $1 AND g.source_type = 'purchase_order' AND g.status = 'closed' AND g.supplier_invoice_date BETWEEN $2 AND $3
         GROUP BY 1, 2, 3`, p),
      this.db.query(
        `SELECT ${k.impKey} k, ${k.impName} label, ${k.code} code, COUNT(DISTINCT im.id)::int documents,
                COALESCE(SUM(ii.expected_quantity), 0)::int units, COALESCE(SUM(ii.fob_amount), 0) fob, COALESCE(SUM(ii.landed_total), 0) landed
         FROM import_items ii JOIN imports im ON im.id = ii.import_id
         JOIN products p ON p.id = ii.product_id LEFT JOIN suppliers s ON s.id = im.supplier_id
         WHERE im.company_id = $1 AND upper(COALESCE(im.status, '')) <> 'CANCELED' AND im.import_date BETWEEN $2 AND $3
         GROUP BY 1, 2, 3`, p),
    ]);
    const rows = new Map<string, { key: string; label: string; code: string | null; national_documents: number; national_units: number; national: number; import_documents: number; import_units: number; import_fob: number; import_landed: number }>();
    const row = (r: any) => {
      let x = rows.get(r.k);
      if (!x) rows.set(r.k, (x = { key: r.k, label: r.label, code: r.code ?? null, national_documents: 0, national_units: 0, national: 0, import_documents: 0, import_units: 0, import_fob: 0, import_landed: 0 }));
      return x;
    };
    for (const r of national.rows) { const x = row(r); x.national_documents += r.documents; x.national_units += r.units; x.national += num(r.amount); }
    for (const r of imported.rows) { const x = row(r); x.import_documents += r.documents; x.import_units += r.units; x.import_fob += num(r.fob); x.import_landed += num(r.landed); }
    const list = [...rows.values()].map((x) => {
      const units = x.national_units + x.import_units;
      const total = r2(x.national + x.import_landed);
      return { ...x, national: r2(x.national), import_fob: r2(x.import_fob), import_landed: r2(x.import_landed), units, total, unit_cost: groupBy === 'product' && units ? r2(total / units) : null };
    });
    if (groupBy === 'month') list.sort((a, b) => a.key.localeCompare(b.key));
    else list.sort((a, b) => b.total - a.total);
    const sum = (f: (r: (typeof list)[number]) => number) => r2(list.reduce((s, r) => s + f(r), 0));
    const docs = await this.db.query(
      `SELECT (SELECT COUNT(*)::int FROM goods_receipts WHERE company_id = $1 AND source_type = 'purchase_order' AND status = 'closed' AND supplier_invoice_date BETWEEN $2 AND $3) national,
              (SELECT COUNT(*)::int FROM imports WHERE company_id = $1 AND upper(COALESCE(status, '')) <> 'CANCELED' AND import_date BETWEEN $2 AND $3) imports`, p);
    return {
      period: { from, to },
      group: groupBy,
      totals: { national_documents: docs.rows[0].national, import_documents: docs.rows[0].imports, national: sum((r) => r.national), import_fob: sum((r) => r.import_fob), import_landed: sum((r) => r.import_landed), total: sum((r) => r.total) },
      rows: list,
    };
  }

  // ─── Cuentas por pagar y por cobrar ──────────────────────────────────────
  async accounts(companyId: string) {
    const today = todayEc();
    const buckets = (due: string) => `
      COALESCE(SUM(balance) FILTER (WHERE ${due} >= $2::date), 0) current,
      COALESCE(SUM(balance) FILTER (WHERE ${due} < $2::date AND ${due} >= $2::date - 30), 0) d1_30,
      COALESCE(SUM(balance) FILTER (WHERE ${due} < $2::date - 30 AND ${due} >= $2::date - 60), 0) d31_60,
      COALESCE(SUM(balance) FILTER (WHERE ${due} < $2::date - 60), 0) d60_plus,
      COALESCE(SUM(balance), 0) total, COUNT(*)::int documents`;
    const [payables, receivables] = await Promise.all([
      this.db.query(
        `SELECT key, label, code, ${buckets('due_date')} FROM (
           SELECT COALESCE(p.supplier_id::text, p.supplier_name, 'none') key, COALESCE(s.name, p.supplier_name, 'Sin proveedor') label, s.tax_id code,
                  p.total - p.paid_amount balance, p.due_date
           FROM payables p LEFT JOIN suppliers s ON s.id = p.supplier_id
           WHERE p.company_id = $1 AND p.status IN ('open', 'partial')
         ) x GROUP BY 1, 2, 3 ORDER BY total DESC`, [companyId, today]),
      // Ventas a crédito con saldo (D47); vencen según los días de plazo del cliente.
      this.db.query(
        `SELECT key, label, code, ${buckets('due_date')} FROM (
           SELECT r.customer_id::text key, COALESCE(NULLIF(c.business_name, ''), c.name) label, c.identification_number code,
                  r.total - r.paid_amount balance, r.due_date
           FROM receivables r JOIN customers c ON c.id = r.customer_id
           WHERE r.company_id = $1 AND r.status IN ('open', 'partial')
         ) x GROUP BY 1, 2, 3 ORDER BY total DESC`, [companyId, today]),
    ]);
    const shape = (rows: any[]) => {
      const list = rows.map((r) => ({ key: r.key, label: r.label, code: r.code ?? null, documents: r.documents, current: r2(num(r.current)), d1_30: r2(num(r.d1_30)), d31_60: r2(num(r.d31_60)), d60_plus: r2(num(r.d60_plus)), total: r2(num(r.total)) }));
      const t = (f: 'current' | 'd1_30' | 'd31_60' | 'd60_plus' | 'total') => r2(list.reduce((s, r) => s + r[f], 0));
      return { rows: list, totals: { current: t('current'), d1_30: t('d1_30'), d31_60: t('d31_60'), d60_plus: t('d60_plus'), total: t('total'), documents: list.reduce((s, r) => s + r.documents, 0) } };
    };
    return { as_of: today, payables: shape(payables.rows), receivables: shape(receivables.rows) };
  }
}
