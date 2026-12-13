import { assertAttachment, claimOperation, readPaymentDetails } from '../pos/payment-details';
import { queueWebhook } from '../webhooks/webhook-outbox';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

/*
 * Cuentas por cobrar (D47): ventas a crédito, cupo del cliente y cobros. Lo usan el POS (vender a
 * crédito, cobrar en la caja, devoluciones) y Finanzas (cobros por transferencia, cheque…).
 */

type Db = { query: (text: string, params?: any[]) => Promise<any> };

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
export const COLLECT_METHODS = ['cash', 'card', 'transfer', 'deposit', 'mobile_payment', 'cheque', 'other'] as const;
export const COLLECT_LABELS: Record<string, string> = {
  cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia', deposit: 'Depósito', mobile_payment: 'Pago móvil', cheque: 'Cheque', other: 'Otro',
  credit_note: 'Nota de crédito', return: 'Devolución',
};

/** ¿La empresa vende a crédito? (Configuración → «Vendo a crédito»; apagado por defecto). */
export async function creditSalesEnabled(db: Db, companyId: string) {
  const row = (await db.query(`SELECT COALESCE((settings->>'creditSales')::boolean, false) enabled FROM company_settings WHERE company_id = $1`, [companyId])).rows[0];
  return Boolean(row?.enabled);
}

/** Cupo del cliente: lo aprobado, lo que debe, lo disponible y lo vencido. */
export async function customerCredit(db: Db, companyId: string, customerId: string) {
  const today = todayEc();
  const c = (await db.query(
    `SELECT id, COALESCE(NULLIF(business_name, ''), name) name, COALESCE(credit_limit, 0)::numeric credit_limit, COALESCE(payment_terms, 0)::int payment_terms, COALESCE(is_active, true) is_active
     FROM customers WHERE id = $1 AND company_id = $2`, [customerId, companyId])).rows[0];
  if (!c) throw new NotFoundException('Cliente no encontrado.');
  const open = (await db.query(
    `SELECT id, document_number, document_date::text document_date, due_date::text due_date, total, paid_amount, total - paid_amount balance, status,
            ($2::date - due_date) days_overdue
     FROM receivables WHERE company_id = $1 AND customer_id = $3 AND status IN ('open', 'partial') ORDER BY due_date, document_date`,
    [companyId, today, customerId])).rows.map((r: any) => ({ ...r, total: Number(r.total), paid_amount: Number(r.paid_amount), balance: Number(r.balance) }));
  const used = r2(open.reduce((s: number, r: any) => s + r.balance, 0));
  const overdue = r2(open.filter((r: any) => r.days_overdue > 0).reduce((s: number, r: any) => s + r.balance, 0));
  const limit = Number(c.credit_limit);
  return {
    customer_id: c.id, name: c.name, is_active: c.is_active,
    credit_limit: limit, payment_terms: c.payment_terms, used, available: r2(Math.max(limit - used, 0)), overdue,
    open,
  };
}

/** Número correlativo del cobro: COB-2026-000001 por empresa y año. */
export async function nextPaymentNumber(client: Db, companyId: string) {
  const year = todayEc().slice(0, 4);
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`collect:${companyId}:${year}`]);
  const n = (await client.query(
    `SELECT COALESCE(MAX(substring(payment_number from 10)::int), 0) + 1 n FROM receivable_payments WHERE company_id = $1 AND payment_number LIKE $2`,
    [companyId, `COB-${year}-%`])).rows[0].n;
  return `COB-${year}-${String(n).padStart(6, '0')}`;
}

/** Recalcula lo cobrado y el estado de la deuda; la venta queda pagada, abonada o pendiente. */
export async function refreshReceivable(client: Db, receivableId: string) {
  const r = (await client.query(
    `UPDATE receivables r SET
       paid_amount = COALESCE((SELECT SUM(amount) FROM receivable_payments p WHERE p.receivable_id = r.id AND p.voided_at IS NULL), 0),
       updated_at = now()
     WHERE r.id = $1 RETURNING id, sale_id, total, paid_amount, status`, [receivableId])).rows[0];
  if (!r) return null;
  const paid = Number(r.paid_amount);
  const total = Number(r.total);
  const status = r.status === 'void' ? 'void' : paid >= total - 0.005 ? 'paid' : paid > 0 ? 'partial' : 'open';
  await client.query('UPDATE receivables SET status = $2 WHERE id = $1', [r.id, status]);
  if (status !== 'void') {
    // La venta: pagada si se cobró todo; abonada si recibió algo (en la caja o en cobros); si no, pendiente.
    await client.query(
      `UPDATE sales s SET payment_status = CASE WHEN $2 THEN 'paid'
         WHEN $3::numeric + COALESCE((SELECT SUM(amount) FROM sale_payments WHERE sale_id = s.id), 0) > 0 THEN 'partial' ELSE 'pending' END
       WHERE s.id = $1`, [r.sale_id, status === 'paid', paid]);
  }
  return { id: r.id, total, paid_amount: paid, balance: r2(total - paid), status };
}

/** Registra la deuda de una venta a crédito (dentro de la transacción de la venta). */
export async function createReceivable(client: Db, data: {
  companyId: string; customerId: string; saleId: string; saleNumber: string; saleDate: string; terms: number; amount: number; userId: string; authorizedBy: string | null;
}) {
  const row = (await client.query(
    `INSERT INTO receivables (company_id, customer_id, sale_id, document_number, document_date, due_date, total, created_by, authorized_by)
     VALUES ($1, $2, $3, $4, $5::date, $5::date + $6::int, $7, $8, $9) RETURNING id, due_date::text due_date`,
    [data.companyId, data.customerId, data.saleId, data.saleNumber, data.saleDate, data.terms, r2(data.amount), data.userId, data.authorizedBy])).rows[0];
  return row as { id: string; due_date: string };
}

/**
 * Cobro (abono) de una deuda. `cashSessionId`: cobrado en la caja (el efectivo entra al arqueo).
 * Bloquea la deuda: dos cobros a la vez no pasan del saldo.
 */
export async function collect(client: Db, data: {
  companyId: string; userId: string; receivableId: string; amount: unknown; method: unknown; paymentMethodId?: unknown; reference?: unknown; notes?: unknown;
  date?: unknown; cashSessionId?: string | null; returnId?: string | null; allowReturn?: boolean; details?: unknown;
}) {
  const amount = r2(Number(data.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Escribe un monto mayor a cero.');
  let method = String(data.method ?? '');
  let paymentMethodId: string | null = null;
  let methodName: string | undefined;
  let requiresReference = method === 'transfer' || method === 'cheque' || method === 'deposit';
  if (data.paymentMethodId) {
    const m = (await client.query('SELECT id, name, kind, requires_reference FROM payment_methods WHERE id = $1 AND company_id = $2 AND is_active', [data.paymentMethodId, data.companyId])).rows[0];
    if (!m) throw new BadRequestException('La forma de pago no existe o está desactivada.');
    method = m.kind;
    paymentMethodId = m.id;
    methodName = m.name;
    requiresReference = requiresReference || m.requires_reference;
  }
  const allowed: string[] = data.allowReturn ? [...COLLECT_METHODS, 'return'] : [...COLLECT_METHODS];
  if (!allowed.includes(method)) throw new BadRequestException('Elige la forma de cobro.');
  const reference = String(data.reference ?? '').trim().slice(0, 100) || null;
  if (requiresReference && !reference && !(data.details as any)?.authorization_code) throw new BadRequestException('Escribe el comprobante (número de transferencia, cheque o voucher).');
  // Datos de la operación (D52): con forma de pago configurada se exigen banco o autorización.
  const details = method === 'return'
    ? readPaymentDetails('other', { reference })
    : paymentMethodId
      ? readPaymentDetails(method, { ...(data.details as object), reference }, { requiresReference, methodName })
      : { ...readPaymentDetails('other', { ...(data.details as object), reference }), card_last4: null };
  await assertAttachment(client, data.companyId, details.attachment_id);
  const date = typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : todayEc();
  if (date > todayEc()) throw new BadRequestException('La fecha del cobro no puede ser futura.');

  const rec = (await client.query(
    `SELECT r.id, r.total, r.paid_amount, r.status, r.document_number, r.customer_id FROM receivables r WHERE r.id = $1 AND r.company_id = $2 FOR UPDATE`,
    [data.receivableId, data.companyId])).rows[0];
  if (!rec) throw new NotFoundException('Deuda no encontrada.');
  if (rec.status === 'void') throw new ConflictException('Esa deuda está anulada.');
  const balance = r2(Number(rec.total) - Number(rec.paid_amount));
  if (balance <= 0) throw new ConflictException('Esa deuda ya está pagada.');
  if (amount > balance + 0.005) throw new ConflictException(`El cobro supera el saldo de ${rec.document_number} ($${balance.toFixed(2)}).`);

  const number = await nextPaymentNumber(client, data.companyId);
  const payment = (await client.query(
    `INSERT INTO receivable_payments (company_id, receivable_id, payment_number, payment_date, amount, method, payment_method_id, reference, notes, cash_session_id, return_id, created_by,
       bank_name, card_brand, card_last4, authorization_code, card_batch, card_terminal, attachment_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id, payment_number`,
    [data.companyId, rec.id, number, date, amount, method, paymentMethodId, details.reference, String(data.notes ?? '').trim().slice(0, 300) || null, data.cashSessionId ?? null, data.returnId ?? null, data.userId,
      details.bank_name, details.card_brand, details.card_last4, details.authorization_code, details.card_batch, details.card_terminal, details.attachment_id])).rows[0];
  if (method !== 'return') await claimOperation(client, data.companyId, method, details, { type: 'collection', id: payment.id, label: `el cobro ${payment.payment_number}` }, methodName);
  const after = await refreshReceivable(client, rec.id);
  // Webhook (D81): cobros reales (no los descuentos por devolución).
  if (method !== 'return') await queueWebhook(client, data.companyId, 'payment.received', payment.id, { inTransaction: true });
  return { payment_id: payment.id as string, payment_number: payment.payment_number as string, document_number: rec.document_number as string, customer_id: rec.customer_id as string, amount, method, ...after! };
}
