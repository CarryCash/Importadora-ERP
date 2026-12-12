import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { todayEc } from '../finance/receivables';
import { PosActor } from './pos.repository';
import { assertAttachment, claimOperation, readPaymentDetails } from './payment-details';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const MAX_ATTACHMENT = 5 * 1024 * 1024;
const ATTACHMENT_TYPES = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/i;

/**
 * Tesorería de la caja (D52): comprobantes adjuntos y anticipos de clientes.
 * Un anticipo es un pago sin venta: queda como saldo a favor del cliente (nota de crédito interna
 * con origen «advance») que el cobro ofrece en sus próximas compras.
 */
@Injectable()
export class PosTreasuryService {
  constructor(private readonly db: DatabaseService) {}

  // ─── Comprobantes ─────────────────────────────────────────────────────────
  async upload(actor: PosActor, file: any) {
    if (!file?.buffer?.length) throw new BadRequestException('Elige la foto o el PDF del comprobante.');
    if (!ATTACHMENT_TYPES.test(file.mimetype)) throw new BadRequestException('El comprobante debe ser una foto (JPG, PNG, WEBP) o un PDF.');
    if (file.size > MAX_ATTACHMENT) throw new BadRequestException('El comprobante pesa más de 5 MB.');
    const name = String(file.originalname || 'comprobante').slice(0, 160);
    const row = (await this.db.query(
      `INSERT INTO pos_attachments (company_id, file_name, mime_type, size_bytes, data, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, file_name, mime_type, size_bytes`,
      [actor.companyId, name, file.mimetype, file.size, file.buffer, actor.userId],
    )).rows[0];
    return row;
  }

  async attachment(actor: PosActor, id: string) {
    const row = (await this.db.query('SELECT file_name, mime_type, data FROM pos_attachments WHERE id = $1 AND company_id = $2', [id, actor.companyId])).rows[0];
    if (!row) throw new NotFoundException('Comprobante no encontrado.');
    return row as { file_name: string; mime_type: string; data: Buffer };
  }

  // ─── Anticipos ────────────────────────────────────────────────────────────
  async createAdvance(actor: PosActor, body: any) {
    const customerId = typeof body?.customer_id === 'string' && UUID.test(body.customer_id) ? body.customer_id : null;
    if (!customerId) throw new BadRequestException('Elige al cliente que deja el anticipo.');
    const amount = r2(Number(String(body?.amount ?? '').replace(',', '.')));
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Escribe el valor del anticipo.');
    if (typeof body?.payment_method_id !== 'string' || !UUID.test(body.payment_method_id)) throw new BadRequestException('Elige la forma de pago.');
    const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 300) || null : null;

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = (await client.query(
        `SELECT id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open' FOR SHARE`,
        [actor.companyId, actor.userId],
      )).rows[0];
      if (!session) throw new ConflictException('Abre tu caja antes de recibir un anticipo.');
      const customer = (await client.query('SELECT id, name, is_active FROM customers WHERE id = $1 AND company_id = $2', [customerId, actor.companyId])).rows[0];
      if (!customer) throw new NotFoundException('Cliente no encontrado.');
      if (!customer.is_active) throw new BadRequestException('El cliente está inactivo.');
      const method = (await client.query(
        'SELECT id, name, kind, requires_reference FROM payment_methods WHERE id = $1 AND company_id = $2 AND is_active',
        [body.payment_method_id, actor.companyId],
      )).rows[0];
      if (!method) throw new BadRequestException('La forma de pago no existe o está desactivada.');
      const details = readPaymentDetails(method.kind, body, { requiresReference: method.requires_reference, methodName: method.name });
      await assertAttachment(client, actor.companyId, details.attachment_id);
      let tendered: number | null = null;
      if (method.kind === 'cash' && body?.tendered_amount !== undefined && body?.tendered_amount !== null && body?.tendered_amount !== '') {
        tendered = r2(Number(String(body.tendered_amount).replace(',', '.')));
        if (!Number.isFinite(tendered) || tendered < amount) throw new BadRequestException('El efectivo recibido no puede ser menor que el anticipo.');
      }

      const year = todayEc().slice(0, 4);
      const seq = (await client.query(
        `SELECT COALESCE(MAX(substring(advance_number from 9)::int), 0) + 1 n FROM customer_advances WHERE company_id = $1 AND advance_number LIKE $2`,
        [actor.companyId, `AN-${year}-%`],
      )).rows[0].n;
      const number = `AN-${year}-${String(seq).padStart(6, '0')}`;
      const note = (await client.query(
        `INSERT INTO customer_credit_notes (company_id, customer_id, credit_number, amount, balance, created_by, origin) VALUES ($1, $2, $3, $4, $4, $5, 'advance') RETURNING id`,
        [actor.companyId, customerId, number, amount, actor.userId],
      )).rows[0];
      const advance = (await client.query(
        `INSERT INTO customer_advances (company_id, customer_id, advance_number, amount, method, payment_method_id, reference, bank_name, card_brand, card_last4,
           authorization_code, card_batch, card_terminal, attachment_id, tendered_amount, notes, cash_session_id, credit_note_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
        [actor.companyId, customerId, number, amount, method.kind, method.id, details.reference, details.bank_name, details.card_brand, details.card_last4,
          details.authorization_code, details.card_batch, details.card_terminal, details.attachment_id, tendered, notes, session.id, note.id, actor.userId],
      )).rows[0];
      await claimOperation(client, actor.companyId, method.kind, details, { type: 'advance', id: advance.id, label: `el anticipo ${number}` }, method.name);
      if (method.kind === 'cash') {
        await client.query(
          `INSERT INTO cash_movements (company_id, session_id, movement_type, amount, reason, created_by, source) VALUES ($1, $2, 'cash_in', $3, $4, $5, 'advance')`,
          [actor.companyId, session.id, amount, `Anticipo ${number} de ${customer.name}`, actor.userId],
        );
      }
      await client.query(
        `INSERT INTO audit_logs (company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'pos.advance', 'customer_advances', $3, 200, $4::jsonb)`,
        [actor.companyId, actor.userId, advance.id, JSON.stringify({ number, amount, method: method.kind, customer_id: customerId })],
      );
      await client.query('COMMIT');
      return this.advanceReceipt(actor, advance.id);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Recibo del anticipo (comprobante de pago interno, no tributario). */
  async advanceReceipt(actor: PosActor, id: string) {
    const row = (await this.db.query(
      `SELECT a.id, a.advance_number, a.amount, a.method, pm.name method_name, a.reference, a.bank_name, a.card_brand, a.card_last4, a.authorization_code,
              a.card_batch, a.tendered_amount, a.notes, a.created_at, c.name customer_name, c.identification_number customer_identification,
              cn.balance, u.full_name cashier_name, t.code terminal_code, b.name branch_name,
              (SELECT COALESCE(NULLIF(trade_name, ''), legal_name) FROM companies WHERE id = a.company_id) company_name
       FROM customer_advances a JOIN customers c ON c.id = a.customer_id JOIN customer_credit_notes cn ON cn.id = a.credit_note_id
       LEFT JOIN payment_methods pm ON pm.id = a.payment_method_id LEFT JOIN users u ON u.id = a.created_by
       LEFT JOIN cash_sessions s ON s.id = a.cash_session_id LEFT JOIN pos_terminals t ON t.id = s.terminal_id LEFT JOIN branches b ON b.id = s.branch_id
       WHERE a.id = $1 AND a.company_id = $2`,
      [id, actor.companyId],
    )).rows[0];
    if (!row) throw new NotFoundException('Anticipo no encontrado.');
    const amount = Number(row.amount);
    const tendered = row.tendered_amount === null ? null : Number(row.tendered_amount);
    return { ...row, amount, tendered_amount: tendered, change: tendered === null ? 0 : r2(tendered - amount), balance: Number(row.balance) };
  }
}
