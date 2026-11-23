import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { SalesRepository } from '../sales/sales.repository';
import { claimLogisticsRequest, completeLogisticsRequest } from '../common/logistics-idempotency';
import { PosActor, PosRepository } from './pos.repository';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Venta, anulación y consultas del punto de venta (Etapa 2.3, docs/pos/DISENO_POS.md §3).
 * La venta reutiliza SalesRepository.createInTransaction (precios, FEFO, IVA, numeración
 * y factura interna) dentro de una transacción que además:
 *  - bloquea la sesión abierta del cajero (FOR SHARE: no se puede cerrar a mitad de una venta),
 *  - registra la clave Idempotency-Key (un doble clic o un reintento no duplica la venta),
 *  - exige el pago completo y guarda el efectivo entregado para el vuelto.
 */
@Injectable()
export class PosSalesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly sales: SalesRepository,
    private readonly pos: PosRepository,
  ) {}

  async createSale(actor: PosActor, roles: string[], body: any, idempotencyKey: string | undefined) {
    if (!idempotencyKey?.trim()) throw new BadRequestException('La venta del POS requiere la cabecera Idempotency-Key.');
    if (!Array.isArray(body?.items) || !body.items.length) throw new BadRequestException('Agrega al menos un producto.');
    if (!Array.isArray(body?.payments) || !body.payments.length) throw new BadRequestException('Registra el pago de la venta.');
    for (const item of body.items) if (typeof item?.product_id !== 'string' || !UUID.test(item.product_id)) throw new BadRequestException('Un producto no es válido.');
    if (body.customer_id !== undefined && body.customer_id !== null && (typeof body.customer_id !== 'string' || !UUID.test(body.customer_id))) {
      throw new BadRequestException('El cliente no es válido.');
    }

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const cached = await claimLogisticsRequest(client, actor.companyId, 'pos.sale', idempotencyKey, body);
      if (cached) {
        await client.query('COMMIT');
        return { ...cached, replayed: true };
      }
      const session = await client.query(
        `SELECT s.id, s.branch_id, s.terminal_id, t.code terminal_code
         FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id
         WHERE s.company_id = $1 AND s.cashier_id = $2 AND s.status = 'open'
         FOR SHARE OF s`,
        [actor.companyId, actor.userId],
      );
      if (!session.rowCount) throw new ConflictException('Abre tu caja antes de vender.');
      const open = session.rows[0];

      const sale = await this.sales.createInTransaction(client, {
        customer_id: body.customer_id || null,
        items: body.items,
        payments: body.payments,
        discount: body.discount ?? 0,
        price_list_id: body.price_list_id || null,
        notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) || null : null,
        sale_date: null, // fecha de negocio del servidor
        user_id: actor.userId,
        cashier_id: actor.userId,
        company_id: actor.companyId,
        branch_id: open.branch_id,
        user_roles: roles,
        pos_terminal: open.terminal_code,
        cash_session_id: open.id,
        pos_terminal_id: open.terminal_id,
        require_full_payment: true,
      });
      const response = { ...sale, cash_session_id: open.id, terminal_code: open.terminal_code };
      await completeLogisticsRequest(client, actor.companyId, 'pos.sale', idempotencyKey, body, response);
      await client.query('COMMIT');
      return response;
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.wrap(error, 'No se pudo registrar la venta.');
    } finally {
      client.release();
    }
  }

  /**
   * Totales exactos de un carrito antes de cobrar: ejecuta la misma lógica de la venta
   * (precios, listas, FEFO por lote, IVA redondeado por línea) en una transacción que
   * siempre se deshace. Así el importe que la pantalla pide cobrar coincide al centavo
   * con el que exigirá la venta. No consume números de venta ni de factura (se revierten).
   */
  async previewSale(actor: PosActor, roles: string[], body: any) {
    if (!Array.isArray(body?.items) || !body.items.length) throw new BadRequestException('Agrega al menos un producto.');
    for (const item of body.items) if (typeof item?.product_id !== 'string' || !UUID.test(item.product_id)) throw new BadRequestException('Un producto no es válido.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = await client.query(
        `SELECT s.id, s.branch_id FROM cash_sessions s WHERE s.company_id = $1 AND s.cashier_id = $2 AND s.status = 'open'`,
        [actor.companyId, actor.userId],
      );
      if (!session.rowCount) throw new ConflictException('Abre tu caja antes de vender.');
      const sale = await this.sales.createInTransaction(client, {
        customer_id: body.customer_id || null,
        items: body.items,
        payments: [],
        discount: body.discount ?? 0,
        price_list_id: body.price_list_id || null,
        sale_date: null,
        user_id: actor.userId,
        cashier_id: actor.userId,
        company_id: actor.companyId,
        branch_id: session.rows[0].branch_id,
        user_roles: roles,
      });
      return { subtotal: sale.subtotal, discount_amount: sale.discount_amount, tax: sale.tax, total_amount: sale.total_amount };
    } catch (error) {
      throw this.wrap(error, 'No se pudo calcular el total.');
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  }

  /** Anulación por un supervisor, solo mientras la sesión de la venta siga abierta (decisión C). */
  async voidSale(actor: PosActor, saleId: string, body: any) {
    const reason = String(body?.reason ?? '').trim().slice(0, 500);
    if (!reason) throw new BadRequestException('Escribe el motivo de la anulación.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const sale = await client.query(
        `SELECT id, sale_number, total_amount, cash_session_id FROM sales
         WHERE id = $1 AND company_id = $2 AND ($3::uuid IS NULL OR branch_id = $3)`,
        [saleId, actor.companyId, actor.branchScope],
      );
      if (!sale.rowCount) throw new NotFoundException('Venta no encontrada.');
      if (!sale.rows[0].cash_session_id) throw new BadRequestException('La venta no se registró en el punto de venta; anúlala desde Ventas.');
      const session = await client.query(
        'SELECT status FROM cash_sessions WHERE id = $1 AND company_id = $2 FOR SHARE',
        [sale.rows[0].cash_session_id, actor.companyId],
      );
      if (session.rows[0]?.status !== 'open') {
        throw new ConflictException('La caja de esta venta ya se cerró: no se puede anular. Registra una devolución.');
      }
      await this.sales.cancelInTransaction(client, actor.companyId, saleId, null, { userId: actor.userId, reason });
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes)
         VALUES ($1, $2, 'pos.void', 'sales', $3, 200, $4::jsonb)`,
        [actor.companyId, actor.userId, saleId, JSON.stringify({
          sale_number: sale.rows[0].sale_number, total: Number(sale.rows[0].total_amount),
          cash_session_id: sale.rows[0].cash_session_id, reason,
        })],
      );
      await client.query('COMMIT');
      return { success: true, sale_id: saleId, sale_number: sale.rows[0].sale_number, status: 'cancelled' };
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.wrap(error, 'No se pudo anular la venta.');
    } finally {
      client.release();
    }
  }

  /** Datos del ticket interno (no es un comprobante del SRI). */
  async ticket(actor: PosActor, saleId: string) {
    const canSeeAll = await this.pos.hasPermission(actor, 'pos.reports');
    const header = await this.db.query(
      // sales.created_at es "timestamp without time zone" con la hora UTC de la base: se convierte
      // a timestamptz para que el navegador muestre la hora local correcta (hallazgo en DISENO_POS.md §8).
      `SELECT s.id, s.sale_number, s.sale_date, (s.created_at AT TIME ZONE 'UTC') AS created_at, s.status, s.subtotal, s.discount, s.tax, s.total_amount,
              s.voided_at, s.void_reason, s.cash_session_id, t.code terminal_code, t.name terminal_name, t.emission_point,
              u.full_name cashier_name, c.name customer_name, c.identification_number customer_identification,
              co.trade_name company_trade_name, co.legal_name company_legal_name, co.tax_id company_tax_id,
              b.name branch_name, b.address branch_address, b.city branch_city,
              i.internal_number invoice_internal_number, i.status invoice_status
       FROM sales s
       JOIN cash_sessions cs ON cs.id = s.cash_session_id
       JOIN pos_terminals t ON t.id = s.pos_terminal_id
       JOIN companies co ON co.id = s.company_id
       JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users u ON u.id = s.cashier_id
       LEFT JOIN customers c ON c.id = s.customer_id
       LEFT JOIN invoices i ON i.sale_id = s.id
       WHERE s.id = $1 AND s.company_id = $2 AND ($3::uuid IS NULL OR s.branch_id = $3) AND ($4 OR cs.cashier_id = $5)`,
      [saleId, actor.companyId, actor.branchScope, canSeeAll, actor.userId],
    );
    if (!header.rowCount) throw new NotFoundException('Venta del punto de venta no encontrada.');
    const [items, payments] = await Promise.all([
      this.db.query(
        `SELECT p.name product_name, p.sku, si.input_quantity, si.unit_code_snapshot, si.quantity, si.unit_price,
                si.discount, si.total_amount, si.tax_rate, si.tax_amount
         FROM sales_items si JOIN product_batches pb ON pb.id = si.batch_id JOIN products p ON p.id = pb.product_id
         WHERE si.sale_id = $1 ORDER BY si.created_at`,
        [saleId],
      ),
      this.db.query(
        `SELECT method, amount, tendered_amount, reference FROM sale_payments WHERE sale_id = $1 ORDER BY payment_date`,
        [saleId],
      ),
    ]);
    const sale = header.rows[0];
    const paymentRows = payments.rows.map((p) => ({
      method: p.method,
      amount: Number(p.amount),
      tendered_amount: p.tendered_amount === null ? null : Number(p.tendered_amount),
      change: p.tendered_amount === null ? 0 : Math.round((Number(p.tendered_amount) - Number(p.amount)) * 100) / 100,
      reference: p.reference,
    }));
    return {
      ...sale,
      subtotal: Number(sale.subtotal),
      discount: Number(sale.discount),
      tax: Number(sale.tax),
      total_amount: Number(sale.total_amount),
      customer_name: sale.customer_name || 'Consumidor final',
      items: items.rows.map((row) => ({
        ...row,
        input_quantity: Number(row.input_quantity),
        quantity: Number(row.quantity),
        unit_price: Number(row.unit_price),
        discount: Number(row.discount),
        total_amount: Number(row.total_amount),
        tax_rate: Number(row.tax_rate),
        tax_amount: Number(row.tax_amount),
      })),
      payments: paymentRows,
      change_given: Math.round(paymentRows.reduce((sum, p) => sum + p.change, 0) * 100) / 100,
    };
  }

  /**
   * Búsqueda rápida de productos para el POS: código de barras o SKU exactos primero,
   * luego coincidencias por nombre. Incluye el stock disponible en la sucursal de la caja.
   */
  async catalog(actor: PosActor, query: string) {
    const q = String(query ?? '').trim();
    if (q.length < 1) return [];
    const branch = await this.db.query(
      `SELECT branch_id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open'`,
      [actor.companyId, actor.userId],
    );
    const branchId = branch.rows[0]?.branch_id ?? actor.branchScope;
    return (await this.db.query(
      `SELECT p.id, p.name, p.sku, p.barcode, p.category, COALESCE(p.sale_price, p.price, 0)::numeric sale_price, p.iva_rate,
              COALESCE(stock.available, 0)::int available,
              (lower(p.barcode) = lower($2) OR lower(p.sku) = lower($2)) exact_match
       FROM products p
       LEFT JOIN LATERAL (
         SELECT SUM(i.quantity) available FROM inventory i
         JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
         JOIN storage_locations l ON l.id = i.storage_location_id
         WHERE b.product_id = p.id AND w.company_id = $1 AND w.type = 'physical' AND ($3::uuid IS NULL OR w.branch_id = $3)
           AND i.stock_status = 'available' AND l.status = 'active' AND i.quantity > 0
       ) stock ON true
       WHERE p.company_id = $1 AND COALESCE(p.is_active, true)
         AND (lower(p.barcode) = lower($2) OR lower(p.sku) = lower($2) OR p.name ILIKE $4 OR p.sku ILIKE $4)
       ORDER BY exact_match DESC, p.name
       LIMIT 30`,
      [actor.companyId, q, branchId, `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`],
    )).rows.map((row) => ({ ...row, sale_price: Number(row.sale_price), iva_rate: Number(row.iva_rate) }));
  }

  /** Clientes activos para asignar a la venta (el cajero no tiene acceso al módulo de Clientes). */
  async customers(actor: PosActor, query: string) {
    const q = String(query ?? '').trim();
    if (q.length < 2) return [];
    return (await this.db.query(
      `SELECT id, name, identification_number, customer_type, email, phone
       FROM customers
       WHERE company_id = $1 AND is_active AND (name ILIKE $2 OR identification_number ILIKE $2)
       ORDER BY name LIMIT 20`,
      [actor.companyId, `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`],
    )).rows;
  }

  private wrap(error: unknown, fallback: string) {
    if (error instanceof HttpException) return error;
    if ((error as { code?: string })?.code === 'P0001') return new ConflictException((error as Error).message);
    console.error(fallback, error);
    return new InternalServerErrorException(fallback);
  }
}
