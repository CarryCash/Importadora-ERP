import { assertAttachment, claimOperation, readPaymentDetails, releaseOperations } from '../pos/payment-details';
import { queueWebhook } from '../webhooks/webhook-outbox';
import { resolvePrices } from '../products/price-engine';
import { reservedQuantity } from '../pos/held-reservations';
import {
  Injectable,
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { StockMovementsRepository } from '../inventory/stock-movements.repository';
import { InvoicesRepository } from './invoices.repository';
import { decrementInventory } from '../common/logistics-idempotency';
import { AccountingService } from '../accounting/accounting.service';
import { iceTariffAt } from '../tax/tax-catalogs.controller';

const roundCurrency = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100;
const r3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

@Injectable()
export class SalesRepository {
  constructor(
    private readonly db: DatabaseService,
    private readonly stockMovements: StockMovementsRepository,
    private readonly invoices: InvoicesRepository,
    @Optional() private readonly accounting?: AccountingService,
  ) {}

  // ─── Número de venta VTA-{SUCURSAL}-{AAAA}-{000001} (D16) ──────────────────
  // Contador por empresa, sucursal y año, bloqueado y actualizado dentro de la
  // transacción de la venta: dos cajas simultáneas reciben números distintos y
  // cada empresa tiene su propia serie.
  private async generateSaleNumber(client: any, companyId: string, branchId: string, branchCode: string, businessDate: string): Promise<string> {
    const year = Number(businessDate.slice(0, 4));
    const res = await client.query(
      `INSERT INTO sale_number_sequences(company_id, branch_id, document_year, last_sequence)
       VALUES ($1, $2, $3, 1)
       ON CONFLICT (company_id, branch_id, document_year)
       DO UPDATE SET last_sequence = sale_number_sequences.last_sequence + 1, updated_at = NOW()
       RETURNING last_sequence`,
      [companyId, branchId, year],
    );
    const sequence = String(res.rows[0].last_sequence).padStart(6, '0');
    const safeBranchCode = String(branchCode).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'SUC';
    return `VTA-${safeBranchCode}-${year}-${sequence}`;
  }

  /** Fecha de negocio (AAAA-MM-DD) en la zona horaria de la empresa, no la del navegador ni la del servidor. */
  private async businessDate(client: any, companyId: string): Promise<string> {
    const res = await client.query(
      `SELECT to_char((NOW() AT TIME ZONE COALESCE(timezone, 'America/Guayaquil'))::date, 'YYYY-MM-DD') AS today FROM companies WHERE id = $1`,
      [companyId],
    );
    return res.rows[0].today;
  }

  // ─── Listar todas las ventas ───────────────────────────────────────────────
  async findAll(companyId:string,branchId?:string|null) {
    const res = await this.db.query(`
      SELECT 
        s.id, s.sale_number, s.sale_date, s.status, s.payment_status,
        s.subtotal, s.discount, s.tax, s.total_amount, s.notes, s.created_at,s.price_list_name_snapshot,s.price_list_currency_snapshot,s.price_exchange_rate_snapshot,
        c.name AS customer_name, c.id AS customer_id,
        COUNT(si.id)::int AS items_count
      FROM sales s
      LEFT JOIN customers c ON s.customer_id = c.id
      LEFT JOIN sales_items si ON si.sale_id = s.id
      WHERE s.company_id=$1 AND ($2::uuid IS NULL OR s.branch_id=$2)
      GROUP BY s.id, c.name, c.id
      ORDER BY s.created_at DESC
    `,[companyId,branchId||null]);
    return res.rows;
  }

  // ─── Obtener venta por ID con items y pagos ────────────────────────────────
  async findById(companyId:string,id: string,branchId?:string|null) {
    const saleRes = await this.db.query(
      `SELECT 
        s.*, 
        c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email
       FROM sales s
       LEFT JOIN customers c ON s.customer_id = c.id
       WHERE s.id = $1 AND s.company_id=$2 AND ($3::uuid IS NULL OR s.branch_id=$3)`,
      [id,companyId,branchId||null],
    );
    if (!saleRes.rows[0]) throw new NotFoundException('Venta no encontrada');

    const itemsRes = await this.db.query(
      `SELECT 
        si.id, si.quantity, si.input_quantity, si.unit_code_snapshot,si.conversion_factor_snapshot,si.unit_price,si.list_unit_price_snapshot,si.price_currency_snapshot, si.discount, si.total_amount,
        p.name AS product_name, p.sku,
        pb.batch_number, pb.expiration_date
       FROM sales_items si
       JOIN product_batches pb ON si.batch_id = pb.id
       JOIN products p ON pb.product_id = p.id
       WHERE si.sale_id = $1
       ORDER BY si.created_at ASC`,
      [id],
    );

    const paymentsRes = await this.db.query(
      `SELECT id, method, amount, reference, payment_date
       FROM sale_payments
       WHERE sale_id = $1
       ORDER BY payment_date ASC`,
      [id],
    );

    return {
      ...saleRes.rows[0],
      items: itemsRes.rows,
      payments: paymentsRes.rows,
    };
  }

  // ─── Crear venta con FEFO + pagos (transacción atómica) ───────────────────
  async createTransaction(saleData: any) {
    const client = await (this.db as any).pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.createInTransaction(client, saleData);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Transacción de venta falló:', error);
      if (error instanceof BadRequestException) throw error;
      throw new InternalServerErrorException(`Error al procesar venta: ${error.message}`);
    } finally {
      client.release();
    }
  }

  /**
   * Pedido / cotización → venta (D76). Usa los precios y descuentos aprobados en la cotización,
   * descuenta stock y marca la cotización como convertida, todo en una sola transacción.
   */
  async createFromQuote(ctx: { company_id: string; branch_id: string | null; user_id: string; user_roles: string[] }, quoteId: string, body: any) {
    const client = await (this.db as any).pool.connect();
    try {
      await client.query('BEGIN');
      const q = (await client.query(
        `SELECT id, quote_number, customer_id, status, subtotal::float subtotal, discount::float discount, notes,
                (valid_until IS NOT NULL AND valid_until < CURRENT_DATE) expired
         FROM quotes WHERE id = $1 AND company_id = $2 FOR UPDATE`,
        [quoteId, ctx.company_id],
      )).rows[0];
      if (!q) throw new NotFoundException('Cotización no encontrada.');
      if (!['draft', 'sent', 'accepted'].includes(q.status) || q.expired) {
        throw new BadRequestException(`La cotización ${q.quote_number} ya no está vigente o ya se convirtió en venta.`);
      }
      const lines = (await client.query(
        `SELECT product_id, quantity::float quantity, unit_price::float unit_price, COALESCE(discount, 0)::float discount FROM quote_items WHERE quote_id = $1`,
        [quoteId],
      )).rows;
      if (!lines.length) throw new BadRequestException('La cotización no tiene productos.');
      const discountPercent = q.subtotal > 0 ? Math.round((q.discount / q.subtotal) * 100 * 10000) / 10000 : 0;
      const result = await this.createInTransaction(client, {
        customer_id: q.customer_id,
        items: lines.map((l: any) => ({ product_id: l.product_id, quantity: l.quantity, unit_price: l.unit_price, discount: l.discount, price_label: `Cotización ${q.quote_number}` })),
        payments: Array.isArray(body?.payments) ? body.payments : [],
        discount: discountPercent,
        notes: typeof body?.notes === 'string' && body.notes.trim() ? body.notes.trim().slice(0, 500) : q.notes ?? null,
        user_id: ctx.user_id,
        cashier_id: ctx.user_id,
        seller_id: ctx.user_id,
        company_id: ctx.company_id,
        branch_id: ctx.branch_id,
        user_roles: ctx.user_roles,
        quote_id: quoteId,
        allow_discount: true,
      });
      await client.query(`UPDATE quotes SET status = 'converted', converted_sale_id = $2, converted_at = now(), updated_at = now() WHERE id = $1`, [quoteId, result.sale_id]);
      await client.query('COMMIT');
      return { ...result, quote_number: q.quote_number };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Registra la venta dentro de una transacción abierta por quien llama (no hace
   * BEGIN/COMMIT). La usan el carrito de /sales (createTransaction) y el POS, que
   * además bloquea la sesión de caja y registra la idempotencia en la misma transacción.
   * Para el POS: cash_session_id, pos_terminal_id y require_full_payment.
   */
  async createInTransaction(client: any, saleData: any) {
      const {
        customer_id,
        sale_date,
        items,
        payments = [],
        discount = 0,
        notes = null,
        user_id = null,
        pos_terminal = null,
        cashier_id = null,
        company_id,
        branch_id,
        price_list_id = null,
        user_roles = [],
        cash_session_id = null,
        held_sale_id = null,
        pos_terminal_id = null,
        seller_id = null,
        quote_id = null,
        allow_negative_stock = false,
        require_full_payment = false,
        allow_discount = false,
        skip_accounting = false,
      } = saleData;
      // allow_discount: el POS ya validó el descuento contra su política (límite del cajero o autorización de supervisor).
      const canOverrideDiscount=allow_discount===true||(Array.isArray(user_roles)&&user_roles.some((role:string)=>['admin','erp_admin'].includes(role)));

      if(!company_id)throw new BadRequestException('La sesión no tiene empresa activa.');
      const branch=await client.query(`SELECT id,code FROM branches WHERE company_id=$1 AND is_active=true AND ($2::uuid IS NULL OR id=$2) ORDER BY CASE WHEN code='MATRIZ' THEN 0 ELSE 1 END LIMIT 1`,[company_id,branch_id||null]);
      if(!branch.rowCount)throw new BadRequestException('No existe una sucursal activa para registrar esta venta.');
      let selectedPriceList:any=null;
      if(customer_id){const customer=await client.query('SELECT id,is_active,customer_type,default_discount FROM customers WHERE id=$1 AND company_id=$2',[customer_id,company_id]);if(!customer.rowCount)throw new BadRequestException('El cliente no pertenece a esta empresa.');if(!customer.rows[0].is_active)throw new BadRequestException('No se puede vender a un cliente inactivo.');}
      if(price_list_id){
        const result=await client.query(`SELECT l.* FROM product_price_lists l LEFT JOIN customers c ON c.id=$3 AND c.company_id=l.company_id
          WHERE l.id=$1 AND l.company_id=$2 AND l.is_active AND l.approval_status='approved'
          AND (l.starts_at IS NULL OR l.starts_at<=CURRENT_DATE) AND (l.ends_at IS NULL OR l.ends_at>=CURRENT_DATE)
          AND (l.customer_id IS NULL OR l.customer_id=$3) AND (l.customer_segment IS NULL OR l.customer_segment=c.customer_type)
          AND (l.branch_id IS NULL OR l.branch_id=$4)`,[price_list_id,company_id,customer_id||null,branch.rows[0].id]);
        if(!result.rowCount)throw new BadRequestException('La lista de precios no está aprobada o no corresponde al cliente/sucursal.');
        selectedPriceList=result.rows[0];
        if(selectedPriceList.currency!=='USD')throw new BadRequestException('La venta requiere una lista en USD; configura una conversión monetaria antes de usar otra moneda.');
        if(!canOverrideDiscount&&Number(discount)>Number(selectedPriceList.max_discount_percent))throw new BadRequestException('El descuento general supera la política autorizada de la lista.');
      }
      if(!selectedPriceList&&!canOverrideDiscount&&Number(discount)>0)throw new BadRequestException('Selecciona una lista de precios aprobada para aplicar descuentos.');

      if (!items || items.length === 0) {
        throw new BadRequestException('La venta debe tener al menos un producto.');
      }
      if (!Number.isFinite(Number(discount)) || Number(discount) < 0 || Number(discount) > 100) {
        throw new BadRequestException('El descuento general debe estar entre 0 y 100%.');
      }

      const today = await this.businessDate(client, company_id);
      const saleNumber = await this.generateSaleNumber(client, company_id, branch.rows[0].id, branch.rows[0].code, today);
      // El carrito de /sales envía la fecha; si no llega, se usa la fecha de negocio de la empresa.
      const saleDate: string = sale_date || today;
      let subtotal = 0;

      // 1. Cabecera provisional (total se actualiza al final)
      const saleRes = await client.query(
        `INSERT INTO sales (
          sale_number, customer_id, user_id, sale_date, status, company_id, branch_id,
          payment_status, subtotal, discount, tax, total_amount, 
          notes, pos_terminal, cashier_id, price_list_id, cash_session_id, pos_terminal_id, seller_id, quote_id
        )
         VALUES ($1, $2, $3, $4, 'completed', $5, $6, 'pending', 0, $7, 0, 0, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING *`,
        [
          saleNumber, customer_id, user_id, saleDate,
          company_id,branch.rows[0].id,discount, notes, pos_terminal, cashier_id, price_list_id, cash_session_id, pos_terminal_id, seller_id, quote_id
        ],
      );
      const saleId = saleRes.rows[0].id;

      // 2. FEFO por cada producto
      for (const item of items) {
        const inputQuantity=Number(item.quantity);
        if (!Number.isFinite(inputQuantity)||inputQuantity<=0) {
          throw new BadRequestException('La cantidad de cada producto debe ser un número positivo.');
        }
        let conversionFactor=1, unitCode='unidad', unitId:string|null=null;
        let precisionScale=0;
        if(item.unit_id){
          const unit=await client.query(`SELECT id,unit_code,is_base,precision_scale FROM product_units WHERE id=$1 AND company_id=$2 AND product_id=$3 AND is_active`,[item.unit_id,company_id,item.product_id]);
          if(!unit.rowCount)throw new BadRequestException('La unidad elegida no pertenece al producto o está inactiva.');
          unitId=unit.rows[0].id;unitCode=unit.rows[0].unit_code;
          precisionScale=Number(unit.rows[0].precision_scale||0);
          if(!unit.rows[0].is_base){const base=await client.query('SELECT id FROM product_units WHERE company_id=$1 AND product_id=$2 AND is_base AND is_active',[company_id,item.product_id]);if(!base.rowCount)throw new BadRequestException('Configura una unidad base antes de vender con conversiones.');
            const conversion=await client.query(`SELECT factor FROM product_unit_conversions WHERE company_id=$1 AND product_id=$2 AND from_unit_id=$3 AND to_unit_id=$4 AND status='approved' AND valid_from<=CURRENT_DATE AND (valid_until IS NULL OR valid_until>=CURRENT_DATE) ORDER BY valid_from DESC LIMIT 1`,[company_id,item.product_id,unitId,base.rows[0].id]);if(!conversion.rowCount)throw new BadRequestException(`No existe conversión aprobada vigente de ${unitCode} a la unidad base.`);conversionFactor=Number(conversion.rows[0].factor);}
        }
        // D54: cómo se vende el producto (por unidad, fraccionable en metros/kilos) y su presentación (caja, paquete).
        const productInfo=(await client.query('SELECT name, allows_decimals, measure_unit, warranty_months, ice_code, product_type FROM products WHERE id=$1 AND company_id=$2',[item.product_id,company_id])).rows[0];
        if(!productInfo)throw new BadRequestException('Un producto no pertenece a esta empresa.');
        // ICE (D76): tarifa vigente a la fecha de la venta; el IVA se calcula sobre el precio más el ICE.
        const ice=productInfo.ice_code?await iceTariffAt(client,company_id,productInfo.ice_code,saleDate):null;
        if(productInfo.ice_code&&!ice)throw new BadRequestException(`"${productInfo.name}" tiene ICE ${productInfo.ice_code} sin tarifa vigente: configúrala en Impuestos.`);
        let presentation:any=null;
        if(item.presentation_id){
          if(item.unit_id)throw new BadRequestException('Elige la presentación o la unidad, no ambas.');
          presentation=(await client.query('SELECT id, name, factor, sale_price FROM product_presentations WHERE id=$1 AND company_id=$2 AND product_id=$3 AND is_active',[item.presentation_id,company_id,item.product_id])).rows[0];
          if(!presentation)throw new BadRequestException(`La presentación elegida de "${productInfo.name}" no existe o está desactivada.`);
          conversionFactor=Number(presentation.factor);unitCode=presentation.name;precisionScale=0;
        } else if(!item.unit_id&&productInfo.allows_decimals){unitCode=productInfo.measure_unit||'u';precisionScale=3;}
        if(Math.abs(inputQuantity*Math.pow(10,precisionScale)-Math.round(inputQuantity*Math.pow(10,precisionScale)))>1e-7){
          throw new BadRequestException(precisionScale===0?`"${productInfo.name}" se vende por unidades enteras${presentation?` de ${presentation.name}`:''}.`:`La unidad ${unitCode} admite hasta ${precisionScale} decimales.`);
        }
        const baseQuantity=r3(inputQuantity*conversionFactor);
        if(!productInfo.allows_decimals&&!Number.isSafeInteger(baseQuantity))throw new BadRequestException(`La cantidad en unidad base debe ser entera; ${inputQuantity} ${unitCode} equivale a ${baseQuantity} unidades.`);
        // D55: bodega de origen elegida en la caja (puede ser de otra sucursal); si no, las de la sucursal.
        const sourceWarehouse:string|null=typeof item.warehouse_id==='string'&&item.warehouse_id?item.warehouse_id:null;
        let qtyNeeded = baseQuantity;
        // Series o IMEI escaneados en el POS (D49): cada unidad sale del lote y la ubicación donde está esa serie.
        const serialRows:any[]|null=Array.isArray(item.serial_rows)&&item.serial_rows.length?[...item.serial_rows]:null;
        let itemDiscount = Number(item.discount ?? 0);
        if (!Number.isFinite(itemDiscount) || itemDiscount < 0 || itemDiscount > 100) {
          throw new BadRequestException('El descuento de cada producto debe estar entre 0 y 100%.');
        }
        if(!selectedPriceList&&!canOverrideDiscount&&itemDiscount>0)throw new BadRequestException('Selecciona una lista de precios aprobada para aplicar descuentos.');
        // Motor de precios (D50): lista del cliente, promoción o precio público; gana el menor.
        const [priced]=await resolvePrices(client,{companyId:company_id,branchId:branch.rows[0].id,customerId:customer_id||null,forcedListId:price_list_id||null},[{product_id:item.product_id,quantity:baseQuantity,factor:conversionFactor}]);
        if(selectedPriceList){
          const effectiveDiscount=100*(1-(1-itemDiscount/100)*(1-Number(discount)/100));
          if(!canOverrideDiscount&&effectiveDiscount>Number(selectedPriceList.max_discount_percent))throw new BadRequestException('El descuento por volumen, por línea y general supera la política autorizada.');
        }

        // Buscar lotes ordenados por fecha de vencimiento (FEFO) - SOLO BODERAS FISICAS
        const batchesRes = await client.query(
          `SELECT i.id AS inventory_id, i.batch_id, i.quantity, i.storage_location_id,
                  b.expiration_date, p.name AS product_name,
                  p.sale_price, p.price, p.iva_rate
           FROM inventory i
           JOIN product_batches b ON i.batch_id = b.id
           JOIN products p ON b.product_id = p.id
           JOIN warehouses w ON i.warehouse_id = w.id
           JOIN storage_locations sl ON sl.id=i.storage_location_id
           WHERE b.product_id = $1 AND p.company_id=$2 AND w.company_id=$2 AND i.quantity > 0 AND i.stock_status='available' AND sl.status='active' AND w.type = 'physical'
             AND (($5::uuid IS NULL AND w.branch_id=$3) OR w.id=$5)
             AND ($4::uuid[] IS NULL OR i.id = ANY($4::uuid[]))
           ORDER BY b.expiration_date ASC
           FOR UPDATE`,
          [item.product_id,company_id,branch.rows[0].id,serialRows?serialRows.map((s:any)=>s.inventory_id):null,sourceWarehouse],
        );

        const batches = batchesRes.rows;
        // Mercadería apartada por ventas en espera de la sucursal (D53): no se vende a otro cliente.
        const reserved = sourceWarehouse ? 0 : await reservedQuantity(client, company_id, branch.rows[0].id, item.product_id, held_sale_id);
        if (reserved > 0) {
          const total = batches.reduce((t: number, b: any) => t + Number(b.quantity), 0);
          if (baseQuantity > total - reserved) {
            const name = batches[0]?.product_name ?? 'el producto';
            throw new BadRequestException(`De "${name}" hay ${reserved} unidades apartadas en ventas en espera: quedan ${Math.max(total - reserved, 0)} para vender.`);
          }
        }

        // Precio por unidad base: el del motor, el de la presentación (si es menor) o el cambiado en caja.
        let unitPrice = priced.unit_price;
        let priceSource = priced.source;
        let priceListIdLine = priced.price_list_id;
        let priceRuleIdLine = priced.price_rule_id;
        if (presentation?.sale_price && Number(presentation.sale_price) / conversionFactor < unitPrice - 1e-9) {
          unitPrice = Number(presentation.sale_price) / conversionFactor;
          priceSource = `Presentación ${presentation.name}`;
          priceListIdLine = null;
          priceRuleIdLine = null;
        }
        const manualPrice = item.unit_price !== undefined && item.unit_price !== null;
        // Precio cambiado en la caja (D48): el POS ya validó el permiso o la clave del supervisor.
        // Con presentación, el precio escrito es el de la presentación completa.
        if (manualPrice) unitPrice = roundCurrency(Number(item.unit_price)) / conversionFactor;
        const warrantyMonths = Number(productInfo.warranty_months || 0);

        /** Inserta una línea de la venta (un lote/ubicación) y suma al subtotal. */
        const addLine = async (batchId: string, inventoryId: string | null, locationId: string | null, qty: number, ivaRate: unknown) => {
          const taxRate = Number(ivaRate ?? 13);
          if (!Number.isFinite(unitPrice) || unitPrice < 0 || !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 15) {
            throw new BadRequestException(`Precio o tarifa IVA inválidos para "${productInfo.name}".`);
          }
          const linePriceBase = qty * unitPrice;
          const lineTotal = roundCurrency(linePriceBase - linePriceBase * (itemDiscount / 100));
          subtotal += lineTotal;
          const lineNet = lineTotal * (1 - Number(discount) / 100);
          const lineIce = ice ? roundCurrency(lineNet * (ice.ad_valorem_rate / 100) + qty * ice.specific_amount) : 0;
          const lineTax = roundCurrency((lineNet + lineIce) * (taxRate / 100));
          return (await client.query(
            `INSERT INTO sales_items (sale_id, batch_id, inventory_id, storage_location_id, quantity, input_quantity,product_unit_id,unit_code_snapshot,conversion_factor_snapshot,unit_price,list_unit_price_snapshot,price_currency_snapshot,discount, total_amount, tax_rate, tax_amount, line_note, price_authorized_by, price_list_id, price_rule_id, price_source, presentation_id, warranty_until, ice_code, ice_amount)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'USD',$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,
               CASE WHEN $22::int > 0 THEN ($23::date + make_interval(months => $22::int))::date END, $24, $25) RETURNING id`,
            [saleId,batchId,inventoryId,locationId,qty,inputQuantity,unitId,unitCode,conversionFactor,Math.round(unitPrice*1e6)/1e6,priced.base_price,itemDiscount,lineTotal,taxRate,lineTax,item.note||null,item.price_authorized_by||null,
             manualPrice?null:priceListIdLine,manualPrice?null:priceRuleIdLine,manualPrice?(item.price_label||'Precio cambiado en caja'):priceSource,presentation?.id??null,warrantyMonths,saleDate,ice?.code??null,lineIce],
          )).rows[0].id as string;
        };

        for (const batch of batches) {
          if (qtyNeeded <= 1e-9) break;
          const deductQty = r3(serialRows
            ? Math.min(Number(batch.quantity), qtyNeeded, serialRows.filter((s:any)=>s.inventory_id===batch.inventory_id).length)
            : Math.min(Number(batch.quantity), qtyNeeded));
          if (deductQty <= 0) continue;

          // Descontar stock
          await decrementInventory(client,batch.inventory_id,Number(deductQty));
          const insertedId = await addLine(batch.batch_id, batch.inventory_id, batch.storage_location_id, deductQty, batch.iva_rate);

          if (serialRows) {
            const sold = serialRows.filter((s:any)=>s.inventory_id===batch.inventory_id).slice(0, deductQty);
            for (const s of sold) {
              await client.query(`INSERT INTO sale_item_serials(company_id, sale_id, sale_item_id, serial_id, serial_number) VALUES ($1,$2,$3,$4,$5)`,[company_id,saleId,insertedId,s.id,s.serial_number]);
              await client.query(`UPDATE inventory_unit_serials SET status='sold', inventory_id=NULL, source_reference=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1`,[s.id,saleNumber]);
              serialRows.splice(serialRows.indexOf(s),1);
            }
          }

          // REGISTRAR MOVIMIENTO (Trazabilidad Fase 1)
          await this.stockMovements.create(client, {
            inventory_id: batch.inventory_id,
            batch_id: batch.batch_id,
            movement_type: 'sale',
            quantity_change: -deductQty,
            reference_id: saleId,
            notes: `Venta ${saleNumber}`,
            created_by: user_id
          });

          qtyNeeded = r3(qtyNeeded - deductQty);
        }

        // D91: un servicio (revisión, mano de obra) no tiene inventario: se vende sin lote de bodega ni faltante.
        if (qtyNeeded > 1e-9 && productInfo.product_type === 'service') {
          const product = (await client.query('SELECT iva_rate, cost_price FROM products WHERE id = $1', [item.product_id])).rows[0];
          let batchId = (await client.query(`SELECT id FROM product_batches WHERE product_id = $1 AND batch_number = 'SERVICIO' LIMIT 1`, [item.product_id])).rows[0]?.id;
          if (!batchId) {
            batchId = (await client.query(
              `INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, 'SERVICIO', '2099-12-31', $2) RETURNING id`,
              [item.product_id, Number(product?.cost_price ?? 0)],
            )).rows[0].id;
          }
          await addLine(batchId, null, null, qtyNeeded, product?.iva_rate);
          qtyNeeded = 0;
        }

        if (qtyNeeded > 1e-9) {
          // D54: la empresa permite vender sin stock. No se deja el inventario en negativo: lo que falta
          // queda pendiente de regularizar (bodega lo descuenta cuando llega la mercadería).
          if (allow_negative_stock && !serialRows && !sourceWarehouse) {
            const product = (await client.query('SELECT iva_rate, cost_price FROM products WHERE id = $1', [item.product_id])).rows[0];
            let batchId = (await client.query('SELECT id FROM product_batches WHERE product_id = $1 ORDER BY created_at DESC NULLS LAST LIMIT 1', [item.product_id])).rows[0]?.id;
            if (!batchId) {
              batchId = (await client.query(
                `INSERT INTO product_batches (product_id, batch_number, expiration_date, unit_cost) VALUES ($1, 'SIN-STOCK', '2099-12-31', $2) RETURNING id`,
                [item.product_id, Number(product?.cost_price ?? 0)],
              )).rows[0].id;
            }
            const lineId = await addLine(batchId, null, null, qtyNeeded, product?.iva_rate);
            await client.query(
              `INSERT INTO pos_stock_shortages (company_id, branch_id, sale_id, sale_item_id, product_id, quantity, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [company_id, branch.rows[0].id, saleId, lineId, item.product_id, qtyNeeded, user_id],
            );
          } else {
            const name = batches.length > 0 ? batches[0].product_name : productInfo.name;
            throw new BadRequestException(
              `Stock insuficiente para "${name}". Faltan ${qtyNeeded} ${productInfo.allows_decimals ? productInfo.measure_unit : 'unidades'}${sourceWarehouse ? ' en la bodega elegida' : ''}.`,
            );
          }
        }
      }

      // 3. Calcular totales finales
      const discountAmount = roundCurrency(subtotal * (Number(discount) / 100));
      const subtotalAfterDiscount = roundCurrency(subtotal - discountAmount);
      const taxResult = await client.query(
        `SELECT COALESCE(SUM(tax_amount), 0) AS tax_amount, COALESCE(SUM(ice_amount), 0) AS ice_amount FROM sales_items WHERE sale_id = $1`,
        [saleId],
      );
      const taxAmount = Number(taxResult.rows[0].tax_amount);
      const iceTotal = roundCurrency(Number(taxResult.rows[0].ice_amount));
      const totalAmount = roundCurrency(subtotalAfterDiscount + iceTotal + taxAmount);

      const cogsRes = await client.query(
        `SELECT COALESCE(SUM(si.quantity * pb.unit_cost), 0)::numeric(15,4) AS cogs
         FROM sales_items si
         JOIN product_batches pb ON pb.id = si.batch_id
         WHERE si.sale_id = $1`,
        [saleId],
      );
      const cogsTotal = Number(cogsRes.rows[0]?.cogs || 0);
      const grossMargin = Number(subtotalAfterDiscount - cogsTotal);

      const ccRes = await client.query(
        `SELECT id FROM cost_centers WHERE company_id = $1 AND code IN ('CC-COM', 'CC-OPER') ORDER BY code ASC LIMIT 1`,
        [company_id],
      );
      const costCenterId = ccRes.rows[0]?.id || null;

      await client.query(
        `UPDATE sales SET subtotal = $1, discount = $2, tax = $3, total_amount = $4, ice_total = ${iceTotal},
          cogs_total = $5, gross_margin = $6, cost_center_id = COALESCE(cost_center_id, $7),
          price_list_name_snapshot=$8,price_list_currency_snapshot=$9,price_exchange_rate_snapshot=$10 WHERE id = $11`,
        [subtotal, discountAmount, taxAmount, totalAmount, cogsTotal, grossMargin, costCenterId, selectedPriceList?.name||null,selectedPriceList?.currency||'USD',1, saleId],
      );

      // 4. Registrar pagos
      let totalPaid = 0;
      let changeGiven = 0;
      for (const pay of payments) {
        const amount = Number(pay.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
          throw new BadRequestException('Cada pago debe tener un monto mayor a cero.');
        }
        // Forma de pago configurada por el admin (payment_methods): su tipo decide la lógica
        // (el efectivo entra al arqueo) y puede exigir referencia (voucher, n.º de transferencia…).
        let paymentMethodId: string | null = null;
        let methodName: string | undefined;
        let requiresReference = false;
        if (pay.payment_method_id) {
          const configured = await client.query(
            'SELECT id, name, kind, requires_reference FROM payment_methods WHERE id = $1 AND company_id = $2 AND is_active',
            [pay.payment_method_id, company_id],
          );
          if (!configured.rowCount) throw new BadRequestException('La forma de pago no existe o está desactivada.');
          const m = configured.rows[0];
          pay.method = m.kind;
          paymentMethodId = m.id;
          methodName = m.name;
          requiresReference = m.requires_reference;
        }
        if (!['cash', 'card', 'transfer', 'deposit', 'mobile_payment', 'cheque', 'other', 'credit_note'].includes(pay.method)) {
          throw new BadRequestException('Método de pago no válido.');
        }
        if (totalPaid + amount > totalAmount + 0.01) {
          throw new BadRequestException('El pago supera el total de la venta.');
        }
        // Nota de crédito interna (D38): saldo a favor del mismo cliente; se descuenta del saldo.
        // Vale de cambio al portador (D60): sin cliente, lo usa quien lo presente mientras no venza.
        let creditNoteId: string | null = null;
        if (pay.method === 'credit_note') {
          if (typeof pay.credit_note_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(pay.credit_note_id)) throw new BadRequestException('Elige la nota de crédito.');
          const note = await client.query(
            `SELECT id, credit_number, balance, expires_at FROM customer_credit_notes
             WHERE id = $1 AND company_id = $2 AND (customer_id = $3 OR customer_id IS NULL) AND status = 'open' FOR UPDATE`,
            [pay.credit_note_id, company_id, customer_id ?? null],
          );
          if (!note.rowCount) throw new BadRequestException(customer_id ? 'La nota de crédito no existe, ya se usó o es de otro cliente.' : 'La nota de crédito se usa solo con el cliente a quien se emitió.');
          if (note.rows[0].expires_at && new Date(note.rows[0].expires_at).getTime() <= Date.now()) throw new BadRequestException(`El vale ${note.rows[0].credit_number} está vencido.`);
          if (amount > Number(note.rows[0].balance) + 0.005) throw new BadRequestException(`La nota de crédito ${note.rows[0].credit_number} tiene un saldo de ${Number(note.rows[0].balance).toFixed(2)}.`);
          await client.query(
            `UPDATE customer_credit_notes SET balance = balance - $2, status = CASE WHEN balance - $2 <= 0.005 THEN 'used' ELSE 'open' END WHERE id = $1`,
            [note.rows[0].id, amount],
          );
          await client.query('INSERT INTO customer_credit_note_uses(credit_note_id, sale_id, amount) VALUES ($1, $2, $3)', [note.rows[0].id, saleId, amount]);
          creditNoteId = note.rows[0].id;
          pay.reference = pay.reference || note.rows[0].credit_number;
        }
        // Efectivo entregado por el cliente: el vuelto es entregado − aplicado.
        let tendered: number | null = null;
        if (pay.tendered_amount !== undefined && pay.tendered_amount !== null) {
          tendered = Number(pay.tendered_amount);
          if (pay.method !== 'cash') throw new BadRequestException('Solo el pago en efectivo admite efectivo entregado y vuelto.');
          if (!Number.isFinite(tendered) || tendered < amount) throw new BadRequestException('El efectivo entregado no puede ser menor que el importe aplicado.');
          changeGiven = roundCurrency(changeGiven + tendered - amount);
        }
        // Datos de la operación (D52): con forma de pago configurada se exigen banco, autorización, etc.;
        // nunca el número completo de la tarjeta, y la misma operación no se registra dos veces.
        const details = pay.method === 'credit_note'
          ? { ...readPaymentDetails('other', { reference: pay.reference }), reference: pay.reference ?? null }
          : paymentMethodId
            ? readPaymentDetails(pay.method, pay, { requiresReference, methodName })
            : { ...readPaymentDetails('other', pay), card_last4: null };
        await assertAttachment(client, company_id, details.attachment_id);
        if (pay.method !== 'credit_note') await claimOperation(client, company_id, pay.method, details, { type: 'sale', id: saleId, label: `la venta ${saleNumber}` }, methodName);
        // Datáfono integrado (D67): de dónde vino la tarjeta; lo completa PosCardService.preparePayments.
        const card = pay.method === 'card' ? pay : {};
        await client.query(
          `INSERT INTO sale_payments (sale_id, method, amount, reference, cost_center_id, tendered_amount, payment_method_id, credit_note_id,
             bank_name, card_brand, card_last4, authorization_code, card_batch, card_terminal, attachment_id,
             card_intent_id, card_source, manual_authorization_id, manual_reason)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
          [saleId, pay.method, amount, details.reference, costCenterId, tendered, paymentMethodId, creditNoteId,
            details.bank_name, details.card_brand, details.card_last4, details.authorization_code, details.card_batch, details.card_terminal, details.attachment_id,
            card.card_intent_id ?? null, card.card_source ?? null, card.manual_authorization_id ?? null, card.manual_reason ?? null],
        );
        totalPaid += amount;
      }
      if (require_full_payment && Math.abs(roundCurrency(totalPaid) - totalAmount) > 0.005) {
        throw new BadRequestException(`El punto de venta exige el pago completo: total $${totalAmount.toFixed(2)}, pagado $${roundCurrency(totalPaid).toFixed(2)}.`);
      }

      // 5. Calcular payment_status
      let paymentStatus = 'pending';
      if (totalPaid >= totalAmount) paymentStatus = 'paid';
      else if (totalPaid > 0) paymentStatus = 'partial';

      await client.query(
        `UPDATE sales SET payment_status = $1 WHERE id = $2`,
        [paymentStatus, saleId],
      );

      // Keep an internal reference separate from an SRI number. Electronic
      // issuance remains pending until the configured SRI connector authorizes it.
      const internalNumber = await this.invoices.generateNextInternalNumber(
        client,
        company_id,
        branch.rows[0].id,
        branch.rows[0].code,
        saleDate,
      );
      await this.invoices.createInvoice(client, {
        sale_id: saleId,
        company_id,
        branch_id: branch.rows[0].id,
        internal_number: internalNumber,
        status: 'not_issued',
      });

      if (!skip_accounting) {
        await this.accounting?.recordSale(client, company_id, saleId, user_id ?? cashier_id ?? null);
      }
      // Webhook (D81): en la misma transacción; si la venta se deshace, el aviso también.
      await queueWebhook(client, company_id, 'sale.created', saleId, { inTransaction: true });

      return {
        success: true,
        message: `Venta ${saleNumber} creada correctamente.`,
        sale_id: saleId,
        sale_number: saleNumber,
        invoice_internal_number: internalNumber,
        invoice_status: 'not_issued',
        subtotal: roundCurrency(subtotal),
        discount_amount: discountAmount,
        tax: taxAmount,
        total_amount: totalAmount,
        payment_status: paymentStatus,
        change_given: changeGiven,
        cogs_total: roundCurrency(cogsTotal),
      };
  }

  // ─── Agregar pago a venta existente ───────────────────────────────────────
  async addPayment(companyId:string,saleId: string, paymentDto: any,branchId?:string|null) {
    const client = await (this.db as any).pool.connect();
    try {
      await client.query('BEGIN');

      const saleRes = await client.query(
        `SELECT total_amount, cash_session_id FROM sales WHERE id = $1 AND company_id=$2 AND status != 'cancelled' AND ($3::uuid IS NULL OR branch_id=$3) FOR UPDATE`,
        [saleId,companyId,branchId||null],
      );
      if (!saleRes.rows[0]) throw new NotFoundException('Venta no encontrada o cancelada.');
      // Las ventas del POS se cobran completas en caja; un pago posterior cambiaría su arqueo.
      if (saleRes.rows[0].cash_session_id) throw new BadRequestException('Las ventas del punto de venta se cobran completas en caja y no admiten pagos posteriores.');
      const amount = Number(paymentDto.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('El pago debe tener un monto mayor a cero.');
      if (!['cash', 'card', 'transfer', 'mobile_payment', 'cheque', 'other'].includes(paymentDto.method)) throw new BadRequestException('Método de pago no válido.');
      const alreadyPaid = await client.query('SELECT COALESCE(SUM(amount), 0) AS paid FROM sale_payments WHERE sale_id = $1', [saleId]);
      if (Number(alreadyPaid.rows[0].paid) + amount > Number(saleRes.rows[0].total_amount) + 0.01) throw new BadRequestException('El pago supera el saldo pendiente de la venta.');

      await client.query(
        `INSERT INTO sale_payments (sale_id, method, amount, reference)
         VALUES ($1, $2, $3, $4)`,
        [saleId, paymentDto.method, paymentDto.amount, paymentDto.reference ?? null],
      );

      // Recalcular payment_status
      const paidRes = await client.query(
        `SELECT COALESCE(SUM(amount), 0) AS total_paid FROM sale_payments WHERE sale_id = $1`,
        [saleId],
      );
      const totalPaid = Number(paidRes.rows[0].total_paid);
      const totalAmount = Number(saleRes.rows[0].total_amount);

      let paymentStatus = 'pending';
      if (totalPaid >= totalAmount) paymentStatus = 'paid';
      else if (totalPaid > 0) paymentStatus = 'partial';

      await client.query(
        `UPDATE sales SET payment_status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
        [paymentStatus, saleId],
      );

      await client.query('COMMIT');
      return { success: true, payment_status: paymentStatus };
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof NotFoundException || error instanceof BadRequestException) throw error;
      throw new InternalServerErrorException('Error al registrar pago.');
    } finally {
      client.release();
    }
  }

  // ─── Cancelar venta y revertir stock ──────────────────────────────────────
  async cancel(companyId:string,id: string,branchId?:string|null) {
    const client = await (this.db as any).pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.cancelInTransaction(client, companyId, id, branchId || null, null);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof NotFoundException || error instanceof BadRequestException) throw error;
      throw new InternalServerErrorException('Error al cancelar venta.');
    } finally {
      client.release();
    }
  }

  /**
   * Anula la venta y revierte el stock dentro de una transacción abierta por quien llama.
   * `posVoid` = anulación desde el POS (sesión abierta ya verificada y bloqueada por el POS);
   * sin él, una venta del POS no se anula aquí (decisión C, docs/pos/DISENO_POS.md §3).
   */
  async cancelInTransaction(client: any, companyId: string, id: string, branchId: string | null, posVoid: { userId: string; reason: string } | null) {
      const saleRes = await client.query(
        `SELECT status, sale_number, cash_session_id FROM sales WHERE id = $1 AND company_id=$2 AND ($3::uuid IS NULL OR branch_id=$3) FOR UPDATE`,
        [id,companyId,branchId||null],
      );
      if (!saleRes.rows[0]) throw new NotFoundException('Venta no encontrada.');
      if (saleRes.rows[0].status === 'cancelled') {
        throw new BadRequestException('La venta ya está cancelada.');
      }
      if (saleRes.rows[0].cash_session_id && !posVoid) {
        throw new BadRequestException('Esta venta es del punto de venta: anúlala desde el POS mientras su caja esté abierta; si la caja ya se cerró, registra una devolución.');
      }
      // Con devoluciones registradas ya no se anula (el stock y el dinero ya se movieron en parte).
      const returned = await client.query(`SELECT return_number FROM returns WHERE sale_id = $1 AND direction = 'customer' LIMIT 1`, [id]);
      if (returned.rowCount) throw new BadRequestException(`La venta tiene la devolución ${returned.rows[0].return_number}: no se anula; registra otra devolución por el resto.`);
      // Lo pagado con notas de crédito vuelve a su saldo.
      const uses = await client.query('UPDATE customer_credit_note_uses SET reverted_at = now() WHERE sale_id = $1 AND reverted_at IS NULL RETURNING credit_note_id, amount', [id]);
      for (const use of uses.rows) {
        await client.query(`UPDATE customer_credit_notes SET balance = balance + $2, status = 'open' WHERE id = $1`, [use.credit_note_id, use.amount]);
      }
      // Las transferencias, vouchers y cheques de la venta anulada pueden volver a registrarse (D52).
      await releaseOperations(client, id);
      // Cupones y combos de la venta anulada (D60): el uso del cupón vuelve a quedar libre.
      await client.query('UPDATE pos_sale_promotions SET reverted_at = now() WHERE sale_id = $1 AND reverted_at IS NULL', [id]);

      const fulfillment = await client.query(`SELECT status FROM fulfillment_orders WHERE sale_id=$1 AND status<>'cancelled' LIMIT 1`,[id]);
      if (fulfillment.rowCount) throw new BadRequestException('No se puede anular la venta porque ya inició su preparación o despacho. Cancela primero el flujo logístico.');

      // Revertir stock de todos los items
      // Lo vendido sin stock (D54) y aún pendiente ya no se regulariza.
      await client.query(`UPDATE pos_stock_shortages SET status = 'cancelled', notes = 'Venta anulada' WHERE sale_id = $1 AND status = 'pending'`, [id]);
      const itemsRes = await client.query(
        `SELECT si.batch_id, si.quantity, i.id as inventory_id 
         FROM sales_items si
         JOIN inventory i ON i.id = si.inventory_id
         WHERE si.sale_id = $1`,
        [id],
      );
      for (const item of itemsRes.rows) {
        await client.query(
          `UPDATE inventory SET quantity = quantity + $1, last_updated = CURRENT_TIMESTAMP
           WHERE id = $2`,
          [item.quantity, item.inventory_id],
        );

        // REGISTRAR REVERSIÓN (Trazabilidad Fase 1)
        await this.stockMovements.create(client, {
          inventory_id: item.inventory_id,
          batch_id: item.batch_id,
          movement_type: 'return', // O 'adjustment' según se prefiera para cancelaciones
          quantity_change: item.quantity,
          reference_id: id,
          notes: `${posVoid ? 'Anulación POS' : 'Cancelación'} de venta ${saleRes.rows[0].sale_number || id}`
        });
      }

      // Cancelar venta (con responsable y motivo cuando se anula desde el POS)
      await client.query(
        `UPDATE sales SET status = 'cancelled', voided_at = CASE WHEN $2::uuid IS NULL THEN voided_at ELSE NOW() END,
           voided_by = COALESCE($2::uuid, voided_by), void_reason = COALESCE($3, void_reason), updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND company_id = $4`,
        [id, posVoid?.userId ?? null, posVoid?.reason ?? null, companyId],
      );
      await this.accounting?.reverseSource(client, companyId, 'sale', id, posVoid?.userId ?? null, posVoid?.reason ?? 'Venta anulada');
      await queueWebhook(client, companyId, 'sale.voided', id, { inTransaction: true });
      return { success: true, message: 'Venta cancelada y stock revertido.' };
  }

  // ─── KPIs / Resumen ───────────────────────────────────────────────────────
  async getSummary(companyId:string,branchId?:string|null) {
    const today = await this.db.query(`
      SELECT COUNT(*)::int AS count, COALESCE(SUM(total_amount), 0)::numeric AS total
      FROM sales
      WHERE DATE(sale_date) = CURRENT_DATE AND status != 'cancelled' AND company_id=$1 AND ($2::uuid IS NULL OR branch_id=$2)
    `,[companyId,branchId||null]);
    const week = await this.db.query(`
      SELECT COUNT(*)::int AS count, COALESCE(SUM(total_amount), 0)::numeric AS total
      FROM sales
      WHERE sale_date >= DATE_TRUNC('week', CURRENT_DATE) AND status != 'cancelled' AND company_id=$1 AND ($2::uuid IS NULL OR branch_id=$2)
    `,[companyId,branchId||null]);
    const month = await this.db.query(`
      SELECT COUNT(*)::int AS count, COALESCE(SUM(total_amount), 0)::numeric AS total
      FROM sales
      WHERE sale_date >= DATE_TRUNC('month', CURRENT_DATE) AND status != 'cancelled' AND company_id=$1 AND ($2::uuid IS NULL OR branch_id=$2)
    `,[companyId,branchId||null]);
    const topProducts = await this.db.query(`
      SELECT p.name, SUM(si.quantity)::int AS units_sold, SUM(si.total_amount)::numeric AS revenue
      FROM sales_items si
      JOIN product_batches pb ON si.batch_id = pb.id
      JOIN products p ON pb.product_id = p.id
      JOIN sales s ON si.sale_id = s.id
      WHERE s.status != 'cancelled'
        AND s.company_id=$1 AND ($2::uuid IS NULL OR s.branch_id=$2)
        AND s.sale_date >= DATE_TRUNC('month', CURRENT_DATE)
      GROUP BY p.name
      ORDER BY units_sold DESC
      LIMIT 5
    `,[companyId,branchId||null]);

    return {
      today: today.rows[0],
      week: week.rows[0],
      month: month.rows[0],
      top_products: topProducts.rows,
    };
  }
}
