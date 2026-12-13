import { randomUUID } from 'node:crypto';

type Queryable = { query: (text: string, params?: any[]) => Promise<any> };

/** Eventos que el ERP puede avisar a otros sistemas (D81). */
export const WEBHOOK_EVENTS: Record<string, string> = {
  'sale.created': 'Venta registrada (caja, ERP o sin conexión)',
  'sale.voided': 'Venta anulada',
  'sri.document.authorized': 'Comprobante electrónico autorizado por el SRI',
  'customer.created': 'Cliente nuevo',
  'payment.received': 'Cobro de una cuenta por cobrar',
  'return.created': 'Devolución registrada',
};

export type WebhookEvent = keyof typeof WEBHOOK_EVENTS | 'ping';

/** Datos de cada evento: lo justo para el otro sistema, sin costos ni datos internos. */
const BUILDERS: Record<string, (db: Queryable, companyId: string, id: string) => Promise<Record<string, unknown> | null>> = {
  'sale.created': salePayload,
  'sale.voided': salePayload,
  'customer.created': async (db, companyId, id) =>
    (await db.query(
      `SELECT id, code, COALESCE(NULLIF(business_name, ''), name) name, trade_name, identification_type, identification_number, email, phone, city, province,
              customer_type, (marketing_consent IS TRUE) accepts_marketing, created_at
       FROM customers WHERE id = $1 AND company_id = $2`,
      [id, companyId],
    )).rows[0] ?? null,
  'payment.received': async (db, companyId, id) =>
    (await db.query(
      `SELECT p.id, p.payment_number, p.payment_date, p.amount::float amount, p.method, p.reference, r.id receivable_id, r.document_number,
              (r.total - r.paid_amount)::float balance_after, r.status receivable_status,
              json_build_object('id', c.id, 'code', c.code, 'name', COALESCE(NULLIF(c.business_name, ''), c.name), 'identification_number', c.identification_number) customer
       FROM receivable_payments p JOIN receivables r ON r.id = p.receivable_id LEFT JOIN customers c ON c.id = r.customer_id
       WHERE p.id = $1 AND p.company_id = $2`,
      [id, companyId],
    )).rows[0] ?? null,
  'return.created': async (db, companyId, id) =>
    (await db.query(
      `SELECT r.id, r.return_number, r.created_at, r.refund_amount::float refund_amount, r.refund_method, r.reason, s.id sale_id, s.sale_number,
              json_build_object('id', c.id, 'code', c.code, 'name', COALESCE(NULLIF(c.business_name, ''), c.name), 'identification_number', c.identification_number) customer
       FROM returns r LEFT JOIN sales s ON s.id = r.sale_id LEFT JOIN customers c ON c.id = s.customer_id
       WHERE r.id = $1 AND (s.company_id = $2 OR s.id IS NULL)`,
      [id, companyId],
    )).rows[0] ?? null,
};

async function salePayload(db: Queryable, companyId: string, id: string) {
  const sale = (await db.query(
    `SELECT s.id, s.sale_number, s.sale_date, s.created_at, s.status, s.payment_status, s.subtotal::float subtotal, s.discount::float discount,
            s.tax::float tax, s.total_amount::float total, s.void_reason, s.voided_at,
            CASE WHEN s.cash_session_id IS NOT NULL THEN 'pos' ELSE 'erp' END channel, b.name branch,
            CASE WHEN c.id IS NULL THEN NULL ELSE json_build_object('id', c.id, 'code', c.code, 'name', COALESCE(NULLIF(c.business_name, ''), c.name),
              'identification_type', c.identification_type, 'identification_number', c.identification_number, 'email', c.email) END customer
     FROM sales s LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN branches b ON b.id = s.branch_id
     WHERE s.id = $1 AND s.company_id = $2`,
    [id, companyId],
  )).rows[0];
  if (!sale) return null;
  sale.items = (await db.query(
    `SELECT p.id product_id, p.sku, p.name, si.quantity::float quantity, si.unit_price::float unit_price, COALESCE(si.discount, 0)::float discount,
            si.tax_rate::float tax_rate, si.total_amount::float total
     FROM sales_items si JOIN product_batches pb ON pb.id = si.batch_id JOIN products p ON p.id = pb.product_id
     WHERE si.sale_id = $1 ORDER BY si.created_at, si.id`,
    [id],
  )).rows;
  sale.payments = (await db.query(`SELECT method, amount::float amount, reference FROM sale_payments WHERE sale_id = $1 ORDER BY created_at`, [id])).rows;
  return sale;
}

/**
 * Deja el aviso en la bandeja de salida para cada destino activo suscrito al evento.
 * Dentro de una transacción (`inTransaction`), va en un punto de guardado: si algo falla aquí la venta,
 * el cobro o lo que sea sigue adelante sin aviso, y si la transacción se deshace el aviso también.
 * Nunca lanza error.
 */
export async function queueWebhook(
  db: Queryable,
  companyId: string,
  event: Exclude<WebhookEvent, 'ping'>,
  id: string,
  options: { inTransaction?: boolean; data?: Record<string, unknown> } = {},
) {
  const tx = options.inTransaction === true;
  try {
    if (tx) await db.query('SAVEPOINT webhook_outbox');
    const endpoints = (await db.query(
      `SELECT id FROM webhook_endpoints WHERE company_id = $1 AND is_active AND $2 = ANY(events)`,
      [companyId, event],
    )).rows;
    if (endpoints.length) {
      const data = options.data ?? (await BUILDERS[event]?.(db, companyId, id)) ?? { id };
      const eventId = randomUUID();
      const payload = { id: eventId, event, created_at: new Date().toISOString(), data };
      await db.query(
        `INSERT INTO webhook_deliveries (company_id, endpoint_id, event, event_id, payload)
         SELECT $1, e, $2, $3, $4::jsonb FROM unnest($5::uuid[]) e`,
        [companyId, event, eventId, JSON.stringify(payload), endpoints.map((e: any) => e.id)],
      );
    }
    if (tx) await db.query('RELEASE SAVEPOINT webhook_outbox');
  } catch {
    if (tx) await db.query('ROLLBACK TO SAVEPOINT webhook_outbox').catch(() => undefined);
  }
}
