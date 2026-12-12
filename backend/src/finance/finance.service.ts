import { releaseOperations } from '../pos/payment-details';
import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database/database.service';
import { addDays, refreshPayable, supplierCreditDays, upsertPayable, voidPayable } from './payables';
import { COLLECT_LABELS, collect, creditSalesEnabled, refreshReceivable } from './receivables';

/*
 * Finanzas, etapa 1 (D44, 2026-12-05, aprobado por el propietario).
 *   - Resumen de un período: ventas sin IVA, costo de ventas, margen, gastos, utilidad, IVA cobrado
 *     contra IVA pagado, lo que se debe y lo que se pagó.
 *   - Por pagar: deudas con proveedores (se crean solas desde compras, importaciones y gastos), sus
 *     pagos y la antigüedad (por vencer, vencido 1–30, 31–60, más de 60 días).
 *   - Gastos del negocio con proveedor, factura, IVA (crédito), categoría y centro de costo.
 * Etapa 2 (D47): Por cobrar. Ventas a crédito del POS (se encienden por empresa), cobros y antigüedad.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v: unknown) => Number(v ?? 0) || 0;

export const EXPENSE_CATEGORIES: Record<string, string> = {
  rent: 'Arriendo',
  utilities: 'Servicios básicos (luz, agua, internet, teléfono)',
  payroll: 'Sueldos y beneficios',
  professional: 'Honorarios profesionales',
  marketing: 'Publicidad y marketing',
  transport: 'Transporte y combustible',
  maintenance: 'Mantenimiento y reparaciones',
  supplies: 'Suministros de oficina',
  taxes: 'Impuestos, tasas y permisos',
  bank: 'Gastos bancarios',
  insurance: 'Seguros',
  other: 'Otros',
};
export const PAYMENT_METHODS: Record<string, string> = { transfer: 'Transferencia', cash: 'Efectivo', cheque: 'Cheque', card: 'Tarjeta', other: 'Otro' };
const SOURCE_LABEL: Record<string, string> = { purchase: 'Compra nacional', import: 'Importación', import_cost: 'Gasto de importación', import_customs: 'Liquidación aduanera', expense: 'Gasto', purchase_settlement: 'Liquidación de compra' };

/** Hoy en Ecuador. */
const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });

@Injectable()
export class FinanceService {
  constructor(private readonly db: DatabaseService, @Optional() private readonly accounting?: AccountingService) {}

  private period(q: any) {
    const today = todayEc();
    const from = DATE.test(String(q?.from ?? '')) ? String(q.from) : `${today.slice(0, 8)}01`;
    const to = DATE.test(String(q?.to ?? '')) ? String(q.to) : today;
    if (to < from) throw new BadRequestException('La fecha final es anterior a la inicial.');
    return { from, to, today };
  }

  // ─── Resumen ─────────────────────────────────────────────────────────────
  async summary(companyId: string, q: any) {
    const { from, to, today } = this.period(q);
    const p = [companyId, from, to];
    const [sales, returns, cogs, returnedCost, expenses, byCategory, ivaPurchases, payables, paid, receivables, collected] = await Promise.all([
      this.db.query(
        `SELECT COUNT(*)::int n, COALESCE(SUM(total_amount - tax), 0) base, COALESCE(SUM(tax), 0) tax, COALESCE(SUM(total_amount), 0) total
         FROM sales WHERE company_id = $1 AND status = 'completed' AND sale_date BETWEEN $2 AND $3`, p),
      // Devoluciones del período: su parte sin IVA según la venta original.
      this.db.query(
        `SELECT COALESCE(SUM(r.refund_amount), 0) total,
                COALESCE(SUM(CASE WHEN s.total_amount > 0 THEN r.refund_amount * (s.total_amount - s.tax) / s.total_amount ELSE 0 END), 0) base
         FROM returns r JOIN sales s ON s.id = r.sale_id
         WHERE r.company_id = $1 AND r.direction = 'customer' AND (r.created_at AT TIME ZONE 'America/Guayaquil')::date BETWEEN $2 AND $3`, p),
      this.db.query(
        `SELECT COALESCE(SUM(si.quantity * COALESCE(b.unit_cost, 0)), 0) v FROM sales_items si JOIN sales s ON s.id = si.sale_id JOIN product_batches b ON b.id = si.batch_id
         WHERE s.company_id = $1 AND s.status = 'completed' AND s.sale_date BETWEEN $2 AND $3`, p),
      this.db.query(
        `SELECT COALESCE(SUM(ri.quantity * COALESCE(b.unit_cost, 0)), 0) v FROM return_items ri JOIN returns r ON r.id = ri.return_id JOIN product_batches b ON b.id = ri.batch_id
         WHERE r.company_id = $1 AND r.direction = 'customer' AND (r.created_at AT TIME ZONE 'America/Guayaquil')::date BETWEEN $2 AND $3`, p),
      this.db.query(`SELECT COALESCE(SUM(amount), 0) base, COALESCE(SUM(iva_amount), 0) tax FROM expenses WHERE company_id = $1 AND voided_at IS NULL AND date BETWEEN $2 AND $3`, p),
      this.db.query(
        `SELECT category, COALESCE(SUM(amount), 0) total FROM expenses WHERE company_id = $1 AND voided_at IS NULL AND date BETWEEN $2 AND $3 GROUP BY category ORDER BY 2 DESC`, p),
      // IVA pagado en compras: facturas nacionales, importaciones (al pagar tributos o en la fecha del pedido), gastos de importación y del negocio.
      this.db.query(
        `SELECT
           COALESCE((SELECT SUM(supplier_invoice_tax) FROM goods_receipts WHERE company_id = $1 AND status = 'closed' AND supplier_invoice_date BETWEEN $2 AND $3), 0) purchases,
           COALESCE((SELECT SUM(iva_cost) FROM imports WHERE company_id = $1 AND upper(COALESCE(status, '')) <> 'CANCELED' AND COALESCE(taxes_paid_at, import_date) BETWEEN $2 AND $3), 0) imports,
           COALESCE((SELECT SUM(iva_amount) FROM import_costs WHERE company_id = $1 AND COALESCE(invoice_date, created_at::date) BETWEEN $2 AND $3), 0) import_costs,
           COALESCE((SELECT SUM(iva_amount) FROM expenses WHERE company_id = $1 AND voided_at IS NULL AND date BETWEEN $2 AND $3), 0) expenses`, p),
      this.db.query(
        `SELECT COALESCE(SUM(total - paid_amount), 0) open, COALESCE(SUM(total - paid_amount) FILTER (WHERE due_date < $2), 0) overdue,
                COALESCE(SUM(total - paid_amount) FILTER (WHERE due_date BETWEEN $2 AND $2::date + 7), 0) next7, COUNT(*)::int n
         FROM payables WHERE company_id = $1 AND status IN ('open', 'partial')`, [companyId, today]),
      this.db.query(`SELECT COALESCE(SUM(amount), 0) v FROM payable_payments WHERE company_id = $1 AND voided_at IS NULL AND payment_date BETWEEN $2 AND $3`, p),
      this.db.query(
        `SELECT COALESCE(SUM(total - paid_amount), 0) open, COALESCE(SUM(total - paid_amount) FILTER (WHERE due_date < $2), 0) overdue, COUNT(*)::int n
         FROM receivables WHERE company_id = $1 AND status IN ('open', 'partial')`, [companyId, today]),
      // Cobrado a clientes en el período (sin lo que bajaron las devoluciones).
      this.db.query(`SELECT COALESCE(SUM(amount), 0) v FROM receivable_payments WHERE company_id = $1 AND voided_at IS NULL AND method <> 'return' AND payment_date BETWEEN $2 AND $3`, p),
    ]);
    const s = sales.rows[0];
    const rt = returns.rows[0];
    const netSales = r2(num(s.base) - num(rt.base));
    const costOfSales = r2(num(cogs.rows[0].v) - num(returnedCost.rows[0].v));
    const margin = r2(netSales - costOfSales);
    const exp = expenses.rows[0];
    const iv = ivaPurchases.rows[0];
    const ivaSales = r2(num(s.tax) - (num(rt.total) - num(rt.base)));
    const ivaPaid = r2(num(iv.purchases) + num(iv.imports) + num(iv.import_costs) + num(iv.expenses));
    const pay = payables.rows[0];
    return {
      period: { from, to },
      sales: { count: s.n, gross: r2(num(s.base)), returns: r2(num(rt.base)), net: netSales, total_with_tax: r2(num(s.total)) },
      cost_of_sales: costOfSales,
      gross_margin: margin,
      margin_percent: netSales > 0 ? r2((margin / netSales) * 100) : 0,
      expenses: r2(num(exp.base)),
      expenses_by_category: byCategory.rows.map((r) => ({ category: r.category, label: EXPENSE_CATEGORIES[r.category] ?? r.category, total: r2(num(r.total)) })),
      net_profit: r2(margin - num(exp.base)),
      iva: {
        sales: ivaSales,
        purchases: ivaPaid,
        detail: { purchases: r2(num(iv.purchases)), imports: r2(num(iv.imports)), import_costs: r2(num(iv.import_costs)), expenses: r2(num(iv.expenses)) },
        balance: r2(ivaSales - ivaPaid),
      },
      payables: { open: r2(num(pay.open)), overdue: r2(num(pay.overdue)), next_7_days: r2(num(pay.next7)), documents: pay.n },
      paid_in_period: r2(num(paid.rows[0].v)),
      receivables: { open: r2(num(receivables.rows[0].open)), overdue: r2(num(receivables.rows[0].overdue)), documents: receivables.rows[0].n },
      collected_in_period: r2(num(collected.rows[0].v)),
      credit_sales: await creditSalesEnabled(this.db, companyId),
    };
  }

  // ─── Por cobrar (D47) ────────────────────────────────────────────────────
  async receivables(companyId: string, q: any) {
    const today = todayEc();
    const pageSize = Math.min(100, Math.max(10, Number(q?.pageSize) || 25));
    const page = Math.max(1, Math.floor(Number(q?.page) || 1));
    const params: unknown[] = [companyId, today];
    const where = ['r.company_id = $1'];
    const view = String(q?.view ?? 'open');
    if (view === 'open') where.push(`r.status IN ('open', 'partial')`);
    else if (view === 'overdue') where.push(`r.status IN ('open', 'partial') AND r.due_date < $2`);
    else if (view === 'paid') where.push(`r.status = 'paid'`);
    else if (view === 'void') where.push(`r.status = 'void'`);
    if (UUID.test(String(q?.customer_id ?? ''))) { params.push(q.customer_id); where.push(`r.customer_id = $${params.length}`); }
    const search = String(q?.search ?? '').trim();
    if (search) {
      params.push(`%${search.toLowerCase()}%`);
      where.push(`(lower(COALESCE(c.business_name, '') || ' ' || c.name) LIKE $${params.length} OR lower(COALESCE(c.identification_number, '')) LIKE $${params.length} OR lower(r.document_number) LIKE $${params.length})`);
    }
    const from = `FROM receivables r JOIN customers c ON c.id = r.customer_id WHERE ${where.join(' AND ')}`;
    const [rows, count, aging, byCustomer] = await Promise.all([
      this.db.query(
        `SELECT r.id, r.sale_id, r.document_number, r.document_date, r.due_date, r.total, r.paid_amount, r.total - r.paid_amount balance, r.status,
                r.customer_id, COALESCE(NULLIF(c.business_name, ''), c.name) customer, c.identification_number, ($2::date - r.due_date) days_overdue
         ${from} ORDER BY (r.status IN ('open', 'partial')) DESC, r.due_date, r.created_at LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        params,
      ),
      this.db.query(`SELECT COUNT(*)::int n, $2::date today ${from}`, params),
      this.db.query(
        `SELECT COALESCE(SUM(total - paid_amount) FILTER (WHERE due_date >= $2), 0) current,
                COALESCE(SUM(total - paid_amount) FILTER (WHERE $2::date - due_date BETWEEN 1 AND 30), 0) d30,
                COALESCE(SUM(total - paid_amount) FILTER (WHERE $2::date - due_date BETWEEN 31 AND 60), 0) d60,
                COALESCE(SUM(total - paid_amount) FILTER (WHERE $2::date - due_date > 60), 0) d60plus,
                COALESCE(SUM(total - paid_amount), 0) total
         FROM receivables WHERE company_id = $1 AND status IN ('open', 'partial')`,
        [companyId, today],
      ),
      this.db.query(
        `SELECT COALESCE(NULLIF(c.business_name, ''), c.name) customer, r.customer_id, COALESCE(c.credit_limit, 0) credit_limit,
                COALESCE(SUM(r.total - r.paid_amount), 0) balance, COALESCE(SUM(r.total - r.paid_amount) FILTER (WHERE r.due_date < $2), 0) overdue
         FROM receivables r JOIN customers c ON c.id = r.customer_id WHERE r.company_id = $1 AND r.status IN ('open', 'partial')
         GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 8`,
        [companyId, today],
      ),
    ]);
    const a = aging.rows[0];
    return {
      items: rows.rows.map((r) => ({ ...r, total: num(r.total), paid_amount: num(r.paid_amount), balance: r2(num(r.balance)) })),
      total: count.rows[0].n,
      page,
      pageSize,
      aging: { current: r2(num(a.current)), d30: r2(num(a.d30)), d60: r2(num(a.d60)), d60plus: r2(num(a.d60plus)), total: r2(num(a.total)) },
      by_customer: byCustomer.rows.map((r) => ({ ...r, credit_limit: num(r.credit_limit), balance: r2(num(r.balance)), overdue: r2(num(r.overdue)) })),
      methods: Object.fromEntries(Object.entries(COLLECT_LABELS).filter(([k]) => !['credit_note', 'return'].includes(k))),
      credit_sales: await creditSalesEnabled(this.db, companyId),
    };
  }

  async receivable(companyId: string, id: string) {
    const r = (await this.db.query(
      `SELECT r.*, r.total - r.paid_amount balance, COALESCE(NULLIF(c.business_name, ''), c.name) customer, c.identification_number, c.phone, c.email,
              s.total_amount sale_total, u.full_name authorized_by_name, cu.full_name created_by_name
       FROM receivables r JOIN customers c ON c.id = r.customer_id LEFT JOIN sales s ON s.id = r.sale_id
       LEFT JOIN users u ON u.id = r.authorized_by LEFT JOIN users cu ON cu.id = r.created_by
       WHERE r.id = $1 AND r.company_id = $2`,
      [id, companyId],
    )).rows[0];
    if (!r) throw new NotFoundException('Deuda no encontrada.');
    const payments = (await this.db.query(
      `SELECT p.id, p.payment_number, p.payment_date, p.amount, p.method, COALESCE(pm.name, p.method) method_name, p.reference, p.notes, p.created_at,
              p.voided_at, p.void_reason, (p.cash_session_id IS NOT NULL) at_register, u.full_name created_by
       FROM receivable_payments p LEFT JOIN payment_methods pm ON pm.id = p.payment_method_id LEFT JOIN users u ON u.id = p.created_by
       WHERE p.receivable_id = $1 ORDER BY p.payment_date, p.created_at`,
      [id],
    )).rows.map((p) => ({ ...p, amount: num(p.amount), method_label: COLLECT_LABELS[p.method] ?? p.method }));
    return { ...r, total: num(r.total), paid_amount: num(r.paid_amount), balance: r2(num(r.balance)), sale_total: num(r.sale_total), payments, methods: Object.fromEntries(Object.entries(COLLECT_LABELS).filter(([k]) => !['credit_note', 'return'].includes(k))) };
  }

  /** Cobro registrado desde la oficina (transferencia, cheque, depósito…). El efectivo de la caja se cobra en el POS. */
  async collectReceivable(companyId: string, userId: string, id: string, body: any) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const result = await collect(client, {
        companyId, userId, receivableId: id, amount: String(body?.amount ?? '').replace(',', '.'), method: body?.method,
        paymentMethodId: body?.payment_method_id, reference: body?.reference, notes: body?.notes, date: body?.payment_date, details: body,
      });
      await this.accounting?.recordReceivablePayment(client, companyId, result.payment_id, userId);
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'receivable.pay', 'receivables', $3, 200, $4::jsonb)`,
        [companyId, userId, id, JSON.stringify({ payment_number: result.payment_number, amount: result.amount, method: result.method })],
      );
      await client.query('COMMIT');
      return { ...(await this.receivable(companyId, id)), payment_id: result.payment_id, payment_number: result.payment_number };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Anula un cobro registrado por error en la oficina. Los de la caja y las devoluciones no se anulan aquí. */
  async voidCollection(companyId: string, userId: string, paymentId: string, body: any) {
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se anula el cobro.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const pay = (await client.query(
        'SELECT id, receivable_id, amount, method, cash_session_id, voided_at FROM receivable_payments WHERE id = $1 AND company_id = $2 FOR UPDATE',
        [paymentId, companyId],
      )).rows[0];
      if (!pay || pay.voided_at) throw new NotFoundException('Cobro no encontrado o ya anulado.');
      if (pay.method === 'return') throw new ConflictException('Lo que bajó una devolución no se anula.');
      if (pay.method === 'withholding') throw new ConflictException('Es una retención del cliente: se anula desde SRI → Retenciones recibidas.');
      if (pay.cash_session_id) throw new ConflictException('El cobro se hizo en la caja y ya está en su arqueo: no se anula desde aquí.');
      await client.query('UPDATE receivable_payments SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1', [paymentId, userId, reason]);
      await releaseOperations(client, paymentId);
      await refreshReceivable(client, pay.receivable_id);
      await this.accounting?.reverseSource(client, companyId, 'receivable_payment', paymentId, userId, reason);
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'receivable.void', 'receivables', $3, 200, $4::jsonb)`,
        [companyId, userId, pay.receivable_id, JSON.stringify({ payment_id: paymentId, amount: num(pay.amount), reason })],
      );
      await client.query('COMMIT');
      return this.receivable(companyId, pay.receivable_id);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ─── Por pagar ───────────────────────────────────────────────────────────
  async payables(companyId: string, q: any) {
    const today = todayEc();
    const pageSize = Math.min(100, Math.max(10, Number(q?.pageSize) || 25));
    const page = Math.max(1, Math.floor(Number(q?.page) || 1));
    const params: unknown[] = [companyId, today];
    const where = ['p.company_id = $1'];
    const view = String(q?.view ?? 'open');
    if (view === 'open') where.push(`p.status IN ('open', 'partial')`);
    else if (view === 'overdue') where.push(`p.status IN ('open', 'partial') AND p.due_date < $2`);
    else if (view === 'paid') where.push(`p.status = 'paid'`);
    else if (view === 'void') where.push(`p.status = 'void'`);
    if (UUID.test(String(q?.supplier_id ?? ''))) { params.push(q.supplier_id); where.push(`p.supplier_id = $${params.length}`); }
    if (['purchase', 'import', 'import_cost', 'import_customs', 'expense', 'purchase_settlement'].includes(String(q?.source))) { params.push(q.source); where.push(`p.source_type = $${params.length}`); }
    const search = String(q?.search ?? '').trim();
    if (search) { params.push(`%${search.toLowerCase()}%`); where.push(`(lower(COALESCE(s.name, p.supplier_name, '')) LIKE $${params.length} OR lower(COALESCE(p.document_number, '')) LIKE $${params.length} OR lower(COALESCE(p.description, '')) LIKE $${params.length})`); }
    const from = `FROM payables p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE ${where.join(' AND ')}`;
    const [rows, count, aging, bySupplier] = await Promise.all([
      this.db.query(
        `SELECT p.id, p.source_type, p.source_id, p.document_number, p.document_date, p.due_date, p.description, p.subtotal, p.tax, p.total, p.paid_amount,
                p.total - p.paid_amount balance, p.status, p.supplier_id, COALESCE(s.name, p.supplier_name) supplier, ($2::date - p.due_date) days_overdue
         ${from} ORDER BY (p.status IN ('open', 'partial')) DESC, p.due_date, p.created_at LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        params,
      ),
      // $2 (hoy) solo lo usa la vista «vencidas»; se referencia siempre para que la consulta acepte los mismos parámetros.
      this.db.query(`SELECT COUNT(*)::int n, MAX($2::date) _today ${from}`, params),
      this.db.query(
        `SELECT COALESCE(SUM(total - paid_amount) FILTER (WHERE due_date >= $2), 0) current,
                COALESCE(SUM(total - paid_amount) FILTER (WHERE $2::date - due_date BETWEEN 1 AND 30), 0) d30,
                COALESCE(SUM(total - paid_amount) FILTER (WHERE $2::date - due_date BETWEEN 31 AND 60), 0) d60,
                COALESCE(SUM(total - paid_amount) FILTER (WHERE $2::date - due_date > 60), 0) d60plus,
                COALESCE(SUM(total - paid_amount), 0) total
         FROM payables WHERE company_id = $1 AND status IN ('open', 'partial')`,
        [companyId, today],
      ),
      this.db.query(
        `SELECT COALESCE(s.name, p.supplier_name, 'Sin proveedor') supplier, p.supplier_id, COALESCE(SUM(p.total - p.paid_amount), 0) balance,
                COALESCE(SUM(p.total - p.paid_amount) FILTER (WHERE p.due_date < $2), 0) overdue
         FROM payables p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.company_id = $1 AND p.status IN ('open', 'partial')
         GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 8`,
        [companyId, today],
      ),
    ]);
    const a = aging.rows[0];
    return {
      items: rows.rows.map((r) => ({ ...r, subtotal: num(r.subtotal), tax: num(r.tax), total: num(r.total), paid_amount: num(r.paid_amount), balance: r2(num(r.balance)), source_label: SOURCE_LABEL[r.source_type] })),
      total: count.rows[0].n,
      page,
      pageSize,
      aging: { current: r2(num(a.current)), d30: r2(num(a.d30)), d60: r2(num(a.d60)), d60plus: r2(num(a.d60plus)), total: r2(num(a.total)) },
      by_supplier: bySupplier.rows.map((r) => ({ ...r, balance: r2(num(r.balance)), overdue: r2(num(r.overdue)) })),
      methods: PAYMENT_METHODS,
    };
  }

  async payable(companyId: string, id: string) {
    const p = (await this.db.query(
      `SELECT p.*, p.total - p.paid_amount balance, COALESCE(s.name, p.supplier_name) supplier,
              CASE p.source_type WHEN 'import' THEN (SELECT bl_number FROM imports WHERE id = p.source_id)
                                 WHEN 'import_customs' THEN (SELECT bl_number FROM imports WHERE id = p.source_id)
                                 WHEN 'import_cost' THEN (SELECT i.bl_number FROM import_costs c JOIN imports i ON i.id = c.import_id WHERE c.id = p.source_id)
                                 WHEN 'purchase' THEN (SELECT receipt_number FROM goods_receipts WHERE id = p.source_id) END reference,
              CASE p.source_type WHEN 'import_cost' THEN (SELECT import_id FROM import_costs WHERE id = p.source_id) WHEN 'import' THEN p.source_id WHEN 'import_customs' THEN p.source_id END import_id
       FROM payables p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = $1 AND p.company_id = $2`,
      [id, companyId],
    )).rows[0];
    if (!p) throw new NotFoundException('Deuda no encontrada.');
    const payments = (await this.db.query(
      `SELECT pp.id, pp.payment_date, pp.amount, pp.method, pp.reference, pp.notes, pp.created_at, pp.voided_at, pp.void_reason, u.full_name created_by
       FROM payable_payments pp LEFT JOIN users u ON u.id = pp.created_by WHERE pp.payable_id = $1 ORDER BY pp.payment_date, pp.created_at`,
      [id],
    )).rows.map((r) => ({ ...r, amount: num(r.amount) }));
    return { ...p, subtotal: num(p.subtotal), tax: num(p.tax), total: num(p.total), paid_amount: num(p.paid_amount), balance: r2(num(p.balance)), source_label: SOURCE_LABEL[p.source_type], payments, methods: PAYMENT_METHODS };
  }

  /** Registra un pago (total o abono) de una deuda. */
  async pay(companyId: string, userId: string, id: string, body: any) {
    const amount = r2(Number(String(body?.amount ?? '').replace(',', '.')));
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Escribe el monto pagado.');
    const date = String(body?.payment_date ?? todayEc());
    if (!DATE.test(date)) throw new BadRequestException('La fecha del pago no es válida.');
    if (date > todayEc()) throw new BadRequestException('El pago no puede tener fecha futura.');
    const method = PAYMENT_METHODS[String(body?.method ?? '')] ? String(body.method) : null;
    if (!method) throw new BadRequestException('Elige la forma de pago.');
    const reference = String(body?.reference ?? '').trim().slice(0, 100) || null;
    if (['transfer', 'cheque'].includes(method) && !reference) throw new BadRequestException(method === 'cheque' ? 'Escribe el número de cheque.' : 'Escribe el número o comprobante de la transferencia.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const p = (await client.query('SELECT id, total, paid_amount, status FROM payables WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId])).rows[0];
      if (!p) throw new NotFoundException('Deuda no encontrada.');
      if (p.status === 'void') throw new ConflictException('La deuda está anulada.');
      const balance = r2(num(p.total) - num(p.paid_amount));
      if (amount > balance + 0.005) throw new ConflictException(`El saldo de la deuda es $${balance.toFixed(2)}.`);
      const row = (await client.query(
        `INSERT INTO payable_payments(company_id, payable_id, payment_date, amount, method, reference, notes, created_by, payment_method_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, (SELECT id FROM payment_methods WHERE id = $9::uuid AND company_id = $1)) RETURNING id`,
        [companyId, id, date, amount, method, reference, String(body?.notes ?? '').trim().slice(0, 300) || null, userId, UUID.test(String(body?.payment_method_id ?? '')) ? body.payment_method_id : null],
      )).rows[0];
      await refreshPayable(client, id);
      await this.accounting?.recordPayablePayment(client, companyId, row.id, userId);
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'payable.pay', 'payables', $3, 200, $4::jsonb)`,
        [companyId, userId, id, JSON.stringify({ amount, method, reference, payment_date: date })],
      );
      await client.query('COMMIT');
      return { ...(await this.payable(companyId, id)), payment_id: row.id as string };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Anula un pago registrado por error: la deuda vuelve a tener ese saldo. */
  async voidPayment(companyId: string, userId: string, paymentId: string, body: any) {
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se anula el pago.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const pay = (await client.query(
        `UPDATE payable_payments SET voided_at = now(), voided_by = $3, void_reason = $4 WHERE id = $1 AND company_id = $2 AND voided_at IS NULL AND withholding_id IS NULL RETURNING payable_id, amount`,
        [paymentId, companyId, userId, reason],
      )).rows[0];
      if (!pay) throw new NotFoundException('Pago no encontrado, ya anulado o es una retención (se anula desde SRI → Retenciones).');
      await refreshPayable(client, pay.payable_id);
      await this.accounting?.reverseSource(client, companyId, 'payable_payment', paymentId, userId, reason);
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'payable.void_pay', 'payables', $3, 200, $4::jsonb)`,
        [companyId, userId, pay.payable_id, JSON.stringify({ payment_id: paymentId, amount: num(pay.amount), reason })],
      );
      await client.query('COMMIT');
      return this.payable(companyId, pay.payable_id);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ─── Gastos ──────────────────────────────────────────────────────────────
  async expenses(companyId: string, q: any) {
    const { from, to } = this.period(q);
    const params: unknown[] = [companyId, from, to];
    const where = ['e.company_id = $1', 'e.date BETWEEN $2 AND $3'];
    if (q?.view !== 'all') where.push('e.voided_at IS NULL');
    if (EXPENSE_CATEGORIES[String(q?.category)]) { params.push(q.category); where.push(`e.category = $${params.length}`); }
    if (UUID.test(String(q?.cost_center_id ?? ''))) { params.push(q.cost_center_id); where.push(`e.cost_center_id = $${params.length}`); }
    const rows = (await this.db.query(
      `SELECT e.id, e.date, e.category, e.description, e.amount, e.iva_rate, e.iva_amount, e.invoice_number, e.due_date, e.voided_at, e.void_reason,
              COALESCE(s.name, e.supplier_name) supplier, cc.code cost_center_code, cc.name cost_center,
              p.id payable_id, p.status payable_status, p.total - p.paid_amount balance
       FROM expenses e LEFT JOIN suppliers s ON s.id = e.supplier_id LEFT JOIN cost_centers cc ON cc.id = e.cost_center_id
       LEFT JOIN payables p ON p.source_type = 'expense' AND p.source_id = e.id
       WHERE ${where.join(' AND ')} ORDER BY e.date DESC, e.created_at DESC LIMIT 300`,
      params,
    )).rows.map((r) => ({ ...r, amount: num(r.amount), iva_amount: num(r.iva_amount), iva_rate: num(r.iva_rate), balance: r.balance === null ? null : r2(num(r.balance)), category_label: EXPENSE_CATEGORIES[r.category] ?? r.category }));
    const live = rows.filter((r) => !r.voided_at);
    return {
      period: { from, to },
      items: rows,
      totals: { amount: r2(live.reduce((t, r) => t + r.amount, 0)), iva: r2(live.reduce((t, r) => t + r.iva_amount, 0)) },
      categories: EXPENSE_CATEGORIES,
      methods: PAYMENT_METHODS,
    };
  }

  /**
   * Registra un gasto del negocio. Siempre queda su cuenta por pagar; si se pagó en el momento, también
   * su pago (y la deuda queda saldada).
   */
  async createExpense(companyId: string, userId: string, body: any) {
    const date = String(body?.date ?? todayEc());
    if (!DATE.test(date)) throw new BadRequestException('La fecha del gasto no es válida.');
    const category = EXPENSE_CATEGORIES[String(body?.category ?? '')] ? String(body.category) : null;
    if (!category) throw new BadRequestException('Elige la categoría del gasto.');
    const description = String(body?.description ?? '').trim().slice(0, 300);
    if (description.length < 3) throw new BadRequestException('Describe el gasto.');
    const amount = r2(Number(String(body?.amount ?? '').replace(',', '.')));
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Escribe el monto sin IVA.');
    const ivaRate = Number(body?.iva_rate ?? 0);
    if (![0, 5, 15].includes(ivaRate)) throw new BadRequestException('El IVA es 0, 5 o 15 %.');
    const iva = r2((amount * ivaRate) / 100);
    let supplierId: string | null = null;
    if (body?.supplier_id) {
      if (!UUID.test(String(body.supplier_id))) throw new BadRequestException('Proveedor no válido.');
      const s = (await this.db.query('SELECT id FROM suppliers WHERE id = $1 AND company_id = $2', [body.supplier_id, companyId])).rows[0];
      if (!s) throw new NotFoundException('Proveedor no encontrado.');
      supplierId = s.id;
    }
    const supplierName = supplierId ? null : String(body?.supplier_name ?? '').trim().slice(0, 200) || null;
    const invoice = String(body?.invoice_number ?? '').trim().slice(0, 60) || null;
    if (invoice && !/^\d{3}-\d{3}-\d{1,9}$/.test(invoice)) throw new BadRequestException('El número de factura tiene el formato 001-001-000000123.');
    let costCenter: string | null = null;
    if (body?.cost_center_id) {
      const cc = (await this.db.query('SELECT id FROM cost_centers WHERE id = $1 AND company_id = $2 AND is_active', [body.cost_center_id, companyId])).rows[0];
      if (!cc) throw new BadRequestException('Centro de costo no válido.');
      costCenter = cc.id;
    }
    const paidNow = body?.paid_now !== false;
    const method = PAYMENT_METHODS[String(body?.payment_method ?? 'transfer')] ? String(body?.payment_method ?? 'transfer') : 'transfer';
    const reference = String(body?.payment_reference ?? '').trim().slice(0, 100) || null;
    if (paidNow && ['transfer', 'cheque'].includes(method) && !reference) throw new BadRequestException(method === 'cheque' ? 'Escribe el número de cheque.' : 'Escribe el número o comprobante de la transferencia.');
    let dueDate = String(body?.due_date ?? '').trim() || null;
    if (dueDate && !DATE.test(dueDate)) throw new BadRequestException('La fecha de vencimiento no es válida.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const branch = (await client.query(`SELECT id FROM branches WHERE company_id = $1 AND is_active ORDER BY (establishment_code = '001') DESC NULLS LAST, created_at LIMIT 1`, [companyId])).rows[0];
      if (!dueDate) dueDate = paidNow ? date : addDays(date, await supplierCreditDays(client, supplierId));
      const exp = (await client.query(
        `INSERT INTO expenses(company_id, branch_id, description, amount, category, date, user_id, cost_center_id, supplier_id, supplier_name, invoice_number, iva_rate, iva_amount, due_date, payment_status, paid_amount)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'pending', 0) RETURNING id`,
        [companyId, branch?.id ?? null, description, amount, category, date, userId, costCenter, supplierId, supplierName, invoice, ivaRate, iva, dueDate],
      )).rows[0];
      const payableId = await upsertPayable(client, {
        companyId, supplierId, supplierName, sourceType: 'expense', sourceId: exp.id, documentNumber: invoice, documentDate: date, dueDate,
        description: `${EXPENSE_CATEGORIES[category]}: ${description}`, subtotal: amount, tax: iva, total: r2(amount + iva), userId,
      });
      await this.accounting?.recordExpense(client, companyId, exp.id, userId);
      if (paidNow) {
        const payRow = (await client.query(
          `INSERT INTO payable_payments(company_id, payable_id, payment_date, amount, method, reference, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [companyId, payableId, date, r2(amount + iva), method, reference, userId],
        )).rows[0];
        await refreshPayable(client, payableId);
        await client.query(`UPDATE expenses SET payment_status = 'paid', paid_amount = $2 WHERE id = $1`, [exp.id, r2(amount + iva)]);
        await this.accounting?.recordPayablePayment(client, companyId, payRow.id, userId);
      }
      await client.query('COMMIT');
      return { id: exp.id, payable_id: payableId };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Anula un gasto registrado por error. Si ya tiene pagos, primero se anulan los pagos. */
  async voidExpense(companyId: string, userId: string, id: string, body: any) {
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se anula el gasto.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const exp = (await client.query('SELECT id FROM expenses WHERE id = $1 AND company_id = $2 AND voided_at IS NULL FOR UPDATE', [id, companyId])).rows[0];
      if (!exp) throw new NotFoundException('Gasto no encontrado o ya anulado.');
      await voidPayable(client, 'expense', id, `Gasto anulado: ${reason}`);
      await this.accounting?.reverseSource(client, companyId, 'expense', id, userId, reason);
      await client.query('UPDATE expenses SET voided_at = now(), void_reason = $2 WHERE id = $1', [id, reason]);
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'expense.void', 'expenses', $3, 200, $4::jsonb)`,
        [companyId, userId, id, JSON.stringify({ reason })],
      );
      await client.query('COMMIT');
      return { id, status: 'void' };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ─── Centros de costo ────────────────────────────────────────────────────
  async costCenters(companyId: string) {
    return (await this.db.query(
      `SELECT cc.id, cc.code, cc.name, cc.description, cc.budget_amount, cc.is_active,
              COALESCE((SELECT SUM(amount) FROM expenses e WHERE e.cost_center_id = cc.id AND e.voided_at IS NULL AND date_trunc('month', e.date) = date_trunc('month', CURRENT_DATE)), 0) month_spent
       FROM cost_centers cc WHERE cc.company_id = $1 ORDER BY cc.is_active DESC, cc.code`,
      [companyId],
    )).rows.map((r) => ({ ...r, budget_amount: num(r.budget_amount), month_spent: r2(num(r.month_spent)) }));
  }

  async saveCostCenter(companyId: string, id: string | null, body: any) {
    const code = String(body?.code ?? '').trim().toUpperCase().slice(0, 20);
    const name = String(body?.name ?? '').trim().slice(0, 100);
    const budget = Number(body?.budget_amount ?? 0);
    if (!Number.isFinite(budget) || budget < 0) throw new BadRequestException('El presupuesto no es válido.');
    try {
      if (!id) {
        if (!/^[A-Z0-9-]{2,20}$/.test(code) || name.length < 3) throw new BadRequestException('Escribe un código (letras, números y guiones) y un nombre.');
        return (await this.db.query(
          `INSERT INTO cost_centers(company_id, code, name, type, description, budget_amount, is_active) VALUES ($1, $2, $3, 'operational', $4, $5, true) RETURNING id`,
          [companyId, code, name, String(body?.description ?? '').trim().slice(0, 300) || null, budget],
        )).rows[0];
      }
      const r = await this.db.query(
        `UPDATE cost_centers SET name = COALESCE(NULLIF($3, ''), name), description = $4, budget_amount = $5, is_active = COALESCE($6, is_active), updated_at = now()
         WHERE id = $1 AND company_id = $2 RETURNING id`,
        [id, companyId, name, String(body?.description ?? '').trim().slice(0, 300) || null, budget, typeof body?.is_active === 'boolean' ? body.is_active : null],
      );
      if (!r.rowCount) throw new NotFoundException('Centro de costo no encontrado.');
      return r.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Ya existe un centro de costo con ese código.');
      throw error;
    }
  }
}
