import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, NotFoundException, Optional, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { AccountingService } from '../accounting/accounting.service';
import { Permissions } from '../auth/permissions.decorator';
import { DatabaseService } from '../database/database.service';

/*
 * Inventario reorganizado (2026-12-01, aprobado por el propietario).
 * Lee y escribe el mismo modelo que usan Recepción, Ventas, POS y la ficha del producto
 * (inventory + product_batches + stock_movements), para que todas las pantallas cuadren.
 *   - Existencias por producto (disponible, en tránsito, bloqueado, valor a costo, vencimientos).
 *   - Reposición: venta diaria, cobertura, plazo del proveedor y cantidad sugerida.
 *   - Kardex filtrable y valoración por bodega / categoría / producto (costo de cada lote).
 *   - Saldo inicial (a mano o desde Excel) y ajustes con motivo (baja con número de acta).
 * Las bodegas de tránsito, cuarentena, dañados y devoluciones no cuentan como disponibles.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_SELLABLE = `('transito','cuarentena','danada','devoluciones')`;
const NO_EXPIRY = '2099-12-31';
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const page = (q: any, def = 25) => {
  const size = Math.min(q?.all === '1' ? 5000 : 100, Math.max(10, Number(q?.pageSize) || def));
  const p = Math.max(1, Math.floor(Number(q?.page) || 1));
  return { size, p, offset: (p - 1) * size };
};

@Injectable()
export class InventoryAdminService {
  constructor(
    private readonly db: DatabaseService,
    @Optional() private readonly accounting?: AccountingService,
  ) {}

  /** Existencias por producto con su desglose. `$1` = empresa; filtro opcional de bodega en `$2`. */
  private stockCte(warehouseParam: string | null) {
    return `stock AS (
      SELECT b.product_id,
             COALESCE(SUM(i.quantity) FILTER (WHERE i.stock_status = 'available' AND COALESCE(w.operating_type, 'principal') NOT IN ${NOT_SELLABLE}), 0)::int available,
             COALESCE(SUM(i.quantity) FILTER (WHERE w.operating_type = 'transito'), 0)::int in_transit,
             COALESCE(SUM(i.quantity) FILTER (WHERE (i.stock_status <> 'available' OR w.operating_type IN ('cuarentena','danada','devoluciones')) AND COALESCE(w.operating_type, '') <> 'transito'), 0)::int blocked,
             COALESCE(SUM(i.quantity * COALESCE(b.unit_cost, 0)), 0)::numeric value,
             MIN(b.expiration_date) FILTER (WHERE b.expiration_date < DATE '2099-01-01') next_expiry,
             json_agg(json_build_object('warehouse', w.name, 'code', w.code, 'quantity', i.quantity, 'status', i.stock_status, 'type', w.operating_type) ORDER BY w.name) by_warehouse
      FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
      WHERE w.company_id = $1 AND i.quantity > 0 ${warehouseParam ? `AND w.id = ${warehouseParam}` : ''}
      GROUP BY b.product_id)`;
  }

  async overview(companyId: string, q: any) {
    const params: unknown[] = [companyId];
    let wh: string | null = null;
    if (q?.warehouse_id && UUID.test(q.warehouse_id)) { params.push(q.warehouse_id); wh = `$${params.length}`; }
    const row = (await this.db.query(
      `WITH ${this.stockCte(wh)}
       SELECT COALESCE(SUM(s.value), 0)::numeric value, COALESCE(SUM(s.available), 0)::int units,
              COUNT(*) FILTER (WHERE COALESCE(s.available, 0) > 0)::int with_stock,
              COUNT(*) FILTER (WHERE COALESCE(s.available, 0) <= 0)::int out_of_stock,
              COUNT(*) FILTER (WHERE COALESCE(s.available, 0) > 0 AND p.min_stock > 0 AND s.available < p.min_stock)::int low,
              COUNT(*) FILTER (WHERE s.next_expiry IS NOT NULL AND s.next_expiry <= CURRENT_DATE + 60 AND s.next_expiry >= CURRENT_DATE)::int expiring,
              COUNT(*) FILTER (WHERE s.next_expiry IS NOT NULL AND s.next_expiry < CURRENT_DATE)::int expired,
              COALESCE(SUM(s.in_transit), 0)::int in_transit
       FROM products p LEFT JOIN stock s ON s.product_id = p.id
       WHERE p.company_id = $1 AND p.archived_at IS NULL AND COALESCE(p.product_type, 'physical') <> 'service'
         AND (COALESCE(p.is_active, true) OR s.product_id IS NOT NULL)`,
      params,
    )).rows[0];
    return { ...row, value: Number(row.value) };
  }

  async warehouses(companyId: string) {
    return (await this.db.query(
      `SELECT w.id, w.name, w.code, w.operating_type, b.name branch,
              (SELECT s.id FROM storage_locations s WHERE s.warehouse_id = w.id AND s.company_id = w.company_id AND s.is_default AND s.status = 'active' LIMIT 1) default_location_id
       FROM warehouses w LEFT JOIN branches b ON b.id = w.branch_id
       WHERE w.company_id = $1 AND COALESCE(w.is_active, true) ORDER BY (w.operating_type = 'principal') DESC, w.name`,
      [companyId],
    )).rows;
  }

  async stock(companyId: string, q: any) {
    const { size, offset, p } = page(q);
    const params: unknown[] = [companyId];
    let wh: string | null = null;
    if (q?.warehouse_id && UUID.test(q.warehouse_id)) { params.push(q.warehouse_id); wh = `$${params.length}`; }
    const where = [`p.company_id = $1`, `p.archived_at IS NULL`, `COALESCE(p.product_type, 'physical') <> 'service'`, `(COALESCE(p.is_active, true) OR s.product_id IS NOT NULL)`];
    const search = String(q?.search ?? '').trim();
    if (search) {
      params.push(`%${search.toLowerCase()}%`);
      where.push(`(lower(p.name) LIKE $${params.length} OR lower(COALESCE(p.sku, '')) LIKE $${params.length} OR COALESCE(p.barcode, '') LIKE $${params.length})`);
    }
    if (q?.category_id && UUID.test(q.category_id)) { params.push(q.category_id); where.push(`p.category_id = $${params.length}`); }
    const state = String(q?.state ?? '');
    if (state === 'out') where.push('COALESCE(s.available, 0) <= 0');
    else if (state === 'low') where.push('COALESCE(s.available, 0) > 0 AND p.min_stock > 0 AND s.available < p.min_stock');
    else if (state === 'ok') where.push('COALESCE(s.available, 0) > 0 AND (COALESCE(p.min_stock, 0) = 0 OR s.available >= p.min_stock)');
    else if (state === 'expiring') where.push('s.next_expiry IS NOT NULL AND s.next_expiry <= CURRENT_DATE + 60');
    else if (state === 'with_stock') where.push('(COALESCE(s.available, 0) + COALESCE(s.blocked, 0) + COALESCE(s.in_transit, 0)) > 0');
    const order = q?.sort === 'value' ? 'COALESCE(s.value, 0) DESC' : q?.sort === 'available' ? 'COALESCE(s.available, 0) ASC' : 'lower(p.name)';
    const base = `WITH ${this.stockCte(wh)} SELECT %COLS% FROM products p LEFT JOIN stock s ON s.product_id = p.id LEFT JOIN product_categories c ON c.id = p.category_id WHERE ${where.join(' AND ')}`;
    const [rows, count] = await Promise.all([
      this.db.query(
        base.replace('%COLS%', `p.id, p.name, p.sku, p.barcode, c.name category, p.min_stock, COALESCE(p.sale_price, p.price, 0)::numeric net,
          COALESCE(s.available, 0) available, COALESCE(s.in_transit, 0) in_transit, COALESCE(s.blocked, 0) blocked, COALESCE(s.value, 0) value,
          to_char(s.next_expiry, 'YYYY-MM-DD') next_expiry, COALESCE(s.by_warehouse, '[]'::json) by_warehouse,
          (SELECT pm.id FROM product_media pm WHERE pm.product_id = p.id AND pm.company_id = p.company_id AND pm.is_primary AND pm.archived_at IS NULL LIMIT 1) photo_id`) +
          ` ORDER BY ${order} LIMIT ${size} OFFSET ${offset}`,
        params,
      ),
      this.db.query(base.replace('%COLS%', 'COUNT(*)::int n'), params),
    ]);
    return {
      items: rows.rows.map((r) => {
        const value = Number(r.value);
        const units = Number(r.available) + Number(r.blocked) + Number(r.in_transit);
        return { ...r, value, net: Number(r.net), min_stock: r.min_stock === null ? null : Number(r.min_stock), unit_cost: units ? r2(value / units) : null };
      }),
      total: count.rows[0].n,
      page: p,
      pageSize: size,
    };
  }

  /** Lotes de un producto por bodega (para ajustes). */
  async lots(companyId: string, productId: string) {
    return (await this.db.query(
      `SELECT i.id inventory_id, w.id warehouse_id, w.name warehouse, w.operating_type, b.id batch_id, b.batch_number, i.stock_status,
              i.quantity, b.unit_cost, to_char(b.expiration_date, 'YYYY-MM-DD') expiration_date
       FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
       WHERE w.company_id = $1 AND b.product_id = $2 AND i.quantity > 0
       ORDER BY w.name, b.expiration_date, b.created_at`,
      [companyId, productId],
    )).rows.map((r) => ({ ...r, unit_cost: r.unit_cost === null ? null : Number(r.unit_cost), expiration_date: r.expiration_date >= '2099' ? null : r.expiration_date }));
  }

  async reorder(companyId: string, q: any) {
    const { size, offset, p } = page(q);
    const days = [30, 60, 90].includes(Number(q?.days)) ? Number(q.days) : 30;
    const target = Math.min(180, Math.max(7, Number(q?.cover_days) || 30));
    const params: unknown[] = [companyId, days, target];
    const showAll = q?.show === 'all';
    const sql = `WITH ${this.stockCte(null)},
      sold AS (
        SELECT b.product_id, SUM(si.quantity)::numeric units
        FROM sales s JOIN sales_items si ON si.sale_id = s.id JOIN product_batches b ON b.id = si.batch_id
        WHERE s.company_id = $1 AND s.status <> 'cancelled' AND s.sale_date >= CURRENT_DATE - $2::int
        GROUP BY b.product_id),
      base AS (
        SELECT p.id, p.name, p.sku, c.name category, COALESCE(p.min_stock, 0) min_stock, COALESCE(s.available, 0) available, COALESCE(s.in_transit, 0) in_transit,
               COALESCE(sold.units, 0) sold, COALESCE(sold.units, 0) / $2::numeric daily,
               sup.supplier, sup.supplier_id, sup.quoted_unit_cost, sup.currency, sup.minimum_order_quantity,
               COALESCE(sup.lead_time_days, p.lead_time_days, 30) lead_days, (sup.lead_time_days IS NULL AND p.lead_time_days IS NULL) lead_assumed
        FROM products p
        LEFT JOIN stock s ON s.product_id = p.id
        LEFT JOIN sold ON sold.product_id = p.id
        LEFT JOIN product_categories c ON c.id = p.category_id
        LEFT JOIN LATERAL (
          SELECT su.name supplier, su.id supplier_id, ps.quoted_unit_cost, ps.currency, ps.minimum_order_quantity, ps.lead_time_days
          FROM product_suppliers ps JOIN suppliers su ON su.id = ps.supplier_id
          WHERE ps.product_id = p.id AND ps.company_id = p.company_id AND (ps.valid_until IS NULL OR ps.valid_until >= CURRENT_DATE)
          ORDER BY ps.is_preferred DESC, ps.valid_from DESC LIMIT 1) sup ON true
        WHERE p.company_id = $1 AND p.archived_at IS NULL AND COALESCE(p.is_active, true) AND COALESCE(p.product_type, 'physical') <> 'service'
          AND (COALESCE(p.min_stock, 0) > 0 OR sold.units > 0)),
      calc AS (
        SELECT *, CEIL(daily * lead_days + min_stock)::int reorder_point,
               GREATEST(0, CEIL(daily * (lead_days + $3::int) + min_stock - available - in_transit))::int need,
               CASE WHEN daily > 0 THEN FLOOR(available / daily)::int END cover
        FROM base)
      SELECT %COLS% FROM calc ${showAll ? '' : 'WHERE available + in_transit <= reorder_point AND need > 0'}`;
    const [rows, count] = await Promise.all([
      this.db.query(sql.replace('%COLS%', '*') + ` ORDER BY (available <= 0) DESC, cover NULLS LAST, name LIMIT ${size} OFFSET ${offset}`, params),
      this.db.query(sql.replace('%COLS%', 'COUNT(*)::int n'), params),
    ]);
    return {
      days,
      cover_days: target,
      items: rows.rows.map((r) => {
        const moq = r.minimum_order_quantity === null ? null : Number(r.minimum_order_quantity);
        const need = Number(r.need);
        const suggested = need > 0 && moq ? Math.ceil(need / moq) * moq : need;
        return {
          ...r,
          daily: r2(Number(r.daily)),
          sold: Number(r.sold),
          lead_days: Number(r.lead_days),
          quoted_unit_cost: r.quoted_unit_cost === null ? null : Number(r.quoted_unit_cost),
          minimum_order_quantity: moq,
          suggested,
          estimated_cost: r.quoted_unit_cost === null ? null : r2(suggested * Number(r.quoted_unit_cost)),
        };
      }),
      total: count.rows[0].n,
      page: p,
      pageSize: size,
    };
  }

  async kardex(companyId: string, q: any) {
    const { size, offset, p } = page(q, 25);
    const params: unknown[] = [companyId];
    const where = ['pr.company_id = $1'];
    if (q?.product_id && UUID.test(q.product_id)) { params.push(q.product_id); where.push(`pr.id = $${params.length}`); }
    if (q?.warehouse_id && UUID.test(q.warehouse_id)) { params.push(q.warehouse_id); where.push(`w.id = $${params.length}`); }
    if (['sale', 'return', 'adjustment', 'purchase', 'write_off', 'sample'].includes(q?.type)) { params.push(q.type); where.push(`sm.movement_type = $${params.length}`); }
    // Ajustes manuales: correcciones, bajas y muestras (no ventas, compras ni conteos).
    if (q?.kind === 'adjustments') where.push(`(sm.movement_type IN ('write_off', 'sample') OR sm.notes LIKE 'Ajuste:%')`);
    if (q?.direction === 'in') where.push('sm.quantity_change > 0');
    if (q?.direction === 'out') where.push('sm.quantity_change < 0');
    for (const [key, op] of [['from', '>='], ['to', '<']] as const) {
      if (q?.[key] && /^\d{4}-\d{2}-\d{2}$/.test(q[key])) {
        params.push(q[key]);
        where.push(`(sm.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Guayaquil')::date ${op} $${params.length}::date${key === 'to' ? ' + 1' : ''}`);
      }
    }
    const search = String(q?.search ?? '').trim();
    if (search) { params.push(`%${search.toLowerCase()}%`); where.push(`(lower(pr.name) LIKE $${params.length} OR lower(COALESCE(pr.sku,'')) LIKE $${params.length} OR lower(COALESCE(sm.notes,'')) LIKE $${params.length})`); }
    const from = `FROM stock_movements sm JOIN product_batches b ON b.id = sm.batch_id JOIN products pr ON pr.id = b.product_id
      LEFT JOIN inventory i ON i.id = sm.inventory_id LEFT JOIN warehouses w ON w.id = i.warehouse_id LEFT JOIN users u ON u.id = sm.created_by
      WHERE ${where.join(' AND ')}`;
    const [rows, count] = await Promise.all([
      this.db.query(
        `SELECT sm.id, sm.created_at AT TIME ZONE 'UTC' at, sm.movement_type, sm.quantity_change, sm.notes, pr.id product_id, pr.name product, pr.sku,
                w.name warehouse, b.batch_number, COALESCE(b.unit_cost, 0)::numeric unit_cost, u.full_name actor
         ${from} ORDER BY sm.created_at DESC, sm.id LIMIT ${size} OFFSET ${offset}`,
        params,
      ),
      this.db.query(
        `SELECT COUNT(*)::int n, COALESCE(SUM(sm.quantity_change) FILTER (WHERE sm.quantity_change > 0), 0)::int units_in,
                COALESCE(-SUM(sm.quantity_change) FILTER (WHERE sm.quantity_change < 0), 0)::int units_out ${from}`,
        params,
      ),
    ]);
    return {
      items: rows.rows.map((r) => ({ ...r, unit_cost: Number(r.unit_cost), value: r2(Number(r.unit_cost) * Number(r.quantity_change)) })),
      total: count.rows[0].n,
      units_in: count.rows[0].units_in,
      units_out: count.rows[0].units_out,
      page: p,
      pageSize: size,
    };
  }

  /**
   * Inventario valorizado a costo. Sin `date` (o con la fecha de hoy) es el stock actual.
   * Con `date` (AAAA-MM-DD, hora de Ecuador) se reconstruye el stock al cierre de ese día: existencias
   * de cada lote hoy menos los movimientos de kardex posteriores. Los traslados entre bodegas o
   * ubicaciones no cambian el total del lote, así que el total, las categorías y los productos son
   * exactos; el desglose por bodega solo se da para hoy.
   */
  async valuation(companyId: string, q: any) {
    const { size, offset, p } = page(q, 25);
    const today = (await this.db.query(`SELECT (now() AT TIME ZONE 'America/Guayaquil')::date::text d`)).rows[0].d as string;
    const raw = String(q?.date ?? '').trim();
    if (raw && (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) || new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) !== raw)) {
      throw new BadRequestException('Fecha de corte inválida (usa AAAA-MM-DD).');
    }
    if (raw && raw > today) throw new BadRequestException('La fecha de corte no puede ser futura.');
    const cutoff = raw && raw < today ? raw : null;
    const params: unknown[] = cutoff ? [companyId, cutoff] : [companyId];

    // Una fila por lote con sus unidades a la fecha (x.units) y su costo (x.unit_cost).
    const lots = cutoff
      ? `WITH cur AS (
           SELECT b.id batch_id, b.product_id, b.unit_cost, SUM(i.quantity)::int qty
           FROM product_batches b JOIN inventory i ON i.batch_id = b.id JOIN warehouses w ON w.id = i.warehouse_id
           WHERE w.company_id = $1 GROUP BY b.id),
         later AS (
           SELECT sm.batch_id, SUM(sm.quantity_change)::int chg FROM stock_movements sm JOIN cur ON cur.batch_id = sm.batch_id
           WHERE (sm.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Guayaquil')::date > $2::date GROUP BY sm.batch_id),
         x AS (SELECT cur.batch_id, cur.product_id, cur.unit_cost, cur.qty - COALESCE(later.chg, 0) units FROM cur LEFT JOIN later USING (batch_id))`
      : `WITH x AS (
           SELECT b.id batch_id, b.product_id, b.unit_cost, i.quantity units, i.warehouse_id
           FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
           WHERE w.company_id = $1)`;
    const base = `FROM x JOIN products pr ON pr.id = x.product_id LEFT JOIN product_categories c ON c.id = pr.category_id WHERE x.units > 0`;
    const val = `SUM(x.units * COALESCE(x.unit_cost, 0))::numeric`;
    const noCost = `COUNT(DISTINCT x.batch_id) FILTER (WHERE x.unit_cost IS NULL OR x.unit_cost = 0)::int`;
    const [byWarehouse, byCategory, products, count, totals] = await Promise.all([
      cutoff ? Promise.resolve({ rows: [] as any[] }) : this.db.query(
        `${lots} SELECT w.id, w.name, w.operating_type, SUM(x.units)::int units, ${val} value, COUNT(DISTINCT pr.id)::int products
         ${base.replace('WHERE', 'JOIN warehouses w ON w.id = x.warehouse_id WHERE')} GROUP BY w.id ORDER BY value DESC`, params),
      this.db.query(`${lots} SELECT COALESCE(c.name, 'Sin categoría') name, SUM(x.units)::int units, ${val} value, COUNT(DISTINCT pr.id)::int products ${base} GROUP BY 1 ORDER BY value DESC`, params),
      this.db.query(
        `${lots} SELECT pr.id, pr.name, pr.sku, COALESCE(c.name, 'Sin categoría') category, SUM(x.units)::int units, ${val} value,
                COUNT(DISTINCT x.batch_id)::int lots, ${noCost} without_cost
         ${base} GROUP BY pr.id, c.name ORDER BY value DESC, pr.name LIMIT ${size} OFFSET ${offset}`, params),
      this.db.query(`${lots} SELECT COUNT(DISTINCT pr.id)::int n ${base}`, params),
      this.db.query(`${lots} SELECT COALESCE(SUM(x.units), 0)::int units, COALESCE(${val}, 0) value, ${noCost} lots_without_cost ${base}`, params),
    ]);
    const num = (rows: any[]) => rows.map((r) => ({ ...r, value: r2(Number(r.value)) }));
    return {
      date: cutoff ?? today,
      is_today: !cutoff,
      totals: { ...totals.rows[0], value: r2(Number(totals.rows[0].value)) },
      by_warehouse: num(byWarehouse.rows),
      by_category: num(byCategory.rows),
      products: num(products.rows).map((r) => ({ ...r, unit_cost: r.units ? r2(r.value / r.units) : 0 })),
      total: count.rows[0].n,
      page: p,
      pageSize: size,
    };
  }

  // ─── Saldo inicial (a mano o desde Excel) ────────────────────────────────
  /**
   * Cada fila: producto (product_id o sku), bodega (warehouse_id, código o nombre), cantidad entera,
   * costo unitario, lote y vencimiento opcionales. `commit: false` solo revisa; `commit: true` registra
   * todas las filas válidas en una sola transacción (lote + existencia + movimiento de kardex).
   */
  async entries(companyId: string, userId: string, body: any) {
    const rows: any[] = Array.isArray(body?.rows) ? body.rows : [];
    if (!rows.length) throw new BadRequestException('No hay filas para registrar.');
    if (rows.length > 2000) throw new BadRequestException('Máximo 2000 filas por carga.');
    const note = String(body?.notes ?? '').trim().slice(0, 300) || 'Saldo inicial de inventario';
    const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
    const key = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
    const [products, warehouses] = await Promise.all([
      this.db.query(`SELECT id, upper(btrim(sku)) sku, name, product_type, archived_at, has_expiry FROM products WHERE company_id = $1`, [companyId]),
      this.warehouses(companyId),
    ]);
    const byId = new Map(products.rows.map((p) => [p.id, p]));
    const bySku = new Map(products.rows.filter((p) => p.sku).map((p) => [p.sku, p]));
    const whById = new Map(warehouses.map((w) => [w.id, w]));
    const whByKey = new Map<string, any>();
    for (const w of warehouses) { whByKey.set(key(w.code), w); whByKey.set(key(w.name), w); }
    const defaultWh = warehouses.find((w) => w.operating_type === 'principal' && w.default_location_id) ?? warehouses.find((w) => w.default_location_id);

    const parseDate = (v: unknown) => {
      const s = text(v, 20);
      if (!s) return null;
      let iso: string | null = null;
      let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (m) iso = `${m[1]}-${m[2]}-${m[3]}`;
      m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
      if (m) iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      // Fecha real (descarta 31/02, mes 13…).
      const d = iso ? new Date(`${iso}T12:00:00Z`) : null;
      if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return 'invalid';
      return iso;
    };

    const result = rows.map((raw, index) => {
      const errors: string[] = [];
      const warnings: string[] = [];
      const line = Number(raw?.__row) || index + 1;
      const product = raw?.product_id && UUID.test(raw.product_id) ? byId.get(raw.product_id) : bySku.get(text(raw?.sku, 80).toUpperCase());
      if (!product) errors.push(raw?.sku ? `No existe un producto con SKU «${text(raw.sku, 80)}».` : 'Falta el producto.');
      else if (product.archived_at) errors.push('El producto está archivado.');
      else if (product.product_type === 'service') errors.push('Los servicios no llevan inventario.');
      const whRaw = text(raw?.warehouse_id ?? raw?.warehouse, 120);
      const wh = whRaw ? (UUID.test(whRaw) ? whById.get(whRaw) : whByKey.get(key(whRaw))) : defaultWh;
      if (!wh) errors.push(whRaw ? `No existe la bodega «${whRaw}».` : 'No hay una bodega principal configurada.');
      else if (!wh.default_location_id) errors.push(`La bodega «${wh.name}» no tiene ubicación predeterminada (Bodega → Bodegas y ubicaciones).`);
      else if (['transito', 'cuarentena', 'danada', 'devoluciones'].includes(wh.operating_type)) warnings.push(`«${wh.name}» no es bodega de venta: este stock no estará disponible en el POS.`);
      const qty = Number(String(raw?.quantity ?? '').replace(',', '.'));
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) errors.push('La cantidad debe ser un número entero mayor a 0.');
      const costRaw = String(raw?.unit_cost ?? '').replace(/[$\s]/g, '').replace(',', '.');
      const cost = costRaw === '' ? NaN : Number(costRaw);
      if (!Number.isFinite(cost) || cost < 0) errors.push('Escribe el costo unitario (sin IVA).');
      else if (cost === 0) warnings.push('Costo 0: el inventario quedará valorizado en 0.');
      const expiry = parseDate(raw?.expiration_date);
      if (expiry === 'invalid') errors.push('Fecha de vencimiento no válida (usa AAAA-MM-DD o DD/MM/AAAA).');
      // Solo los productos que vencen llevan fecha (D45); en los demás se ignora.
      if (product?.has_expiry && !expiry) errors.push(`${product.name} vence: escribe su fecha de vencimiento.`);
      if (product && !product.has_expiry && expiry && expiry !== 'invalid') warnings.push('Este producto no vence: la fecha se ignora.');
      const batch = text(raw?.batch_number, 60);
      return {
        row: line, sku: product?.sku ?? text(raw?.sku, 80), product: product?.name ?? null, product_id: product?.id ?? null, has_expiry: product ? Boolean(product.has_expiry) : null,
        warehouse: wh?.name ?? null, warehouse_id: wh?.id ?? null, location_id: wh?.default_location_id ?? null,
        quantity: Number.isFinite(qty) ? qty : null, unit_cost: Number.isFinite(cost) ? r2(cost) : null, value: Number.isFinite(qty) && Number.isFinite(cost) ? r2(qty * cost) : null,
        batch_number: batch || null, expiration_date: product?.has_expiry && expiry && expiry !== 'invalid' ? expiry : null,
        action: errors.length ? 'error' : 'ok', errors, warnings,
      };
    });
    const valid = result.filter((r) => r.action === 'ok');
    const summary = { total: result.length, valid: valid.length, errors: result.length - valid.length, units: valid.reduce((t, r) => t + (r.quantity ?? 0), 0), value: r2(valid.reduce((t, r) => t + (r.value ?? 0), 0)) };
    if (body?.commit !== true) return { summary, rows: result };
    if (!valid.length) throw new BadRequestException('No hay filas válidas para registrar.');

    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      for (const r of valid) {
        const batch = (await client.query(
          `INSERT INTO product_batches(product_id, batch_number, unit_cost, expiration_date) VALUES ($1, $2, $3, $4) RETURNING id`,
          [r.product_id, r.batch_number || `INI-${stamp}-${String(r.sku || 'P').slice(0, 20)}`, r.unit_cost, r.expiration_date || NO_EXPIRY],
        )).rows[0];
        const code = (await client.query('SELECT code FROM storage_locations WHERE id = $1', [r.location_id])).rows[0]?.code ?? null;
        const inv = (await client.query(
          `INSERT INTO inventory(batch_id, warehouse_id, storage_location_id, stock_status, quantity, bin_location) VALUES ($1, $2, $3, 'available', $4, $5)
           ON CONFLICT (batch_id, warehouse_id, storage_location_id, stock_status) DO UPDATE SET quantity = inventory.quantity + EXCLUDED.quantity, last_updated = CURRENT_TIMESTAMP
           RETURNING id`,
          [batch.id, r.warehouse_id, r.location_id, r.quantity, code],
        )).rows[0];
        const opening = (await client.query(
          `INSERT INTO stock_movements(inventory_id, batch_id, movement_type, quantity_change, notes, created_by) VALUES ($1, $2, 'adjustment', $3, $4, $5) RETURNING id`,
          [inv.id, batch.id, r.quantity, `Saldo inicial · ${note}`, userId],
        )).rows[0];
        // Asiento D73: Inventario contra Patrimonio.
        await this.accounting?.recordStockMovement(client, companyId, opening.id, 'opening', userId);
      }
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'inv.opening', 'inventory', NULL, 200, $3::jsonb)`,
        [companyId, userId, JSON.stringify({ rows: valid.length, units: summary.units, value: summary.value, notes: note })],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { summary, registered: valid.length };
  }

  // ─── Conteo físico ───────────────────────────────────────────────────────
  /** Hoja de conteo de una bodega: cada lote con su cantidad en el sistema. */
  async countSheet(companyId: string, warehouseId: string) {
    const wh = (await this.db.query('SELECT id, name FROM warehouses WHERE id = $1 AND company_id = $2', [warehouseId, companyId])).rows[0];
    if (!wh) throw new NotFoundException('Bodega no encontrada.');
    const rows = (await this.db.query(
      `SELECT i.id inventory_id, p.id product_id, p.name product, p.sku, p.barcode, c.name category, b.batch_number, to_char(b.expiration_date, 'YYYY-MM-DD') expiration_date,
              i.stock_status, i.quantity system_quantity, COALESCE(b.unit_cost, 0)::numeric unit_cost, i.bin_location
       FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id LEFT JOIN product_categories c ON c.id = p.category_id
       WHERE i.warehouse_id = $1 AND p.company_id = $2 AND i.quantity > 0
       ORDER BY c.name NULLS LAST, p.name, b.expiration_date`,
      [warehouseId, companyId],
    )).rows;
    return { warehouse: wh, lines: rows.map((r) => ({ ...r, unit_cost: Number(r.unit_cost), expiration_date: r.expiration_date >= '2099' ? null : r.expiration_date })) };
  }

  /**
   * Cierra un conteo: compara lo contado con el sistema y, al confirmar, registra cada diferencia
   * como ajuste (sobrante o faltante) en el kardex con la referencia del conteo.
   */
  async reconcileCount(companyId: string, userId: string, body: any) {
    if (!UUID.test(String(body?.warehouse_id ?? ''))) throw new BadRequestException('Elige la bodega contada.');
    const lines: any[] = Array.isArray(body?.lines) ? body.lines : [];
    const counted = new Map<string, number>();
    for (const l of lines) {
      if (!UUID.test(String(l?.inventory_id ?? ''))) continue;
      if (l.counted === '' || l.counted === null || l.counted === undefined) continue;
      const n = Number(l.counted);
      if (!Number.isInteger(n) || n < 0) throw new BadRequestException('Las cantidades contadas deben ser números enteros desde 0.');
      counted.set(l.inventory_id, n);
    }
    if (!counted.size) throw new BadRequestException('No hay cantidades contadas.');
    const sheet = await this.countSheet(companyId, body.warehouse_id);
    const diffs = sheet.lines
      .filter((l) => counted.has(l.inventory_id))
      .map((l) => ({ ...l, counted: counted.get(l.inventory_id)!, difference: counted.get(l.inventory_id)! - Number(l.system_quantity) }))
      .filter((l) => l.difference !== 0);
    const summary = {
      counted_lines: counted.size,
      lines_total: sheet.lines.length,
      differences: diffs.length,
      surplus_units: diffs.filter((d) => d.difference > 0).reduce((t, d) => t + d.difference, 0),
      missing_units: diffs.filter((d) => d.difference < 0).reduce((t, d) => t - d.difference, 0),
      value: r2(diffs.reduce((t, d) => t + d.difference * d.unit_cost, 0)),
    };
    if (body?.commit !== true) return { summary, differences: diffs };
    const reference = String(body?.reference ?? '').trim().slice(0, 40) || `Conteo ${new Date().toISOString().slice(0, 10)}`;
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      for (const d of diffs) {
        const row = (await client.query('SELECT quantity, batch_id FROM inventory WHERE id = $1 FOR UPDATE', [d.inventory_id])).rows[0];
        // Si hubo movimientos mientras se contaba, la diferencia se recalcula sobre lo que hay ahora.
        const change = d.counted - Number(row.quantity);
        if (change === 0) continue;
        await client.query('UPDATE inventory SET quantity = $2, last_updated = CURRENT_TIMESTAMP WHERE id = $1', [d.inventory_id, d.counted]);
        const counted = (await client.query(
          `INSERT INTO stock_movements(inventory_id, batch_id, movement_type, quantity_change, notes, created_by) VALUES ($1, $2, 'adjustment', $3, $4, $5) RETURNING id`,
          [d.inventory_id, row.batch_id, change, `Conteo físico · ${change > 0 ? 'sobrante' : 'faltante'} · ${reference} · ${sheet.warehouse.name}`, userId],
        )).rows[0];
        // Asiento D73: sobrante a otros ingresos, faltante a pérdidas.
        await this.accounting?.recordStockMovement(client, companyId, counted.id, 'count', userId);
      }
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'inv.count', 'inventory', $3, 200, $4::jsonb)`,
        [companyId, userId, body.warehouse_id, JSON.stringify({ reference, ...summary })],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { summary, applied: diffs.length, reference };
  }

  // ─── Ajustes con motivo ──────────────────────────────────────────────────
  /**
   * Ajuste sobre un lote en una bodega. Tipos: corrección (+/−), baja por daño o pérdida (−, exige
   * número de acta) y muestra comercial (−). No deja existencias negativas.
   */
  async adjust(companyId: string, userId: string, body: any) {
    const type = ['adjustment', 'write_off', 'sample'].includes(body?.type) ? body.type : null;
    if (!type) throw new BadRequestException('Elige el tipo de ajuste.');
    if (!UUID.test(String(body?.inventory_id ?? ''))) throw new BadRequestException('Elige el lote y la bodega.');
    const change = Number(body?.quantity_change);
    if (!Number.isInteger(change) || change === 0) throw new BadRequestException('La cantidad debe ser un número entero distinto de 0.');
    if (type !== 'adjustment' && change > 0) throw new BadRequestException('Las bajas y muestras solo restan unidades.');
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 5) throw new BadRequestException('Explica el motivo del ajuste (mínimo 5 caracteres).');
    const act = String(body?.document ?? '').trim().slice(0, 60);
    if (type === 'write_off' && !act) throw new BadRequestException('La baja por daño o pérdida necesita el número de acta de baja.');
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const row = (await client.query(
        `SELECT i.id, i.quantity, i.batch_id, b.product_id, b.unit_cost FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
         WHERE i.id = $1 AND w.company_id = $2 FOR UPDATE OF i`,
        [body.inventory_id, companyId],
      )).rows[0];
      if (!row) throw new NotFoundException('Lote no encontrado en esta empresa.');
      const next = Number(row.quantity) + change;
      if (next < 0) throw new ConflictException(`Solo hay ${row.quantity} unidades en ese lote.`);
      await client.query('UPDATE inventory SET quantity = $2, last_updated = CURRENT_TIMESTAMP WHERE id = $1', [row.id, next]);
      const label = type === 'write_off' ? 'Baja por daño o pérdida' : type === 'sample' ? 'Muestra comercial' : change > 0 ? 'Ajuste: sobrante' : 'Ajuste: faltante';
      const notes = `${label} · ${reason}${act ? ` · Acta N.º ${act}` : ''}`;
      const movement = (await client.query(
        `INSERT INTO stock_movements(inventory_id, batch_id, movement_type, quantity_change, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [row.id, row.batch_id, type, change, notes, userId],
      )).rows[0];
      // Asiento D73 según el tipo: corrección (sobrante/faltante), baja o muestra comercial.
      await this.accounting?.recordStockMovement(client, companyId, movement.id, type === 'write_off' ? 'write_off' : type === 'sample' ? 'sample' : 'adjust', userId);
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'inv.adjust', 'inventory', $3, 200, $4::jsonb)`,
        [companyId, userId, row.id, JSON.stringify({ type, change, before: Number(row.quantity), after: next, reason, document: act || null, value: r2(change * Number(row.unit_cost ?? 0)) })],
      );
      await client.query('COMMIT');
      return { id: movement.id, quantity: next, value: r2(change * Number(row.unit_cost ?? 0)) };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

@Controller('api/inventory-admin')
export class InventoryAdminController {
  constructor(private readonly service: InventoryAdminService) {}

  @Get('overview') @Permissions('inventory.read')
  overview(@Req() req: any, @Query() q: unknown) { return this.service.overview(req.user.company_id, q); }

  @Get('warehouses') @Permissions('inventory.read')
  warehouses(@Req() req: any) { return this.service.warehouses(req.user.company_id); }

  @Get('stock') @Permissions('inventory.read')
  stock(@Req() req: any, @Query() q: unknown) { return this.service.stock(req.user.company_id, q); }

  @Get('stock/:productId/lots') @Permissions('inventory.read')
  lots(@Req() req: any, @Param('productId', ParseUUIDPipe) productId: string) { return this.service.lots(req.user.company_id, productId); }

  @Get('reorder') @Permissions('inventory.read')
  reorder(@Req() req: any, @Query() q: unknown) { return this.service.reorder(req.user.company_id, q); }

  @Get('kardex') @Permissions('inventory.read')
  kardex(@Req() req: any, @Query() q: unknown) { return this.service.kardex(req.user.company_id, q); }

  @Get('valuation') @Permissions('inventory.read')
  valuation(@Req() req: any, @Query() q: unknown) { return this.service.valuation(req.user.company_id, q); }

  @Post('entries') @Permissions('inventory.adjust')
  entries(@Req() req: any, @Body() body: unknown) { return this.service.entries(req.user.company_id, req.user.sub, body); }

  @Get('count-sheet/:warehouseId') @Permissions('inventory.read')
  countSheet(@Req() req: any, @Param('warehouseId', ParseUUIDPipe) warehouseId: string) { return this.service.countSheet(req.user.company_id, warehouseId); }

  @Post('counts') @Permissions('inventory.adjust')
  reconcile(@Req() req: any, @Body() body: unknown) { return this.service.reconcileCount(req.user.company_id, req.user.sub, body); }

  @Post('adjustments') @Permissions('inventory.adjust')
  adjust(@Req() req: any, @Body() body: unknown) { return this.service.adjust(req.user.company_id, req.user.sub, body); }
}
