import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { decrementInventory } from '../common/logistics-idempotency';
import { PosActor } from './pos.repository';

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
const OPEN_QUOTE = ['draft', 'sent', 'accepted'];

/**
 * Documentos y apoyo de la caja (D55–D56):
 *  - Cotización convertida en venta: la caja la carga por su número con sus precios y descuentos
 *    (ya aprobados al cotizar: no piden clave otra vez) y la cotización queda «Convertida».
 *  - Vendedor de la venta (quien atendió; puede no ser el cajero).
 *  - Garantías por serie, número de venta o cliente.
 *  - Ventas sin stock pendientes de regularizar (D54).
 */
@Injectable()
export class PosDocumentsService {
  constructor(private readonly db: DatabaseService) {}

  /** Cotización vigente de la empresa para cargarla en la caja. */
  async quote(actor: PosActor, number: string) {
    const n = String(number ?? '').trim().toUpperCase();
    if (n.length < 3) throw new BadRequestException('Escribe el número de la cotización.');
    const q = (await this.db.query(
      `SELECT q.id, q.quote_number, q.status, q.valid_until::text valid_until, q.customer_id, q.price_list_id, q.subtotal, q.discount discount_amount,
              q.total_amount, q.notes, q.converted_at, c.name customer_name, c.identification_number customer_identification, c.customer_type,
              (q.valid_until IS NOT NULL AND q.valid_until < CURRENT_DATE) expired, s.sale_number converted_sale
       FROM quotes q LEFT JOIN customers c ON c.id = q.customer_id LEFT JOIN sales s ON s.id = q.converted_sale_id
       WHERE q.company_id = $1 AND upper(q.quote_number) = $2`,
      [actor.companyId, n],
    )).rows[0];
    if (!q) throw new NotFoundException('No existe una cotización con ese número.');
    if (q.status === 'converted') throw new ConflictException(`La cotización ya se convirtió en la venta ${q.converted_sale ?? ''}.`);
    if (!OPEN_QUOTE.includes(q.status)) throw new ConflictException('La cotización está rechazada o vencida.');
    if (q.expired) throw new ConflictException(`La cotización venció el ${q.valid_until}: haz una nueva.`);
    const items = (await this.db.query(
      `SELECT qi.product_id, qi.quantity::float quantity, qi.unit_price::float unit_price, COALESCE(qi.discount, 0)::float discount
       FROM quote_items qi WHERE qi.quote_id = $1 ORDER BY qi.id`,
      [q.id],
    )).rows;
    const subtotal = Number(q.subtotal);
    return {
      id: q.id,
      quote_number: q.quote_number,
      valid_until: q.valid_until,
      notes: q.notes,
      customer: q.customer_id ? { id: q.customer_id, name: q.customer_name, identification_number: q.customer_identification, customer_type: q.customer_type } : null,
      price_list_id: q.price_list_id,
      // El descuento general se guarda en dólares: se pasa a % para la caja.
      discount_percent: subtotal > 0 ? Math.round((Number(q.discount_amount) / subtotal) * 1e6) / 1e4 : 0,
      total_amount: Number(q.total_amount),
      items,
    };
  }

  /**
   * Marca las líneas del carrito que vienen de la cotización con su mismo precio y descuento:
   * esas no piden permiso ni clave (ya se aprobaron al cotizar). Devuelve qué revisar del descuento.
   */
  static async applyQuote(client: Db, companyId: string, quoteId: unknown, items: any[], discount: number) {
    if (quoteId === undefined || quoteId === null || quoteId === '') return { quote: null, checkItems: items, checkDiscount: discount };
    if (typeof quoteId !== 'string' || !UUID.test(quoteId)) throw new BadRequestException('La cotización no es válida.');
    const q = (await client.query(
      `SELECT id, quote_number, status, subtotal, discount, (valid_until IS NOT NULL AND valid_until < CURRENT_DATE) expired
       FROM quotes WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [quoteId, companyId],
    )).rows[0];
    if (!q) throw new NotFoundException('Cotización no encontrada.');
    if (!OPEN_QUOTE.includes(q.status) || q.expired) throw new ConflictException(`La cotización ${q.quote_number} ya no está vigente o ya se convirtió.`);
    const lines = (await client.query('SELECT product_id, unit_price::float unit_price, COALESCE(discount, 0)::float discount FROM quote_items WHERE quote_id = $1', [quoteId])).rows;
    for (const item of items) {
      const line = lines.find((l: any) => l.product_id === item.product_id);
      if (!line) continue;
      const samePrice = item.unit_price === undefined || Math.abs(Number(item.unit_price) - line.unit_price) < 0.005;
      if (samePrice && Number(item.discount) <= line.discount + 1e-6) {
        item.from_quote = true;
        if (item.unit_price !== undefined) item.price_label = `Cotización ${q.quote_number}`;
      }
    }
    const subtotal = Number(q.subtotal);
    const quotePercent = subtotal > 0 ? (Number(q.discount) / subtotal) * 100 : 0;
    return {
      quote: q,
      checkItems: items.filter((i) => !i.from_quote),
      checkDiscount: discount <= quotePercent + 0.01 ? 0 : discount,
    };
  }

  static async markQuote(client: Db, quoteId: string, saleId: string) {
    await client.query(`UPDATE quotes SET status = 'converted', converted_sale_id = $2, converted_at = now(), updated_at = now() WHERE id = $1`, [quoteId, saleId]);
  }

  /** Vendedor válido: usuario activo de la empresa. */
  static async seller(client: Db, companyId: string, sellerId: unknown) {
    if (sellerId === undefined || sellerId === null || sellerId === '') return null;
    if (typeof sellerId !== 'string' || !UUID.test(sellerId)) throw new BadRequestException('El vendedor no es válido.');
    const ok = await client.query(
      `SELECT 1 FROM company_memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = $1 AND m.user_id = $2 AND m.is_active AND u.is_active`,
      [companyId, sellerId],
    );
    if (!ok.rowCount) throw new BadRequestException('El vendedor no trabaja en esta empresa o está inactivo.');
    return sellerId;
  }

  /** Personas que pueden figurar como vendedor (activas en la empresa; primero las de la sucursal). */
  async sellers(actor: PosActor) {
    return (await this.db.query(
      `SELECT DISTINCT ON (u.id) u.id user_id, COALESCE(u.full_name, u.username) full_name,
              EXISTS (SELECT 1 FROM branch_memberships b JOIN cash_sessions cs ON cs.branch_id = b.branch_id
                      WHERE b.user_id = u.id AND cs.cashier_id = $2 AND cs.status = 'open') same_branch
       FROM company_memberships m JOIN users u ON u.id = m.user_id
       WHERE m.company_id = $1 AND m.is_active AND u.is_active
       ORDER BY u.id`,
      [actor.companyId, actor.userId],
    )).rows.sort((a: any, b: any) => Number(b.same_branch) - Number(a.same_branch) || String(a.full_name).localeCompare(String(b.full_name)));
  }

  /** Garantía (D56): por serie o IMEI, número de venta o cédula/RUC del cliente. */
  async warranty(actor: PosActor, query: string) {
    const q = String(query ?? '').trim().slice(0, 120);
    if (q.length < 3) throw new BadRequestException('Escribe la serie, el número de venta o la cédula/RUC.');
    return (await this.db.query(
      `SELECT s.sale_number, (s.created_at AT TIME ZONE 'UTC') sold_at, s.status sale_status, c.name customer_name, c.identification_number,
              p.name product, p.sku, p.warranty_months, si.warranty_until::text warranty_until, (si.warranty_until >= CURRENT_DATE) in_warranty,
              (SELECT string_agg(x.serial_number, ', ') FROM sale_item_serials x WHERE x.sale_item_id = si.id) serials,
              EXISTS (SELECT 1 FROM return_items ri WHERE ri.sale_item_id = si.id) returned
       FROM sales_items si JOIN sales s ON s.id = si.sale_id JOIN product_batches b ON b.id = si.batch_id JOIN products p ON p.id = b.product_id
       LEFT JOIN customers c ON c.id = s.customer_id
       WHERE s.company_id = $1 AND ($2::uuid IS NULL OR s.branch_id = $2) AND si.warranty_until IS NOT NULL
         AND (upper(s.sale_number) = upper($3) OR c.identification_number = $3
              OR EXISTS (SELECT 1 FROM sale_item_serials x WHERE x.sale_item_id = si.id AND lower(x.serial_number) = lower($3)))
       ORDER BY s.created_at DESC LIMIT 50`,
      [actor.companyId, actor.branchScope, q],
    )).rows;
  }

  /** Ventas sin stock por regularizar (ERP). status: pending | regularized | cancelled | all. */
  async shortages(actor: PosActor, status: string) {
    const st = ['pending', 'regularized', 'cancelled'].includes(status) ? status : null;
    return (await this.db.query(
      `SELECT x.id, x.status, x.quantity::float quantity, x.created_at, x.regularized_at, x.notes,
              s.sale_number, p.id product_id, p.name product, p.sku, p.measure_unit, br.name branch,
              u.full_name created_by_name, r.full_name regularized_by_name,
              (SELECT COALESCE(SUM(i.quantity), 0)::float FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
                 JOIN storage_locations l ON l.id = i.storage_location_id
               WHERE b.product_id = x.product_id AND w.branch_id = x.branch_id AND w.type = 'physical' AND i.stock_status = 'available' AND l.status = 'active') available
       FROM pos_stock_shortages x JOIN sales s ON s.id = x.sale_id JOIN products p ON p.id = x.product_id JOIN branches br ON br.id = x.branch_id
       LEFT JOIN users u ON u.id = x.created_by LEFT JOIN users r ON r.id = x.regularized_by
       WHERE x.company_id = $1 AND ($2::uuid IS NULL OR x.branch_id = $2) AND ($3::text IS NULL OR x.status = $3)
       ORDER BY (x.status = 'pending') DESC, x.created_at DESC LIMIT 300`,
      [actor.companyId, actor.branchScope, st],
    )).rows;
  }

  /** Descuenta del stock que ya llegó lo que se vendió sin stock (FEFO en la sucursal de la venta). */
  async regularize(actor: PosActor, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('Registro no válido.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const x = (await client.query(
        `SELECT x.*, s.sale_number FROM pos_stock_shortages x JOIN sales s ON s.id = x.sale_id
         WHERE x.id = $1 AND x.company_id = $2 AND ($3::uuid IS NULL OR x.branch_id = $3) FOR UPDATE OF x`,
        [id, actor.companyId, actor.branchScope],
      )).rows[0];
      if (!x) throw new NotFoundException('Registro no encontrado.');
      if (x.status !== 'pending') throw new ConflictException('Ya se regularizó o se canceló.');
      const rows = (await client.query(
        `SELECT i.id, i.batch_id, i.storage_location_id, i.quantity::float quantity FROM inventory i
         JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id JOIN storage_locations l ON l.id = i.storage_location_id
         WHERE b.product_id = $1 AND w.company_id = $2 AND w.branch_id = $3 AND w.type = 'physical' AND i.stock_status = 'available'
           AND l.status = 'active' AND i.quantity > 0
         ORDER BY b.expiration_date ASC FOR UPDATE OF i`,
        [x.product_id, actor.companyId, x.branch_id],
      )).rows;
      let left = Number(x.quantity);
      const available = rows.reduce((t: number, r: any) => t + r.quantity, 0);
      if (available + 1e-9 < left) throw new ConflictException(`Todavía no hay stock suficiente: hay ${r3(available)} y faltan ${left}.`);
      let first: any = null;
      for (const row of rows) {
        if (left <= 1e-9) break;
        const take = r3(Math.min(row.quantity, left));
        await decrementInventory(client, row.id, take);
        await client.query(
          `INSERT INTO stock_movements (inventory_id, batch_id, movement_type, quantity_change, reference_id, notes, created_by)
           VALUES ($1, $2, 'sale', $3, $4, $5, $6)`,
          [row.id, row.batch_id, -take, x.sale_id, `Regulariza venta sin stock ${x.sale_number}`, actor.userId],
        );
        first ??= row;
        left = r3(left - take);
      }
      // La línea queda apuntando al lote y ubicación de donde salió (para devoluciones y anulaciones).
      await client.query('UPDATE sales_items SET inventory_id = $2, storage_location_id = $3, batch_id = $4 WHERE id = $1', [x.sale_item_id, first.id, first.storage_location_id, first.batch_id]);
      await client.query(`UPDATE pos_stock_shortages SET status = 'regularized', regularized_by = $2, regularized_at = now() WHERE id = $1`, [id, actor.userId]);
      await client.query(
        `INSERT INTO audit_logs (company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'pos.shortage', 'pos_stock_shortages', $3, 200, $4::jsonb)`,
        [actor.companyId, actor.userId, id, JSON.stringify({ sale_number: x.sale_number, quantity: Number(x.quantity) })],
      );
      await client.query('COMMIT');
      return { success: true };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
