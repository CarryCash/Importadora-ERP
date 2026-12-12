import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database/database.service';
import { ReceivingRepository } from '../receiving/receiving.repository';
import { DispatchRepository } from '../dispatch/dispatch.repository';
import { TransfersRepository } from '../transfers/transfers.repository';
import { StorageRepository } from '../storage/storage.repository';
import { validEcuadorIdentification } from '../customers/customers.service';
import { addDays, supplierCreditDays, upsertPayable } from '../finance/payables';

/*
 * Bodega reducida y enfocada en Ecuador (2026-12-01, aprobado por el propietario).
 * Orquesta la lógica existente de recepción, despacho, transferencias y almacenamiento
 * (reservas, cuarentena, kardex) con flujos cortos:
 *   - Recepción de importaciones (al costo liquidado) y de compras nacionales con su factura.
 *   - Despacho: pedido → preparar (recoge y empaca todo) → despachar con guía de remisión.
 *   - Transferencias entre bodegas con guía de remisión.
 *   - Bodegas y ubicaciones simples, con las ubicaciones operativas creadas automáticamente.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const TYPES = ['principal', 'secundaria', 'distribucion', 'temporal', 'transito', 'cuarentena', 'danada', 'devoluciones'];
export const GUIDE_REASONS: Record<string, string> = {
  venta: 'Venta',
  transferencia: 'Transferencia entre establecimientos',
  devolucion: 'Devolución',
  importacion: 'Importación',
  consignacion: 'Consignación',
  reparacion: 'Envío a reparación',
  otro: 'Otro',
};
/** Ubicaciones que necesitan los procesos: recepción por defecto, despacho, tránsito y cuarentena de transferencias. */
const STANDARD_LOCATIONS: Array<[string, string, string, boolean]> = [
  ['SIN-UBICAR', 'General', 'storage', true],
  ['DESPACHO', 'Zona de despacho', 'dispatch', false],
  ['TR-TRANSFER', 'Tránsito de transferencias', 'transit', false],
  ['QA-TRANSFER', 'Cuarentena de transferencias', 'quarantine', false],
];

@Injectable()
export class BodegaService {
  constructor(
    private readonly db: DatabaseService,
    private readonly receiving: ReceivingRepository,
    private readonly dispatchRepo: DispatchRepository,
    private readonly transfers: TransfersRepository,
    private readonly storage: StorageRepository,
    @Optional() private readonly accounting?: AccountingService,
  ) {}

  private page(q: any, def = 25) {
    const size = Math.min(100, Math.max(10, Number(q?.pageSize) || def));
    const p = Math.max(1, Math.floor(Number(q?.page) || 1));
    return { size, p, offset: (p - 1) * size };
  }

  private async ensureLocations(companyId: string, warehouseId: string) {
    for (const [code, name, type, isDefault] of STANDARD_LOCATIONS) {
      await this.db.query(
        `INSERT INTO storage_locations(company_id, warehouse_id, code, name, location_type, status, is_default)
         SELECT $1::uuid, $2::uuid, $3::varchar, $4::varchar, $5::varchar, 'active', $6::boolean
         WHERE NOT EXISTS (SELECT 1 FROM storage_locations WHERE warehouse_id = $2::uuid AND code = $3::varchar)
           AND ($6::boolean = false OR NOT EXISTS (SELECT 1 FROM storage_locations WHERE warehouse_id = $2::uuid AND is_default))`,
        [companyId, warehouseId, code, name, type, isDefault],
      );
    }
  }

  async overview(companyId: string) {
    const r = (await this.db.query(
      `SELECT
         (SELECT COUNT(*)::int FROM imports i WHERE i.company_id = $1 AND upper(COALESCE(i.status, '')) NOT IN ('CANCELED', 'WAREHOUSE')
            AND EXISTS (SELECT 1 FROM import_items ii WHERE ii.import_id = i.id AND ii.received_quantity < ii.expected_quantity)) imports_pending,
         (SELECT COUNT(*)::int FROM goods_receipts g WHERE g.company_id = $1 AND g.status IN ('in_progress', 'inspection', 'ready')) receipts_open,
         (SELECT COUNT(*)::int FROM sales s WHERE s.company_id = $1 AND s.status = 'completed' AND (s.cash_session_id IS NULL OR s.delivery_required) AND s.customer_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM fulfillment_orders f WHERE f.sale_id = s.id)) sales_to_dispatch,
         (SELECT COUNT(*)::int FROM fulfillment_orders f WHERE f.company_id = $1 AND f.status NOT IN ('dispatched', 'cancelled')) orders_open,
         (SELECT COUNT(*)::int FROM inventory_transfers t WHERE t.company_id = $1 AND t.status IN ('requested', 'approved', 'partially_shipped', 'in_transit', 'partially_received')) transfers_open,
         (SELECT COUNT(*)::int FROM warehouses w WHERE w.company_id = $1 AND COALESCE(w.is_active, true)) warehouses`,
      [companyId],
    )).rows[0];
    return r;
  }

  /** Panel de Bodega (D39): lo pendiente del día con lo más urgente de cada frente. */
  async panel(companyId: string) {
    const [counts, imports, orders, transfers, quarantine, receipts] = await Promise.all([
      this.overview(companyId),
      this.db.query(
        `SELECT i.id, i.bl_number, i.estimated_arrival, i.status, s.name supplier,
                SUM(ii.expected_quantity - ii.received_quantity)::int pending_units
         FROM imports i JOIN import_items ii ON ii.import_id = i.id LEFT JOIN suppliers s ON s.id = i.supplier_id
         WHERE i.company_id = $1 AND upper(COALESCE(i.status, '')) NOT IN ('CANCELED', 'WAREHOUSE') AND ii.received_quantity < ii.expected_quantity
         GROUP BY i.id, s.name ORDER BY i.estimated_arrival NULLS LAST LIMIT 5`,
        [companyId],
      ),
      this.db.query(
        `SELECT f.id, f.fulfillment_number, f.status, f.recipient_name, f.shipping_city, f.created_at
         FROM fulfillment_orders f WHERE f.company_id = $1 AND f.status NOT IN ('dispatched', 'cancelled') ORDER BY f.created_at LIMIT 5`,
        [companyId],
      ),
      this.db.query(
        `SELECT t.id, t.transfer_number, t.status, fw.name from_warehouse, tw.name to_warehouse, t.created_at
         FROM inventory_transfers t JOIN warehouses fw ON fw.id = t.from_warehouse_id JOIN warehouses tw ON tw.id = t.to_warehouse_id
         WHERE t.company_id = $1 AND t.status IN ('requested', 'approved', 'partially_shipped', 'in_transit', 'partially_received') ORDER BY t.created_at LIMIT 5`,
        [companyId],
      ),
      this.db.query(
        `SELECT COUNT(*)::int lots, COALESCE(SUM(i.quantity), 0)::int units, COALESCE(SUM(i.quantity * COALESCE(b.unit_cost, 0)), 0)::numeric value
         FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id JOIN product_batches b ON b.id = i.batch_id
         WHERE w.company_id = $1 AND i.quantity > 0 AND ${this.HELD}`,
        [companyId],
      ),
      this.db.query(
        `SELECT COUNT(*)::int n, COALESCE(SUM((SELECT SUM(gi.received_quantity) FROM goods_receipt_items gi WHERE gi.receipt_id = g.id)), 0)::int units
         FROM goods_receipts g WHERE g.company_id = $1 AND g.status = 'closed'
           AND (g.closed_at AT TIME ZONE 'America/Guayaquil')::date = (now() AT TIME ZONE 'America/Guayaquil')::date`,
        [companyId],
      ),
    ]);
    // Locales (bodegas de venta que no son la principal) con productos bajo lo sugerido.
    const shops = (await this.db.query(
      `SELECT id, name FROM warehouses WHERE company_id = $1 AND COALESCE(is_active, true) AND type = 'physical'
       AND COALESCE(operating_type, 'principal') NOT IN ('transito', 'cuarentena', 'danada', 'devoluciones') ORDER BY (operating_type = 'principal') DESC, name`,
      [companyId],
    )).rows;
    const main = shops[0];
    const restock: Array<{ warehouse_id: string; warehouse: string; from_warehouse_id: string; from_warehouse: string; products: number }> = [];
    for (const shop of main ? shops.slice(1) : []) {
      const r = await this.replenishment(companyId, { from: main.id, to: shop.id });
      if (r.items.length) restock.push({ warehouse_id: shop.id, warehouse: shop.name, from_warehouse_id: main.id, from_warehouse: main.name, products: r.items.length });
    }
    return {
      counts: { ...counts, receipts_today: receipts.rows[0].n, units_received_today: receipts.rows[0].units },
      quarantine: { ...quarantine.rows[0], value: r2(Number(quarantine.rows[0].value)) },
      imports: imports.rows,
      orders: orders.rows,
      transfers: transfers.rows,
      restock,
    };
  }

  // ─── Reposición de un local desde otra bodega (D39) ────────────────────
  /**
   * Sugiere qué pasar de una bodega (origen) a un local (destino). Objetivo por producto: el mayor
   * entre su stock mínimo y la venta diaria del local (últimos 30 días) × días de cobertura.
   * Sugerido = objetivo − disponible en el local, sin pasar de lo disponible en el origen.
   */
  async replenishment(companyId: string, q: any) {
    if (!UUID.test(String(q?.from ?? '')) || !UUID.test(String(q?.to ?? ''))) throw new BadRequestException('Elige la bodega de origen y el local a reponer.');
    if (q.from === q.to) throw new BadRequestException('Elige bodegas distintas.');
    const cover = Math.min(60, Math.max(1, Math.floor(Number(q?.days) || 7)));
    const rows = (await this.db.query(
      `WITH wh AS (SELECT id FROM warehouses WHERE company_id = $1 AND id IN ($2, $3)),
       origin AS (
         SELECT b.product_id, SUM(i.quantity)::int qty FROM inventory i JOIN product_batches b ON b.id = i.batch_id
         WHERE i.warehouse_id = $2 AND i.stock_status = 'available' AND i.quantity > 0 GROUP BY b.product_id
       ),
       dest AS (
         SELECT b.product_id, SUM(i.quantity)::int qty FROM inventory i JOIN product_batches b ON b.id = i.batch_id
         WHERE i.warehouse_id = $3 AND i.stock_status = 'available' GROUP BY b.product_id
       ),
       sold AS (
         SELECT b.product_id, SUM(si.quantity)::numeric qty FROM sales_items si JOIN sales s ON s.id = si.sale_id
         JOIN inventory i ON i.id = si.inventory_id JOIN product_batches b ON b.id = si.batch_id
         WHERE s.company_id = $1 AND s.status = 'completed' AND i.warehouse_id = $3 AND s.created_at >= now() - interval '30 days'
         GROUP BY b.product_id
       )
       SELECT p.id product_id, p.name product, p.sku, COALESCE(p.min_stock, 0)::int min_stock,
              o.qty origin_available, COALESCE(d.qty, 0) dest_available, ROUND(COALESCE(sd.qty, 0) / 30.0, 2)::numeric daily_sales
       FROM origin o JOIN products p ON p.id = o.product_id AND p.company_id = $1 AND p.archived_at IS NULL AND p.is_active
       LEFT JOIN dest d ON d.product_id = o.product_id LEFT JOIN sold sd ON sd.product_id = o.product_id
       WHERE (SELECT COUNT(*) FROM wh) = 2`,
      [companyId, q.from, q.to],
    )).rows;
    const items = rows
      .map((r) => {
        const daily = Number(r.daily_sales);
        const target = Math.max(Number(r.min_stock), Math.ceil(daily * cover));
        const suggested = Math.min(target - Number(r.dest_available), Number(r.origin_available));
        return { ...r, daily_sales: daily, target, suggested };
      })
      .filter((r) => r.target > 0 && r.suggested > 0)
      .sort((a, b) => (a.dest_available === 0 ? 0 : 1) - (b.dest_available === 0 ? 0 : 1) || b.daily_sales - a.daily_sales || a.product.localeCompare(b.product));
    return { cover_days: cover, items };
  }

  /** Crea la transferencia de reposición tomando del origen los lotes que vencen primero. */
  async createReplenishment(companyId: string, userId: string, body: any) {
    const lines: Array<{ product_id: string; quantity: number }> = (Array.isArray(body?.lines) ? body.lines : [])
      .map((l: any) => ({ product_id: String(l?.product_id ?? ''), quantity: Number(l?.quantity) }))
      .filter((l: any) => l.quantity > 0);
    if (!lines.length) throw new BadRequestException('Elige qué productos pasar.');
    if (lines.some((l) => !UUID.test(l.product_id) || !Number.isInteger(l.quantity))) throw new BadRequestException('Las cantidades deben ser enteras.');
    const items: Array<{ inventory_id: string; quantity: number }> = [];
    for (const l of lines) {
      const lots = (await this.db.query(
        `SELECT i.id, i.quantity::int qty, p.name FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id
         JOIN warehouses w ON w.id = i.warehouse_id JOIN storage_locations s ON s.id = i.storage_location_id
         WHERE i.warehouse_id = $1 AND w.company_id = $2 AND b.product_id = $3 AND i.stock_status = 'available' AND i.quantity > 0 AND s.status = 'active'
         ORDER BY b.expiration_date NULLS LAST, b.created_at, i.quantity DESC`,
        [body?.from_warehouse_id, companyId, l.product_id],
      )).rows;
      let left = l.quantity;
      for (const lot of lots) {
        if (left <= 0) break;
        const take = Math.min(left, lot.qty);
        items.push({ inventory_id: lot.id, quantity: take });
        left -= take;
      }
      if (left > 0) throw new ConflictException(`En el origen solo hay ${l.quantity - left} de ${lots[0]?.name ?? 'un producto'}.`);
    }
    return this.createTransfer(companyId, userId, {
      from_warehouse_id: body?.from_warehouse_id,
      to_warehouse_id: body?.to_warehouse_id,
      reason: 'Reposición del local',
      notes: body?.notes || null,
      items,
    });
  }

  // ─── Recepción ───────────────────────────────────────────────────────────
  async receivingPending(companyId: string) {
    const [imports, receipts] = await Promise.all([
      this.db.query(
        `SELECT i.id, i.import_date, i.bl_number, i.status, i.incoterm, i.liquidated_at, s.name supplier, s.country,
                COUNT(ii.id)::int lines, SUM(ii.expected_quantity - ii.received_quantity)::int pending_units,
                COALESCE(SUM((ii.expected_quantity - ii.received_quantity) * COALESCE(ii.unit_cost, 0)), 0)::numeric pending_value,
                EXISTS (SELECT 1 FROM goods_receipts g WHERE g.company_id = i.company_id AND g.source_type = 'import' AND g.source_id = i.id AND g.status IN ('in_progress', 'inspection', 'ready')) has_open_receipt
         FROM imports i JOIN import_items ii ON ii.import_id = i.id LEFT JOIN suppliers s ON s.id = i.supplier_id
         WHERE i.company_id = $1 AND upper(COALESCE(i.status, '')) NOT IN ('CANCELED', 'WAREHOUSE') AND ii.received_quantity < ii.expected_quantity
         GROUP BY i.id, s.name, s.country ORDER BY i.estimated_arrival NULLS LAST, i.import_date DESC`,
        [companyId],
      ),
      this.db.query(
        `SELECT g.id, g.receipt_number, g.source_type, g.status, g.created_at, w.name warehouse, s.name supplier
         FROM goods_receipts g LEFT JOIN warehouses w ON w.id = g.target_warehouse_id LEFT JOIN suppliers s ON s.id = g.supplier_id
         WHERE g.company_id = $1 AND g.status IN ('in_progress', 'inspection', 'ready') ORDER BY g.created_at DESC`,
        [companyId],
      ),
    ]);
    return { imports: imports.rows.map((r) => ({ ...r, pending_value: r2(Number(r.pending_value)) })), open_receipts: receipts.rows };
  }

  async importLines(companyId: string, importId: string) {
    const head = (await this.db.query(`SELECT i.id, i.bl_number, i.import_date, i.liquidated_at, s.name supplier FROM imports i LEFT JOIN suppliers s ON s.id = i.supplier_id WHERE i.id = $1 AND i.company_id = $2`, [importId, companyId])).rows[0];
    if (!head) throw new NotFoundException('Importación no encontrada.');
    const lines = (await this.db.query(
      `SELECT ii.id, p.id product_id, p.name product, p.sku, p.barcode, p.has_expiry, ii.expected_quantity - ii.received_quantity pending, ii.unit_cost, ii.batch_number,
              to_char(ii.expiration_date, 'YYYY-MM-DD') expiration_date
       FROM import_items ii JOIN products p ON p.id = ii.product_id WHERE ii.import_id = $1 AND ii.received_quantity < ii.expected_quantity ORDER BY p.name`,
      [importId],
    )).rows;
    return { ...head, lines: lines.map((l) => ({ ...l, pending: Number(l.pending), unit_cost: l.unit_cost === null ? null : Number(l.unit_cost) })) };
  }

  async receipts(companyId: string, q: any) {
    const { size, p, offset } = this.page(q);
    const params: unknown[] = [companyId];
    const where = [`g.company_id = $1`, `g.status = 'closed'`];
    if (['import', 'purchase_order', 'transfer'].includes(q?.source)) { params.push(q.source); where.push(`g.source_type = $${params.length}`); }
    const search = String(q?.search ?? '').trim();
    if (search) { params.push(`%${search.toLowerCase()}%`); where.push(`(lower(g.receipt_number) LIKE $${params.length} OR lower(COALESCE(s.name, '')) LIKE $${params.length} OR COALESCE(g.supplier_invoice_number, '') LIKE $${params.length})`); }
    const from = `FROM goods_receipts g LEFT JOIN suppliers s ON s.id = g.supplier_id LEFT JOIN warehouses w ON w.id = g.target_warehouse_id LEFT JOIN users u ON u.id = g.closed_by WHERE ${where.join(' AND ')}`;
    const [rows, count] = await Promise.all([
      this.db.query(
        `SELECT g.id, g.receipt_number, g.source_type, g.closed_at, g.supplier_invoice_number, g.supplier_invoice_date, s.name supplier, w.name warehouse, u.full_name closed_by,
                (SELECT COALESCE(SUM(i.received_quantity), 0)::int FROM goods_receipt_items i WHERE i.receipt_id = g.id) units,
                (SELECT COALESCE(SUM(i.damaged_quantity), 0)::int FROM goods_receipt_items i WHERE i.receipt_id = g.id) damaged,
                (SELECT COALESCE(SUM(i.received_quantity * i.unit_cost), 0)::numeric FROM goods_receipt_items i WHERE i.receipt_id = g.id) value,
                (SELECT im.bl_number FROM imports im WHERE g.source_type = 'import' AND im.id = g.source_id) bl_number
         ${from} ORDER BY g.closed_at DESC NULLS LAST LIMIT ${size} OFFSET ${offset}`,
        params,
      ),
      this.db.query(`SELECT COUNT(*)::int n ${from}`, params),
    ]);
    return { items: rows.rows.map((r) => ({ ...r, value: r2(Number(r.value)) })), total: count.rows[0].n, page: p, pageSize: size };
  }

  private async assertWarehouse(companyId: string, warehouseId: unknown) {
    if (!UUID.test(String(warehouseId ?? ''))) throw new BadRequestException('Elige la bodega de destino.');
    const w = (await this.db.query('SELECT id, name, operating_type FROM warehouses WHERE id = $1 AND company_id = $2 AND COALESCE(is_active, true)', [warehouseId, companyId])).rows[0];
    if (!w) throw new NotFoundException('Bodega no encontrada o inactiva.');
    await this.ensureLocations(companyId, w.id);
    return w;
  }

  /** Registra lo recibido en cada línea de una recepción ya creada y la cierra. */
  private async fillAndClose(companyId: string, userId: string, receipt: any, lines: Map<string, any>, bySource = true) {
    const ids = [...new Set((receipt.items as any[]).map((i) => i.product_id))];
    const expiring = new Map<string, { name: string; has_expiry: boolean }>(
      (await this.db.query('SELECT id, name, has_expiry FROM products WHERE id = ANY($1::uuid[])', [ids])).rows.map((r) => [r.id, r]),
    );
    for (const item of receipt.items as any[]) {
      const line = lines.get(bySource ? item.source_line_id : item.product_id);
      const received = line ? Number(line.received) : 0;
      // Vencimiento solo en productos que vencen (D45): obligatorio si llega mercadería; en los demás se ignora.
      const product = expiring.get(item.product_id);
      const expiry = product?.has_expiry ? line?.expiration_date || item.expiration_date || null : null;
      if (product?.has_expiry && received > 0 && !expiry) throw new BadRequestException(`${product.name} vence: escribe la fecha de vencimiento del lote.`);
      const damaged = line ? Number(line.damaged ?? 0) : 0;
      if (!Number.isInteger(received) || received < 0 || !Number.isInteger(damaged) || damaged < 0) throw new BadRequestException('Las cantidades deben ser números enteros desde 0.');
      if (damaged > received) throw new BadRequestException('Las unidades dañadas no pueden ser más que las recibidas.');
      await this.receiving.updateReceiptItem(companyId, receipt.id, item.id, {
        received_quantity: received,
        damaged_quantity: damaged,
        batch_number: line?.batch_number || item.batch_number || null,
        expiration_date: expiry,
        quality_status: 'approved',
        quality_notes: damaged ? `${damaged} u. dañadas a cuarentena` : null,
        quarantine: false,
      });
    }
    return this.receiving.closeReceipt(companyId, receipt.id, userId);
  }

  async receiveImport(companyId: string, userId: string, body: any) {
    if (!UUID.test(String(body?.import_id ?? ''))) throw new BadRequestException('Elige la importación.');
    const wh = await this.assertWarehouse(companyId, body.warehouse_id);
    const lines = new Map<string, any>((Array.isArray(body?.lines) ? body.lines : []).map((l: any) => [String(l.import_item_id), l]));
    if (![...lines.values()].some((l) => Number(l.received) > 0)) throw new BadRequestException('Indica cuántas unidades llegaron.');
    const liquidated = (await this.db.query('SELECT liquidated_at FROM imports WHERE id = $1 AND company_id = $2', [body.import_id, companyId])).rows[0];
    if (!liquidated) throw new NotFoundException('Importación no encontrada.');
    // Si ya hay una recepción abierta de esta importación, se usa esa (no se duplica).
    const open = (await this.db.query(`SELECT id FROM goods_receipts WHERE company_id = $1 AND source_type = 'import' AND source_id = $2 AND status IN ('in_progress', 'inspection', 'ready') ORDER BY created_at DESC LIMIT 1`, [companyId, body.import_id])).rows[0];
    let receipt = open ? await this.receiving.getReceipt(companyId, open.id) : await this.receiving.createReceipt(companyId, userId, { source_type: 'import', source_id: body.import_id, target_warehouse_id: wh.id, notes: body.notes || null });
    if (!receipt.items) receipt = await this.receiving.getReceipt(companyId, receipt.id);
    if (open) await this.db.query('UPDATE goods_receipts SET target_warehouse_id = $1 WHERE id = $2', [wh.id, open.id]);
    const closed = await this.fillAndClose(companyId, userId, receipt, lines);
    return { id: closed?.id ?? receipt.id, receipt_number: receipt.receipt_number };
  }

  async receiveNational(companyId: string, userId: string, body: any) {
    if (!UUID.test(String(body?.supplier_id ?? ''))) throw new BadRequestException('Elige el proveedor.');
    const supplier = (await this.db.query(`SELECT id, name, supplier_type, supplier_status FROM suppliers WHERE id = $1 AND company_id = $2`, [body.supplier_id, companyId])).rows[0];
    if (!supplier) throw new NotFoundException('Proveedor no encontrado.');
    if (supplier.supplier_status !== 'active') throw new BadRequestException(`${supplier.name} está ${supplier.supplier_status === 'archived' ? 'archivado' : 'suspendido'}: reactívalo en Proveedores para recibirle una compra.`);
    const invoice = String(body?.invoice_number ?? '').trim();
    if (!/^\d{3}-\d{3}-\d{9}$/.test(invoice)) throw new BadRequestException('El número de factura tiene el formato 001-001-000000123.');
    const auth = String(body?.authorization ?? '').replace(/\s/g, '');
    if (auth && !/^(\d{10}|\d{37}|\d{49})$/.test(auth)) throw new BadRequestException('La autorización del SRI tiene 10 dígitos (física) o 49 (electrónica).');
    const date = String(body?.invoice_date ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('Indica la fecha de la factura.');
    const dup = (await this.db.query(`SELECT receipt_number FROM goods_receipts WHERE company_id = $1 AND supplier_id = $2 AND supplier_invoice_number = $3 AND status <> 'cancelled' LIMIT 1`, [companyId, supplier.id, invoice])).rows[0];
    if (dup) throw new ConflictException(`La factura ${invoice} de ${supplier.name} ya se recibió (${dup.receipt_number}).`);
    const wh = await this.assertWarehouse(companyId, body.warehouse_id);
    const raw: any[] = Array.isArray(body?.lines) ? body.lines : [];
    if (!raw.length) throw new BadRequestException('Agrega los productos de la factura.');
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
    const merged = new Map<string, any>();
    for (const l of raw) {
      if (!UUID.test(String(l?.product_id ?? ''))) throw new BadRequestException('Hay una línea sin producto.');
      const qty = Number(l.quantity);
      const cost = Number(String(l.unit_cost ?? '').replace(',', '.'));
      const damaged = Number(l.damaged ?? 0) || 0;
      if (!Number.isInteger(qty) || qty <= 0) throw new BadRequestException('Las cantidades deben ser enteras y mayores a 0.');
      if (!Number.isFinite(cost) || cost <= 0) throw new BadRequestException('Escribe el costo unitario sin IVA de cada producto.');
      if (!Number.isInteger(damaged) || damaged < 0 || damaged > qty) throw new BadRequestException('Las dañadas no pueden ser más que la cantidad de la línea.');
      if (merged.has(l.product_id)) throw new BadRequestException('Un producto aparece dos veces: súmalo en una sola línea.');
      // Lote y vencimiento (opcionales): el despacho entrega primero lo que vence antes.
      const batch = String(l.batch_number ?? '').trim().slice(0, 60) || null;
      const expiry = String(l.expiration_date ?? '').trim() || null;
      if (expiry) {
        const d = /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? new Date(`${expiry}T12:00:00Z`) : null;
        if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== expiry) throw new BadRequestException('Hay una fecha de vencimiento no válida.');
        if (expiry <= today) throw new BadRequestException(`Un lote ya está vencido (${expiry}): no se recibe como disponible.`);
      }
      merged.set(l.product_id, { product_id: l.product_id, quantity: qty, unit_cost: cost, received: qty, damaged, batch_number: batch, expiration_date: expiry });
    }
    // Totales de la factura: subtotal por tarifa de IVA de cada producto, IVA y total.
    const rates = new Map<string, number>((await this.db.query(
      'SELECT id, COALESCE(iva_rate, 0)::numeric rate FROM products WHERE company_id = $1 AND id = ANY($2::uuid[])',
      [companyId, [...merged.keys()]],
    )).rows.map((r) => [r.id, Number(r.rate)]));
    if (rates.size !== merged.size) throw new NotFoundException('Un producto no pertenece a esta empresa.');
    const byRate = new Map<number, number>();
    for (const l of merged.values()) {
      const rate = rates.get(l.product_id) ?? 0;
      byRate.set(rate, (byRate.get(rate) ?? 0) + l.quantity * l.unit_cost);
    }
    const subtotalTaxed = r2([...byRate].filter(([rate]) => rate > 0).reduce((t, [, v]) => t + v, 0));
    const subtotalZero = r2(byRate.get(0) ?? 0);
    const tax = r2([...byRate].reduce((t, [rate, v]) => t + r2((v * rate) / 100), 0));
    const total = r2(subtotalTaxed + subtotalZero + tax);
    const declaredRaw = String(body?.declared_total ?? '').replace(/[$\s]/g, '').replace(',', '.');
    const declared = declaredRaw === '' ? null : Number(declaredRaw);
    if (declared !== null && (!Number.isFinite(declared) || declared <= 0)) throw new BadRequestException('El total de la factura no es válido.');
    if (declared !== null && Math.abs(declared - total) > 0.05 && body?.accept_difference !== true) {
      throw new ConflictException(`La factura dice $${declared.toFixed(2)} pero los productos suman $${total.toFixed(2)} (con IVA): revisa cantidades y costos.`);
    }
    const po = await this.receiving.createPurchaseOrder(companyId, userId, {
      supplier_id: supplier.id,
      notes: `Compra nacional · factura ${invoice}`,
      items: [...merged.values()].map((l) => ({ product_id: l.product_id, quantity: l.quantity, unit_cost: l.unit_cost })),
    });
    const receipt = await this.receiving.createReceipt(companyId, userId, { source_type: 'purchase_order', source_id: po.id, target_warehouse_id: wh.id, notes: body.notes || null });
    const full = receipt.items ? receipt : await this.receiving.getReceipt(companyId, receipt.id);
    await this.db.query(
      `UPDATE goods_receipts SET supplier_invoice_number = $1, supplier_invoice_date = $2, supplier_invoice_authorization = $3,
              supplier_invoice_subtotal_taxed = $6, supplier_invoice_subtotal_zero = $7, supplier_invoice_tax = $8, supplier_invoice_total = $9, supplier_invoice_declared_total = $10
       WHERE id = $4 AND company_id = $5`,
      [invoice, date, auth || null, full.id, companyId, subtotalTaxed, subtotalZero, tax, total, declared],
    );
    await this.fillAndClose(companyId, userId, full, merged, false);
    // Cuenta por pagar de la factura (D44): vence según los días de crédito del proveedor.
    await upsertPayable(this.db, {
      companyId,
      supplierId: supplier.id,
      sourceType: 'purchase',
      sourceId: full.id,
      documentNumber: invoice,
      documentDate: date,
      dueDate: addDays(date, await supplierCreditDays(this.db, supplier.id)),
      description: `Compra nacional ${full.receipt_number}`,
      subtotal: subtotalTaxed + subtotalZero,
      tax,
      total,
      userId,
    });
    // Asiento D73: tránsito + IVA pagado contra la cuenta por pagar (la recepción ya pasó tránsito a Inventario).
    await this.accounting?.syncPayableBySource(this.db as any, companyId, 'purchase', full.id, userId);
    return { id: full.id, receipt_number: full.receipt_number, purchase_order: po.order_number, totals: { subtotal_taxed: subtotalTaxed, subtotal_zero: subtotalZero, tax, total, declared } };
  }

  /** Anula una recepción abierta (todavía no movió stock): libera la importación para reliquidarla o recibirla de nuevo. */
  async cancelReceipt(companyId: string, userId: string, id: string, body: any) {
    const reason = String(body?.reason ?? '').trim();
    if (reason.length < 5) throw new BadRequestException('Explica por qué se anula la recepción.');
    const r = await this.db.query(
      `UPDATE goods_receipts SET status = 'cancelled', notes = concat_ws(' · ', notes, $3::text), updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND company_id = $2 AND status IN ('in_progress', 'inspection', 'ready') RETURNING receipt_number`,
      [id, companyId, `Anulada: ${reason.slice(0, 200)}`],
    );
    if (!r.rowCount) throw new ConflictException('Solo se anulan recepciones abiertas (las cerradas ya movieron stock).');
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'receipt.cancel', 'goods_receipts', $3, 200, $4::jsonb)`,
      [companyId, userId, id, JSON.stringify({ reason })],
    );
    return { receipt_number: r.rows[0].receipt_number };
  }

  /** Nota de ingreso de una recepción: cabecera, factura del proveedor, líneas con lote y costo. */
  async receiptNote(companyId: string, id: string) {
    const head = (await this.db.query(
      `SELECT g.id, g.receipt_number, g.source_type, g.status, g.created_at, g.closed_at, g.notes,
              g.supplier_invoice_number, g.supplier_invoice_date, g.supplier_invoice_authorization,
              g.supplier_invoice_subtotal_taxed, g.supplier_invoice_subtotal_zero, g.supplier_invoice_tax, g.supplier_invoice_total, g.supplier_invoice_declared_total,
              s.name supplier, s.tax_id supplier_tax_id, w.name warehouse, uc.full_name created_by, ux.full_name closed_by,
              (SELECT im.bl_number FROM imports im WHERE g.source_type = 'import' AND im.id = g.source_id) bl_number,
              c.trade_name company, c.legal_name company_legal, c.tax_id company_ruc
       FROM goods_receipts g JOIN companies c ON c.id = g.company_id
       LEFT JOIN suppliers s ON s.id = g.supplier_id LEFT JOIN warehouses w ON w.id = g.target_warehouse_id
       LEFT JOIN users uc ON uc.id = g.created_by LEFT JOIN users ux ON ux.id = g.closed_by
       WHERE g.id = $1 AND g.company_id = $2`,
      [id, companyId],
    )).rows[0];
    if (!head) throw new NotFoundException('Recepción no encontrada.');
    const items = (await this.db.query(
      `SELECT p.sku, p.name product, COALESCE(pb.batch_number, i.batch_number) batch_number,
              to_char(COALESCE(pb.expiration_date, i.expiration_date), 'YYYY-MM-DD') expiration_date,
              i.expected_quantity::int expected, i.received_quantity::int received, i.damaged_quantity::int damaged, i.unit_cost
       FROM goods_receipt_items i JOIN products p ON p.id = i.product_id LEFT JOIN product_batches pb ON pb.id = i.batch_id
       WHERE i.receipt_id = $1 ORDER BY p.name`,
      [id],
    )).rows.map((r) => ({
      ...r,
      // Los lotes sin vencimiento se guardan con 2099-12-31: en la nota se muestran sin fecha.
      expiration_date: r.expiration_date === '2099-12-31' ? null : r.expiration_date,
      unit_cost: r.unit_cost === null ? null : Number(r.unit_cost),
      value: r2(Number(r.received) * Number(r.unit_cost ?? 0)),
    }));
    const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    return {
      ...head,
      supplier_invoice_subtotal_taxed: n(head.supplier_invoice_subtotal_taxed),
      supplier_invoice_subtotal_zero: n(head.supplier_invoice_subtotal_zero),
      supplier_invoice_tax: n(head.supplier_invoice_tax),
      supplier_invoice_total: n(head.supplier_invoice_total),
      supplier_invoice_declared_total: n(head.supplier_invoice_declared_total),
      items,
      totals: { received: items.reduce((t, i) => t + i.received, 0), damaged: items.reduce((t, i) => t + i.damaged, 0), value: r2(items.reduce((t, i) => t + i.value, 0)) },
    };
  }

  // ─── Cuarentena ──────────────────────────────────────────────────────────
  /** Lo retenido: dañado al recibir, en la bodega de cuarentena o de dañados, o marcado en cuarentena. */
  private readonly HELD = `(i.stock_status IN ('quarantine', 'damaged') OR w.operating_type IN ('cuarentena', 'danada'))`;

  async quarantine(companyId: string, q: any) {
    const { size, p, offset } = this.page(q);
    const params: unknown[] = [companyId];
    let filter = '';
    const search = String(q?.search ?? '').trim();
    if (search) { params.push(`%${search.toLowerCase()}%`); filter = `AND (lower(p.name) LIKE $2 OR lower(COALESCE(p.sku, '')) LIKE $2 OR lower(COALESCE(b.batch_number, '')) LIKE $2)`; }
    const from = `FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id JOIN product_batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id
                  WHERE w.company_id = $1 AND i.quantity > 0 AND ${this.HELD} ${filter}`;
    const [rows, count, totals, history] = await Promise.all([
      this.db.query(
        `SELECT i.id inventory_id, i.quantity::int quantity, i.stock_status, i.last_updated, w.id warehouse_id, w.name warehouse, p.id product_id, p.name product, p.sku,
                b.batch_number, to_char(NULLIF(b.expiration_date, '2099-12-31'), 'YYYY-MM-DD') expiration_date, b.unit_cost,
                -- Origen: la última recepción que dejó este lote aquí y su proveedor (para devolverle).
                (SELECT json_build_object('receipt_number', g.receipt_number, 'supplier_id', g.supplier_id, 'supplier', s.name, 'invoice', g.supplier_invoice_number)
                 FROM goods_receipt_items gi JOIN goods_receipts g ON g.id = gi.receipt_id LEFT JOIN suppliers s ON s.id = g.supplier_id
                 WHERE gi.batch_id = b.id ORDER BY g.closed_at DESC NULLS LAST LIMIT 1) origin,
                (SELECT s2.id FROM imports im JOIN suppliers s2 ON s2.id = im.supplier_id WHERE im.id = b.import_id) import_supplier_id
         ${from} ORDER BY i.last_updated DESC NULLS LAST, p.name LIMIT ${size} OFFSET ${offset}`,
        params,
      ),
      this.db.query(`SELECT COUNT(*)::int n ${from}`, params),
      this.db.query(`SELECT COALESCE(SUM(i.quantity), 0)::int units, COALESCE(SUM(i.quantity * COALESCE(b.unit_cost, 0)), 0)::numeric value ${from}`, params),
      this.db.query(
        `SELECT r.id, r.action, r.quantity, r.document, r.reason, r.created_at, p.name product, p.sku, w.name target_warehouse, s.name supplier, u.full_name created_by,
                r.unit_cost
         FROM quarantine_resolutions r JOIN products p ON p.id = r.product_id LEFT JOIN warehouses w ON w.id = r.target_warehouse_id
         LEFT JOIN suppliers s ON s.id = r.supplier_id LEFT JOIN users u ON u.id = r.created_by
         WHERE r.company_id = $1 ORDER BY r.created_at DESC LIMIT 20`,
        [companyId],
      ),
    ]);
    return {
      items: rows.rows.map((r) => ({ ...r, unit_cost: r.unit_cost === null ? null : Number(r.unit_cost), value: r2(Number(r.quantity) * Number(r.unit_cost ?? 0)) })),
      total: count.rows[0].n,
      page: p,
      pageSize: size,
      totals: { units: totals.rows[0].units, value: r2(Number(totals.rows[0].value)) },
      history: history.rows.map((r) => ({ ...r, value: r2(Number(r.quantity) * Number(r.unit_cost ?? 0)) })),
    };
  }

  /**
   * Decide qué pasa con un lote retenido:
   *   - release: pasa a una bodega de venta como disponible (revisado y en buen estado).
   *   - return: sale hacia el proveedor (con el número de nota de crédito o acta de devolución).
   *   - write_off: baja por daño con número de acta.
   */
  async resolveQuarantine(companyId: string, userId: string, body: any) {
    const action = ['release', 'return', 'write_off'].includes(body?.action) ? body.action : null;
    if (!action) throw new BadRequestException('Elige qué hacer con el lote.');
    if (!UUID.test(String(body?.inventory_id ?? ''))) throw new BadRequestException('Elige el lote.');
    const qty = Number(body?.quantity);
    if (!Number.isInteger(qty) || qty <= 0) throw new BadRequestException('La cantidad debe ser entera y mayor a 0.');
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Explica el motivo (mínimo 5 caracteres).');
    const document = String(body?.document ?? '').trim().slice(0, 60) || null;
    if (action === 'write_off' && !document) throw new BadRequestException('La baja necesita el número de acta.');
    if (action === 'return' && !document) throw new BadRequestException('Escribe el número de la nota de crédito o del acta de devolución.');
    let target: { id: string; name: string; operating_type: string | null } | null = null;
    if (action === 'release') {
      const w = await this.assertWarehouse(companyId, body?.target_warehouse_id);
      target = w;
      if (['transito', 'cuarentena', 'danada', 'devoluciones'].includes(w.operating_type ?? '')) throw new BadRequestException('Libera a una bodega de venta (principal, secundaria o de distribución).');
    }
    let supplierId: string | null = null;
    if (action === 'return') {
      if (!UUID.test(String(body?.supplier_id ?? ''))) throw new BadRequestException('Elige el proveedor al que se devuelve.');
      const s = (await this.db.query('SELECT id FROM suppliers WHERE id = $1 AND company_id = $2', [body.supplier_id, companyId])).rows[0];
      if (!s) throw new NotFoundException('Proveedor no encontrado.');
      supplierId = s.id;
    }
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const row = (await client.query(
        `SELECT i.id, i.quantity, i.batch_id, i.stock_status, b.product_id, b.unit_cost, w.name warehouse
         FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id JOIN product_batches b ON b.id = i.batch_id
         WHERE i.id = $1 AND w.company_id = $2 AND ${this.HELD} FOR UPDATE OF i`,
        [body.inventory_id, companyId],
      )).rows[0];
      if (!row) throw new NotFoundException('Ese lote no está en cuarentena.');
      if (qty > Number(row.quantity)) throw new ConflictException(`Solo hay ${row.quantity} unidades retenidas en ese lote.`);
      await client.query('UPDATE inventory SET quantity = quantity - $2, last_updated = CURRENT_TIMESTAMP WHERE id = $1', [row.id, qty]);
      const label = action === 'release' ? `Liberado de cuarentena a ${target!.name}` : action === 'return' ? 'Devolución al proveedor' : 'Baja por daño (cuarentena)';
      const notes = `${label} · ${reason}${document ? ` · Doc. ${document}` : ''}`;
      const type = action === 'release' ? 'adjustment' : action === 'return' ? 'return' : 'write_off';
      await client.query(
        `INSERT INTO stock_movements(inventory_id, batch_id, movement_type, quantity_change, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6)`,
        [row.id, row.batch_id, type, -qty, notes, userId],
      );
      if (action === 'release') {
        const loc = (await client.query(`SELECT id, code FROM storage_locations WHERE warehouse_id = $1 AND is_default AND status = 'active' LIMIT 1`, [target!.id])).rows[0];
        if (!loc) throw new NotFoundException('La bodega de destino no tiene ubicación predeterminada.');
        const dest = (await client.query(
          `INSERT INTO inventory(batch_id, warehouse_id, storage_location_id, stock_status, quantity, bin_location) VALUES ($1, $2, $3, 'available', $4, $5)
           ON CONFLICT (batch_id, warehouse_id, storage_location_id, stock_status) DO UPDATE SET quantity = inventory.quantity + EXCLUDED.quantity, last_updated = CURRENT_TIMESTAMP
           RETURNING id`,
          [row.batch_id, target!.id, loc.id, qty, loc.code],
        )).rows[0];
        await client.query(
          `INSERT INTO stock_movements(inventory_id, batch_id, movement_type, quantity_change, notes, created_by) VALUES ($1, $2, 'adjustment', $3, $4, $5)`,
          [dest.id, row.batch_id, qty, `Ingreso desde cuarentena (${row.warehouse}) · ${reason}`, userId],
        );
      }
      const saved = (await client.query(
        `INSERT INTO quarantine_resolutions(company_id, inventory_id, batch_id, product_id, action, quantity, target_warehouse_id, supplier_id, document, reason, unit_cost, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [companyId, row.id, row.batch_id, row.product_id, action, qty, target?.id ?? null, supplierId, document, reason, row.unit_cost, userId],
      )).rows[0];
      // Asiento D73: baja a pérdidas; devolución al proveedor a «Devoluciones a proveedores por cobrar».
      await this.accounting?.recordQuarantine(client, companyId, saved.id, userId);
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'inventory', $4, 200, $5::jsonb)`,
        [companyId, userId, `qtn.${action}`, row.id, JSON.stringify({ quantity: qty, reason, document, target_warehouse_id: target?.id ?? null, supplier_id: supplierId, value: r2(qty * Number(row.unit_cost ?? 0)) })],
      );
      await client.query('COMMIT');
      return { id: saved.id, action, quantity: qty, value: r2(qty * Number(row.unit_cost ?? 0)) };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ─── Guías de remisión ───────────────────────────────────────────────────
  private validateGuide(body: any) {
    const g = body?.guide ?? body ?? {};
    const reason = String(g.reason ?? '');
    if (!GUIDE_REASONS[reason]) throw new BadRequestException('Elige el motivo del traslado.');
    const carrierName = String(g.carrier_name ?? '').trim();
    if (carrierName.length < 3) throw new BadRequestException('Escribe el nombre o razón social del transportista.');
    const idType = ['RUC', 'CEDULA', 'PASAPORTE'].includes(g.carrier_id_type) ? g.carrier_id_type : 'CEDULA';
    const carrierId = String(g.carrier_id ?? '').trim();
    if (!validEcuadorIdentification(idType, carrierId)) throw new BadRequestException(idType === 'PASAPORTE' ? 'Escribe el pasaporte del transportista.' : `El ${idType === 'RUC' ? 'RUC' : 'número de cédula'} del transportista no es válido.`);
    const plate = String(g.vehicle_plate ?? '').toUpperCase().replace(/\s/g, '');
    if (!/^[A-Z]{2,3}-?\d{3,4}[A-Z]?$/.test(plate)) throw new BadRequestException('La placa no es válida (por ejemplo PBA-1234).');
    const origin = String(g.origin_address ?? '').trim();
    const destination = String(g.destination_address ?? '').trim();
    if (origin.length < 5 || destination.length < 5) throw new BadRequestException('Indica el punto de partida y el destino.');
    const start = String(g.start_date ?? '');
    const end = String(g.end_date ?? start);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) throw new BadRequestException('Revisa las fechas de inicio y fin del traslado.');
    return {
      reason, carrier_name: carrierName.slice(0, 160), carrier_id_type: idType, carrier_id: carrierId, vehicle_plate: plate.includes('-') ? plate : plate.replace(/^([A-Z]{2,3})(\d)/, '$1-$2'),
      origin_address: origin.slice(0, 300), destination_address: destination.slice(0, 300), start_date: start, end_date: end,
      recipient_name: String(g.recipient_name ?? '').trim().slice(0, 180) || null, recipient_id: String(g.recipient_id ?? '').trim().slice(0, 20) || null,
      notes: String(g.notes ?? '').trim().slice(0, 500) || null,
    };
  }

  private async createGuide(companyId: string, userId: string, sourceType: 'dispatch' | 'transfer', sourceId: string, warehouseId: string, guide: ReturnType<BodegaService['validateGuide']>, reference: string) {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const est = (await client.query(`SELECT COALESCE(NULLIF(b.establishment_code, ''), '001') code FROM warehouses w LEFT JOIN branches b ON b.id = w.branch_id WHERE w.id = $1`, [warehouseId])).rows[0]?.code ?? '001';
      const prefix = `${String(est).padStart(3, '0').slice(-3)}-001-`;
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`guide:${companyId}:${prefix}`]);
      const last = (await client.query(`SELECT MAX(substring(guide_number from 9)::bigint) n FROM remission_guides WHERE company_id = $1 AND guide_number LIKE $2`, [companyId, `${prefix}%`])).rows[0]?.n;
      const number = `${prefix}${String(Number(last ?? 0) + 1).padStart(9, '0')}`;
      const row = (await client.query(
        `INSERT INTO remission_guides(company_id, guide_number, source_type, source_id, reason, carrier_name, carrier_id_type, carrier_id, vehicle_plate, origin_address, destination_address,
                                      recipient_name, recipient_id, start_date, end_date, reference, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING id, guide_number`,
        [companyId, number, sourceType, sourceId, guide.reason, guide.carrier_name, guide.carrier_id_type, guide.carrier_id, guide.vehicle_plate, guide.origin_address, guide.destination_address,
         guide.recipient_name, guide.recipient_id, guide.start_date, guide.end_date, reference, guide.notes, userId],
      )).rows[0];
      await client.query('COMMIT');
      return row;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async guide(companyId: string, id: string) {
    const g = (await this.db.query(
      `SELECT g.*, c.trade_name company, c.legal_name company_legal, c.tax_id company_ruc, u.full_name created_by_name
       FROM remission_guides g JOIN companies c ON c.id = g.company_id LEFT JOIN users u ON u.id = g.created_by WHERE g.id = $1 AND g.company_id = $2`,
      [id, companyId],
    )).rows[0];
    if (!g) throw new NotFoundException('Guía no encontrada.');
    const items = g.source_type === 'dispatch'
      ? (await this.db.query(
          `SELECT p.sku, p.name product, SUM(dei.quantity)::int quantity FROM dispatch_events de JOIN dispatch_event_items dei ON dei.dispatch_event_id = de.id
           JOIN fulfillment_items fi ON fi.id = dei.fulfillment_item_id JOIN products p ON p.id = fi.product_id
           WHERE de.fulfillment_order_id = $1 AND de.document_reference = $2 GROUP BY p.sku, p.name ORDER BY p.name`,
          [g.source_id, g.guide_number],
        )).rows
      : (await this.db.query(
          `SELECT p.sku, p.name product, SUM(ti.shipped_quantity)::int quantity FROM inventory_transfer_items ti JOIN products p ON p.id = ti.product_id
           WHERE ti.transfer_id = $1 GROUP BY p.sku, p.name ORDER BY p.name`,
          [g.source_id],
        )).rows;
    return { ...g, reason_label: GUIDE_REASONS[g.reason] ?? g.reason, items };
  }

  // ─── Despacho ────────────────────────────────────────────────────────────
  /** Ventas por despachar: las del POS marcadas «para entregar» (D37) y las de crédito sin caja. */
  async salesToDispatch(companyId: string) {
    return (await this.db.query(
      `SELECT s.id sale_id, s.sale_number, s.sale_date, s.total_amount, c.name customer, c.identification_number,
              COALESCE(s.delivery_address, c.address) address, COALESCE(s.delivery_city, c.city) city, COALESCE(s.delivery_phone, c.phone) phone,
              s.delivery_notes, s.delivery_required, t.code terminal_code,
              COUNT(si.id)::int lines, COALESCE(SUM(si.quantity), 0)::int units
       FROM sales s JOIN customers c ON c.id = s.customer_id JOIN sales_items si ON si.sale_id = s.id LEFT JOIN pos_terminals t ON t.id = s.pos_terminal_id
       WHERE s.company_id = $1 AND s.status = 'completed' AND (s.cash_session_id IS NULL OR s.delivery_required)
         AND NOT EXISTS (SELECT 1 FROM fulfillment_orders f WHERE f.sale_id = s.id AND f.status <> 'cancelled')
       GROUP BY s.id, c.name, c.identification_number, c.address, c.city, c.phone, t.code ORDER BY s.sale_date DESC, s.created_at DESC LIMIT 200`,
      [companyId],
    )).rows;
  }

  async dispatchOrders(companyId: string, q: any) {
    const { size, p, offset } = this.page(q);
    const params: unknown[] = [companyId];
    const where = ['f.company_id = $1'];
    const status = String(q?.status ?? 'open');
    // ?id=<uuid> (buscador D66): solo ese pedido.
    if (typeof q?.id === 'string' && /^[0-9a-f-]{36}$/i.test(q.id)) {
      params.push(q.id);
      where.push(`f.id = $${params.length}`);
    } else if (status === 'open') where.push(`f.status NOT IN ('dispatched', 'cancelled')`);
    else if (status === 'dispatched') where.push(`f.status = 'dispatched'`);
    const from = `FROM fulfillment_orders f JOIN sales s ON s.id = f.sale_id LEFT JOIN customers c ON c.id = s.customer_id WHERE ${where.join(' AND ')}`;
    const [rows, count] = await Promise.all([
      this.db.query(
        `SELECT f.id, f.fulfillment_number, f.status, f.priority, f.recipient_name, f.shipping_address, f.shipping_city, f.created_at, f.completed_at,
                s.sale_number, s.total_amount, c.identification_number,
                (SELECT COALESCE(SUM(fi.ordered_quantity), 0)::int FROM fulfillment_items fi WHERE fi.fulfillment_order_id = f.id) units,
                (SELECT COALESCE(SUM(fi.packed_quantity - fi.dispatched_quantity), 0)::int FROM fulfillment_items fi WHERE fi.fulfillment_order_id = f.id) ready_units,
                (SELECT json_agg(json_build_object('id', g.id, 'number', g.guide_number) ORDER BY g.created_at) FROM remission_guides g WHERE g.company_id = f.company_id AND g.source_type = 'dispatch' AND g.source_id = f.id) guides
         ${from} ORDER BY f.created_at DESC LIMIT ${size} OFFSET ${offset}`,
        params,
      ),
      this.db.query(`SELECT COUNT(*)::int n ${from}`, params),
    ]);
    return { items: rows.rows, total: count.rows[0].n, page: p, pageSize: size };
  }

  async createDispatchOrder(companyId: string, userId: string, body: any) {
    if (!UUID.test(String(body?.sale_id ?? ''))) throw new BadRequestException('Elige la venta.');
    // La dirección que anotó el cajero (venta «para entregar») es la propuesta; bodega puede corregirla.
    const sale = (await this.db.query('SELECT delivery_address, delivery_city, delivery_phone, delivery_notes FROM sales WHERE id = $1 AND company_id = $2', [body.sale_id, companyId])).rows[0];
    return this.dispatchRepo.createOrder(companyId, userId, {
      sale_id: body.sale_id,
      priority: body.priority || 'normal',
      shipping_address: body.shipping_address || sale?.delivery_address || undefined,
      shipping_city: body.shipping_city || sale?.delivery_city || undefined,
      shipping_phone: body.shipping_phone || sale?.delivery_phone || undefined,
      notes: body.notes || sale?.delivery_notes || undefined,
      picking_strategy: 'fefo',
    });
  }

  /** Prepara el pedido completo: lo recoge (vencimiento más próximo primero) y lo empaca en un bulto. */
  async prepare(companyId: string, userId: string, orderId: string, body: any) {
    const order = (await this.db.query(`SELECT id, status FROM fulfillment_orders WHERE id = $1 AND company_id = $2`, [orderId, companyId])).rows[0];
    if (!order) throw new NotFoundException('Pedido no encontrado.');
    if (['dispatched', 'cancelled'].includes(order.status)) throw new ConflictException('El pedido ya fue despachado o anulado.');
    const warehouses = (await this.db.query(`SELECT DISTINCT ri.warehouse_id FROM fulfillment_items fi JOIN inventory ri ON ri.id = fi.reserved_inventory_id WHERE fi.fulfillment_order_id = $1`, [orderId])).rows;
    for (const w of warehouses) await this.ensureLocations(companyId, w.warehouse_id);
    const pending = (await this.db.query(`SELECT 1 FROM fulfillment_items WHERE fulfillment_order_id = $1 AND picked_quantity < ordered_quantity LIMIT 1`, [orderId])).rowCount;
    if (pending) {
      let wave = (await this.db.query(
        `SELECT w.id FROM fulfillment_waves w JOIN fulfillment_wave_orders wo ON wo.wave_id = w.id WHERE wo.fulfillment_order_id = $1 AND w.status IN ('open', 'picking') LIMIT 1`,
        [orderId],
      )).rows[0];
      if (!wave) wave = await this.dispatchRepo.createWave(companyId, userId, { order_ids: [orderId], picking_strategy: 'fefo' });
      const detail = await this.dispatchRepo.wave(companyId, wave.id);
      for (const item of detail.items.filter((i: any) => i.fulfillment_order_id === orderId)) {
        const qty = Number(item.quantity) - Number(item.picked_quantity);
        if (qty > 0) await this.dispatchRepo.pick(companyId, userId, wave.id, { wave_item_id: item.wave_item_id, quantity: qty, barcode: item.barcode || item.sku });
      }
    }
    const toPack = (await this.db.query(`SELECT id, picked_quantity - packed_quantity qty FROM fulfillment_items WHERE fulfillment_order_id = $1 AND picked_quantity > packed_quantity`, [orderId])).rows;
    if (toPack.length) {
      await this.dispatchRepo.createPackage(companyId, userId, orderId, {
        package_type: ['box', 'bundle', 'pallet', 'container'].includes(body?.package_type) ? body.package_type : 'box',
        weight_kg: Number(body?.weight_kg) || 0,
        items: toPack.map((r) => ({ fulfillment_item_id: r.id, quantity: Number(r.qty) })),
      });
    }
    for (const key of ['items_verified', 'packaging_checked', 'labels_applied', 'goods_condition']) await this.dispatchRepo.updateChecklist(companyId, userId, orderId, key, true);
    return this.dispatchRepo.order(companyId, orderId);
  }

  /**
   * Anula un pedido que todavía no salió (D38): libera lo reservado y lo ya recogido en la zona de
   * despacho. La venta vuelve a «Ventas por despachar» y, si es del POS, se puede anular en la caja.
   * El disponible no cambia: la venta ya lo descontó al cobrar.
   */
  async cancelDispatchOrder(companyId: string, userId: string, orderId: string, body: any) {
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Explica por qué se anula el pedido (mínimo 5 caracteres).');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const order = (await client.query(`SELECT id, fulfillment_number, status FROM fulfillment_orders WHERE id = $1 AND company_id = $2 FOR UPDATE`, [orderId, companyId])).rows[0];
      if (!order) throw new NotFoundException('Pedido no encontrado.');
      if (order.status === 'cancelled') throw new ConflictException('El pedido ya está anulado.');
      const shipped = (await client.query('SELECT COALESCE(SUM(dispatched_quantity), 0)::int n FROM fulfillment_items WHERE fulfillment_order_id = $1', [orderId])).rows[0].n;
      if (['dispatched', 'partially_dispatched'].includes(order.status) || shipped > 0) {
        throw new ConflictException('El pedido ya salió con guía de remisión: no se anula. Registra una devolución.');
      }
      const note = `Anulación de pedido ${order.fulfillment_number}: ${reason}`;
      const items = (await client.query('SELECT id, batch_id, reserved_inventory_id, ordered_quantity, picked_quantity FROM fulfillment_items WHERE fulfillment_order_id = $1 FOR UPDATE', [orderId])).rows;
      for (const item of items) {
        // Lo que sigue reservado en su ubicación (no se recogió).
        const pending = Number(item.ordered_quantity) - Number(item.picked_quantity);
        if (pending > 0) {
          const r = await client.query('UPDATE inventory SET quantity = quantity - $1, last_updated = CURRENT_TIMESTAMP WHERE id = $2 AND quantity >= $1 RETURNING id', [pending, item.reserved_inventory_id]);
          if (!r.rowCount) throw new ConflictException('La reserva del pedido no coincide con el inventario; revisa el kardex.');
          await client.query(`INSERT INTO stock_movements(inventory_id, batch_id, movement_type, quantity_change, reference_id, notes, created_by) VALUES ($1, $2, 'adjustment', $3, $4, $5, $6)`,
            [item.reserved_inventory_id, item.batch_id, -pending, orderId, note, userId]);
        }
        // Lo recogido que está en la zona de despacho.
        const picks = (await client.query(
          `SELECT fp.id, fp.inventory_id, fp.quantity - fp.dispatched_quantity qty FROM fulfillment_picks fp JOIN fulfillment_wave_items wi ON wi.id = fp.wave_item_id
           WHERE wi.fulfillment_item_id = $1 AND fp.quantity > fp.dispatched_quantity FOR UPDATE OF fp`,
          [item.id],
        )).rows;
        for (const pick of picks) {
          const qty = Number(pick.qty);
          const r = await client.query('UPDATE inventory SET quantity = quantity - $1, last_updated = CURRENT_TIMESTAMP WHERE id = $2 AND quantity >= $1 RETURNING id', [qty, pick.inventory_id]);
          if (!r.rowCount) throw new ConflictException('Lo recogido no coincide con el inventario de la zona de despacho.');
          await client.query(`INSERT INTO stock_movements(inventory_id, batch_id, movement_type, quantity_change, reference_id, notes, created_by) VALUES ($1, $2, 'adjustment', $3, $4, $5, $6)`,
            [pick.inventory_id, item.batch_id, -qty, orderId, note, userId]);
        }
      }
      await client.query(
        `UPDATE fulfillment_orders SET status = 'cancelled', cancelled_at = now(), cancelled_by = $3, cancel_reason = $4, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND company_id = $2`,
        [orderId, companyId, userId, reason],
      );
      await client.query(`UPDATE fulfillment_waves w SET status = 'cancelled' WHERE w.status IN ('open', 'picking') AND EXISTS (SELECT 1 FROM fulfillment_wave_orders wo WHERE wo.wave_id = w.id AND wo.fulfillment_order_id = $1)
                          AND NOT EXISTS (SELECT 1 FROM fulfillment_wave_orders wo JOIN fulfillment_orders f ON f.id = wo.fulfillment_order_id WHERE wo.wave_id = w.id AND f.id <> $1 AND f.status <> 'cancelled')`, [orderId]);
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'dispatch.cancel', 'fulfillment_orders', $3, 200, $4::jsonb)`,
        [companyId, userId, orderId, JSON.stringify({ fulfillment_number: order.fulfillment_number, reason })],
      );
      await client.query('COMMIT');
      return { id: orderId, fulfillment_number: order.fulfillment_number, status: 'cancelled' };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Despacha lo preparado con su guía de remisión. */
  async ship(companyId: string, userId: string, orderId: string, body: any) {
    const guide = this.validateGuide(body);
    const order = (await this.db.query(
      `SELECT f.id, f.fulfillment_number, (SELECT ri.warehouse_id FROM fulfillment_items fi JOIN inventory ri ON ri.id = fi.reserved_inventory_id WHERE fi.fulfillment_order_id = f.id LIMIT 1) warehouse_id
       FROM fulfillment_orders f WHERE f.id = $1 AND f.company_id = $2 AND f.status NOT IN ('dispatched', 'cancelled')`,
      [orderId, companyId],
    )).rows[0];
    if (!order) throw new NotFoundException('Pedido no encontrado o ya despachado.');
    const ready = (await this.db.query(`SELECT id, packed_quantity - dispatched_quantity qty FROM fulfillment_items WHERE fulfillment_order_id = $1 AND packed_quantity > dispatched_quantity`, [orderId])).rows;
    if (!ready.length) throw new ConflictException('Primero prepara el pedido.');
    for (const key of ['documents_checked', 'vehicle_checked']) await this.dispatchRepo.updateChecklist(companyId, userId, orderId, key, true);
    const created = await this.createGuide(companyId, userId, 'dispatch', orderId, order.warehouse_id, guide, order.fulfillment_number);
    try {
      const result = await this.dispatchRepo.dispatch(companyId, userId, orderId, {
        carrier_name: guide.carrier_name,
        driver_name: guide.carrier_name,
        vehicle_plate: guide.vehicle_plate,
        document_reference: created.guide_number,
        notes: guide.notes,
        items: ready.map((r) => ({ fulfillment_item_id: r.id, quantity: Number(r.qty) })),
      });
      return { ...result, guide_id: created.id, guide_number: created.guide_number };
    } catch (error) {
      // Si la salida no se pudo registrar, la guía no se usa.
      await this.db.query('DELETE FROM remission_guides WHERE id = $1', [created.id]);
      throw error;
    }
  }

  // ─── Transferencias ──────────────────────────────────────────────────────
  async shipTransfer(companyId: string, userId: string, transferId: string, body: any) {
    const guide = this.validateGuide(body);
    const t = (await this.db.query(`SELECT id, transfer_number, from_warehouse_id, to_warehouse_id, status FROM inventory_transfers WHERE id = $1 AND company_id = $2`, [transferId, companyId])).rows[0];
    if (!t) throw new NotFoundException('Transferencia no encontrada.');
    await this.ensureLocations(companyId, t.from_warehouse_id);
    await this.ensureLocations(companyId, t.to_warehouse_id);
    if (t.status === 'requested') await this.transfers.approve(companyId, userId, transferId, { notes: 'Aprobada al despachar' });
    const items = (await this.db.query(`SELECT id, requested_quantity - shipped_quantity qty FROM inventory_transfer_items WHERE transfer_id = $1 AND requested_quantity > shipped_quantity`, [transferId])).rows;
    if (!items.length) throw new ConflictException('No hay nada pendiente de despachar en esta transferencia.');
    const created = await this.createGuide(companyId, userId, 'transfer', transferId, t.from_warehouse_id, { ...guide, reason: 'transferencia' }, t.transfer_number);
    try {
      await this.transfers.ship(companyId, userId, transferId, { items: items.map((i) => ({ transfer_item_id: i.id, quantity: Number(i.qty) })), notes: `Guía de remisión ${created.guide_number}` });
    } catch (error) {
      await this.db.query('DELETE FROM remission_guides WHERE id = $1', [created.id]);
      throw error;
    }
    return { guide_id: created.id, guide_number: created.guide_number };
  }

  async transfersList(companyId: string, q: any) {
    const { size, p, offset } = this.page(q);
    const status = String(q?.status ?? 'open');
    // ?id=<uuid> (buscador D66): solo esa transferencia, sin importar el estado (ya validado como UUID).
    const onlyId = typeof q?.id === 'string' && /^[0-9a-f-]{36}$/i.test(q.id) ? q.id : null;
    const filter = onlyId ? `AND t.id = '${onlyId}'` : status === 'open' ? `AND t.status IN ('requested', 'approved', 'partially_shipped', 'in_transit', 'partially_received')` : status === 'closed' ? `AND t.status IN ('received', 'cancelled')` : '';
    const from = `FROM inventory_transfers t JOIN warehouses fw ON fw.id = t.from_warehouse_id JOIN warehouses tw ON tw.id = t.to_warehouse_id WHERE t.company_id = $1 ${filter}`;
    const [rows, count] = await Promise.all([
      this.db.query(
        `SELECT t.id, t.transfer_number, t.status, t.reason, t.created_at, fw.name from_warehouse, tw.name to_warehouse, fw.address from_address, tw.address to_address,
                (SELECT COALESCE(SUM(requested_quantity), 0)::int FROM inventory_transfer_items i WHERE i.transfer_id = t.id) units,
                (SELECT COALESCE(SUM(shipped_quantity - received_quantity - damaged_quantity - lost_quantity), 0)::int FROM inventory_transfer_items i WHERE i.transfer_id = t.id) in_transit,
                (SELECT json_agg(json_build_object('id', g.id, 'number', g.guide_number)) FROM remission_guides g WHERE g.company_id = t.company_id AND g.source_type = 'transfer' AND g.source_id = t.id) guides
         ${from} ORDER BY t.created_at DESC LIMIT ${size} OFFSET ${offset}`,
        [companyId],
      ),
      this.db.query(`SELECT COUNT(*)::int n ${from}`, [companyId]),
    ]);
    return { items: rows.rows, total: count.rows[0].n, page: p, pageSize: size };
  }

  async transfer(companyId: string, id: string) {
    return this.transfers.get(companyId, id);
  }

  async createTransfer(companyId: string, userId: string, body: any) {
    const from = await this.assertWarehouse(companyId, body?.from_warehouse_id);
    const to = await this.assertWarehouse(companyId, body?.to_warehouse_id);
    if (from.id === to.id) throw new BadRequestException('Elige bodegas distintas.');
    const toLocation = (await this.db.query(`SELECT id FROM storage_locations WHERE warehouse_id = $1 AND is_default AND status = 'active' LIMIT 1`, [to.id])).rows[0];
    return this.transfers.request(companyId, userId, {
      from_warehouse_id: from.id,
      to_warehouse_id: to.id,
      to_location_id: toLocation.id,
      reason: String(body?.reason ?? 'Reposición').slice(0, 120) || 'Reposición',
      notes: body?.notes || null,
      items: (Array.isArray(body?.items) ? body.items : []).map((i: any) => ({ inventory_id: i.inventory_id, quantity: Number(i.quantity) })),
    });
  }

  async receiveTransfer(companyId: string, userId: string, transferId: string, body: any) {
    const t = (await this.db.query(`SELECT to_warehouse_id FROM inventory_transfers WHERE id = $1 AND company_id = $2`, [transferId, companyId])).rows[0];
    if (!t) throw new NotFoundException('Transferencia no encontrada.');
    await this.ensureLocations(companyId, t.to_warehouse_id);
    const lines = (Array.isArray(body?.items) ? body.items : []).map((i: any) => ({
      transfer_item_id: i.transfer_item_id,
      received_quantity: Number(i.received_quantity) || 0,
      damaged_quantity: Number(i.damaged_quantity) || 0,
      lost_quantity: Number(i.lost_quantity) || 0,
      notes: i.notes || null,
    }));
    return this.transfers.receive(companyId, userId, transferId, { items: lines, notes: body?.notes || null });
  }

  // ─── Bodegas y ubicaciones ───────────────────────────────────────────────
  async warehouses(companyId: string) {
    return (await this.db.query(
      `SELECT w.id, w.name, w.code, w.operating_type, w.address, COALESCE(w.is_active, true) is_active, w.branch_id, b.name branch, b.address branch_address,
              (SELECT COUNT(*)::int FROM storage_locations s WHERE s.warehouse_id = w.id) locations,
              (SELECT COALESCE(SUM(i.quantity), 0)::int FROM inventory i WHERE i.warehouse_id = w.id) units,
              (SELECT COALESCE(SUM(i.quantity * COALESCE(pb.unit_cost, 0)), 0)::numeric FROM inventory i JOIN product_batches pb ON pb.id = i.batch_id WHERE i.warehouse_id = w.id) value
       FROM warehouses w LEFT JOIN branches b ON b.id = w.branch_id
       WHERE w.company_id = $1 ORDER BY COALESCE(w.is_active, true) DESC, (w.operating_type = 'principal') DESC, w.name`,
      [companyId],
    )).rows.map((r) => ({ ...r, value: r2(Number(r.value)) }));
  }

  async saveWarehouse(companyId: string, id: string | null, body: any) {
    const name = String(body?.name ?? '').trim().slice(0, 120);
    const code = String(body?.code ?? '').trim().toUpperCase().replace(/\s+/g, '-').slice(0, 30);
    if (!id && (name.length < 2 || !/^[A-Z0-9-]{2,30}$/.test(code))) throw new BadRequestException('Escribe el nombre y un código (letras, números y guiones).');
    const type = body?.operating_type ?? 'principal';
    if (!TYPES.includes(type)) throw new BadRequestException('Tipo de bodega no válido.');
    let branch: string | null = null;
    if (body?.branch_id) {
      if (!UUID.test(body.branch_id)) throw new BadRequestException('Sucursal no válida.');
      const b = (await this.db.query('SELECT id FROM branches WHERE id = $1 AND company_id = $2', [body.branch_id, companyId])).rows[0];
      if (!b) throw new BadRequestException('La sucursal no pertenece a esta empresa.');
      branch = b.id;
    }
    const address = String(body?.address ?? '').trim().slice(0, 300) || null;
    if (!branch && !id) {
      // Sin sucursal elegida: la principal (establecimiento 001 o la primera activa).
      branch = (await this.db.query(
        `SELECT id FROM branches WHERE company_id = $1 AND is_active ORDER BY (establishment_code = '001') DESC NULLS LAST, created_at LIMIT 1`,
        [companyId],
      )).rows[0]?.id ?? null;
      if (!branch) throw new BadRequestException('Crea primero una sucursal en Empresa → Sucursales.');
    }
    try {
      if (!id) {
        const row = (await this.db.query(
          `INSERT INTO warehouses(company_id, name, code, type, operating_type, branch_id, address, is_active) VALUES ($1, $2, $3, 'physical', $4, $5, $6, true) RETURNING id`,
          [companyId, name, code, type, branch, address],
        )).rows[0];
        await this.ensureLocations(companyId, row.id);
        return row;
      }
      const current = (await this.db.query('SELECT id FROM warehouses WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
      if (!current) throw new NotFoundException('Bodega no encontrada.');
      if (body?.is_active === false) {
        const stock = (await this.db.query('SELECT COALESCE(SUM(quantity), 0)::int n FROM inventory WHERE warehouse_id = $1', [id])).rows[0].n;
        if (stock > 0) throw new ConflictException(`La bodega tiene ${stock} unidades: transfiérelas antes de desactivarla.`);
      }
      await this.db.query(
        `UPDATE warehouses SET name = COALESCE($3, name), operating_type = $4, branch_id = COALESCE($5, branch_id), address = $6, is_active = COALESCE($7, is_active) WHERE id = $1 AND company_id = $2`,
        [id, companyId, name || null, type, branch, address, typeof body?.is_active === 'boolean' ? body.is_active : null],
      );
      await this.ensureLocations(companyId, id);
      return { id };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Ya existe una bodega con ese código.');
      throw error;
    }
  }

  async locations(companyId: string, warehouseId: string) {
    return (await this.db.query(
      `SELECT s.id, s.code, s.name, s.zone, s.aisle, s.rack, s.level, s.location_type, s.status, s.is_default,
              COALESCE((SELECT SUM(i.quantity) FROM inventory i WHERE i.storage_location_id = s.id), 0)::int units
       FROM storage_locations s JOIN warehouses w ON w.id = s.warehouse_id WHERE s.warehouse_id = $1 AND w.company_id = $2
       ORDER BY s.is_default DESC, (s.location_type = 'storage') DESC, s.code`,
      [warehouseId, companyId],
    )).rows;
  }

  async saveLocation(companyId: string, warehouseId: string, id: string | null, body: any) {
    const w = (await this.db.query('SELECT id FROM warehouses WHERE id = $1 AND company_id = $2', [warehouseId, companyId])).rows[0];
    if (!w) throw new NotFoundException('Bodega no encontrada.');
    const text = (k: string, max: number) => String(body?.[k] ?? '').trim().slice(0, max) || null;
    const code = String(body?.code ?? '').trim().toUpperCase().slice(0, 60);
    if (!id && !/^[A-Z0-9-]{1,60}$/.test(code)) throw new BadRequestException('El código de la ubicación lleva letras, números y guiones (por ejemplo A-01-02).');
    try {
      if (!id) {
        return (await this.db.query(
          `INSERT INTO storage_locations(company_id, warehouse_id, code, name, zone, aisle, rack, level, location_type, status, is_default)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'storage', 'active', false) RETURNING id`,
          [companyId, warehouseId, code, text('name', 120) ?? code, text('zone', 40), text('aisle', 20), text('rack', 20), text('level', 20)],
        )).rows[0];
      }
      const loc = (await this.db.query('SELECT id, location_type FROM storage_locations WHERE id = $1 AND warehouse_id = $2', [id, warehouseId])).rows[0];
      if (!loc) throw new NotFoundException('Ubicación no encontrada.');
      if (body?.status === 'blocked' && loc.location_type !== 'storage') throw new BadRequestException('Las ubicaciones operativas (despacho, tránsito, cuarentena) no se bloquean.');
      await this.db.query(
        `UPDATE storage_locations SET name = COALESCE($3, name), zone = $4, aisle = $5, rack = $6, level = $7, status = COALESCE($8, status), updated_at = now() WHERE id = $1 AND warehouse_id = $2`,
        [id, warehouseId, text('name', 120), text('zone', 40), text('aisle', 20), text('rack', 20), text('level', 20), ['active', 'blocked'].includes(body?.status) ? body.status : null],
      );
      return { id };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Ya existe una ubicación con ese código en esta bodega.');
      throw error;
    }
  }

  /** Stock de una bodega por ubicación (para mover dentro de la bodega). */
  async warehouseStock(companyId: string, warehouseId: string, q: any) {
    const { size, p, offset } = this.page(q);
    const params: unknown[] = [warehouseId, companyId];
    let filter = '';
    const search = String(q?.search ?? '').trim();
    if (search) { params.push(`%${search.toLowerCase()}%`); filter = `AND (lower(p.name) LIKE $3 OR lower(COALESCE(p.sku, '')) LIKE $3 OR lower(s.code) LIKE $3)`; }
    const from = `FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id JOIN storage_locations s ON s.id = i.storage_location_id JOIN warehouses w ON w.id = i.warehouse_id
                  WHERE i.warehouse_id = $1 AND w.company_id = $2 AND i.quantity > 0 ${filter}`;
    const [rows, count] = await Promise.all([
      this.db.query(`SELECT i.id inventory_id, p.name product, p.sku, b.batch_number, i.quantity, i.stock_status, s.id location_id, s.code location, s.location_type ${from} ORDER BY s.code, p.name LIMIT ${size} OFFSET ${offset}`, params),
      this.db.query(`SELECT COUNT(*)::int n ${from}`, params),
    ]);
    return { items: rows.rows, total: count.rows[0].n, page: p, pageSize: size };
  }

  async move(companyId: string, userId: string, body: any) {
    const qty = Number(body?.quantity);
    if (!Number.isInteger(qty) || qty <= 0) throw new BadRequestException('La cantidad debe ser entera y mayor a 0.');
    const src = (await this.db.query(`SELECT i.stock_status FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id WHERE i.id = $1 AND w.company_id = $2`, [body?.inventory_id, companyId])).rows[0];
    if (!src) throw new NotFoundException('Existencia no encontrada.');
    if (src.stock_status !== 'available') throw new BadRequestException('Solo se mueve mercadería disponible (no reservada ni en cuarentena).');
    return this.storage.move(companyId, userId, { inventory_id: body.inventory_id, target_location_id: body.target_location_id, quantity: qty, target_status: 'available', movement_type: 'relocation', notes: body?.notes || 'Reubicación dentro de la bodega' });
  }
}
