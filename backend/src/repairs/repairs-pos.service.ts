import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import { assertAttachment, claimOperation, readPaymentDetails } from '../pos/payment-details';
import { OPEN_STATUSES, STATUS_LABELS, phoneKey, type RepairStatus } from './repair-rules';
import { type Actor, FOLD, paidTotal, RepairsService } from './repairs.service';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAY_KINDS = ['cash', 'card', 'transfer', 'deposit', 'mobile_payment', 'cheque'];

function amountOf(value: unknown, field: string) {
  if (value === undefined || value === null || value === '') return null;
  const n = r2(Number(String(value).replace(',', '.')));
  if (!Number.isFinite(n) || n < 0 || n > 100000) throw new BadRequestException(`«${field}» no es un valor válido.`);
  return n;
}

/**
 * Servicio técnico en la Caja (D89): la cajera recibe el equipo en lugar del papelito pegado, cobra el abono
 * o el total, busca los equipos del cliente y entrega cobrando el saldo. El técnico sigue la orden en el ERP.
 */
@Injectable()
export class RepairsPosService {
  constructor(
    private readonly db: DatabaseService,
    private readonly repairs: RepairsService,
  ) {}

  async meta(actor: Actor) {
    const [settings, privacy, company] = await Promise.all([
      this.repairs.settings(actor.companyId),
      this.repairs.privacyText(actor.companyId),
      this.db.query(`SELECT COALESCE(NULLIF(trade_name, ''), legal_name) AS name, phone FROM companies WHERE id = $1`, [actor.companyId]),
    ]);
    return {
      quick_jobs: settings.quickJobs,
      warranty_days: settings.warrantyDays,
      statuses: STATUS_LABELS,
      company: company.rows[0] ?? null,
      conditions: settings.conditions,
      privacy,
    };
  }

  /** Busca por número de orden, código del comprobante, nombre, teléfono o IMEI. Todos los equipos del cliente. */
  async search(actor: Actor, raw: unknown) {
    const q = String(raw ?? '').trim().slice(0, 80);
    if (q.length < 2) return { items: [] };
    const digits = q.replace(/\D/g, '');
    const number = /^(os-?)?\d{1,6}$/i.test(q) ? `OS-${digits.padStart(6, '0')}` : null;
    const token = /[0-9a-f]{32}/i.exec(q)?.[0]?.toLowerCase() ?? null;
    const key = phoneKey(q);
    const r = await this.db.query(
      `SELECT o.id, o.number, o.status, o.brand, o.model, o.reported_issue, o.estimated_price::float AS estimated_price, o.final_price::float AS final_price,
              o.advance::float AS advance, o.contact_phone, o.pending_work, o.created_at, o.delivered_at, o.warranty_expires_on, o.customer_id,
              c.name AS customer_name, u.full_name AS received_by,
              (SELECT COALESCE(SUM(p.amount), 0)::float FROM repair_payments p WHERE p.order_id = o.id) AS paid_pos,
              (SELECT COUNT(*)::int FROM repair_payments p WHERE p.order_id = o.id) AS payments
         FROM repair_orders o JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = o.created_by
        WHERE o.company_id = $1 AND o.status <> 'cancelled'
          AND ( o.number = $2 OR o.qr_token = $3
                OR ($2::text IS NULL AND $3::text IS NULL AND (o.number ILIKE '%' || $4 || '%' OR ${FOLD('c.name')} LIKE '%' || ${FOLD('$4')} || '%'
                OR o.imei ILIKE '%' || $4 || '%' OR (o.brand || ' ' || o.model) ILIKE '%' || $4 || '%'
                OR ($5::text IS NOT NULL AND right(regexp_replace(COALESCE(o.contact_phone, ''), '\\D', '', 'g'), 9) = $5)))
                OR o.customer_id IN (SELECT o2.customer_id FROM repair_orders o2 WHERE o2.company_id = $1 AND (o2.number = $2 OR o2.qr_token = $3)) )
        ORDER BY (o.status = ANY($6)) DESC, o.created_at DESC LIMIT 40`,
      [actor.companyId, number, token, q, key, OPEN_STATUSES],
    );
    return { items: r.rows.map((o: any) => this.summary(o)) };
  }

  private summary(o: any) {
    const paid = o.payments ? Number(o.paid_pos) : Number(o.advance ?? 0);
    const price = o.final_price ?? o.estimated_price;
    return {
      id: o.id,
      number: o.number,
      status: o.status as RepairStatus,
      status_label: STATUS_LABELS[o.status as RepairStatus] ?? o.status,
      open: OPEN_STATUSES.includes(o.status),
      customer_id: o.customer_id,
      customer_name: o.customer_name,
      contact_phone: o.contact_phone,
      device: `${o.brand} ${o.model}`.trim(),
      job: o.reported_issue,
      price,
      paid,
      balance: price === null || price === undefined ? null : r2(Math.max(Number(price) - paid, 0)),
      pending_work: o.pending_work,
      received_by: o.received_by,
      created_at: o.created_at,
      delivered_at: o.delivered_at,
      warranty_expires_on: o.warranty_expires_on,
    };
  }

  /** Lo que la cajera necesita para responder al cliente: estado, qué se hizo, qué falta y lo pagado. Sin fotos. */
  async detail(actor: Actor, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('La orden no existe.');
    const r = await this.db.query(
      `SELECT o.*, o.estimated_price::float AS estimated_price, o.final_price::float AS final_price, o.advance::float AS advance,
              c.name AS customer_name, u.full_name AS received_by, 0 AS payments, 0 AS paid_pos
         FROM repair_orders o JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = o.created_by
        WHERE o.id = $1 AND o.company_id = $2`,
      [id, actor.companyId],
    );
    const o = r.rows[0];
    if (!o) throw new NotFoundException('La orden no existe.');
    const [payments, findings, company] = await Promise.all([
      this.repairs.payments(id),
      this.db.query(
        `SELECT f.kind, f.title, f.description, f.created_at, u.full_name AS created_by_name
           FROM repair_findings f LEFT JOIN users u ON u.id = f.created_by
          WHERE f.order_id = $1 AND f.kind IN ('finding', 'repair', 'approval', 'delivery') ORDER BY f.created_at`,
        [id],
      ),
      this.db.query(
        `SELECT COALESCE(NULLIF(c.trade_name, ''), c.legal_name) AS name, c.phone, b.name AS branch_name
           FROM companies c LEFT JOIN branches b ON b.id = $2 WHERE c.id = $1`,
        [actor.companyId, o.branch_id],
      ),
    ]);
    const paid = paidTotal(o, payments);
    const s = this.summary({ ...o, payments: payments.length, paid_pos: paid });
    return {
      ...s,
      paid,
      brand: o.brand,
      model: o.model,
      warranty_days: o.warranty_days,
      final_price: o.final_price,
      estimated_price: o.estimated_price,
      received_by_name: o.received_by_name,
      qr_token: o.qr_token,
      company: company.rows[0] ?? null,
      payments,
      findings: findings.rows,
    };
  }

  /** Recepción rápida: nombre, teléfono opcional, equipo, trabajo, valor y abono o pago total. */
  async create(actor: Actor, body: any) {
    const price = amountOf(body?.price, 'Valor');
    const paid = amountOf(body?.paid, 'Abono') ?? 0;
    if (price !== null && paid > price) throw new BadRequestException('El abono no puede ser mayor que el valor.');
    const job = String(body?.job ?? '').trim();
    if (!job) throw new BadRequestException('Escriba qué se repara (por ejemplo «Pantalla (DP)»).');
    const customerId = typeof body?.customer_id === 'string' && UUID.test(body.customer_id) ? body.customer_id : undefined;
    const name = String(body?.customer_name ?? '').trim();
    if (!customerId && !name) throw new BadRequestException('Escriba el nombre y apellido del cliente.');
    const phone = String(body?.phone ?? '').trim() || undefined;
    const created = await this.repairs.create(
      actor,
      {
        brand: body?.brand,
        model: body?.model,
        device_type: body?.device_type ?? 'celular',
        reported_issue: job,
        intake_notes: body?.notes,
        estimated_price: price,
        advance: paid,
        customer_id: customerId,
        new_customer: customerId ? undefined : { name, phone },
        contact_phone: phone,
        // El aviso de privacidad va impreso en el comprobante que se entrega al cliente.
        privacy_informed: true,
      },
      {
        source: 'pos',
        after: async (client, order) => {
          if (paid > 0) await this.charge(client, actor, order.id, `la orden ${order.number}`, 'advance', paid, body?.payment);
        },
      },
    );
    return this.detail(actor, created.id);
  }

  /** Entrega (o devolución sin reparar) en la Caja, cobrando el saldo pendiente. */
  async deliver(actor: Actor, id: string, body: any) {
    if (!UUID.test(id)) throw new NotFoundException('La orden no existe.');
    await this.repairs.deliver(actor, id, body, async (client, o, finalPrice) => {
      const payments = (await client.query(`SELECT kind, amount::float AS amount FROM repair_payments WHERE order_id = $1`, [id])).rows;
      const paid = paidTotal(o, payments);
      const balance = r2(Math.max(Number(finalPrice ?? 0) - paid, 0));
      if (balance > 0) await this.charge(client, actor, id, `la orden ${o.number}`, 'balance', balance, body?.payment);
    });
    return this.detail(actor, id);
  }

  /** Cobro en la caja abierta del usuario: efectivo al cajón, el resto al cuadre por forma de pago. */
  private async charge(client: PoolClient, actor: Actor, orderId: string, label: string, kind: 'advance' | 'balance', amount: number, payment: any) {
    const session = (await client.query(
      `SELECT id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open' FOR SHARE`,
      [actor.companyId, actor.userId],
    )).rows[0];
    if (!session) throw new ConflictException('Abra su caja antes de cobrar.');
    const methodId = payment?.payment_method_id;
    if (typeof methodId !== 'string' || !UUID.test(methodId)) throw new BadRequestException('Elija la forma de pago.');
    const method = (await client.query(
      'SELECT id, name, kind, requires_reference FROM payment_methods WHERE id = $1 AND company_id = $2 AND is_active',
      [methodId, actor.companyId],
    )).rows[0];
    if (!method) throw new BadRequestException('La forma de pago no existe o está desactivada.');
    if (!PAY_KINDS.includes(method.kind)) throw new BadRequestException('Esa forma de pago no se usa para cobrar reparaciones.');
    const details = readPaymentDetails(method.kind, payment ?? {}, { requiresReference: method.requires_reference, methodName: method.name });
    await assertAttachment(client, actor.companyId, details.attachment_id);
    let tendered: number | null = null;
    if (method.kind === 'cash' && payment?.tendered_amount !== undefined && payment?.tendered_amount !== null && payment?.tendered_amount !== '') {
      tendered = amountOf(payment.tendered_amount, 'Efectivo recibido');
      if (tendered === null || tendered < amount) throw new BadRequestException('El efectivo recibido no alcanza.');
    }
    const row = (await client.query(
      `INSERT INTO repair_payments (company_id, order_id, kind, amount, method, payment_method_id, reference, bank_name, card_brand, card_last4,
                                    authorization_code, card_batch, card_terminal, attachment_id, tendered_amount, cash_session_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
      [actor.companyId, orderId, kind, amount, method.kind, method.id, details.reference, details.bank_name, details.card_brand, details.card_last4,
        details.authorization_code, details.card_batch, details.card_terminal, details.attachment_id, tendered, session.id, actor.userId],
    )).rows[0];
    await claimOperation(client, actor.companyId, method.kind, details, { type: 'repair', id: row.id, label }, method.name);
    if (method.kind === 'cash') {
      await client.query(
        `INSERT INTO cash_movements (company_id, session_id, movement_type, amount, reason, created_by, source) VALUES ($1, $2, 'cash_in', $3, $4, $5, 'repair')`,
        [actor.companyId, session.id, amount, `${kind === 'advance' ? 'Abono' : 'Saldo'} de ${label}`, actor.userId],
      );
    }
    await client.query(
      `INSERT INTO repair_events (company_id, order_id, event, detail, created_by) VALUES ($1, $2, 'payment', $3, $4)`,
      [actor.companyId, orderId, JSON.stringify({ kind, amount, method: method.name }), actor.userId],
    );
  }
}
