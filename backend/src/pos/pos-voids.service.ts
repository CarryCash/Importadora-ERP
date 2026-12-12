import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { PosHeldService } from './pos-held.service';
import { PosCardService } from './pos-card.service';
import { PosPolicyService } from './pos-policy.service';
import { PosSalesService } from './pos-sales.service';
import { PosActor } from './pos.repository';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Anulaciones con solicitud y autorización (D53). Quien tiene pos.void anula directamente; el cajero
 * sin ese permiso la anula con la clave de un supervisor en la caja o deja la solicitud pendiente para
 * que la apruebe un supervisor desde el ERP. Siempre con motivo; si se cobró con tarjeta, con la
 * referencia del reverso en el datáfono. Nada se borra: la venta queda «Anulada» con su historial.
 */
@Injectable()
export class PosVoidsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly policy: PosPolicyService,
    private readonly sales: PosSalesService,
  ) {}

  private async sale(client: any, actor: PosActor, saleId: string) {
    const s = (await client.query(
      `SELECT s.id, s.sale_number, s.status, s.cash_session_id, cs.status session_status,
              EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = s.id AND p.method = 'card' AND p.card_intent_id IS NULL) has_card
       FROM sales s LEFT JOIN cash_sessions cs ON cs.id = s.cash_session_id
       WHERE s.id = $1 AND s.company_id = $2 AND ($3::uuid IS NULL OR s.branch_id = $3) FOR UPDATE OF s`,
      [saleId, actor.companyId, actor.branchScope],
    )).rows[0];
    if (!s) throw new NotFoundException('Venta no encontrada.');
    if (!s.cash_session_id) throw new BadRequestException('La venta no se registró en el punto de venta; anúlala desde Ventas.');
    if (s.status === 'cancelled') throw new ConflictException('La venta ya está anulada.');
    if (s.session_status !== 'open') throw new ConflictException('La caja de esta venta ya se cerró: no se puede anular. Registra una devolución.');
    return s;
  }

  private cardReference(sale: { has_card: boolean }, value: unknown) {
    const ref = typeof value === 'string' ? value.trim().slice(0, 100) : '';
    if (sale.has_card && !ref) throw new BadRequestException('La venta se cobró con tarjeta: anula primero el voucher en el datáfono y escribe la referencia del reverso.');
    return ref || null;
  }

  /** Pide (o hace, si se puede) la anulación de una venta del POS. */
  async request(actor: PosActor, saleId: string, body: any) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const sale = await this.sale(client, actor, saleId);
      const { reason_id, reason } = await PosHeldService.resolveReason(client, actor.companyId, 'void', body?.reason_id, body?.reason);
      if (reason.length < 3) throw new BadRequestException('Escribe el motivo de la anulación.');
      const reversal = typeof body?.card_reversal_reference === 'string' ? body.card_reversal_reference.trim().slice(0, 100) || null : null;
      const pending = (await client.query(`SELECT id FROM pos_void_requests WHERE sale_id = $1 AND status = 'pending' FOR UPDATE`, [saleId])).rows[0];

      // ¿Quién aprueba? El mismo usuario si puede anular; si no, el supervisor que puso su clave en la caja.
      let approver: string | null = null;
      if (await this.policy.hasPermission(actor, 'pos.void', client)) approver = actor.userId;
      else if (body?.authorization_id) {
        const session = (await client.query(`SELECT id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open'`, [actor.companyId, actor.userId])).rows[0];
        if (!session) throw new ConflictException('Abre tu caja para pedir la anulación.');
        approver = await this.policy.consumeAuthorization(client, actor, session.id, 'void', body.authorization_id);
      }

      if (!approver) {
        if (pending) throw new ConflictException('Esa venta ya tiene una solicitud de anulación pendiente.');
        const created = (await client.query(
          `INSERT INTO pos_void_requests (company_id, sale_id, session_id, reason_id, reason, card_reversal_reference, requested_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [actor.companyId, saleId, sale.cash_session_id, reason_id, reason, reversal, actor.userId],
        )).rows[0];
        await this.audit(client, actor, 'pos.void_req', created.id, { sale_number: sale.sale_number, reason });
        await client.query('COMMIT');
        return { status: 'pending', request_id: created.id, sale_number: sale.sale_number };
      }

      if (pending) await client.query(`UPDATE pos_void_requests SET status = 'cancelled', decided_by = $2, decided_at = now(), decision_notes = 'Reemplazada por una anulación directa' WHERE id = $1`, [pending.id, actor.userId]);
      const request = (await client.query(
        `INSERT INTO pos_void_requests (company_id, sale_id, session_id, reason_id, reason, card_reversal_reference, requested_by, status, decided_by, decided_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'approved', $8, now()) RETURNING id`,
        [actor.companyId, saleId, sale.cash_session_id, reason_id, reason, reversal, actor.userId, approver],
      )).rows[0];
      const result = await this.sales.voidInTransaction(client, actor, saleId, reason, approver);
      // Después de las demás validaciones (despacho, deuda con cobros…): el reverso del voucher de tarjeta.
      // Lo cobrado en el datáfono integrado (D67) debe estar anulado allí; la referencia la pone el datáfono.
      const integrated = await PosCardService.integratedReversal(client, saleId);
      this.cardReference(sale, reversal);
      if (integrated) await client.query('UPDATE pos_void_requests SET card_reversal_reference = $2 WHERE id = $1', [request.id, [reversal, integrated].filter(Boolean).join(' · ').slice(0, 100)]);
      await client.query('COMMIT');
      return { ...result, request_id: request.id };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Solicitudes (bandeja del ERP). status: pending | approved | rejected | all. */
  async list(actor: PosActor, status: string) {
    const st = ['pending', 'approved', 'rejected', 'cancelled'].includes(status) ? status : null;
    return (await this.db.query(
      `SELECT r.id, r.status, r.reason, r.card_reversal_reference, r.requested_at, r.decided_at, r.decision_notes,
              s.id sale_id, s.sale_number, s.total_amount::float total, (s.created_at AT TIME ZONE 'UTC') sale_created_at, c.name customer_name,
              ru.full_name requested_by_name, du.full_name decided_by_name, t.code terminal_code, cs.status session_status,
              EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = s.id AND p.method = 'card' AND p.card_intent_id IS NULL) has_card,
              EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = s.id AND p.card_intent_id IS NOT NULL) has_integrated_card
       FROM pos_void_requests r JOIN sales s ON s.id = r.sale_id LEFT JOIN customers c ON c.id = s.customer_id
       LEFT JOIN users ru ON ru.id = r.requested_by LEFT JOIN users du ON du.id = r.decided_by
       LEFT JOIN cash_sessions cs ON cs.id = r.session_id LEFT JOIN pos_terminals t ON t.id = cs.terminal_id
       WHERE r.company_id = $1 AND ($2::uuid IS NULL OR s.branch_id = $2) AND ($3::text IS NULL OR r.status = $3)
       ORDER BY (r.status = 'pending') DESC, r.requested_at DESC LIMIT 300`,
      [actor.companyId, actor.branchScope, st],
    )).rows;
  }

  /** Un supervisor aprueba la solicitud: se anula la venta (si su caja sigue abierta). */
  async approve(actor: PosActor, id: string, body: any) {
    if (!UUID.test(id)) throw new BadRequestException('Solicitud no válida.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const req = (await client.query(`SELECT * FROM pos_void_requests WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, actor.companyId])).rows[0];
      if (!req) throw new NotFoundException('Solicitud no encontrada.');
      if (req.status !== 'pending') throw new ConflictException('La solicitud ya se resolvió.');
      if (req.requested_by === actor.userId) throw new ForbiddenException('Otra persona debe aprobar tu propia solicitud.');
      const sale = await this.sale(client, actor, req.sale_id);
      const card = (typeof body?.card_reversal_reference === 'string' && body.card_reversal_reference.trim()) || req.card_reversal_reference || null;
      const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 300) || null : null;
      await client.query(
        `UPDATE pos_void_requests SET status = 'approved', decided_by = $2, decided_at = now(), decision_notes = $3, card_reversal_reference = $4 WHERE id = $1`,
        [id, actor.userId, notes, card],
      );
      const result = await this.sales.voidInTransaction(client, actor, req.sale_id, req.reason, actor.userId);
      const integrated = await PosCardService.integratedReversal(client, req.sale_id);
      this.cardReference(sale, card);
      if (integrated) await client.query('UPDATE pos_void_requests SET card_reversal_reference = $2 WHERE id = $1', [id, [card, integrated].filter(Boolean).join(' · ').slice(0, 100)]);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async reject(actor: PosActor, id: string, body: any) {
    if (!UUID.test(id)) throw new BadRequestException('Solicitud no válida.');
    const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 300) : '';
    if (notes.length < 3) throw new BadRequestException('Explica por qué se rechaza.');
    const r = await this.db.query(
      `UPDATE pos_void_requests SET status = 'rejected', decided_by = $3, decided_at = now(), decision_notes = $4
       WHERE id = $1 AND company_id = $2 AND status = 'pending' RETURNING id`,
      [id, actor.companyId, actor.userId, notes],
    );
    if (!r.rowCount) throw new ConflictException('La solicitud ya se resolvió o no existe.');
    await this.audit(this.db, actor, 'pos.void_reject', id, { notes });
    return { success: true };
  }

  /** Solicitudes de las ventas de una sesión (para que el cajero vea en qué quedó la suya). */
  async forSession(actor: PosActor, sessionId: string) {
    return (await this.db.query(
      `SELECT r.sale_id, r.status, r.reason, r.decision_notes, du.full_name decided_by_name, r.requested_at, r.decided_at
       FROM pos_void_requests r LEFT JOIN users du ON du.id = r.decided_by
       WHERE r.company_id = $1 AND r.session_id = $2 ORDER BY r.requested_at`,
      [actor.companyId, sessionId],
    )).rows;
  }

  private async audit(client: any, actor: PosActor, action: string, id: string, changes: object) {
    await client.query(
      `INSERT INTO audit_logs (company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'pos_void_requests', $4, 200, $5::jsonb)`,
      [actor.companyId, actor.userId, action, id, JSON.stringify(changes)],
    );
  }
}
