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
import { CustomersService } from '../customers/customers.service';
import { PosActor, PosRepository } from './pos.repository';
import { PosPolicyService } from './pos-policy.service';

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
    private readonly policy: PosPolicyService,
    private readonly customersService: CustomersService,
  ) {}

  /** Normaliza el carrito: producto, cantidad y descuento de línea (%). */
  private cartItems(body: any) {
    if (!Array.isArray(body?.items) || !body.items.length) throw new BadRequestException('Agrega al menos un producto.');
    return body.items.map((item: any) => {
      if (typeof item?.product_id !== 'string' || !UUID.test(item.product_id)) throw new BadRequestException('Un producto no es válido.');
      const discount = Number(item.discount ?? 0);
      if (!Number.isFinite(discount) || discount < 0 || discount > 100) throw new BadRequestException('El descuento de cada producto debe estar entre 0 y 100 %.');
      return { product_id: item.product_id, quantity: item.quantity, unit_id: item.unit_id || undefined, discount };
    });
  }

  private generalDiscount(body: any) {
    const discount = Number(body?.discount ?? 0);
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) throw new BadRequestException('El descuento general debe estar entre 0 y 100 %.');
    return discount;
  }

  /** Turno vencido: la caja ya no vende; el cajero debe cerrarla (ingresos, egresos y cierre siguen permitidos). */
  private assertShiftOpen(shiftEndsAt: Date | string | null) {
    if (shiftEndsAt && new Date(shiftEndsAt).getTime() <= Date.now()) {
      throw new ConflictException('Tu turno terminó: cierra la caja con el arqueo. El siguiente turno abre una caja nueva.');
    }
  }

  private finalConsumerError(limit: number) {
    return new BadRequestException(
      `Las ventas de más de $${limit.toFixed(2)} no pueden ir a consumidor final: identifica al cliente con su cédula o RUC.`,
    );
  }

  /**
   * Entrega a domicilio (opcional): exige cliente registrado (es el destinatario de la guía de
   * remisión) y la dirección. null = se entrega en el mostrador.
   */
  private delivery(body: any) {
    const d = body?.delivery;
    if (!d) return null;
    if (!body.customer_id) throw new BadRequestException('Para entregar a domicilio, identifica al cliente.');
    const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max) || null;
    const address = text(d.address, 300);
    if (!address || address.length < 5) throw new BadRequestException('Escribe la dirección de entrega.');
    const city = text(d.city, 100);
    if (!city) throw new BadRequestException('Indica la ciudad de entrega.');
    const phone = text(d.phone, 20);
    if (phone && !/^[0-9+()\s-]{7,20}$/.test(phone)) throw new BadRequestException('El teléfono de contacto no es válido.');
    return { address, city, phone, notes: text(d.notes, 300) };
  }

  async createSale(actor: PosActor, roles: string[], body: any, idempotencyKey: string | undefined) {
    if (!idempotencyKey?.trim()) throw new BadRequestException('La venta del POS requiere la cabecera Idempotency-Key.');
    const items = this.cartItems(body);
    const discount = this.generalDiscount(body);
    if (!Array.isArray(body?.payments) || !body.payments.length) throw new BadRequestException('Registra el pago de la venta.');
    if (body.customer_id !== undefined && body.customer_id !== null && (typeof body.customer_id !== 'string' || !UUID.test(body.customer_id))) {
      throw new BadRequestException('El cliente no es válido.');
    }
    const delivery = this.delivery(body);

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const cached = await claimLogisticsRequest(client, actor.companyId, 'pos.sale', idempotencyKey, body);
      if (cached) {
        await client.query('COMMIT');
        return { ...cached, replayed: true };
      }
      const session = await client.query(
        `SELECT s.id, s.branch_id, s.terminal_id, s.shift_ends_at, t.code terminal_code
         FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id
         WHERE s.company_id = $1 AND s.cashier_id = $2 AND s.status = 'open'
         FOR SHARE OF s`,
        [actor.companyId, actor.userId],
      );
      if (!session.rowCount) throw new ConflictException('Abre tu caja antes de vender.');
      const open = session.rows[0];
      this.assertShiftOpen(open.shift_ends_at);
      const settings = await this.policy.settings(actor.companyId, client);
      const authorizationId = await this.policy.checkDiscount(
        client, actor, open.id, { items, discount, authorization_id: body.authorization_id }, settings, true,
      );

      const sale = await this.sales.createInTransaction(client, {
        customer_id: body.customer_id || null,
        items,
        payments: body.payments,
        discount,
        allow_discount: true, // validado arriba contra la política del POS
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
      if (!body.customer_id && Number(sale.total_amount) > settings.final_consumer_max_amount) {
        throw this.finalConsumerError(settings.final_consumer_max_amount);
      }
      if (authorizationId) await client.query('UPDATE pos_authorizations SET sale_id = $1 WHERE id = $2', [sale.sale_id, authorizationId]);
      // Para entregar: queda en Bodega → Despacho → Ventas por despachar.
      if (delivery) {
        await client.query(
          `UPDATE sales SET delivery_required = true, delivery_address = $2, delivery_city = $3, delivery_phone = $4, delivery_notes = $5 WHERE id = $1`,
          [sale.sale_id, delivery.address, delivery.city, delivery.phone, delivery.notes],
        );
      }
      const response = { ...sale, cash_session_id: open.id, terminal_code: open.terminal_code, delivery_required: Boolean(delivery) };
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
    const items = this.cartItems(body);
    const discount = this.generalDiscount(body);
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = await client.query(
        `SELECT s.id, s.branch_id, s.shift_ends_at FROM cash_sessions s WHERE s.company_id = $1 AND s.cashier_id = $2 AND s.status = 'open'`,
        [actor.companyId, actor.userId],
      );
      if (!session.rowCount) throw new ConflictException('Abre tu caja antes de vender.');
      this.assertShiftOpen(session.rows[0].shift_ends_at);
      const settings = await this.policy.settings(actor.companyId, client);
      const sale = await this.sales.createInTransaction(client, {
        customer_id: body.customer_id || null,
        items,
        payments: [],
        discount,
        allow_discount: true, // la vista previa avisa si hace falta autorización; la venta la exige
        price_list_id: body.price_list_id || null,
        sale_date: null,
        user_id: actor.userId,
        cashier_id: actor.userId,
        company_id: actor.companyId,
        branch_id: session.rows[0].branch_id,
        user_roles: roles,
      });
      const effective = PosPolicyService.effectiveDiscount({ items, discount });
      return {
        subtotal: sale.subtotal,
        discount_amount: sale.discount_amount,
        tax: sale.tax,
        total_amount: sale.total_amount,
        effective_discount: effective,
        requires_authorization: effective > settings.cashier_max_discount_percent,
        cashier_max_discount_percent: settings.cashier_max_discount_percent,
        final_consumer_max_amount: settings.final_consumer_max_amount,
        requires_customer: !body.customer_id && Number(sale.total_amount) > settings.final_consumer_max_amount,
      };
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
      // Una venta para entregar que bodega ya tomó (pedido de despacho) no se anula desde la caja:
      // su mercadería está reservada o ya salió con guía de remisión.
      const order = await client.query(
        `SELECT fulfillment_number, status FROM fulfillment_orders WHERE sale_id = $1 AND company_id = $2 AND status <> 'cancelled' LIMIT 1`,
        [saleId, actor.companyId],
      );
      if (order.rowCount) {
        throw new ConflictException(
          order.rows[0].status === 'dispatched'
            ? `La venta ya salió con guía de remisión (${order.rows[0].fulfillment_number}): no se puede anular. Registra una devolución.`
            : `Bodega ya está preparando esta venta (${order.rows[0].fulfillment_number}): no se puede anular desde la caja.`,
        );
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
              s.voided_at, s.void_reason, s.cash_session_id, s.delivery_required, s.delivery_address, s.delivery_city, s.delivery_phone, s.delivery_notes, t.code terminal_code, t.name terminal_name, t.emission_point,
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
        `SELECT p.method, pm.name method_name, p.amount, p.tendered_amount, p.reference
         FROM sale_payments p LEFT JOIN payment_methods pm ON pm.id = p.payment_method_id WHERE p.sale_id = $1 ORDER BY p.payment_date`,
        [saleId],
      ),
    ]);
    const sale = header.rows[0];
    const paymentRows = payments.rows.map((p) => ({
      method: p.method,
      method_name: p.method_name,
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
              (SELECT pm.id FROM product_media pm WHERE pm.product_id = p.id AND pm.company_id = p.company_id AND pm.is_primary AND pm.archived_at IS NULL LIMIT 1) photo_id,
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
      `SELECT id, name, identification_number, customer_type, email, phone, address, city
       FROM customers
       WHERE company_id = $1 AND is_active AND (name ILIKE $2 OR identification_number ILIKE $2)
       ORDER BY name LIMIT 20`,
      [actor.companyId, `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`],
    )).rows;
  }

  /** Alta rápida de cliente desde la caja, con la misma validación de cédula/RUC que el módulo de Clientes. */
  async createCustomer(actor: PosActor, body: any) {
    const type = String(body?.identification_type ?? '').toUpperCase();
    const number = String(body?.identification_number ?? '').trim();
    if (!['CEDULA', 'RUC', 'PASAPORTE'].includes(type)) throw new BadRequestException('Elige cédula, RUC o pasaporte.');
    if (!number) throw new BadRequestException('Escribe el número de identificación.');
    // RUC de sociedades (tercer dígito 9) y entidades públicas (6): persona jurídica.
    const legal = type === 'RUC' && ['6', '9'].includes(number[2]);
    const created = await this.customersService.create(actor.companyId, actor.userId, {
      name: String(body?.name ?? '').trim().slice(0, 200),
      identification_type: type,
      identification_number: number,
      party_type: legal ? 'legal' : 'natural',
      customer_type: 'Minorista', // mismo valor por defecto que el módulo de Clientes
      email: String(body?.email ?? '').trim() || null,
      phone: String(body?.phone ?? '').trim() || null,
      address: String(body?.address ?? '').trim() || null,
      credit_limit: 0,
      payment_terms: 0,
      default_discount: 0,
    });
    return { id: created.id, name: created.name, identification_number: created.identification_number, customer_type: created.customer_type };
  }

  /** Listas de precios aprobadas y vigentes que aplican al cliente en la sucursal de la caja. */
  async priceLists(actor: PosActor, customerId: string | undefined) {
    if (customerId && !UUID.test(customerId)) throw new BadRequestException('El cliente no es válido.');
    const session = await this.db.query(
      `SELECT branch_id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open'`,
      [actor.companyId, actor.userId],
    );
    const branchId = session.rows[0]?.branch_id ?? actor.branchScope;
    return (await this.db.query(
      `SELECT l.id, l.name, l.max_discount_percent, (l.customer_id IS NOT NULL OR l.id = c.price_list_id) AS for_customer
       FROM product_price_lists l LEFT JOIN customers c ON c.id = $2 AND c.company_id = l.company_id
       WHERE l.company_id = $1 AND l.is_active AND l.approval_status = 'approved' AND l.currency = 'USD'
         AND (l.starts_at IS NULL OR l.starts_at <= CURRENT_DATE) AND (l.ends_at IS NULL OR l.ends_at >= CURRENT_DATE)
         AND (l.customer_id IS NULL OR l.customer_id = $2) AND (l.customer_segment IS NULL OR l.customer_segment = c.customer_type)
         AND (l.branch_id IS NULL OR l.branch_id = $3)
       ORDER BY (l.id = c.price_list_id) DESC NULLS LAST, (l.customer_id IS NOT NULL) DESC, (l.customer_segment IS NOT NULL) DESC, l.name`,
      [actor.companyId, customerId || null, branchId],
    )).rows.map((row) => ({ ...row, max_discount_percent: Number(row.max_discount_percent) }));
  }

  /** Ventas de una sesión de caja (historial del turno, para reimprimir o anular). */
  async sessionSales(actor: PosActor, sessionId: string) {
    const canSeeAll = await this.pos.hasPermission(actor, 'pos.reports');
    const session = await this.db.query(
      `SELECT id FROM cash_sessions WHERE id = $1 AND company_id = $2 AND ($3 OR cashier_id = $4)`,
      [sessionId, actor.companyId, canSeeAll, actor.userId],
    );
    if (!session.rowCount) throw new NotFoundException('Sesión de caja no encontrada.');
    return (await this.db.query(
      `SELECT s.id, s.sale_number, (s.created_at AT TIME ZONE 'UTC') AS created_at, s.status, s.total_amount, s.discount,
              COALESCE(c.name, 'Consumidor final') customer_name, c.identification_number customer_identification,
              (SELECT string_agg(DISTINCT p.method, ',') FROM sale_payments p WHERE p.sale_id = s.id) methods,
              (SELECT COALESCE(SUM(si.input_quantity), 0) FROM sales_items si WHERE si.sale_id = s.id) units
       FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
       WHERE s.cash_session_id = $1 AND s.company_id = $2
       ORDER BY s.created_at DESC`,
      [sessionId, actor.companyId],
    )).rows.map((row) => ({
      ...row,
      total_amount: Number(row.total_amount),
      discount: Number(row.discount),
      units: Number(row.units),
      methods: row.methods ? String(row.methods).split(',') : [],
    }));
  }

  private wrap(error: unknown, fallback: string) {
    if (error instanceof HttpException) return error;
    if ((error as { code?: string })?.code === 'P0001') return new ConflictException((error as Error).message);
    console.error(fallback, error);
    return new InternalServerErrorException(fallback);
  }
}
