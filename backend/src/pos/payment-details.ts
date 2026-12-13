import { BadRequestException, ConflictException } from '@nestjs/common';

/**
 * Datos de cada pago (D52): banco y referencia en transferencias, depósitos y cheques; en tarjetas,
 * marca, últimos 4 dígitos, autorización, lote y datáfono. La caja registra la operación, no la procesa:
 * nunca se guarda el número completo de la tarjeta (se rechaza si alguien lo escribe).
 */
export interface PaymentDetails {
  reference: string | null;
  bank_name: string | null;
  card_brand: string | null;
  card_last4: string | null;
  authorization_code: string | null;
  card_batch: string | null;
  card_terminal: string | null;
  attachment_id: string | null;
}

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (value: unknown, max: number) => {
  const s = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
  return s ? s.slice(0, max) : null;
};
// 13 a 19 dígitos seguidos (con espacios o guiones) parece un número de tarjeta completo.
const looksLikePan = (value: string | null) => Boolean(value && /^\d{13,19}$/.test(value.replace(/[\s-]/g, '')));

export function readPaymentDetails(kind: string, input: any, opts: { requiresReference?: boolean; methodName?: string } = {}): PaymentDetails {
  const d: PaymentDetails = {
    reference: text(input?.reference, 100),
    bank_name: text(input?.bank_name, 80),
    card_brand: text(input?.card_brand, 30),
    card_last4: text(input?.card_last4, 4),
    authorization_code: text(input?.authorization_code, 30),
    card_batch: text(input?.card_batch, 30),
    card_terminal: text(input?.card_terminal, 40),
    attachment_id: typeof input?.attachment_id === 'string' && UUID.test(input.attachment_id) ? input.attachment_id : null,
  };
  for (const field of [d.reference, d.authorization_code, d.card_batch, d.card_terminal, d.bank_name]) {
    if (looksLikePan(field)) throw new BadRequestException('No escribas el número completo de la tarjeta: solo los últimos 4 dígitos y la autorización del voucher.');
  }
  const name = opts.methodName ?? 'Este medio de pago';
  if (kind === 'card') {
    if (d.card_last4 && !/^\d{4}$/.test(d.card_last4)) throw new BadRequestException('De la tarjeta solo se registran los últimos 4 dígitos.');
    if (!d.authorization_code && !d.reference) throw new BadRequestException(`«${name}»: escribe el número de autorización del voucher.`);
  } else {
    d.card_brand = d.card_last4 = d.authorization_code = d.card_batch = d.card_terminal = null;
  }
  if (kind === 'transfer' || kind === 'deposit') {
    if (!d.bank_name) throw new BadRequestException(`«${name}»: indica el banco.`);
    if (!d.reference) throw new BadRequestException(`«${name}»: escribe el número de ${kind === 'deposit' ? 'depósito' : 'la transferencia'}.`);
  }
  if (kind === 'cheque' && !d.reference) throw new BadRequestException('Escribe el número del cheque.');
  if (opts.requiresReference && !d.reference && !d.authorization_code) throw new BadRequestException(`«${name}» requiere una referencia (voucher, lote o número de transacción).`);
  if (kind === 'cash') d.bank_name = null;
  return d;
}

/** Comprobante subido a la caja: debe ser de la empresa. */
export async function assertAttachment(client: Db, companyId: string, attachmentId: string | null) {
  if (!attachmentId) return;
  const r = await client.query('SELECT 1 FROM pos_attachments WHERE id = $1 AND company_id = $2', [attachmentId, companyId]);
  if (!r.rowCount) throw new BadRequestException('El comprobante adjunto no existe.');
}

const norm = (value: string | null) => (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Clave que identifica la operación bancaria o de tarjeta (null: no hay con qué identificarla). */
function operationKey(kind: string, d: PaymentDetails, methodName?: string): { op_kind: 'bank' | 'card' | 'cheque'; op_key: string } | null {
  if (kind === 'card') {
    const auth = norm(d.authorization_code || d.reference);
    return auth ? { op_kind: 'card', op_key: `${auth}|${norm(d.card_batch)}|${norm(d.card_last4)}` } : null;
  }
  if (kind === 'transfer' || kind === 'deposit' || kind === 'mobile_payment') {
    const ref = norm(d.reference);
    return ref ? { op_kind: 'bank', op_key: `${norm(d.bank_name || methodName || kind)}|${ref}` } : null;
  }
  if (kind === 'cheque') {
    const ref = norm(d.reference);
    return ref ? { op_kind: 'cheque', op_key: `${norm(d.bank_name)}|${ref}` } : null;
  }
  return null;
}

/**
 * Evita registrar dos veces la misma operación (D52): una transferencia, depósito, cheque o voucher
 * de tarjeta se usa una sola vez en la empresa. Se libera si se anula la venta.
 */
export async function claimOperation(
  client: Db,
  companyId: string,
  kind: string,
  d: PaymentDetails,
  source: { type: 'sale' | 'collection' | 'advance' | 'repair'; id: string; label: string },
  methodName?: string,
) {
  const key = operationKey(kind, d, methodName);
  if (!key) return;
  const existing = await client.query(
    'SELECT label FROM payment_operations WHERE company_id = $1 AND op_kind = $2 AND op_key = $3',
    [companyId, key.op_kind, key.op_key],
  );
  if (existing.rowCount) {
    const what = key.op_kind === 'card' ? 'Ese voucher de tarjeta' : key.op_kind === 'cheque' ? 'Ese cheque' : 'Esa operación bancaria';
    throw new ConflictException(`${what} ya se registró en ${existing.rows[0].label}. Revisa la referencia.`);
  }
  await client.query(
    `INSERT INTO payment_operations (company_id, op_kind, op_key, source_type, source_id, label) VALUES ($1, $2, $3, $4, $5, $6)`,
    [companyId, key.op_kind, key.op_key, source.type, source.id, source.label],
  );
}

/** Al anular una venta o un cobro, sus operaciones quedan libres para registrarse de nuevo. */
export async function releaseOperations(client: Db, sourceId: string) {
  await client.query('DELETE FROM payment_operations WHERE source_id = $1', [sourceId]);
}
