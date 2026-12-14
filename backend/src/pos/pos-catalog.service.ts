import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { PosActor } from './pos.repository';
import { PosPolicyService } from './pos-policy.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const like = (text: string) => `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
/** Igual que los identificadores guardados en product_identifiers.normalized_value. */
const normalizeCode = (text: string) => text.normalize('NFKC').toUpperCase().replace(/[\s-]/g, '');

interface CatalogFilters {
  q?: string;
  parentId?: string;
  ids?: string[];
  brand?: string;
  category?: string;
  inStock?: boolean;
  inactive?: boolean;
  /** Botones rápidos del modo táctil (D56). */
  quick?: boolean;
  limit: number;
  offset?: number;
}

/**
 * Buscador del POS (D48–D49). Una sola consulta sirve para la búsqueda rápida, la avanzada,
 * las variantes de un producto y la ficha:
 *  - Exactos primero: código de barras, SKU, códigos adicionales del producto (código alterno,
 *    referencia del fabricante o del proveedor, código anterior) y serie o IMEI en stock.
 *  - Texto: cada palabra debe aparecer en el nombre, marca, categoría, referencia, SKU o códigos.
 *  - Stock disponible en la sucursal de la caja; costo promedio solo con pos.margin.
 *  - needs_serial: producto con series registradas en la sucursal → se vende escaneando cada serie.
 */
@Injectable()
export class PosCatalogService {
  constructor(
    private readonly db: DatabaseService,
    private readonly policy: PosPolicyService,
  ) {}

  private async branchOf(actor: PosActor) {
    const r = await this.db.query(
      `SELECT branch_id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open'`,
      [actor.companyId, actor.userId],
    );
    return (r.rows[0]?.branch_id as string | undefined) ?? actor.branchScope;
  }

  private async rows(actor: PosActor, f: CatalogFilters) {
    const branchId = await this.branchOf(actor);
    const canMargin = await this.policy.hasPermission(actor, 'pos.margin');
    const params: unknown[] = [actor.companyId, branchId, canMargin];
    const p = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    const where: string[] = ['p.company_id = $1', 'p.archived_at IS NULL'];
    if (!f.inactive) where.push('COALESCE(p.is_active, true)');
    let exact = 'false';
    let serialJoin = 'LEFT JOIN LATERAL (SELECT NULL::text serial_number) ser ON true';
    let presentationMatch = 'NULL::uuid';
    const q = String(f.q ?? '').trim().slice(0, 120);
    if (q) {
      const raw = p(q.toLowerCase());
      const code = p(normalizeCode(q));
      // Serie o IMEI disponible en la sucursal de la caja.
      serialJoin = `LEFT JOIN LATERAL (
          SELECT s.serial_number FROM inventory_unit_serials s
          JOIN inventory i ON i.id = s.inventory_id JOIN warehouses w ON w.id = i.warehouse_id
          WHERE s.company_id = p.company_id AND s.product_id = p.id AND s.status = 'in_stock' AND lower(s.serial_number) = ${raw}
            AND w.type = 'physical' AND ($2::uuid IS NULL OR w.branch_id = $2) LIMIT 1
        ) ser ON true`;
      // Código de barras de una presentación (caja, paquete) (D54): el producto con esa presentación elegida.
      presentationMatch = `(SELECT pp.id FROM product_presentations pp WHERE pp.product_id = p.id AND pp.company_id = p.company_id AND pp.is_active AND lower(pp.barcode) = ${raw} LIMIT 1)`;
      exact = `COALESCE(lower(p.barcode) = ${raw} OR lower(p.sku) = ${raw} OR ser.serial_number IS NOT NULL OR ${presentationMatch} IS NOT NULL
        OR EXISTS (SELECT 1 FROM product_identifiers pi WHERE pi.company_id = p.company_id AND pi.product_id = p.id AND pi.normalized_value = ${code}), false)`;
      const words = q.split(/\s+/).filter(Boolean).slice(0, 6);
      const text = words.map((w) => {
        const pattern = p(like(w));
        return `(CONCAT_WS(' ', p.name, p.commercial_name, p.sku, p.barcode, p.reference, pb.name, p.brand, pc.name, p.category) ILIKE ${pattern}
          OR EXISTS (SELECT 1 FROM product_identifiers pi WHERE pi.company_id = p.company_id AND pi.product_id = p.id AND pi.value ILIKE ${pattern}))`;
      });
      where.push(`(${exact} OR (${text.join(' AND ')}))`);
    }
    if (f.parentId) where.push(`p.parent_product_id = ${p(f.parentId)}`);
    if (f.ids?.length) where.push(`p.id = ANY(${p(f.ids)}::uuid[])`);
    if (f.brand) where.push(`COALESCE(pb.name, p.brand) = ${p(f.brand)}`);
    if (f.category) where.push(`COALESCE(pc.name, p.category) = ${p(f.category)}`);
    if (f.quick) where.push('p.pos_quick');
    if (f.inStock) where.push('COALESCE(stock.available, 0) - COALESCE(held.q, 0) > 0');
    const sql = `
      SELECT p.id, p.name, p.sku, p.barcode, p.reference, COALESCE(pb.name, p.brand) brand, COALESCE(pc.name, p.category) category,
             COALESCE(p.sale_price, p.price, 0)::numeric sale_price, p.iva_rate, COALESCE(p.is_active, true) is_active, p.parent_product_id,
             -- D91: un servicio (revisión, mano de obra) no tiene stock: siempre se puede vender.
             CASE WHEN p.product_type = 'service' THEN 1000000 ELSE GREATEST(COALESCE(stock.available, 0) - COALESCE(held.q, 0), 0) END::float available,
             COALESCE(held.q, 0)::float reserved, (p.product_type = 'service') is_service,
             p.allows_decimals, p.measure_unit, p.warranty_months,
             COALESCE((SELECT json_agg(json_build_object('id', pp.id, 'name', pp.name, 'factor', pp.factor, 'barcode', pp.barcode, 'sale_price', pp.sale_price) ORDER BY pp.sort_order, pp.factor)
                       FROM product_presentations pp WHERE pp.product_id = p.id AND pp.company_id = p.company_id AND pp.is_active), '[]') presentations,
             ${presentationMatch} presentation_id,
             CASE WHEN $3 THEN COALESCE(stock.avg_cost, p.cost_price) END unit_cost,
             (SELECT pm.id FROM product_media pm WHERE pm.product_id = p.id AND pm.company_id = p.company_id AND pm.is_primary AND pm.archived_at IS NULL LIMIT 1) photo_id,
             (SELECT COUNT(*)::int FROM products v WHERE v.parent_product_id = p.id AND v.company_id = p.company_id AND v.archived_at IS NULL AND COALESCE(v.is_active, true)) variant_count,
             (SELECT string_agg(av.value #>> '{}', ' / ' ORDER BY d.sort_order, d.name) FROM product_attribute_values av
                JOIN product_attribute_definitions d ON d.id = av.definition_id
               WHERE av.product_id = p.id AND av.company_id = p.company_id AND p.parent_product_id IS NOT NULL AND COALESCE(av.value #>> '{}', '') <> '') variant_label,
             (p.tracking_type IN ('serial', 'lot_and_serial') AND EXISTS (
                SELECT 1 FROM inventory_unit_serials s JOIN inventory i ON i.id = s.inventory_id JOIN warehouses w ON w.id = i.warehouse_id
                WHERE s.company_id = p.company_id AND s.product_id = p.id AND s.status = 'in_stock' AND w.type = 'physical'
                  AND ($2::uuid IS NULL OR w.branch_id = $2))) needs_serial,
             ser.serial_number serial,
             ${exact} exact_match
      FROM products p
      LEFT JOIN product_brands pb ON pb.id = p.brand_id
      LEFT JOIN product_categories pc ON pc.id = p.category_id
      LEFT JOIN LATERAL (
        SELECT SUM(i.quantity) available, SUM(i.quantity * b.unit_cost) / NULLIF(SUM(i.quantity), 0) avg_cost FROM inventory i
        JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
        JOIN storage_locations l ON l.id = i.storage_location_id
        WHERE b.product_id = p.id AND w.company_id = $1 AND w.type = 'physical' AND ($2::uuid IS NULL OR w.branch_id = $2)
          AND i.stock_status = 'available' AND l.status = 'active' AND i.quantity > 0
      ) stock ON true
      -- Apartado por ventas en espera vigentes (D53): no está libre para otro cliente.
      LEFT JOIN LATERAL (
        SELECT SUM(hi.quantity) q FROM pos_held_sale_items hi JOIN pos_held_sales h ON h.id = hi.held_sale_id
        WHERE hi.product_id = p.id AND h.company_id = $1 AND ($2::uuid IS NULL OR h.branch_id = $2) AND h.reserves_stock
          AND h.status IN ('held', 'resumed') AND h.expires_at > now()
      ) held ON true
      ${serialJoin}
      WHERE ${where.join(' AND ')}
      ORDER BY exact_match DESC, (COALESCE(stock.available, 0) - COALESCE(held.q, 0) > 0) DESC, p.name
      LIMIT ${p(f.limit)} OFFSET ${p(f.offset ?? 0)}`;
    return (await this.db.query(sql, params)).rows.map((row) => ({
      ...row,
      sale_price: Number(row.sale_price),
      iva_rate: Number(row.iva_rate),
      presentations: (row.presentations ?? []).map((x: any) => ({ ...x, factor: Number(x.factor), sale_price: x.sale_price === null ? null : Number(x.sale_price) })),
      unit_cost: row.unit_cost === null || row.unit_cost === undefined ? undefined : Math.round(Number(row.unit_cost) * 10000) / 10000,
    }));
  }

  /**
   * Catálogo para vender sin conexión (D61): productos activos de la sucursal con precio público, IVA,
   * presentaciones y stock, más sus códigos adicionales (para el lector). Nunca lleva costos: queda en el equipo.
   */
  async offlineCatalog(actor: PosActor) {
    const [products, codes] = await Promise.all([
      this.rows(actor, { limit: 20000 }),
      this.db.query(
        `SELECT pi.product_id, pi.normalized_value code FROM product_identifiers pi JOIN products p ON p.id = pi.product_id
         WHERE pi.company_id = $1 AND p.archived_at IS NULL AND COALESCE(p.is_active, true) AND pi.normalized_value IS NOT NULL`,
        [actor.companyId],
      ),
    ]);
    return {
      generated_at: new Date().toISOString(),
      products: products.map((row: any) => {
        const p = { ...row };
        for (const key of ['unit_cost', 'exact_match', 'serial', 'presentation_id']) delete p[key];
        return p;
      }),
      codes: codes.rows,
    };
  }

  /** Búsqueda rápida (lector o texto): 30 resultados, exactos primero. */
  async catalog(actor: PosActor, query: string) {
    const q = String(query ?? '').trim();
    if (!q) return [];
    const scale = await this.scaleCode(actor, q);
    if (scale) return scale;
    return this.rows(actor, { q, limit: 30 });
  }

  /**
   * Etiqueta de balanza (D54): EAN-13 «PP CCCCC VVVVV D» con el prefijo de la empresa, el PLU del
   * producto y el peso en gramos (o el importe en centavos, IVA incluido). Devuelve el producto con
   * la cantidad que trae la etiqueta, o null si el código no es de balanza.
   */
  private async scaleCode(actor: PosActor, q: string) {
    if (!/^2\d{12}$/.test(q)) return null;
    const settings = await this.policy.settings(actor.companyId);
    if (!settings.scale_enabled || !q.startsWith(settings.scale_prefix)) return null;
    const plu = q.slice(2, 7).replace(/^0+/, '') || '0';
    const value = Number(q.slice(7, 12));
    const id = (await this.db.query(
      `SELECT id FROM products WHERE company_id = $1 AND archived_at IS NULL AND (scale_plu = $2 OR ltrim(scale_plu, '0') = $2) LIMIT 1`,
      [actor.companyId, plu],
    )).rows[0]?.id;
    if (!id) throw new NotFoundException(`La etiqueta de balanza tiene el PLU ${plu}, que no está asignado a ningún producto.`);
    const [row] = await this.rows(actor, { ids: [id], limit: 1, inactive: true });
    if (!row) return [];
    const priceWithTax = row.sale_price * (1 + row.iva_rate / 100);
    const quantity = settings.scale_mode === 'weight'
      ? value / 1000
      : priceWithTax > 0 ? Math.round((value / 100 / priceWithTax) * 1000) / 1000 : 0;
    if (!(quantity > 0)) throw new BadRequestException('La etiqueta de balanza no trae una cantidad válida.');
    return [{ ...row, exact_match: true, scale_quantity: quantity, scale_amount: settings.scale_mode === 'price' ? value / 100 : null }];
  }

  /** Productos por id (cotización que pasa a la caja, D55). */
  byIds(actor: PosActor, ids: string[]) {
    const clean = [...new Set(ids.filter((id) => UUID.test(id)))];
    return clean.length ? this.rows(actor, { ids: clean, limit: clean.length, inactive: true }) : Promise.resolve([]);
  }

  /** Más vendidos de la sucursal en los últimos 30 días (modo táctil, D57), en orden de unidades. */
  async frequent(actor: PosActor) {
    const branchId = await this.branchOf(actor);
    const top = (await this.db.query(
      `SELECT b.product_id FROM sales_items si JOIN sales s ON s.id = si.sale_id JOIN product_batches b ON b.id = si.batch_id
       WHERE s.company_id = $1 AND s.branch_id = $2 AND s.status = 'completed' AND s.created_at >= now() - INTERVAL '30 days'
       GROUP BY b.product_id ORDER BY SUM(si.quantity) DESC LIMIT 24`,
      [actor.companyId, branchId],
    )).rows.map((r: { product_id: string }) => r.product_id);
    if (!top.length) return [];
    const rows = await this.rows(actor, { ids: top, limit: top.length });
    return top.map((id: string) => rows.find((r: { id: string }) => r.id === id)).filter(Boolean);
  }

  /** Productos marcados como botón rápido para el modo táctil (D56). */
  quick(actor: PosActor) {
    return this.rows(actor, { quick: true, limit: 60 });
  }

  /** Stock disponible del producto en cada bodega física de la empresa (D55: vender desde otra bodega). */
  async warehouses(actor: PosActor, productId: string) {
    if (!UUID.test(productId)) throw new BadRequestException('El producto no es válido.');
    const branchId = await this.branchOf(actor);
    return (await this.db.query(
      `SELECT w.id warehouse_id, w.name warehouse, br.id branch_id, br.name branch, (w.branch_id = $3) here, SUM(i.quantity)::float quantity
       FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
       JOIN branches br ON br.id = w.branch_id JOIN storage_locations l ON l.id = i.storage_location_id
       WHERE b.product_id = $1 AND w.company_id = $2 AND w.type = 'physical' AND i.stock_status = 'available' AND l.status = 'active' AND i.quantity > 0
       GROUP BY w.id, w.name, br.id, br.name, w.branch_id ORDER BY (w.branch_id = $3) DESC, quantity DESC`,
      [productId, actor.companyId, branchId],
    )).rows;
  }

  /** Búsqueda avanzada: filtros por marca y categoría, solo con stock, e inactivos (marcados). */
  async advanced(actor: PosActor, query: Record<string, string | undefined>) {
    const page = Math.max(1, Number(query.page) || 1);
    const items = await this.rows(actor, {
      q: query.q,
      brand: query.brand || undefined,
      category: query.category || undefined,
      inStock: query.in_stock === 'true',
      inactive: query.inactive === 'true',
      limit: 51,
      offset: (page - 1) * 50,
    });
    return { items: items.slice(0, 50), page, has_more: items.length > 50 };
  }

  /** Marcas y categorías con productos, para los filtros de la búsqueda avanzada. */
  async filters(actor: PosActor) {
    const [brands, categories] = await Promise.all([
      this.db.query(
        `SELECT DISTINCT COALESCE(pb.name, p.brand) name FROM products p LEFT JOIN product_brands pb ON pb.id = p.brand_id
         WHERE p.company_id = $1 AND p.archived_at IS NULL AND COALESCE(pb.name, p.brand) IS NOT NULL AND COALESCE(pb.name, p.brand) <> '' ORDER BY 1`,
        [actor.companyId],
      ),
      this.db.query(
        `SELECT DISTINCT COALESCE(pc.name, p.category) name FROM products p LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE p.company_id = $1 AND p.archived_at IS NULL AND COALESCE(pc.name, p.category) IS NOT NULL AND COALESCE(pc.name, p.category) <> '' ORDER BY 1`,
        [actor.companyId],
      ),
    ]);
    return { brands: brands.rows.map((r) => r.name as string), categories: categories.rows.map((r) => r.name as string) };
  }

  /** Variantes activas de un producto padre (talla, color, capacidad…). */
  variants(actor: PosActor, parentId: string) {
    if (!UUID.test(parentId)) throw new BadRequestException('El producto no es válido.');
    return this.rows(actor, { parentId, limit: 100 });
  }

  /**
   * Ficha rápida de un producto en la caja (D48): foto, descripción, stock por bodega y ubicación
   * en la sucursal de la caja y lo que hay en las demás sucursales. El costo, solo con pos.margin.
   */
  async product(actor: PosActor, productId: string) {
    if (!UUID.test(productId)) throw new BadRequestException('El producto no es válido.');
    const branchId = await this.branchOf(actor);
    const canMargin = await this.policy.hasPermission(actor, 'pos.margin');
    const p = (await this.db.query(
      `SELECT p.id, p.name, p.sku, p.barcode, p.reference, COALESCE(pc.name, p.category) category, COALESCE(pb.name, p.brand) brand,
              COALESCE(p.short_description, p.description) description, p.has_expiry, p.tracking_type, COALESCE(p.is_active, true) is_active,
              COALESCE(p.sale_price, p.price, 0)::numeric sale_price, p.iva_rate, p.cost_price,
              COALESCE((SELECT json_agg(m.id ORDER BY m.is_primary DESC, m.sort_order) FROM product_media m
                        WHERE m.product_id = p.id AND m.company_id = p.company_id AND m.archived_at IS NULL), '[]') photos,
              COALESCE((SELECT json_agg(json_build_object('type', pi.identifier_type, 'value', pi.value) ORDER BY pi.is_primary DESC, pi.created_at)
                        FROM product_identifiers pi WHERE pi.product_id = p.id AND pi.company_id = p.company_id), '[]') codes
       FROM products p LEFT JOIN product_brands pb ON pb.id = p.brand_id LEFT JOIN product_categories pc ON pc.id = p.category_id
       WHERE p.id = $1 AND p.company_id = $2`,
      [productId, actor.companyId],
    )).rows[0];
    if (!p) throw new NotFoundException('Producto no encontrado.');
    const [here, elsewhere] = await Promise.all([
      this.db.query(
        `SELECT w.name warehouse, l.code location, l.name location_name, SUM(i.quantity)::float quantity,
                MIN(b.expiration_date)::text next_expiry, SUM(i.quantity * b.unit_cost) cost_value
         FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
         JOIN storage_locations l ON l.id = i.storage_location_id
         WHERE b.product_id = $1 AND w.company_id = $2 AND w.type = 'physical' AND ($3::uuid IS NULL OR w.branch_id = $3)
           AND i.stock_status = 'available' AND l.status = 'active' AND i.quantity > 0
         GROUP BY w.name, l.code, l.name ORDER BY quantity DESC`,
        [productId, actor.companyId, branchId],
      ),
      branchId
        ? this.db.query(
            `SELECT br.name branch, SUM(i.quantity)::float quantity
             FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
             JOIN branches br ON br.id = w.branch_id JOIN storage_locations l ON l.id = i.storage_location_id
             WHERE b.product_id = $1 AND w.company_id = $2 AND w.type = 'physical' AND w.branch_id <> $3
               AND i.stock_status = 'available' AND l.status = 'active' AND i.quantity > 0
             GROUP BY br.name ORDER BY quantity DESC`,
            [productId, actor.companyId, branchId],
          )
        : Promise.resolve({ rows: [] as any[] }),
    ]);
    const available = here.rows.reduce((s, r) => s + Number(r.quantity), 0);
    const costValue = here.rows.reduce((s, r) => s + Number(r.cost_value || 0), 0);
    return {
      id: p.id, name: p.name, sku: p.sku, barcode: p.barcode, reference: p.reference, category: p.category, brand: p.brand,
      description: p.description, has_expiry: p.has_expiry, tracking_type: p.tracking_type, is_active: p.is_active,
      sale_price: Number(p.sale_price), iva_rate: Number(p.iva_rate), photos: p.photos, codes: p.codes,
      available,
      locations: here.rows.map((r) => ({ warehouse: r.warehouse, location: r.location, location_name: r.location_name, quantity: Number(r.quantity), next_expiry: p.has_expiry ? r.next_expiry : null })),
      other_branches: elsewhere.rows.map((r) => ({ branch: r.branch, quantity: Number(r.quantity) })),
      ...(canMargin ? { unit_cost: available > 0 ? Math.round((costValue / available) * 10000) / 10000 : Number(p.cost_price ?? 0) } : {}),
    };
  }
}
