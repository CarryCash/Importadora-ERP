import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { availableQuantity, reservedQuantity } from './held-reservations';
import { PosPolicyService } from './pos-policy.service';
import { PosActor } from './pos.repository';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CART_BYTES = 250_000;

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

/** Motivos de partida (el admin los cambia en Cajas → Parámetros). */
const DEFAULT_REASONS: Record<'return' | 'void', string[]> = {
  return: ['Producto defectuoso', 'No era lo que pidió', 'Medida o modelo equivocado', 'Cambio de opinión', 'Garantía'],
  void: ['Error al registrar productos', 'Forma de pago equivocada', 'Cliente equivocado', 'Cobro duplicado', 'El cliente desistió antes de llevarse'],
};

/**
 * Ventas en espera (D53): se guardan en el servidor con número, cliente, observaciones, quién la
 * suspendió y vencimiento. Cualquier cajero de la sucursal la retoma; nunca se borran, cambian de
 * estado (en espera → retomada → vendida / descartada / vencida). Si la empresa lo activa, la
 * mercadería queda apartada mientras siga vigente.
 */
@Injectable()
export class PosHeldService {
  constructor(
    private readonly db: DatabaseService,
    private readonly policy: PosPolicyService,
  ) {}

  private async openSession(client: Db, actor: PosActor) {
    const s = (await client.query(
      `SELECT id, branch_id, terminal_id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open'`,
      [actor.companyId, actor.userId],
    )).rows[0];
    if (!s) throw new ConflictException('Abre tu caja primero.');
    return s as { id: string; branch_id: string; terminal_id: string };
  }

  /** Marca como vencidas las que pasaron su hora (nunca se borran). */
  private async expire(client: Db, companyId: string) {
    await client.query(
      `UPDATE pos_held_sales SET status = 'expired', closed_at = now(), close_reason = 'Venció sin cobrarse'
       WHERE company_id = $1 AND status IN ('held', 'resumed') AND expires_at <= now()`,
      [companyId],
    );
  }

  private select(where: string) {
    return `SELECT h.id, h.hold_number, h.customer_id, c.name customer_name, c.identification_number customer_identification, h.cart, h.discount::float discount,
                   h.price_list_id, h.notes, h.units::float units, h.estimated_total::float estimated_total, h.status, h.reserves_stock,
                   h.held_at, h.expires_at, hb.full_name held_by_name, h.held_by, h.resumed_at, rb.full_name resumed_by_name, h.resumed_by,
                   h.closed_at, cb.full_name closed_by_name, h.close_reason, s.sale_number, t.code terminal_code
            FROM pos_held_sales h LEFT JOIN customers c ON c.id = h.customer_id LEFT JOIN users hb ON hb.id = h.held_by
            LEFT JOIN users rb ON rb.id = h.resumed_by LEFT JOIN users cb ON cb.id = h.closed_by LEFT JOIN sales s ON s.id = h.sale_id
            LEFT JOIN pos_terminals t ON t.id = h.terminal_id
            WHERE ${where}`;
  }

  /** Ventas en espera vigentes de la sucursal de la caja abierta. */
  async list(actor: PosActor) {
    await this.expire(this.db, actor.companyId);
    const session = await this.openSession(this.db, actor);
    return (await this.db.query(
      `${this.select(`h.company_id = $1 AND h.branch_id = $2 AND h.status IN ('held', 'resumed')`)} ORDER BY h.held_at`,
      [actor.companyId, session.branch_id],
    )).rows;
  }

  /** Historial para el ERP (todas las sucursales del alcance, por fechas). */
  async history(actor: PosActor, from: string, to: string) {
    await this.expire(this.db, actor.companyId);
    return (await this.db.query(
      `${this.select(`h.company_id = $1 AND ($2::uuid IS NULL OR h.branch_id = $2)
         AND (h.held_at AT TIME ZONE 'America/Guayaquil')::date BETWEEN $3::date AND $4::date`)} ORDER BY h.held_at DESC LIMIT 500`,
      [actor.companyId, actor.branchScope, from, to],
    )).rows;
  }

  /**
   * Suspende la venta. Con `id` vuelve a guardar una que el mismo cajero había retomado.
   * `items` (producto y unidades base) sirve para apartar la mercadería si la empresa lo usa.
   */
  async hold(actor: PosActor, body: any) {
    const cart = Array.isArray(body?.cart) ? body.cart : null;
    if (!cart?.length) throw new BadRequestException('No hay productos para dejar en espera.');
    if (cart.length > 300 || JSON.stringify(cart).length > MAX_CART_BYTES) throw new BadRequestException('La venta es demasiado grande para dejarla en espera.');
    const items: Array<{ product_id: string; quantity: number }> = [];
    for (const i of Array.isArray(body?.items) ? body.items : []) {
      const q = Number(i?.quantity);
      if (!UUID.test(String(i?.product_id ?? '')) || !Number.isFinite(q) || q <= 0) throw new BadRequestException('Un producto de la venta no es válido.');
      const same = items.find((x) => x.product_id === i.product_id);
      if (same) same.quantity += q;
      else items.push({ product_id: i.product_id, quantity: q });
    }
    const customerId = body?.customer_id ? String(body.customer_id) : null;
    if (customerId && !UUID.test(customerId)) throw new BadRequestException('El cliente no es válido.');
    const discount = Number(body?.discount ?? 0);
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) throw new BadRequestException('El descuento general no es válido.');
    const priceListId = body?.price_list_id && UUID.test(String(body.price_list_id)) ? body.price_list_id : null;
    const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 500) || null : null;
    const total = Number(body?.estimated_total ?? 0);
    const units = items.reduce((t, i) => t + i.quantity, 0);

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = await this.openSession(client, actor);
      const settings = await this.policy.settings(actor.companyId, client);
      if (customerId) {
        const c = await client.query('SELECT 1 FROM customers WHERE id = $1 AND company_id = $2', [customerId, actor.companyId]);
        if (!c.rowCount) throw new NotFoundException('Cliente no encontrado.');
      }
      let id: string;
      let number: string;
      if (body?.id) {
        const current = (await client.query('SELECT id, hold_number, status, resumed_by FROM pos_held_sales WHERE id = $1 AND company_id = $2 FOR UPDATE', [body.id, actor.companyId])).rows[0];
        if (!current) throw new NotFoundException('Venta en espera no encontrada.');
        if (current.status !== 'resumed' || current.resumed_by !== actor.userId) throw new ConflictException('Esa venta en espera ya no está en tu caja.');
        id = current.id;
        number = current.hold_number;
        await client.query(
          `UPDATE pos_held_sales SET cart = $2::jsonb, customer_id = $3, discount = $4, price_list_id = $5, notes = $6, units = $7, estimated_total = $8,
             status = 'held', reserves_stock = $9, held_by = $10, held_at = now(), expires_at = now() + make_interval(secs => $11 * 3600),
             terminal_id = $12, resumed_by = NULL, resumed_at = NULL WHERE id = $1`,
          [id, JSON.stringify(cart), customerId, discount, priceListId, notes, units, Number.isFinite(total) ? total : 0, settings.hold_reserve_stock, actor.userId, settings.hold_hours, session.terminal_id],
        );
        await client.query('DELETE FROM pos_held_sale_items WHERE held_sale_id = $1', [id]);
      } else {
        const year = new Date().getFullYear();
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`held:${actor.companyId}:${year}`]);
        const seq = (await client.query(
          `SELECT COALESCE(MAX(substring(hold_number from 10)::int), 0) + 1 n FROM pos_held_sales WHERE company_id = $1 AND hold_number LIKE $2`,
          [actor.companyId, `ESP-${year}-%`],
        )).rows[0].n;
        number = `ESP-${year}-${String(seq).padStart(6, '0')}`;
        id = (await client.query(
          `INSERT INTO pos_held_sales (company_id, branch_id, terminal_id, hold_number, customer_id, cart, discount, price_list_id, notes, units, estimated_total,
             reserves_stock, held_by, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, now() + make_interval(secs => $14 * 3600)) RETURNING id`,
          [actor.companyId, session.branch_id, session.terminal_id, number, customerId, JSON.stringify(cart), discount, priceListId, notes, units,
            Number.isFinite(total) ? total : 0, settings.hold_reserve_stock, actor.userId, settings.hold_hours],
        )).rows[0].id;
      }
      // Apartar la mercadería: no se puede apartar más de lo que hay libre.
      if (settings.hold_reserve_stock) {
        for (const item of items) {
          const [available, reserved] = await Promise.all([
            availableQuantity(client, actor.companyId, session.branch_id, item.product_id),
            reservedQuantity(client, actor.companyId, session.branch_id, item.product_id, id),
          ]);
          if (item.quantity > available - reserved + 1e-9) {
            const name = (await client.query('SELECT name FROM products WHERE id = $1', [item.product_id])).rows[0]?.name ?? 'un producto';
            throw new ConflictException(`No se puede apartar ${item.quantity} de ${name}: quedan ${Math.max(available - reserved, 0)} libres${reserved ? ` (${reserved} ya apartadas en otras ventas en espera)` : ''}.`);
          }
          await client.query('INSERT INTO pos_held_sale_items (held_sale_id, product_id, quantity) VALUES ($1, $2, $3)', [id, item.product_id, item.quantity]);
        }
      }
      await this.audit(client, actor, 'pos.hold', id, { number, units, total });
      await client.query('COMMIT');
      return (await this.db.query(this.select('h.id = $1'), [id])).rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Retomar: la venta pasa a la caja de quien la retoma (si otro cajero la tiene abierta, pide confirmar). */
  async resume(actor: PosActor, id: string, body: any) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await this.expire(client, actor.companyId);
      const session = await this.openSession(client, actor);
      const row = (await client.query(
        `SELECT h.id, h.status, h.branch_id, h.resumed_by, u.full_name resumed_by_name FROM pos_held_sales h LEFT JOIN users u ON u.id = h.resumed_by
         WHERE h.id = $1 AND h.company_id = $2 FOR UPDATE OF h`,
        [id, actor.companyId],
      )).rows[0];
      if (!row) throw new NotFoundException('Venta en espera no encontrada.');
      if (row.branch_id !== session.branch_id) throw new ForbiddenException('Esa venta en espera es de otra sucursal.');
      if (row.status === 'expired') throw new ConflictException('La venta en espera venció.');
      if (!['held', 'resumed'].includes(row.status)) throw new ConflictException('Esa venta en espera ya se cerró.');
      if (row.status === 'resumed' && row.resumed_by !== actor.userId && body?.force !== true) {
        throw new ConflictException(`La está atendiendo ${row.resumed_by_name ?? 'otro cajero'}. Confirma para tomarla tú.`);
      }
      await client.query(`UPDATE pos_held_sales SET status = 'resumed', resumed_by = $2, resumed_at = now(), terminal_id = $3 WHERE id = $1`, [id, actor.userId, session.terminal_id]);
      await this.audit(client, actor, 'pos.resume', id, { forced: row.status === 'resumed' && row.resumed_by !== actor.userId });
      await client.query('COMMIT');
      return (await this.db.query(this.select('h.id = $1'), [id])).rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Descartar con motivo (queda en el historial). */
  async discard(actor: PosActor, id: string, body: any) {
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
    if (reason.length < 3) throw new BadRequestException('Escribe por qué se descarta.');
    const session = await this.openSession(this.db, actor);
    const r = await this.db.query(
      `UPDATE pos_held_sales SET status = 'discarded', closed_by = $3, closed_at = now(), close_reason = $4
       WHERE id = $1 AND company_id = $2 AND branch_id = $5 AND status IN ('held', 'resumed') RETURNING id`,
      [id, actor.companyId, actor.userId, reason, session.branch_id],
    );
    if (!r.rowCount) throw new ConflictException('Esa venta en espera ya se cerró o no es de tu sucursal.');
    await this.audit(this.db, actor, 'pos.hold_discard', id, { reason });
    return { success: true };
  }

  /** Al cobrarse, la venta en espera queda «vendida» con el número de la venta (misma transacción). */
  static async markSold(client: Db, companyId: string, heldId: string, saleId: string, userId: string) {
    const r = await client.query(
      `UPDATE pos_held_sales SET status = 'sold', sale_id = $3, closed_by = $4, closed_at = now()
       WHERE id = $1 AND company_id = $2 AND status IN ('held', 'resumed') RETURNING id`,
      [heldId, companyId, saleId, userId],
    );
    if (!r.rowCount) throw new ConflictException('La venta en espera que retomaste ya se cerró o venció.');
  }

  // ─── Motivos de devolución y anulación ────────────────────────────────────
  async reasons(companyId: string, kind: 'return' | 'void', all = false) {
    const existing = await this.db.query('SELECT 1 FROM pos_reasons WHERE company_id = $1 AND kind = $2 LIMIT 1', [companyId, kind]);
    if (!existing.rowCount) {
      for (const [i, label] of DEFAULT_REASONS[kind].entries()) {
        await this.db.query(
          'INSERT INTO pos_reasons (company_id, kind, label, sort_order) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
          [companyId, kind, label, (i + 1) * 10],
        );
      }
    }
    return (await this.db.query(
      `SELECT id, kind, label, is_active, sort_order FROM pos_reasons WHERE company_id = $1 AND kind = $2 ${all ? '' : 'AND is_active'} ORDER BY sort_order, label`,
      [companyId, kind],
    )).rows;
  }

  async saveReason(actor: PosActor, id: string | null, body: any) {
    const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 120) : undefined;
    if (id) {
      if (label !== undefined && label.length < 3) throw new BadRequestException('Escribe el motivo.');
      const r = await this.db.query(
        `UPDATE pos_reasons SET label = COALESCE($3, label), is_active = COALESCE($4, is_active), sort_order = COALESCE($5, sort_order)
         WHERE id = $1 AND company_id = $2 RETURNING id, kind, label, is_active, sort_order`,
        [id, actor.companyId, label ?? null, typeof body?.is_active === 'boolean' ? body.is_active : null, Number.isInteger(body?.sort_order) ? body.sort_order : null],
      ).catch((e) => {
        if (e?.code === '23505') throw new ConflictException('Ese motivo ya existe.');
        throw e;
      });
      if (!r.rowCount) throw new NotFoundException('Motivo no encontrado.');
      return r.rows[0];
    }
    if (!['return', 'void'].includes(body?.kind)) throw new BadRequestException('Indica si es motivo de devolución o de anulación.');
    if (!label || label.length < 3) throw new BadRequestException('Escribe el motivo.');
    await this.reasons(actor.companyId, body.kind);
    return (await this.db.query(
      `INSERT INTO pos_reasons (company_id, kind, label, sort_order) VALUES ($1, $2, $3, 500) RETURNING id, kind, label, is_active, sort_order`,
      [actor.companyId, body.kind, label],
    ).catch((e) => {
      if (e?.code === '23505') throw new ConflictException('Ese motivo ya existe.');
      throw e;
    })).rows[0];
  }

  /** Motivo elegido del catálogo + detalle escrito → texto final. */
  static async resolveReason(client: Db, companyId: string, kind: 'return' | 'void', reasonId: unknown, detail: unknown) {
    const text = typeof detail === 'string' ? detail.trim() : '';
    let label: string | null = null;
    let id: string | null = null;
    if (reasonId) {
      if (!UUID.test(String(reasonId))) throw new BadRequestException('El motivo no es válido.');
      const r = (await client.query('SELECT id, label FROM pos_reasons WHERE id = $1 AND company_id = $2 AND kind = $3', [reasonId, companyId, kind])).rows[0];
      if (!r) throw new BadRequestException('El motivo no existe.');
      label = r.label;
      id = r.id;
    }
    const reason = [label, text].filter(Boolean).join(': ');
    return { reason_id: id, reason };
  }

  private async audit(client: Db, actor: PosActor, action: string, id: string, changes: object) {
    await client.query(
      `INSERT INTO audit_logs (company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'pos_held_sales', $4, 200, $5::jsonb)`,
      [actor.companyId, actor.userId, action, id, JSON.stringify(changes)],
    );
  }
}
