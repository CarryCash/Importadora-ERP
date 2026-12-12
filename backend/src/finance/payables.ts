import { ConflictException } from '@nestjs/common';

/*
 * Cuentas por pagar (D44): cada documento que genera una deuda con un proveedor crea o actualiza su
 * cuenta por pagar dentro de la misma transacción.
 *   - purchase:    compra nacional recibida en Bodega (total de la factura con IVA).
 *   - import:      factura del proveedor del exterior (valor de la factura en USD).
 *   - import_cost: gasto de importación (agente, almacenaje, transporte…; con su IVA).
 *   - import_customs: liquidación aduanera de la importación (flete y seguro internacional, aranceles, FODINFA,
 *                  ISD, ICE, salvaguardia y gastos locales; IVA de importación como impuesto). Se crea sola (D73).
 *   - expense:     gasto del negocio (arriendo, servicios…; con su IVA).
 *   - purchase_settlement: liquidación de compra emitida por la empresa a quien no da factura (D76).
 */

type Client = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };
export type PayableSource = 'purchase' | 'import' | 'import_cost' | 'import_customs' | 'expense' | 'purchase_settlement';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface PayableInput {
  companyId: string;
  supplierId?: string | null;
  supplierName?: string | null;
  sourceType: PayableSource;
  sourceId: string;
  documentNumber?: string | null;
  documentDate: string;
  dueDate?: string | null;
  description?: string | null;
  subtotal: number;
  tax: number;
  total: number;
  userId?: string | null;
}

/**
 * Crea la deuda o actualiza su monto (reliquidación, factura corregida). No baja de lo ya pagado
 * y no revive una deuda anulada.
 */
export async function upsertPayable(client: Client, p: PayableInput) {
  const total = r2(p.total);
  const current = (await client.query('SELECT id, paid_amount, status FROM payables WHERE source_type = $1 AND source_id = $2 FOR UPDATE', [p.sourceType, p.sourceId])).rows[0];
  if (current) {
    if (current.status === 'void') return current.id as string;
    if (Number(current.paid_amount) > total + 0.005) {
      throw new ConflictException(`Ya se pagaron $${Number(current.paid_amount).toFixed(2)} de esta deuda: el nuevo total ($${total.toFixed(2)}) no puede ser menor.`);
    }
    await client.query(
      `UPDATE payables SET supplier_id = $2, supplier_name = $3, document_number = $4, document_date = $5, due_date = COALESCE($6, due_date), description = $7,
              subtotal = $8, tax = $9, total = $10, status = ${STATUS_SQL('$10')}, updated_at = now()
       WHERE id = $1`,
      [current.id, p.supplierId ?? null, p.supplierName ?? null, p.documentNumber ?? null, p.documentDate, p.dueDate ?? null, p.description ?? null, r2(p.subtotal), r2(p.tax), total],
    );
    return current.id as string;
  }
  const row = (await client.query(
    `INSERT INTO payables (company_id, supplier_id, supplier_name, source_type, source_id, document_number, document_date, due_date, description, subtotal, tax, total, status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, $7::date), $9, $10, $11, $12, CASE WHEN $12::numeric <= 0 THEN 'paid' ELSE 'open' END, $13) RETURNING id`,
    [p.companyId, p.supplierId ?? null, p.supplierName ?? null, p.sourceType, p.sourceId, p.documentNumber ?? null, p.documentDate, p.dueDate ?? null,
     p.description ?? null, r2(p.subtotal), r2(p.tax), total, p.userId ?? null],
  )).rows[0];
  return row.id as string;
}

/** Estado según lo pagado ($n = total). */
function STATUS_SQL(totalParam: string) {
  return `CASE WHEN paid_amount >= ${totalParam}::numeric - 0.005 THEN 'paid' WHEN paid_amount > 0 THEN 'partial' ELSE 'open' END`;
}

/** Anula la deuda de un documento que se anula. Si ya tiene pagos, no se puede. */
export async function voidPayable(client: Client, sourceType: PayableSource, sourceId: string, reason: string) {
  const current = (await client.query('SELECT id, paid_amount, status FROM payables WHERE source_type = $1 AND source_id = $2 FOR UPDATE', [sourceType, sourceId])).rows[0];
  if (!current || current.status === 'void') return;
  if (Number(current.paid_amount) > 0) {
    throw new ConflictException(`Esta deuda ya tiene pagos por $${Number(current.paid_amount).toFixed(2)}: anula primero los pagos en Finanzas → Por pagar.`);
  }
  await client.query(`UPDATE payables SET status = 'void', voided_at = now(), void_reason = $2, updated_at = now() WHERE id = $1`, [current.id, reason.slice(0, 300)]);
}

/** Recalcula lo pagado y el estado de una deuda a partir de sus pagos vigentes. */
export async function refreshPayable(client: Client, payableId: string) {
  await client.query(
    `UPDATE payables p SET paid_amount = x.paid, status = CASE WHEN p.status = 'void' THEN 'void' WHEN x.paid >= p.total - 0.005 THEN 'paid' WHEN x.paid > 0 THEN 'partial' ELSE 'open' END, updated_at = now()
     FROM (SELECT COALESCE(SUM(amount), 0) paid FROM payable_payments WHERE payable_id = $1 AND voided_at IS NULL) x WHERE p.id = $1`,
    [payableId],
  );
}

/** Días de crédito que da un proveedor nacional (0 = contado). */
export async function supplierCreditDays(client: Client, supplierId: string | null | undefined) {
  if (!supplierId) return 0;
  const row = (await client.query(`SELECT NULLIF(national_profile->>'credit_days', '')::int d FROM suppliers WHERE id = $1`, [supplierId])).rows[0];
  return Number(row?.d ?? 0) || 0;
}

export const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * Deuda de la liquidación aduanera de una importación (D73): todo lo que forma el costo de la mercadería
 * además de la factura FOB y de los gastos de importación registrados aparte (que tienen su propia deuda).
 * Se recalcula cada vez que cambia la liquidación; con importe cero no se crea.
 */
export async function upsertImportCustomsPayable(client: Client, companyId: string, importId: string, userId?: string | null) {
  const head = (await client.query(
    `SELECT i.id, i.status, i.import_date::text import_date, i.estimated_arrival::text estimated_arrival, i.customs_declaration_number, i.bl_number,
            (SELECT COALESCE(SUM(landed_total - COALESCE(post_receipt_amount, 0)), 0) FROM import_items WHERE import_id = i.id) landed,
            (SELECT COALESCE(SUM(fob_amount), 0) FROM import_items WHERE import_id = i.id) fob,
            (SELECT COALESCE(SUM(iva_amount), 0) FROM import_items WHERE import_id = i.id) iva,
            (SELECT COALESCE(SUM(amount), 0) FROM import_costs WHERE import_id = i.id AND NOT after_receipt) costs
     FROM imports i WHERE i.id = $1 AND i.company_id = $2`,
    [importId, companyId],
  )).rows[0];
  if (!head || head.status === 'CANCELED') return null;
  const subtotal = r2(Number(head.landed) - Number(head.fob) - Number(head.costs));
  const tax = r2(Number(head.iva));
  const exists = (await client.query(`SELECT 1 FROM payables WHERE source_type = 'import_customs' AND source_id = $1`, [importId])).rowCount;
  if (!exists && subtotal + tax <= 0) return null;
  const date = head.import_date || new Date().toISOString().slice(0, 10);
  return upsertPayable(client, {
    companyId,
    supplierName: 'SENAE · tributos, fletes y gastos de importación',
    sourceType: 'import_customs',
    sourceId: importId,
    documentNumber: head.customs_declaration_number || null,
    documentDate: date,
    dueDate: head.estimated_arrival || date,
    description: `Liquidación aduanera, flete, seguro y gastos locales${head.bl_number ? ` · BL ${head.bl_number}` : ''}`,
    subtotal: Math.max(0, subtotal),
    tax: Math.max(0, tax),
    total: Math.max(0, r2(subtotal + tax)),
    userId,
  });
}
