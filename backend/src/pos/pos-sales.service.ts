import { linkRepairLines, prepareRepairLines, readRepairItem } from '../repairs/repair-sales';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { AccountingService } from '../accounting/accounting.service';
import { SriElectronicService } from '../sri/sri-electronic.service';
import { SalesRepository } from '../sales/sales.repository';
import { claimLogisticsRequest, completeLogisticsRequest } from '../common/logistics-idempotency';
import { CustomersService } from '../customers/customers.service';
import { PosActor, PosRepository } from './pos.repository';
import { PosPolicyService } from './pos-policy.service';
import { collect, createReceivable, creditSalesEnabled, customerCredit } from '../finance/receivables';
import { readFeatures } from '../company/business-features';
import { resolvePrices } from '../products/price-engine';
import { marginIssues, marginText } from './pos-margin';
import { PosConfigService } from './pos-config.service';
import { PosHeldService } from './pos-held.service';
import { PosCardService } from './pos-card.service';
import { PosDocumentsService } from './pos-documents.service';
import { PosCommercialService, type PromotionPlan } from './pos-commercial.service';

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
    private readonly card: PosCardService,
    @Optional() private readonly accounting?: AccountingService,
    @Optional() private readonly sri?: SriElectronicService,
  ) {}

  /** Normaliza el carrito: producto, cantidad y descuento de línea (%). */
  private cartItems(body: any) {
    if (!Array.isArray(body?.items) || !body.items.length) throw new BadRequestException('Agrega al menos un producto.');
    return body.items.map((item: any) => {
      if (typeof item?.product_id !== 'string' || !UUID.test(item.product_id)) throw new BadRequestException('Un producto no es válido.');
      const discount = Number(item.discount ?? 0);
      if (!Number.isFinite(discount) || discount < 0 || discount > 100) throw new BadRequestException('El descuento de cada producto debe estar entre 0 y 100 %.');
      // D48: precio cambiado en la caja (con permiso o clave de supervisor) y nota de la línea.
      let unitPrice: number | undefined;
      if (item.unit_price !== undefined && item.unit_price !== null && item.unit_price !== '') {
        unitPrice = Math.round(Number(item.unit_price) * 100) / 100;
        if (!Number.isFinite(unitPrice) || unitPrice <= 0 || unitPrice > 10_000_000) throw new BadRequestException('El precio de cada producto debe ser mayor a cero.');
      }
      const note = typeof item.note === 'string' ? item.note.trim().slice(0, 200) || undefined : undefined;
      // D49: series o IMEI escaneados (una por unidad).
      const serials = Array.isArray(item.serials) ? item.serials.map((s: unknown) => String(s ?? '').trim()).filter(Boolean) : [];
      if (serials.some((s: string) => s.length > 120)) throw new BadRequestException('Una serie no es válida.');
      // D54–D55: presentación (caja, paquete) y bodega de origen elegidas en la caja.
      const presentationId = typeof item.presentation_id === 'string' && UUID.test(item.presentation_id) ? item.presentation_id : undefined;
      if (item.presentation_id && !presentationId) throw new BadRequestException('La presentación no es válida.');
      const warehouseId = typeof item.warehouse_id === 'string' && UUID.test(item.warehouse_id) ? item.warehouse_id : undefined;
      if (item.warehouse_id && !warehouseId) throw new BadRequestException('La bodega no es válida.');
      // D91: línea que va a una orden de servicio técnico (y, si trae valor, el saldo que se cobra).
      const repair = readRepairItem(item);
      return { product_id: item.product_id, quantity: item.quantity, unit_id: item.unit_id || undefined, presentation_id: presentationId, warehouse_id: warehouseId, discount, unit_price: unitPrice, note, serials, ...repair };
    });
  }

  /**
   * Cambios de precio del carrito (D48): con el permiso pos.price el cajero cambia el precio él mismo;
   * sin él, hace falta la clave de un supervisor (autorización de un solo uso, acción 'price').
   * Marca en cada línea cambiada quién lo autorizó.
   */
  private async authorizePrices(client: any, actor: PosActor, sessionId: string, items: any[], authId: unknown) {
    // Los precios de una cotización convertida ya se aprobaron al cotizar (D55).
    const changed = items.filter((i) => i.unit_price !== undefined && !i.from_quote && !i.from_repair);
    if (!changed.length) return;
    let by = actor.userId;
    if (!(await this.policy.hasPermission(actor, 'pos.price', client))) {
      if (typeof authId !== 'string' || !authId) throw new ForbiddenException('Cambiar el precio necesita la clave de un supervisor.');
      by = await this.policy.consumeAuthorization(client, actor, sessionId, 'price', authId);
    }
    for (const item of changed) item.price_authorized_by = by;
  }

  /**
   * Productos que quedan bajo su costo (D51) por algo que se hizo en la caja: descuento de línea,
   * descuento general o precio cambiado. Lo que viene de listas o promociones aprobadas no cuenta.
   * Costo = el de los lotes que salen (FEFO). Solo devuelve nombres: el cajero no ve costos.
   */
  /** Dirección de la venta (D79); si hay entrega a domicilio sin dirección escrita, se usa esa. */
  static async setAddress(client: any, saleId: string, addressId: string) {
    await client.query(
      `UPDATE sales s SET customer_address_id = a.id,
              delivery_address = CASE WHEN s.delivery_required AND COALESCE(s.delivery_address, '') = '' THEN customer_address_text(a) ELSE s.delivery_address END,
              delivery_city = CASE WHEN s.delivery_required AND COALESCE(s.delivery_city, '') = '' THEN a.city ELSE s.delivery_city END
       FROM customer_addresses a WHERE s.id = $1 AND a.id = $2`,
      [saleId, addressId],
    );
  }

  private async belowCost(client: any, saleId: string, generalDiscount: number, promoted: Set<string> = new Set()) {
    const rows = (await client.query(
      `SELECT p.id product_id, p.name, SUM(si.total_amount)::float net, SUM(si.quantity * pb.unit_cost)::float cost,
              bool_or(si.discount > 0 OR si.price_authorized_by IS NOT NULL) manual
       FROM sales_items si JOIN product_batches pb ON pb.id = si.batch_id JOIN products p ON p.id = pb.product_id
       WHERE si.sale_id = $1 GROUP BY p.id, p.name`,
      [saleId],
    )).rows;
    return rows
      // Lo que bajó por un combo (D60) lo aprobó el administrador al crearlo: no cuenta como descuento de la caja.
      .filter((r: any) => ((r.manual && !promoted.has(r.product_id)) || generalDiscount > 0) && r.cost > 0 && r.net * (1 - generalDiscount / 100) < r.cost - 0.005)
      .map((r: any) => ({ product_id: r.product_id as string, name: r.name as string }));
  }

  /**
   * Revisa los productos del carrito (D49):
   *  - Archivados: no se venden. Inactivos: con el permiso pos.inactive o la clave de un supervisor.
   *  - Con series registradas en la sucursal: una serie disponible por unidad; quedan bloqueadas
   *    (FOR UPDATE) y la venta las marca vendidas. Sin series registradas se vende como siempre.
   * consume = false (vista previa): no pide autorizaciones, solo avisa si hacen falta.
   */
  private async checkItems(client: any, actor: PosActor, sessionId: string, branchId: string, items: any[], authId: unknown, consume: boolean, lenient?: string[]) {
    const ids = [...new Set(items.map((i) => i.product_id))];
    const products = (await client.query(
      `SELECT p.id, p.name, COALESCE(p.is_active, true) is_active, p.archived_at IS NOT NULL archived,
              (p.tracking_type IN ('serial', 'lot_and_serial') AND EXISTS (
                SELECT 1 FROM inventory_unit_serials s JOIN inventory i ON i.id = s.inventory_id JOIN warehouses w ON w.id = i.warehouse_id
                WHERE s.company_id = p.company_id AND s.product_id = p.id AND s.status = 'in_stock' AND w.type = 'physical' AND w.branch_id = $3)) needs_serial
       FROM products p WHERE p.company_id = $1 AND p.id = ANY($2::uuid[])`,
      [actor.companyId, ids, branchId],
    )).rows;
    const byId = new Map(products.map((p: any) => [p.id, p]));
    let needsInactiveAuth = false;
    const seen = new Set<string>();
    for (const item of items) {
      const p: any = byId.get(item.product_id);
      if (!p) throw new BadRequestException('Un producto no existe.');
      if (p.archived) throw new BadRequestException(`${p.name} está archivado: no se vende.`);
      if (!p.is_active) needsInactiveAuth = true;
      if (!item.serials.length && !p.needs_serial) continue;
      // Venta sin conexión (D79): una serie que no cuadra no impide registrarla; se vende sin series y se anota.
      const fail = (message: string) => {
        if (!lenient) throw new BadRequestException(message);
        lenient.push(`${message} Se registró sin series: regulariza en bodega.`);
        item.serials = [];
        item.serial_rows = [];
      };
      if (!p.needs_serial) { fail(`${p.name} no tiene series registradas en esta sucursal.`); continue; }
      const quantity = Number(item.quantity);
      if (item.serials.length !== quantity) {
        fail(`${p.name}: escanea la serie o IMEI de cada unidad (${item.serials.length} de ${quantity}).`);
        continue;
      }
      item.serial_rows = [];
      for (const number of item.serials) {
        const key = number.toLowerCase();
        if (seen.has(key)) { fail(`La serie ${number} está dos veces en la venta.`); break; }
        seen.add(key);
        const row = (await client.query(
          `SELECT s.id, s.inventory_id, s.serial_number FROM inventory_unit_serials s
           JOIN inventory i ON i.id = s.inventory_id JOIN warehouses w ON w.id = i.warehouse_id JOIN storage_locations l ON l.id = i.storage_location_id
           WHERE s.company_id = $1 AND s.product_id = $2 AND lower(s.serial_number) = $3 AND s.status = 'in_stock'
             AND w.type = 'physical' AND w.branch_id = $4 AND i.stock_status = 'available' AND l.status = 'active'
           FOR UPDATE OF s`,
          [actor.companyId, p.id, key, branchId],
        )).rows[0];
        if (!row) { fail(`La serie ${number} de ${p.name} no está disponible en esta sucursal.`); break; }
        item.serial_rows.push(row);
      }
    }
    if (!needsInactiveAuth || (await this.policy.hasPermission(actor, 'pos.inactive', client))) return { requires_inactive_authorization: false };
    if (!consume) return { requires_inactive_authorization: true };
    if (typeof authId !== 'string' || !authId) throw new ForbiddenException('Hay productos inactivos en la venta: pide la clave de un supervisor.');
    await this.policy.consumeAuthorization(client, actor, sessionId, 'inactive', authId);
    return { requires_inactive_authorization: false };
  }

  /**
   * Combos y cupón (D60). Cotiza la venta en un punto de guardado (para saber los precios reales de cada
   * línea), lo deshace y devuelve el plan: el % extra de cada producto en combo (se suma al descuento de la
   * línea) y el descuento general final con el cupón. Sin cupón ni combos posibles, no hace nada.
   */
  private async promotionsPlan(client: any, actor: PosActor, body: any, items: any[], discount: number, args: any): Promise<PromotionPlan | null> {
    const coupon = typeof body?.coupon_code === 'string' && body.coupon_code.trim() ? body.coupon_code.trim().slice(0, 30) : null;
    if (!coupon && !(await PosCommercialService.anyCombo(client, actor.companyId, items.map((i) => i.product_id)))) return null;
    await client.query('SAVEPOINT pos_promotions');
    let lines;
    try {
      const draft = await this.sales.createInTransaction(client, { ...args, payments: [], require_full_payment: false, items: items.map((i) => ({ ...i })) });
      lines = await PosCommercialService.pricedLines(client, draft.sale_id);
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT pos_promotions');
    }
    const plan = await PosCommercialService.plan(client, actor.companyId, lines, discount, coupon, body.customer_id || null);
    for (const item of items) {
      const share = plan.comboShare.get(item.product_id);
      if (share) item.discount = 100 * (1 - (1 - Number(item.discount ?? 0) / 100) * (1 - share));
    }
    return plan.promotions.length ? plan : null;
  }

  /**
   * En la caja no se cambian precios a mano (salen de listas, promociones o cotización aprobada).
   * Los descuentos por línea y general sí están permitidos sujetos al límite del cajero o clave de supervisor.
   */
  private assertCatalogPrices(items: any[]) {
    const manual = items.some((i) => !i.from_quote && !i.from_repair && i.unit_price !== undefined);
    if (manual) {
      throw new ForbiddenException('En la caja no se cambian precios: salen de las listas de precios y promociones que configura el administrador.');
    }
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
    // Venta a crédito (D47): la parte que el cliente no paga en la caja queda como deuda.
    const creditAmount = body?.credit_amount === undefined || body?.credit_amount === null ? 0 : Math.round(Number(body.credit_amount) * 100) / 100;
    if (!Number.isFinite(creditAmount) || creditAmount < 0) throw new BadRequestException('El monto a crédito no es válido.');
    if (!Array.isArray(body?.payments)) throw new BadRequestException('Registra el pago de la venta.');
    if (!body.payments.length && !creditAmount) throw new BadRequestException('Registra el pago de la venta.');
    if (body.customer_id !== undefined && body.customer_id !== null && (typeof body.customer_id !== 'string' || !UUID.test(body.customer_id))) {
      throw new BadRequestException('El cliente no es válido.');
    }
    const delivery = this.delivery(body);
    const heldSaleId = this.heldSaleId(body);

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      // La clave anti-duplicado se calcula sobre lo que llegó: el cobro con tarjeta completa los pagos más adelante.
      const requestBody = structuredClone(body);
      const cached = await claimLogisticsRequest(client, actor.companyId, 'pos.sale', idempotencyKey, requestBody);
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
      const quote = await PosDocumentsService.applyQuote(client, actor.companyId, body.quote_id, items, discount);
      await prepareRepairLines(client, actor.companyId, items);
      this.assertCatalogPrices(items);
      const sellerId = await PosDocumentsService.seller(client, actor.companyId, body.seller_id);
      const authorizationId = await this.policy.checkDiscount(
        client, actor, open.id, { items: quote.checkItems, discount: quote.checkDiscount, authorization_id: body.authorization_id }, settings, true,
      );
      await this.authorizePrices(client, actor, open.id, items, body.price_authorization_id);
      await this.checkItems(client, actor, open.id, open.branch_id, items, body.inactive_authorization_id, true);
      // Tarjetas (D67): con datáfono integrado, solo cobros aprobados por el datáfono o la contingencia autorizada.
      const cardIntents = await this.card.preparePayments(client, actor, { id: open.id, terminal_id: open.terminal_id }, body.payments);

      const saleArgs = {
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
        require_full_payment: !creditAmount,
        held_sale_id: heldSaleId,
        seller_id: sellerId,
        quote_id: quote.quote?.id ?? null,
        allow_negative_stock: settings.allow_negative_stock,
      };
      // Combos y cupón (D60): se calculan sobre lo ya cotizado y se aplican como descuento.
      const plan = await this.promotionsPlan(client, actor, body, items, discount, saleArgs);
      const sale = await this.sales.createInTransaction(client, { ...saleArgs, discount: plan?.discount ?? discount });
      // Dirección elegida en la caja (D79): queda en la venta, la factura y la guía.
      const addressId = await PosConfigService.checkAddress(client, actor.companyId, body.customer_id || null, body.customer_address_id);
      if (addressId) await PosSalesService.setAddress(client, sale.sale_id, addressId);
      await PosCardService.markUsed(client, sale.sale_id, cardIntents);
      if (plan) await PosCommercialService.record(client, actor.companyId, sale.sale_id, body.customer_id || null, plan);
      if (quote.quote) await PosDocumentsService.markQuote(client, quote.quote.id, sale.sale_id);
      await linkRepairLines(client, actor.companyId, actor.userId, sale.sale_id, items);
      // Venta retomada de la espera (D53): queda «vendida» con este número.
      if (heldSaleId) await PosHeldService.markSold(client, actor.companyId, heldSaleId, sale.sale_id, actor.userId);
      // Bajo costo (D51): con el permiso pos.below_cost o la clave de quien lo tenga.
      const belowOnly = await this.belowCost(client, sale.sale_id, discount, new Set(plan?.comboShare.keys() ?? []));
      // Margen mínimo (D79): bloquea o pide la misma clave que «bajo el costo», según la empresa.
      const margins = await marginIssues(client, actor.companyId, sale.sale_id, discount);
      if (margins.length && settings.min_margin_action === 'block') {
        throw new BadRequestException(`${margins.map(marginText).join(', ')}: no se vende por debajo del margen mínimo. Quita o baja el descuento.`);
      }
      const below = [...belowOnly, ...margins.filter((m) => !belowOnly.some((b) => b.product_id === m.product_id)).map((m) => ({ product_id: m.product_id, name: marginText(m) }))];
      if (below.length && !(await this.policy.hasPermission(actor, 'pos.below_cost', client))) {
        if (!body.below_cost_authorization_id) {
          throw new ForbiddenException(`${below.map((b) => b.name).join(', ')} ${below.length === 1 ? 'queda' : 'quedan'} bajo el costo o el margen mínimo: pide la clave de quien pueda autorizarlo.`);
        }
        await this.policy.consumeAuthorization(client, actor, open.id, 'below_cost', body.below_cost_authorization_id);
      }
      const credit = creditAmount ? await this.applyCredit(client, actor, open.id, body, sale, creditAmount) : null;
      if (!body.customer_id && Number(sale.total_amount) > settings.final_consumer_max_amount) {
        throw this.finalConsumerError(settings.final_consumer_max_amount);
      }
      if (authorizationId) await client.query('UPDATE pos_authorizations SET sale_id = $1 WHERE id = $2', [sale.sale_id, authorizationId]);
      // Toda autorización usada en esta venta (precio, inactivos, crédito, bajo costo) queda ligada a ella (D51).
      await client.query(
        `UPDATE pos_authorizations SET sale_id = $1 WHERE session_id = $2 AND requested_by = $3 AND used_at = now() AND sale_id IS NULL AND action <> 'return'`,
        [sale.sale_id, open.id, actor.userId],
      );
      // Para entregar: queda en Bodega → Despacho → Ventas por despachar.
      if (delivery) {
        await client.query(
          `UPDATE sales SET delivery_required = true, delivery_address = $2, delivery_city = $3, delivery_phone = $4, delivery_notes = $5 WHERE id = $1`,
          [sale.sale_id, delivery.address, delivery.city, delivery.phone, delivery.notes],
        );
      }
      const response = { ...sale, cash_session_id: open.id, terminal_code: open.terminal_code, delivery_required: Boolean(delivery), credit, promotions: plan?.promotions ?? [] };
      await completeLogisticsRequest(client, actor.companyId, 'pos.sale', idempotencyKey, requestBody, response);
      await client.query('COMMIT');
      await this.sri?.tryAutoIssueSale(actor.companyId, sale.sale_id);
      return response;
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.wrap(error, 'No se pudo registrar la venta.');
    } finally {
      client.release();
    }
  }

  /**
   * Venta hecha sin conexión (D61), que llega de la cola de la caja. La caja ya entregó la mercadería y
   * cobró: aquí no se rechaza lo que el cajero no pudo validar, se registra y se anota para revisar
   * (descuento sobre su límite, precio distinto del actual, bajo costo, sin stock, consumidor final
   * sobre el límite, cobro de más o de menos). Se registra con el precio y la fecha de la caja.
   * Lo que de verdad impide registrarla (caja de otro cajero, producto archivado, referencia de pago
   * repetida…) sale como error y PosOfflineService la guarda como «no registrada» para el ERP.
   * allowClosed: desde el ERP, se registra aunque su caja ya se haya cerrado (y se anota).
   */
  async createOfflineSale(actor: PosActor, roles: string[], body: any, sessionId: string, clientId: string, allowClosed = false) {
    // Sin conexión no se une la venta a una orden de servicio técnico (D91): eso pide la Caja en línea.
    const items = this.cartItems(body).map(({ repair_order_id, repair_amount, ...item }: any) => item);
    const discount = this.generalDiscount(body);
    const creditAmount = body?.credit_amount ? Math.round(Number(body.credit_amount) * 100) / 100 : 0;
    if (!Number.isFinite(creditAmount) || creditAmount < 0) throw new BadRequestException('El monto a crédito no es válido.');
    if (!Array.isArray(body?.payments) || (!body.payments.length && !creditAmount)) throw new BadRequestException('La venta sin conexión no trae pagos.');
    if (body.customer_id !== undefined && body.customer_id !== null && (typeof body.customer_id !== 'string' || !UUID.test(body.customer_id))) {
      throw new BadRequestException('El cliente no es válido.');
    }
    const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
    const money = (n: number) => `$${n.toFixed(2)}`;
    const issues: string[] = [];

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const requestBody = structuredClone(body);
      const cached = await claimLogisticsRequest(client, actor.companyId, 'pos.offline_sale', clientId, requestBody);
      if (cached) {
        await client.query('COMMIT');
        return { ...cached, replayed: true };
      }
      const session = await client.query(
        `SELECT s.id, s.branch_id, s.terminal_id, s.status, t.code terminal_code FROM cash_sessions s JOIN pos_terminals t ON t.id = s.terminal_id
         WHERE s.id = $1 AND s.company_id = $2 AND s.cashier_id = $3 FOR SHARE OF s`,
        [sessionId, actor.companyId, actor.userId],
      );
      if (!session.rowCount) throw new BadRequestException('La venta sin conexión no corresponde a una caja de este cajero.');
      const open = session.rows[0];
      if (open.status !== 'open') {
        if (!allowClosed) throw new ConflictException('La caja donde se hizo la venta ya está cerrada: se registra desde el ERP (Cajas → Ventas sin conexión).');
        issues.push('Registrada después del cierre de su caja: explica la diferencia de ese cierre.');
      }
      // Fecha de negocio: el día en que se vendió en la caja (hora de Ecuador), no el de la sincronización.
      const soldAt = new Date(String(body?.sold_at ?? ''));
      if (Number.isNaN(soldAt.getTime()) || soldAt.getTime() > Date.now() + 10 * 60_000) throw new BadRequestException('La hora de la venta sin conexión no es válida.');
      const saleDate = (await client.query(`SELECT ($1::timestamptz AT TIME ZONE 'America/Guayaquil')::date::text d`, [soldAt.toISOString()])).rows[0].d;

      const settings = await this.policy.settings(actor.companyId, client);
      // D79: crédito, vales y series sin conexión, solo si la empresa los activó.
      if (creditAmount && !settings.offline_credit_enabled) throw new BadRequestException('Sin conexión no se vende a crédito.');
      if (!settings.offline_vouchers_enabled && body.payments.some((p: any) => p?.method === 'credit_note' || p?.credit_note_id)) {
        throw new BadRequestException('Sin conexión no se pagan ventas con notas de crédito ni vales.');
      }
      if (!settings.offline_serials_enabled && items.some((i: any) => i.serials.length)) throw new BadRequestException('Los productos con serie no se venden sin conexión.');
      const effective = PosPolicyService.effectiveDiscount({ items, discount });
      const limit = await this.policy.discountLimit(actor.companyId, actor.userId, client, settings.cashier_max_discount_percent);
      if (effective > limit + 1e-9) issues.push(`Descuento de ${effective} %: pasa el límite del cajero (${limit} %).`);
      const inactive = await this.checkItems(client, actor, open.id, open.branch_id, items, undefined, false, issues);
      if (inactive.requires_inactive_authorization) issues.push('Incluye productos inactivos.');

      const customerId = body.customer_id || null;
      const args = {
        customer_id: customerId,
        payments: [] as any[],
        discount,
        allow_discount: true, // sin conexión el descuento ya se dio: se anota si pasó el límite
        price_list_id: null,
        notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) || null : null,
        sale_date: saleDate,
        user_id: actor.userId,
        cashier_id: actor.userId,
        company_id: actor.companyId,
        branch_id: open.branch_id,
        user_roles: roles,
        pos_terminal: open.terminal_code,
        cash_session_id: open.id,
        pos_terminal_id: open.terminal_id,
        require_full_payment: false,
        held_sale_id: null,
        seller_id: null,
        quote_id: null,
        // Sin conexión la caja no sabe el stock real: lo que falte queda pendiente de regularizar (D54).
        allow_negative_stock: true,
      };
      // Precio de la caja en cada línea; el del motor de ahora solo se usa para comparar.
      const offlineItems = items.map((i: any) => ({ ...i, price_label: 'Precio sin conexión' }));
      const total = await this.draftTotal(client, { ...args, items: offlineItems });
      const current = await this.draftTotal(client, { ...args, items: items.map((i: any) => ({ ...i, unit_price: undefined })) });
      if (Math.abs(current - total) > 0.009) issues.push(`Precios: se cobró ${money(total)}; con los precios de ahora serían ${money(current)}.`);

      // Pagos: lo que se cobró en la caja. Si pasa el total (centavos o error), se baja primero del efectivo.
      let payments = body.payments.map((p: any) => ({ ...p, amount: r2(Number(p?.amount) || 0) }));
      // Vales sin conexión (D79): el que ya no alcanza (usado en otra caja, vencido, de otro cliente) sale del
      // pago y la venta queda con ese saldo pendiente.
      const vouchers: any[] = [];
      for (const p of payments) {
        if (p.method !== 'credit_note') { vouchers.push(p); continue; }
        const note = UUID.test(String(p.credit_note_id ?? ''))
          ? (await client.query(
              `SELECT credit_number, balance::float balance, status, expires_at, customer_id FROM customer_credit_notes WHERE id = $1 AND company_id = $2 FOR UPDATE`,
              [p.credit_note_id, actor.companyId],
            )).rows[0]
          : null;
        const problem = !note ? 'no existe'
          : note.status !== 'open' ? 'ya se usó o se anuló'
          : note.expires_at && new Date(note.expires_at).getTime() < soldAt.getTime() ? 'estaba vencido'
          : note.customer_id && note.customer_id !== customerId ? 'es de otro cliente'
          : note.balance + 0.005 < p.amount ? `solo tenía ${money(note.balance)}`
          : null;
        if (problem) issues.push(`Vale ${note?.credit_number ?? p.reference ?? ''} ${problem}: no se descontó ${money(p.amount)}, queda como saldo pendiente.`);
        else vouchers.push(p);
      }
      payments = vouchers;
      const paid = r2(payments.reduce((t: number, p: any) => t + p.amount, 0) + creditAmount);
      if (paid > total + 0.005) {
        let extra = r2(paid - total);
        if (extra > 0.02) issues.push(`Se cobró ${money(extra)} de más (cobrado ${money(paid)}, total ${money(total)}).`);
        for (const p of [...payments].sort((a: any, b: any) => (a.method === 'cash' ? -1 : 0) - (b.method === 'cash' ? -1 : 0))) {
          const cut = Math.min(extra, p.amount);
          p.amount = r2(p.amount - cut);
          extra = r2(extra - cut);
        }
      } else if (paid < total - 0.005) {
        issues.push(`Faltó cobrar ${money(r2(total - paid))}: la venta queda con saldo pendiente.`);
      }
      const sale = await this.sales.createInTransaction(client, { ...args, items: offlineItems, payments: payments.filter((p: any) => p.amount > 0) });
      // Crédito sin conexión (D79): la caja no dejó pasar el cupo guardado; aquí se registra la cuenta por
      // cobrar y se anota si con los datos de ahora pasa el cupo o el cliente tiene deuda vencida.
      if (creditAmount) {
        if (!customerId) throw new BadRequestException('La venta a crédito sin conexión no trae el cliente.');
        await client.query('SELECT id FROM customers WHERE id = $1 AND company_id = $2 FOR UPDATE', [customerId, actor.companyId]);
        const c = await customerCredit(client, actor.companyId, customerId);
        const amount = Math.min(creditAmount, Number(sale.total_amount));
        if (c.credit_limit <= 0) issues.push(`${c.name} no tiene cupo de crédito aprobado.`);
        else if (amount > c.available + 0.005) issues.push(`Crédito de ${money(amount)}: pasa el cupo disponible de ${c.name} (${money(c.available)}).`);
        if (c.overdue > 0) issues.push(`${c.name} tiene ${money(c.overdue)} vencido.`);
        await createReceivable(client, {
          companyId: actor.companyId, customerId, saleId: sale.sale_id, saleNumber: sale.sale_number, saleDate,
          terms: c.payment_terms, amount, userId: actor.userId, authorizedBy: null,
        });
      }
      if (body.customer_address_id) {
        const addressId = await PosConfigService.checkAddress(client, actor.companyId, customerId, body.customer_address_id).catch(() => null);
        if (addressId) await PosSalesService.setAddress(client, sale.sale_id, addressId);
        else issues.push('La dirección elegida sin conexión ya no es del cliente: se usó la de su ficha.');
      }

      const below = await this.belowCost(client, sale.sale_id, discount);
      if (below.length) issues.push(`Bajo el costo: ${below.map((b) => b.name).join(', ')}.`);
      const margins = (await marginIssues(client, actor.companyId, sale.sale_id, discount)).filter((m) => !below.some((b) => b.product_id === m.product_id));
      if (margins.length) issues.push(`Bajo el margen mínimo: ${margins.map(marginText).join(', ')}.`);
      if (!customerId && Number(sale.total_amount) > settings.final_consumer_max_amount) {
        issues.push(`Consumidor final por ${money(Number(sale.total_amount))}: pasa el límite de ${money(settings.final_consumer_max_amount)}.`);
      }
      const shortages = (await client.query(
        `SELECT p.name, SUM(x.quantity)::float quantity FROM pos_stock_shortages x JOIN products p ON p.id = x.product_id WHERE x.sale_id = $1 GROUP BY p.name ORDER BY p.name`,
        [sale.sale_id],
      )).rows;
      if (shortages.length) issues.push(`Sin stock en el sistema (queda pendiente en bodega): ${shortages.map((s: any) => `${s.name} ${s.quantity}`).join(', ')}.`);

      const response = { ...sale, cash_session_id: open.id, terminal_code: open.terminal_code, issues };
      await completeLogisticsRequest(client, actor.companyId, 'pos.offline_sale', clientId, requestBody, response);
      await client.query('COMMIT');
      await this.sri?.tryAutoIssueSale(actor.companyId, sale.sale_id);
      return response;
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.wrap(error, 'No se pudo registrar la venta sin conexión.');
    } finally {
      client.release();
    }
  }

  /** Total que tendría la venta (cotizada en un punto de guardado que se deshace). */
  private async draftTotal(client: any, args: any) {
    await client.query('SAVEPOINT pos_offline_draft');
    try {
      const draft = await this.sales.createInTransaction(client, { ...args, payments: [], require_full_payment: false, skip_accounting: true, items: args.items.map((i: any) => ({ ...i })) });
      return Number(draft.total_amount);
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT pos_offline_draft');
    }
  }

  /**
   * Deuda de una venta a crédito. Exige: la empresa vende a crédito, el cliente tiene cupo aprobado,
   * y lo pagado más el crédito es el total. Si la venta pasa el cupo disponible o el cliente tiene
   * deudas vencidas, hace falta la clave de un supervisor (customers.credit.approve).
   */
  private async applyCredit(client: any, actor: PosActor, sessionId: string, body: any, sale: any, amount: number) {
    if (!(await creditSalesEnabled(client, actor.companyId))) throw new BadRequestException('La empresa no vende a crédito (se activa en Configuración).');
    if (!body.customer_id) throw new BadRequestException('Para vender a crédito, identifica al cliente.');
    const total = Number(sale.total_amount);
    const paid = (body.payments as any[]).reduce((s, p) => s + (Number(p?.amount) || 0), 0);
    if (amount > total + 0.005) throw new BadRequestException('El crédito no puede superar el total de la venta.');
    if (Math.abs(Math.round((paid + amount) * 100) / 100 - total) > 0.005) {
      throw new BadRequestException(`Lo pagado más el crédito debe sumar el total: total $${total.toFixed(2)}, pagado $${paid.toFixed(2)}, a crédito $${amount.toFixed(2)}.`);
    }
    // Bloquea al cliente: dos ventas a crédito a la vez no pasan juntas del cupo.
    await client.query('SELECT id FROM customers WHERE id = $1 AND company_id = $2 FOR UPDATE', [body.customer_id, actor.companyId]);
    const c = await customerCredit(client, actor.companyId, body.customer_id);
    if (!c.is_active) throw new BadRequestException('El cliente está inactivo.');
    if (c.credit_limit <= 0) throw new BadRequestException(`${c.name} es cliente de contado: no tiene cupo de crédito aprobado (se pide en Clientes).`);
    const reasons: string[] = [];
    if (amount > c.available + 0.005) reasons.push(`pasa el cupo disponible ($${c.available.toFixed(2)} de $${c.credit_limit.toFixed(2)})`);
    if (c.overdue > 0) reasons.push(`tiene $${c.overdue.toFixed(2)} vencido`);
    let authorizedBy: string | null = null;
    if (reasons.length) {
      if (!body.credit_authorization_id) throw new ForbiddenException(`La venta a crédito ${reasons.join(' y ')}: pide la clave de un supervisor.`);
      authorizedBy = await this.policy.consumeAuthorization(client, actor, sessionId, 'credit', body.credit_authorization_id);
    }
    const saleDate = (await client.query('SELECT sale_date::text d FROM sales WHERE id = $1', [sale.sale_id])).rows[0].d;
    const receivable = await createReceivable(client, {
      companyId: actor.companyId, customerId: body.customer_id, saleId: sale.sale_id, saleNumber: sale.sale_number, saleDate,
      terms: c.payment_terms, amount, userId: actor.userId, authorizedBy,
    });
    return { receivable_id: receivable.id, amount, due_date: receivable.due_date, authorized_by: authorizedBy };
  }

  creditSalesEnabled(companyId: string) {
    return creditSalesEnabled(this.db, companyId);
  }

  /** D89: la caja muestra «Servicio técnico» solo si la función está encendida. */
  async repairsEnabled(companyId: string) {
    const r = await this.db.query(`SELECT settings FROM company_settings WHERE company_id = $1`, [companyId]);
    return readFeatures(r.rows[0]?.settings).repairs;
  }

  /** Cupo del cliente para la caja: si la empresa vende a crédito, cuánto tiene disponible y lo que debe. */
  async customerCredit(actor: PosActor, customerId: string) {
    if (!UUID.test(customerId)) throw new BadRequestException('El cliente no es válido.');
    const enabled = await creditSalesEnabled(this.db, actor.companyId);
    if (!enabled) return { enabled: false };
    return { enabled: true, ...(await customerCredit(this.db, actor.companyId, customerId)) };
  }

  /** Cobro de una deuda en la caja abierta del cajero; el efectivo entra al arqueo como ingreso. */
  async collectReceivable(actor: PosActor, receivableId: string, body: any) {
    if (!UUID.test(receivableId)) throw new BadRequestException('La deuda no es válida.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = (await client.query(
        `SELECT id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open' FOR SHARE`,
        [actor.companyId, actor.userId],
      )).rows[0];
      if (!session) throw new ConflictException('Abre tu caja antes de cobrar.');
      const result = await collect(client, {
        companyId: actor.companyId, userId: actor.userId, receivableId, amount: body?.amount, method: body?.method,
        paymentMethodId: body?.payment_method_id, reference: body?.reference, cashSessionId: session.id, details: body,
      });
      if (result.method === 'cash') {
        await client.query(
          `INSERT INTO cash_movements(company_id, session_id, movement_type, amount, reason, created_by, source) VALUES ($1, $2, 'cash_in', $3, $4, $5, 'collection')`,
          [actor.companyId, session.id, result.amount, `Cobro ${result.payment_number} de ${result.document_number}`, actor.userId],
        );
      }
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'pos.collect', 'receivables', $3, 200, $4::jsonb)`,
        [actor.companyId, actor.userId, receivableId, JSON.stringify({ payment_number: result.payment_number, amount: result.amount, method: result.method })],
      );
      await this.accounting?.recordReceivablePayment(client, actor.companyId, result.payment_id, actor.userId);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.wrap(error, 'No se pudo registrar el cobro.');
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
  private heldSaleId(body: any): string | null {
    if (body?.held_sale_id === undefined || body?.held_sale_id === null) return null;
    if (!UUID.test(String(body.held_sale_id))) throw new BadRequestException('La venta en espera no es válida.');
    return body.held_sale_id;
  }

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
      const checked = await this.checkItems(client, actor, session.rows[0].id, session.rows[0].branch_id, items, null, false);
      const quote = await PosDocumentsService.applyQuote(client, actor.companyId, body.quote_id, items, discount);
      await prepareRepairLines(client, actor.companyId, items);
      this.assertCatalogPrices(items);
      const previewArgs = {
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
        held_sale_id: this.heldSaleId(body),
        quote_id: quote.quote?.id ?? null,
        allow_negative_stock: settings.allow_negative_stock,
      };
      // El límite del cajero se mide antes de combos y cupón (D60): esos los aprobó el administrador.
      const effective = PosPolicyService.effectiveDiscount({ items: quote.checkItems.map((i: any) => ({ ...i })), discount: quote.checkDiscount });
      const plan = await this.promotionsPlan(client, actor, body, items, discount, previewArgs);
      const sale = await this.sales.createInTransaction(client, { ...previewArgs, discount: plan?.discount ?? discount, skip_accounting: true });
      const shortages = (await client.query(
        `SELECT p.name, x.quantity::float quantity FROM pos_stock_shortages x JOIN products p ON p.id = x.product_id WHERE x.sale_id = $1`,
        [sale.sale_id],
      )).rows;
      const limit = await this.policy.discountLimit(actor.companyId, actor.userId, client, settings.cashier_max_discount_percent);
      const belowOnly = await this.belowCost(client, sale.sale_id, discount, new Set(plan?.comboShare.keys() ?? []));
      const margins = await marginIssues(client, actor.companyId, sale.sale_id, discount);
      if (margins.length && settings.min_margin_action === 'block') {
        throw new BadRequestException(`${margins.map(marginText).join(', ')}: no se vende por debajo del margen mínimo. Quita o baja el descuento.`);
      }
      const below = [...belowOnly, ...margins.filter((m) => !belowOnly.some((b) => b.product_id === m.product_id)).map((m) => ({ product_id: m.product_id, name: marginText(m) }))];
      // Margen estimado (D48): solo para quien tiene pos.margin; costo real de los lotes que saldrían (FEFO).
      const canMargin = await this.policy.hasPermission(actor, 'pos.margin', client);
      const net = Math.round((Number(sale.subtotal) - Number(sale.discount_amount)) * 100) / 100;
      const cost = Number(sale.cogs_total ?? 0);
      const margin = canMargin
        ? { cost, margin: Math.round((net - cost) * 100) / 100, margin_percent: net > 0 ? Math.round(((net - cost) / net) * 1000) / 10 : 0 }
        : {};
      return {
        ...margin,
        ...checked,
        // Vendido sin stock (D54): se avisa al cajero qué quedará pendiente de regularizar.
        shortages,
        requires_price_authorization: items.some((i: any) => i.unit_price !== undefined && !i.from_quote && !i.from_repair) && !(await this.policy.hasPermission(actor, 'pos.price', client)),
        subtotal: sale.subtotal,
        discount_amount: sale.discount_amount,
        tax: sale.tax,
        total_amount: sale.total_amount,
        effective_discount: effective,
        requires_authorization: effective > limit,
        cashier_max_discount_percent: limit,
        below_cost: below,
        requires_below_cost_authorization: below.length > 0 && !(await this.policy.hasPermission(actor, 'pos.below_cost', client)),
        final_consumer_max_amount: settings.final_consumer_max_amount,
        requires_customer: !body.customer_id && Number(sale.total_amount) > settings.final_consumer_max_amount,
        promotions: plan?.promotions ?? [],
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
      const result = await this.voidInTransaction(client, actor, saleId, reason, actor.userId);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw this.wrap(error, 'No se pudo anular la venta.');
    } finally {
      client.release();
    }
  }

  /**
   * Anula una venta del POS dentro de una transacción abierta (D53: la usa también la aprobación de
   * solicitudes). `approverId` queda como quien anuló. La venta nunca se borra: queda «Anulada».
   */
  async voidInTransaction(client: any, actor: PosActor, saleId: string, reason: string, approverId: string) {
    {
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
      // Venta a crédito: se anula su deuda, salvo que ya tenga cobros (entonces va por devolución).
      const debt = (await client.query(
        `SELECT r.id, (SELECT COUNT(*)::int FROM receivable_payments p WHERE p.receivable_id = r.id AND p.voided_at IS NULL) payments
         FROM receivables r WHERE r.sale_id = $1 AND r.status <> 'void' FOR UPDATE`, [saleId])).rows[0];
      if (debt?.payments) throw new ConflictException('La venta a crédito ya tiene cobros: no se puede anular. Registra una devolución.');
      if (debt) await client.query(`UPDATE receivables SET status = 'void', voided_at = now(), void_reason = $2, updated_at = now() WHERE id = $1`, [debt.id, reason.slice(0, 300)]);
      await this.sales.cancelInTransaction(client, actor.companyId, saleId, null, { userId: approverId, reason });
      // Las series vendidas vuelven a su ubicación (D49).
      await client.query(
        `UPDATE inventory_unit_serials s SET status = 'in_stock', inventory_id = si.inventory_id, updated_at = CURRENT_TIMESTAMP
         FROM sale_item_serials x JOIN sales_items si ON si.id = x.sale_item_id
         WHERE x.sale_id = $1 AND x.returned_at IS NULL AND s.id = x.serial_id`,
        [saleId],
      );
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes)
         VALUES ($1, $2, 'pos.void', 'sales', $3, 200, $4::jsonb)`,
        [actor.companyId, actor.userId, saleId, JSON.stringify({
          sale_number: sale.rows[0].sale_number, total: Number(sale.rows[0].total_amount),
          cash_session_id: sale.rows[0].cash_session_id, reason, approved_by: approverId,
        })],
      );
      return { success: true, sale_id: saleId, sale_number: sale.rows[0].sale_number, status: 'cancelled' };
    }
  }

  /** Datos del ticket interno (no es un comprobante del SRI). */
  async ticket(actor: PosActor, saleId: string) {
    const canSeeAll = await this.pos.hasPermission(actor, 'pos.reports');
    const header = await this.db.query(
      // sales.created_at es "timestamp without time zone" con la hora UTC de la base: se convierte
      // a timestamptz para que el navegador muestre la hora local correcta (hallazgo en DISENO_POS.md §8).
      `SELECT s.id, s.sale_number, s.sale_date, (s.created_at AT TIME ZONE 'UTC') AS created_at, s.status, s.subtotal, s.discount, s.tax, s.total_amount,
              s.voided_at, s.void_reason, (SELECT full_name FROM users WHERE id = s.voided_by) voided_by_name,
              (SELECT ru.full_name FROM pos_void_requests vr JOIN users ru ON ru.id = vr.requested_by WHERE vr.sale_id = s.id AND vr.status = 'approved' ORDER BY vr.decided_at DESC LIMIT 1) void_requested_by_name,
              (SELECT vr.card_reversal_reference FROM pos_void_requests vr WHERE vr.sale_id = s.id AND vr.status = 'approved' ORDER BY vr.decided_at DESC LIMIT 1) card_reversal_reference,
              s.cash_session_id, s.delivery_required, s.delivery_address, s.delivery_city, s.delivery_phone, s.delivery_notes, t.code terminal_code, t.name terminal_name, t.emission_point,
              t.paper_width, t.print_copies, t.auto_print,
              (SELECT COALESCE(full_name, username) FROM users WHERE id = s.seller_id) seller_name,
              (SELECT quote_number FROM quotes WHERE id = s.quote_id) quote_number,
              COALESCE(u.full_name, u.username) cashier_name, u.email cashier_email, c.name customer_name, c.identification_number customer_identification,
              (SELECT customer_address_text(a) FROM customer_addresses a WHERE a.id = s.customer_address_id) customer_address,
              co.trade_name company_trade_name, co.legal_name company_legal_name, co.tax_id company_tax_id,
              b.name branch_name, b.address branch_address, b.city branch_city,
              i.internal_number invoice_internal_number, i.status invoice_status,
              sd.document_number sri_document_number, sd.authorization_number sri_authorization_number,
              sd.access_key sri_access_key, sd.authorized_at sri_authorized_at, sd.environment sri_environment,
              (SELECT os.offline_number FROM pos_offline_sales os WHERE os.sale_id = s.id LIMIT 1) offline_number,
              (SELECT COALESCE(json_agg(json_build_object('kind', pp.kind, 'name', pp.name, 'times', pp.times, 'amount', pp.amount::float) ORDER BY pp.kind DESC, pp.name), '[]')
               FROM pos_sale_promotions pp WHERE pp.sale_id = s.id) promotions,
              (SELECT json_build_object('amount', rc.total, 'due_date', rc.due_date, 'balance', rc.total - rc.paid_amount, 'status', rc.status)
               FROM receivables rc WHERE rc.sale_id = s.id) credit
       FROM sales s
       JOIN cash_sessions cs ON cs.id = s.cash_session_id
       JOIN pos_terminals t ON t.id = s.pos_terminal_id
       JOIN companies co ON co.id = s.company_id
       JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users u ON u.id = s.cashier_id
       LEFT JOIN customers c ON c.id = s.customer_id
       LEFT JOIN invoices i ON i.sale_id = s.id
       LEFT JOIN sri_documents sd ON sd.company_id = s.company_id AND sd.source_type = 'sale' AND sd.source_id = s.id AND sd.status = 'authorized'
       WHERE s.id = $1 AND s.company_id = $2 AND ($3::uuid IS NULL OR s.branch_id = $3) AND ($4 OR cs.cashier_id = $5)`,
      [saleId, actor.companyId, actor.branchScope, canSeeAll, actor.userId],
    );
    if (!header.rowCount) throw new NotFoundException('Venta del punto de venta no encontrada.');
    const [items, payments] = await Promise.all([
      this.db.query(
        `SELECT p.name product_name, p.sku, si.input_quantity, si.unit_code_snapshot, si.quantity, si.unit_price,
                si.discount, si.total_amount, si.tax_rate, si.tax_amount, si.line_note, si.price_source, si.list_unit_price_snapshot list_price,
                (SELECT string_agg(x.serial_number, ', ' ORDER BY x.serial_number) FROM sale_item_serials x WHERE x.sale_item_id = si.id) serials,
                si.warranty_until::text warranty_until, p.allows_decimals,
                (SELECT CONCAT(w.name, ' · ', br.name) FROM inventory iv JOIN warehouses w ON w.id = iv.warehouse_id JOIN branches br ON br.id = w.branch_id
                  WHERE iv.id = si.inventory_id AND w.branch_id <> s.branch_id) other_warehouse,
                EXISTS (SELECT 1 FROM pos_stock_shortages x WHERE x.sale_item_id = si.id AND x.status = 'pending') pending_stock
         FROM sales_items si JOIN sales s ON s.id = si.sale_id JOIN product_batches pb ON pb.id = si.batch_id JOIN products p ON p.id = pb.product_id
         WHERE si.sale_id = $1 ORDER BY si.created_at`,
        [saleId],
      ),
      this.db.query(
        `SELECT p.method, pm.name method_name, p.amount, p.tendered_amount, p.reference, p.bank_name, p.card_brand, p.card_last4, p.authorization_code, p.card_batch, p.card_source, p.card_intent_id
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
      card_brand: p.card_brand,
      card_last4: p.card_last4,
      authorization_code: p.authorization_code,
      card_source: p.card_source,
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
        list_price: row.list_price === null ? null : Number(row.list_price),
        discount: Number(row.discount),
        total_amount: Number(row.total_amount),
        tax_rate: Number(row.tax_rate),
        tax_amount: Number(row.tax_amount),
      })),
      payments: paymentRows,
      change_given: Math.round(paymentRows.reduce((sum, p) => sum + p.change, 0) * 100) / 100,
    };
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
      // D80: el cajero marca que informó el aviso de privacidad y si el cliente acepta comunicaciones.
      privacy_notice: body?.privacy_notice === true,
      marketing_consent: body?.marketing_consent === true,
      consent_channel: 'pos',
    });
    return { id: created.id, name: created.name, identification_number: created.identification_number, customer_type: created.customer_type };
  }

  /**
   * Precio real de cada línea del carrito (D50), para mostrarlo mientras se vende:
   * lista del cliente, promoción o precio público, con la razón y el siguiente escalón por cantidad.
   */
  async prices(actor: PosActor, body: any) {
    const customerId = body?.customer_id || null;
    const listId = body?.price_list_id || null;
    if ((customerId && !UUID.test(customerId)) || (listId && !UUID.test(listId))) throw new BadRequestException('Datos no válidos.');
    const raw = Array.isArray(body?.items) ? body.items : [];
    if (raw.length > 300) throw new BadRequestException('Demasiadas líneas.');
    const items = raw.map((i: any) => {
      const quantity = Number(i?.quantity);
      if (typeof i?.product_id !== 'string' || !UUID.test(i.product_id) || !Number.isFinite(quantity) || quantity <= 0) throw new BadRequestException('Línea no válida.');
      return { product_id: i.product_id, quantity };
    });
    const session = await this.db.query(
      `SELECT branch_id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open'`,
      [actor.companyId, actor.userId],
    );
    const branchId = session.rows[0]?.branch_id ?? actor.branchScope;
    if (!branchId) throw new BadRequestException('Abre la caja para ver los precios.');
    return resolvePrices(this.db, { companyId: actor.companyId, branchId, customerId, forcedListId: listId }, items);
  }

  /** Listas de precios aprobadas y vigentes que aplican al cliente en la sucursal de la caja (las promociones se aplican solas). */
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
       WHERE l.company_id = $1 AND l.is_active AND l.approval_status = 'approved' AND l.currency = 'USD' AND l.list_type <> 'promotion'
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
              (SELECT COALESCE(SUM(si.input_quantity), 0) FROM sales_items si WHERE si.sale_id = s.id) units,
              (SELECT vr.status FROM pos_void_requests vr WHERE vr.sale_id = s.id ORDER BY vr.requested_at DESC LIMIT 1) void_request_status,
              (SELECT vr.decision_notes FROM pos_void_requests vr WHERE vr.sale_id = s.id ORDER BY vr.requested_at DESC LIMIT 1) void_request_notes,
              EXISTS (SELECT 1 FROM returns r WHERE r.sale_id = s.id) has_returns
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
