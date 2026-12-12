import { BadRequestException, Injectable, InternalServerErrorException, NotFoundException, Optional } from '@nestjs/common';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database/database.service';
import { upsertImportCustomsPayable, upsertPayable } from '../finance/payables';
import { liquidate, LiquidationInput, LiquidationParams } from './import-liquidation';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

@Injectable()
export class ImportsRepository {
  constructor(
    private readonly db: DatabaseService,
    @Optional() private readonly accounting?: AccountingService,
  ) {}

  async findAll(companyId: string) {
    const res = await this.db.query(`
      SELECT i.*, s.name as supplier_name 
      FROM imports i
      JOIN suppliers s ON i.supplier_id = s.id AND s.company_id = i.company_id
      WHERE i.company_id = $1
      ORDER BY i.import_date DESC
    `, [companyId]);
    return res.rows;
  }

  async findById(companyId: string, id: string) {
    const res = await this.db.query(`
      SELECT i.*, s.name as supplier_name 
      FROM imports i
      JOIN suppliers s ON i.supplier_id = s.id AND s.company_id = i.company_id
      WHERE i.id = $1 AND i.company_id = $2
    `, [id, companyId]);
    return res.rows[0];
  }



  /** Tasas vigentes a una fecha (tabla tax_parameters, D15). */
  async taxParameters(companyId: string, date: string | null, client: { query: (text: string, params?: any[]) => Promise<any> } = this.db): Promise<LiquidationParams> {
    const day = date || new Date().toISOString().slice(0, 10);
    // Lo que configuró el administrador de la empresa tiene prioridad sobre el valor base del sistema.
    const rows = (await client.query(
      `SELECT DISTINCT ON (code) code, value FROM tax_parameters
       WHERE code IN ('FODINFA_RATE','ISD_RATE','IMPORT_IVA_RATE') AND (company_id = $2 OR company_id IS NULL)
         AND valid_from <= $1::date AND (valid_until IS NULL OR valid_until >= $1::date)
       ORDER BY code, (company_id IS NULL), valid_from DESC`,
      [day, companyId],
    )).rows as Array<{ code: string; value: string }>;
    const get = (code: string) => {
      const row = rows.find((r) => r.code === code);
      if (!row) throw new BadRequestException(`Falta el parámetro tributario ${code} vigente al ${day}.`);
      return Number(row.value);
    };
    return { fodinfa_rate: get('FODINFA_RATE'), isd_rate: get('ISD_RATE'), import_iva_rate: get('IMPORT_IVA_RATE') };
  }

  /** Normaliza los datos de costos de una importación para liquidarla. */
  static liquidationInput(data: any): LiquidationInput {
    return {
      exchange_rate: Number(data?.exchange_rate || 1),
      incoterm: data?.incoterm ?? null,
      allocation_basis: data?.allocation_basis ?? 'fob',
      freight_cost: Number(data?.freight_cost || 0),
      insurance_cost: Number(data?.insurance_cost || 0),
      local_costs: Number(data?.local_costs || 0),
      permit_costs: Number(data?.arcsa_taxes || 0),
      costs: Array.isArray(data?.costs) ? data.costs.map((c: any) => ({ amount: Number(c?.amount || 0), basis: c?.basis ?? 'fob' })) : [],
      isd_applies: data?.isd_applies !== false,
      items: (Array.isArray(data?.items) ? data.items : []).map((item: any) => ({
        quantity: Number(item?.quantity),
        fob_unit_price: Number(item?.fob_unit_price || 0),
        ad_valorem_rate: Number(item?.ad_valorem_rate || 0),
        weight_kg: Number(item?.weight_kg || 0),
        volume_m3: Number(item?.volume_m3 || 0),
        specific_duty_unit: Number(item?.specific_duty_unit || 0),
        safeguard_rate: Number(item?.safeguard_rate || 0),
        ice_amount: Number(item?.ice_amount || 0),
      })),
    };
  }

  /** Impuestos y tributos aduaneros que se guardan en tax_cost (todo lo que no es CIF ni gasto). */
  static taxCost(t: { ad_valorem: number; specific_duty: number; safeguard: number; fodinfa: number; ice: number; isd: number }) {
    return r2(t.ad_valorem + t.specific_duty + t.safeguard + t.fodinfa + t.ice + t.isd);
  }

  async previewLiquidation(companyId: string, data: any) {
    return liquidate(ImportsRepository.liquidationInput(data), await this.taxParameters(companyId, data?.import_date || null));
  }

  async createTransaction(importData: any,companyId:string,userId:string) {
    const client = await (this.db as any).pool.connect();

    try {
      await client.query('BEGIN');

      const {
        supplier_id, import_date, country, status, bl_number, tracking_number, estimated_arrival, actual_arrival,
        freight_cost, insurance_cost, arcsa_taxes, exchange_rate, incoterm, courier, local_costs, isd_applies,
        customs_declaration_number, supplier_invoice_number, items,
      } = importData;

      const toDate = (v: any) => (v && String(v).trim() !== '' ? v : null);
      const supplier=await client.query('SELECT id,name,supplier_status FROM suppliers WHERE id=$1 AND company_id=$2',[supplier_id,companyId]);if(!supplier.rowCount)throw new BadRequestException('El proveedor no pertenece a esta empresa.');if(supplier.rows[0].supplier_status!=='active')throw new BadRequestException(`${supplier.rows[0].name} está ${supplier.rows[0].supplier_status==='archived'?'archivado':'suspendido'}: reactívalo en Proveedores para registrarle una importación.`);
      if (!Array.isArray(items) || !items.length) throw new BadRequestException('Agrega al menos un producto a la importación.');

      // Liquidación: costo por línea prorrateado por valor FOB; el IVA queda como crédito tributario.
      const params = await this.taxParameters(companyId, toDate(import_date), client);
      const { lines, totals, basis } = liquidate(ImportsRepository.liquidationInput(importData), params);

      const importRes = await client.query(
        `INSERT INTO imports (
          company_id,supplier_id, import_date, country, shipping_cost, tax_cost, total_cost,
          status, bl_number, tracking_number, estimated_arrival, actual_arrival,
          fob_value, freight_cost, insurance_cost, customs_taxes, arcsa_taxes, exchange_rate,
          incoterm, courier, fodinfa_cost, iva_cost,
          fodinfa_rate, isd_rate, isd_applies, isd_cost, import_iva_rate, local_costs,
          customs_declaration_number, supplier_invoice_number, liquidated_at, liquidation_method,
          allocation_basis, specific_duty_cost, safeguard_cost, ice_cost
        )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,now(),'fob_prorata',$31,$32,$33,$34) RETURNING *`,
        [
          companyId, supplier_id, toDate(import_date), country || null, totals.freight, ImportsRepository.taxCost(totals), totals.landed_cost,
          (['PENDING', 'IN_TRANSIT', 'CUSTOMS'].includes(String(status || '').toUpperCase()) ? String(status).toUpperCase() : 'PENDING'), bl_number || null, tracking_number || null, toDate(estimated_arrival), toDate(actual_arrival),
          totals.fob, totals.freight, totals.insurance, totals.ad_valorem, Number(arcsa_taxes) || 0, Number(exchange_rate) || 1,
          incoterm || null, courier || null, totals.fodinfa, totals.iva_credit,
          params.fodinfa_rate, params.isd_rate, isd_applies !== false, totals.isd, params.import_iva_rate, Number(local_costs) || 0,
          String(customs_declaration_number || '').trim() || null, String(supplier_invoice_number || '').trim() || null,
          basis, totals.specific_duty, totals.safeguard, totals.ice,
        ],
      );
      const newImport = importRes.rows[0];

      // Líneas esperadas con su liquidación. El inventario se genera al cerrar la recepción, con este costo unitario.
      for (const [index, item] of items.entries()) {
        const line = lines[index];
        const product=await client.query('SELECT id, has_expiry FROM products WHERE id=$1 AND company_id=$2 AND archived_at IS NULL',[item.product_id,companyId]);
        if (product.rowCount && !product.rows[0].has_expiry) item.expiration_date = null;if(!product.rowCount)throw new BadRequestException('Un producto de la importación no pertenece a esta empresa o está archivado.');
        const sourcing=await client.query(`SELECT id,supplier_product_code FROM product_suppliers WHERE company_id=$1 AND product_id=$2 AND supplier_id=$3 AND valid_from<=$4::date AND (valid_until IS NULL OR valid_until>=$4::date) ORDER BY is_preferred DESC,valid_from DESC LIMIT 1`,[companyId,item.product_id,supplier_id,toDate(import_date)||new Date().toISOString().slice(0,10)]);
        const classification=await client.query(`SELECT id,tariff_heading,tariff_subheading FROM product_import_classifications WHERE company_id=$1 AND product_id=$2 AND review_status='approved' AND valid_from<=$3::date AND (valid_until IS NULL OR valid_until>=$3::date) ORDER BY valid_from DESC,reviewed_at DESC LIMIT 1`,[companyId,item.product_id,toDate(import_date)||new Date().toISOString().slice(0,10)]);
        await client.query(
          `INSERT INTO import_items (import_id, product_id, expected_quantity, unit_cost, batch_number, expiration_date, suggested_location,product_supplier_id,supplier_product_code_snapshot,import_classification_id,tariff_heading_snapshot,tariff_subheading_snapshot,
             fob_unit_price, ad_valorem_rate, fob_amount, freight_amount, insurance_amount, cif_amount, ad_valorem_amount, fodinfa_amount, isd_amount, local_costs_amount, iva_amount, landed_total,
             weight_kg, volume_m3, specific_duty_unit, specific_duty_amount, safeguard_rate, safeguard_amount, ice_amount)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31)`,
          [newImport.id,item.product_id,line.quantity,line.unit_cost,item.batch_number||null,toDate(item.expiration_date),item.warehouse_location||null,sourcing.rows[0]?.id||null,sourcing.rows[0]?.supplier_product_code||null,classification.rows[0]?.id||null,classification.rows[0]?.tariff_heading||null,classification.rows[0]?.tariff_subheading||null,
           line.fob_unit_price, line.ad_valorem_rate, line.fob_amount, line.freight_amount, line.insurance_amount, line.cif_amount, line.ad_valorem_amount, line.fodinfa_amount, line.isd_amount, line.local_costs_amount, line.iva_amount, line.landed_total,
           line.weight_kg, line.volume_m3, line.specific_duty_unit, line.specific_duty_amount, line.safeguard_rate, line.safeguard_amount, line.ice_amount],
        );
      }

      // Cuenta por pagar al proveedor del exterior por el valor de su factura (D44).
      await upsertPayable(client, {
        companyId,
        supplierId: supplier_id,
        sourceType: 'import',
        sourceId: newImport.id,
        documentNumber: String(supplier_invoice_number || '').trim() || null,
        documentDate: toDate(import_date) || new Date().toISOString().slice(0, 10),
        description: `Factura del proveedor del exterior${bl_number ? ` · BL ${bl_number}` : ''}`,
        subtotal: totals.fob,
        tax: 0,
        total: totals.fob,
        userId,
      });
      // D73: deuda de la liquidación aduanera (fletes, tributos, gastos locales e IVA de importación) y sus asientos.
      await upsertImportCustomsPayable(client, companyId, newImport.id, userId);
      await this.accounting?.syncPayableBySource(client, companyId, 'import', newImport.id, userId);
      await this.accounting?.syncPayableBySource(client, companyId, 'import_customs', newImport.id, userId);

      await client.query('COMMIT');
      return newImport;
    } catch (error) {
      await client.query('ROLLBACK');
      if(error instanceof BadRequestException)throw error;
      console.error('=== TRANSACTION FAILED ===', error);
      throw new InternalServerErrorException(`DB Error: ${(error as any).message}`);
    } finally {
      client.release();
    }
  }

  /**
   * Reliquidar: cuando llegan la declaración aduanera y las facturas del agente, se ajustan
   * flete, seguro, gastos, tarifas y precios FOB, y se recalcula el costo de cada línea.
   * Solo antes de recibir mercadería: lo ya recibido entró al inventario con su costo.
   */
  async updateLiquidation(companyId: string, id: string, data: any) {
    const client = await (this.db as any).pool.connect();
    try {
      await client.query('BEGIN');
      const header = await client.query('SELECT * FROM imports WHERE id=$1 AND company_id=$2 FOR UPDATE', [id, companyId]);
      if (!header.rowCount) throw new NotFoundException('Importación no encontrada para esta empresa.');
      const items = await client.query(
        'SELECT id, expected_quantity, received_quantity, fob_unit_price, ad_valorem_rate, weight_kg, volume_m3, specific_duty_unit, safeguard_rate, ice_amount FROM import_items WHERE import_id=$1 ORDER BY created_at, id',
        [id],
      );
      const openReceipt = await client.query(`SELECT receipt_number FROM goods_receipts WHERE company_id=$1 AND source_type='import' AND source_id=$2 AND status IN ('in_progress','inspection','ready') LIMIT 1`, [companyId, id]);
      if (openReceipt.rowCount) throw new BadRequestException(`La recepción ${openReceipt.rows[0].receipt_number} de esta importación está en curso: termínala o anúlala antes de reliquidar.`);
      if (items.rows.some((row: any) => Number(row.received_quantity) > 0)) {
        throw new BadRequestException('Ya se recibió mercadería de esta importación: su costo está en el inventario y no se puede reliquidar.');
      }
      const changes = new Map<string, any>((Array.isArray(data?.items) ? data.items : []).map((item: any) => [String(item.id), item]));
      const current = header.rows[0];
      const merged = {
        exchange_rate: data?.exchange_rate ?? current.exchange_rate,
        freight_cost: data?.freight_cost ?? current.freight_cost,
        insurance_cost: data?.insurance_cost ?? current.insurance_cost,
        local_costs: data?.local_costs ?? current.local_costs,
        arcsa_taxes: data?.arcsa_taxes ?? current.arcsa_taxes,
        isd_applies: data?.isd_applies ?? current.isd_applies,
        incoterm: data?.incoterm ?? current.incoterm,
        allocation_basis: data?.allocation_basis ?? current.allocation_basis,
        costs: (await client.query('SELECT amount, basis FROM import_costs WHERE import_id=$1 AND company_id=$2 AND NOT after_receipt', [id, companyId])).rows,
        items: items.rows.map((row: any) => {
          const c = changes.get(row.id) ?? {};
          const pick = (k: string) => (c[k] !== undefined ? c[k] : row[k]);
          return {
            quantity: Number(row.expected_quantity),
            fob_unit_price: pick('fob_unit_price'),
            ad_valorem_rate: pick('ad_valorem_rate'),
            weight_kg: pick('weight_kg'),
            volume_m3: pick('volume_m3'),
            specific_duty_unit: pick('specific_duty_unit'),
            safeguard_rate: pick('safeguard_rate'),
            ice_amount: pick('ice_amount'),
          };
        }),
      };
      const params = await this.taxParameters(companyId, current.import_date ? new Date(current.import_date).toISOString().slice(0, 10) : null, client);
      const { lines, totals, basis } = liquidate(ImportsRepository.liquidationInput(merged), params);
      await client.query(
        `UPDATE imports SET shipping_cost=$3, tax_cost=$4, total_cost=$5, fob_value=$6, freight_cost=$7, insurance_cost=$8, customs_taxes=$9,
           arcsa_taxes=$10, exchange_rate=$11, fodinfa_cost=$12, iva_cost=$13, fodinfa_rate=$14, isd_rate=$15, isd_applies=$16, isd_cost=$17,
           import_iva_rate=$18, local_costs=$19, customs_declaration_number=COALESCE($20, customs_declaration_number),
           liquidated_at=now(), liquidation_method='fob_prorata', updated_at=CURRENT_TIMESTAMP,
           incoterm=$21, allocation_basis=$22, specific_duty_cost=$23, safeguard_cost=$24, ice_cost=$25
         WHERE id=$1 AND company_id=$2`,
        [id, companyId, totals.freight, ImportsRepository.taxCost(totals), totals.landed_cost, totals.fob, totals.freight, totals.insurance,
         totals.ad_valorem, Number(merged.arcsa_taxes) || 0, Number(merged.exchange_rate) || 1, totals.fodinfa, totals.iva_credit, params.fodinfa_rate,
         params.isd_rate, merged.isd_applies !== false, totals.isd, params.import_iva_rate, Number(merged.local_costs) || 0,
         String(data?.customs_declaration_number || '').trim() || null, merged.incoterm || null, basis, totals.specific_duty, totals.safeguard, totals.ice],
      );
      // Si la factura del proveedor cambió de valor, su deuda también (D44).
      await client.query(
        `UPDATE payables SET subtotal = $2, total = $2, status = CASE WHEN paid_amount >= $2::numeric - 0.005 THEN 'paid' WHEN paid_amount > 0 THEN 'partial' ELSE 'open' END, updated_at = now()
         WHERE source_type = 'import' AND source_id = $1 AND status <> 'void'`,
        [id, totals.fob],
      );
      const overpaid = (await client.query(`SELECT paid_amount FROM payables WHERE source_type = 'import' AND source_id = $1 AND paid_amount > total + 0.005`, [id])).rows[0];
      if (overpaid) throw new BadRequestException(`Al proveedor ya se le pagaron ${Number(overpaid.paid_amount).toFixed(2)}: la factura no puede valer menos.`);
      for (const [index, row] of items.rows.entries()) {
        const line = lines[index];
        await client.query(
          `UPDATE import_items SET unit_cost=$2, fob_unit_price=$3, ad_valorem_rate=$4, fob_amount=$5, freight_amount=$6, insurance_amount=$7, cif_amount=$8,
             ad_valorem_amount=$9, fodinfa_amount=$10, isd_amount=$11, local_costs_amount=$12, iva_amount=$13, landed_total=$14,
             weight_kg=$15, volume_m3=$16, specific_duty_unit=$17, specific_duty_amount=$18, safeguard_rate=$19, safeguard_amount=$20, ice_amount=$21 WHERE id=$1`,
          [row.id, line.unit_cost, line.fob_unit_price, line.ad_valorem_rate, line.fob_amount, line.freight_amount, line.insurance_amount, line.cif_amount,
           line.ad_valorem_amount, line.fodinfa_amount, line.isd_amount, line.local_costs_amount, line.iva_amount, line.landed_total,
           line.weight_kg, line.volume_m3, line.specific_duty_unit, line.specific_duty_amount, line.safeguard_rate, line.safeguard_amount, line.ice_amount],
        );
      }
      // D73: la reliquidación actualiza la deuda aduanera y los asientos registran solo la diferencia.
      await upsertImportCustomsPayable(client, companyId, id);
      await this.accounting?.syncPayableBySource(client, companyId, 'import', id);
      await this.accounting?.syncPayableBySource(client, companyId, 'import_customs', id);
      await client.query('COMMIT');
      return this.getImportDetail(companyId, id);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getImportDetail(companyId: string, id: string) {
    const importRes = await this.db.query(`
      SELECT i.*, s.name as supplier_name 
      FROM imports i
      JOIN suppliers s ON i.supplier_id = s.id AND s.company_id = i.company_id
      WHERE i.id = $1 AND i.company_id = $2
    `, [id, companyId]);
    
    if (importRes.rows.length === 0) return null;
    const shipment = importRes.rows[0];

    const itemsRes = await this.db.query(`
      SELECT ii.*, ii.expected_quantity AS quantity, p.name AS product_name, p.sku,
        ii.suggested_location AS warehouse_location
      FROM import_items ii
      JOIN imports i ON i.id = ii.import_id AND i.company_id = $2
      JOIN products p ON p.id = ii.product_id AND p.company_id = i.company_id
      WHERE ii.import_id = $1 ORDER BY ii.created_at, ii.id
    `, [id, companyId]);


    return {
      ...shipment,
      can_reliquidate: itemsRes.rows.every((item) => Number(item.received_quantity) === 0),
      // Con gastos detallados (pestaña Gastos), el estimado de gastos locales ya no se usa.
      has_detailed_costs: Number((await this.db.query('SELECT COUNT(*)::int n FROM import_costs WHERE import_id = $1 AND NOT after_receipt', [id])).rows[0].n) > 0,
      // El costo unitario es el guardado en la línea: liquidado por valor FOB (o, en importaciones
      // anteriores a la liquidación, el reparto por unidad que se usó al registrarlas).
      items: itemsRes.rows.map((item) => {
        const numeric = ['unit_cost', 'fob_unit_price', 'ad_valorem_rate', 'fob_amount', 'freight_amount', 'insurance_amount', 'cif_amount',
          'ad_valorem_amount', 'fodinfa_amount', 'isd_amount', 'local_costs_amount', 'iva_amount', 'landed_total', 'weight_kg', 'volume_m3',
          'specific_duty_unit', 'specific_duty_amount', 'safeguard_rate', 'safeguard_amount', 'ice_amount', 'post_receipt_amount'] as const;
        const row: any = { ...item };
        for (const key of numeric) row[key] = Number(item[key] || 0);
        return { ...row, unit_landed_cost: row.unit_cost, suggested_sale_price: r2(row.unit_cost * 1.4) };
      }),
    };
  }



}
