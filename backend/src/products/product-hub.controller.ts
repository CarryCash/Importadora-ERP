import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash, randomUUID } from 'crypto';
import type { Response } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { DatabaseService } from '../database/database.service';

/*
 * Ficha del producto conectada al ERP (2026-11-30):
 *   - una sola consulta con todo lo del producto: stock por bodega, lotes, kardex, costos reales
 *     por importación, proveedores, listas de precios, historial de precios, ventas y relacionados,
 *   - fotos guardadas en la base de datos (bytea), con foto principal,
 *   - catálogos (categorías, marcas, fabricantes) con conteo, eliminación segura y valores por
 *     defecto de la categoría,
 *   - listas de precios: eliminar si nunca se usaron y generar precios en lote.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PHOTO = 5 * 1024 * 1024;
const PHOTO_TYPES = /^image\/(jpeg|png|webp|gif|avif)$/i;
const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));

const CATALOGS: Record<string, { table: string; productColumn: string; label: string; male?: boolean }> = {
  categories: { table: 'product_categories', productColumn: 'category_id', label: 'categoría' },
  brands: { table: 'product_brands', productColumn: 'brand_id', label: 'marca' },
  manufacturers: { table: 'product_manufacturers', productColumn: 'manufacturer_id', label: 'fabricante', male: true },
  models: { table: 'product_models', productColumn: 'model_id', label: 'modelo', male: true },
  families: { table: 'product_families', productColumn: 'family_id', label: 'familia' },
};

const photoInterceptor = FileInterceptor('file', {
  limits: { fileSize: MAX_PHOTO },
  fileFilter: (_req, file, cb) => (PHOTO_TYPES.test(file.mimetype) ? cb(null, true) : cb(new BadRequestException('La foto debe ser JPG, PNG, WEBP, GIF o AVIF.'), false)),
});

@Injectable()
export class ProductHubService {
  constructor(private readonly db: DatabaseService) {}

  private async assertProduct(companyId: string, id: string) {
    const row = (await this.db.query('SELECT id FROM products WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
    if (!row) throw new NotFoundException('Producto no encontrado.');
  }

  private async audit(companyId: string, productId: string | null, userId: string, action: string, after: unknown) {
    if (productId) {
      await this.db.query(
        `INSERT INTO product_audit_events(company_id, product_id, actor_id, action, field_name, after_value, correlation_id) VALUES ($1, $2, $3, $4, 'media', $5::jsonb, $6)`,
        [companyId, productId, userId, action, JSON.stringify(after), randomUUID()],
      ).catch(() => undefined);
    }
  }

  // ─── Ficha completa ──────────────────────────────────────────────────────
  async sheet(companyId: string, id: string) {
    const head = (await this.db.query(
      `SELECT p.*, COALESCE(p.sale_price, p.price, 0) base_price, c.name category_name, c.target_margin_percent category_target_margin,
              b.name brand_name, m.name manufacturer_name, mo.name model_name, fa.name family_name, t.name iva_name, COALESCE(t.is_active, false) iva_active,
              (SELECT pm.id FROM product_media pm WHERE pm.product_id = p.id AND pm.company_id = p.company_id AND pm.archived_at IS NULL AND pm.is_primary LIMIT 1) primary_photo_id
       FROM products p
       LEFT JOIN product_categories c ON c.id = p.category_id
       LEFT JOIN product_brands b ON b.id = p.brand_id
       LEFT JOIN product_manufacturers m ON m.id = p.manufacturer_id
       LEFT JOIN product_models mo ON mo.id = p.model_id
       LEFT JOIN product_families fa ON fa.id = p.family_id
       LEFT JOIN iva_tariffs t ON t.code = p.iva_code
       WHERE p.id = $1 AND p.company_id = $2`,
      [id, companyId],
    )).rows[0];
    if (!head) throw new NotFoundException('Producto no encontrado.');
    const p = [id, companyId];
    const [photos, stock, lots, kardex, imports, suppliers, lists, priceHistory, sales, monthly, customers, relations, tags] = await Promise.all([
      this.db.query(
        `SELECT m.id, m.is_primary, m.description, m.sort_order, v.id version_id, v.mime_type, v.file_size, v.original_filename, v.created_at
         FROM product_media m
         JOIN LATERAL (SELECT * FROM product_media_versions x WHERE x.media_id = m.id ORDER BY x.version_number DESC LIMIT 1) v ON true
         WHERE m.product_id = $1 AND m.company_id = $2 AND m.archived_at IS NULL AND m.media_type IN ('primary_image', 'gallery')
         ORDER BY m.is_primary DESC, m.sort_order, m.created_at`, p),
      this.db.query(
        `SELECT w.id, w.name warehouse, w.code, br.name branch,
                COALESCE(SUM(i.quantity) FILTER (WHERE i.stock_status = 'available'), 0)::numeric available,
                COALESCE(SUM(i.quantity) FILTER (WHERE i.stock_status <> 'available'), 0)::numeric blocked,
                COALESCE(SUM(i.quantity * b.unit_cost), 0)::numeric value
         FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id LEFT JOIN branches br ON br.id = w.branch_id
         WHERE b.product_id = $1 AND w.company_id = $2 AND i.quantity > 0
         GROUP BY w.id, w.name, w.code, br.name ORDER BY available DESC`, p),
      this.db.query(
        `SELECT b.id, b.batch_number, to_char(b.expiration_date, 'YYYY-MM-DD') expiration_date, b.unit_cost, COALESCE(SUM(i.quantity), 0)::numeric quantity
         FROM product_batches b JOIN inventory i ON i.batch_id = b.id JOIN warehouses w ON w.id = i.warehouse_id
         WHERE b.product_id = $1 AND w.company_id = $2 AND i.quantity > 0
         GROUP BY b.id ORDER BY b.expiration_date NULLS LAST LIMIT 50`, p),
      this.db.query(
        `SELECT sm.id, (sm.created_at AT TIME ZONE 'UTC') at, sm.movement_type, sm.quantity_change, sm.notes, w.name warehouse, b.batch_number, u.full_name actor
         FROM stock_movements sm JOIN product_batches b ON b.id = sm.batch_id
         LEFT JOIN inventory i ON i.id = sm.inventory_id LEFT JOIN warehouses w ON w.id = i.warehouse_id LEFT JOIN users u ON u.id = sm.created_by
         WHERE b.product_id = $1 AND (w.company_id = $2 OR w.company_id IS NULL)
         ORDER BY sm.created_at DESC LIMIT 60`, p),
      this.db.query(
        `SELECT ii.id, i.id import_id, i.import_date, i.bl_number, i.status, i.liquidation_method, s.name supplier, ii.expected_quantity, ii.received_quantity,
                ii.fob_unit_price, ii.ad_valorem_rate, ii.unit_cost, ii.landed_total, ii.iva_amount
         FROM import_items ii JOIN imports i ON i.id = ii.import_id JOIN suppliers s ON s.id = i.supplier_id
         WHERE ii.product_id = $1 AND i.company_id = $2 ORDER BY i.import_date DESC NULLS LAST, ii.created_at DESC LIMIT 30`, p),
      this.db.query(
        `SELECT ps.id, s.id supplier_id, s.name supplier, s.supplier_type, ps.supplier_product_code, ps.quoted_unit_cost, ps.currency, ps.minimum_order_quantity,
                ps.lead_time_days, ps.origin_country, ps.is_preferred, to_char(ps.valid_from, 'YYYY-MM-DD') valid_from, to_char(ps.valid_until, 'YYYY-MM-DD') valid_until
         FROM product_suppliers ps JOIN suppliers s ON s.id = ps.supplier_id
         WHERE ps.product_id = $1 AND ps.company_id = $2 AND (ps.valid_until IS NULL OR ps.valid_until >= CURRENT_DATE) ORDER BY ps.is_preferred DESC, ps.valid_from DESC`, p),
      this.db.query(
        `SELECT r.id, l.id list_id, l.name list_name, l.is_active, l.approval_status, r.min_quantity, r.unit_price, r.discount_percent
         FROM product_price_rules r JOIN product_price_lists l ON l.id = r.price_list_id
         WHERE r.product_id = $1 AND r.company_id = $2 ORDER BY l.name, r.min_quantity`, p),
      this.db.query(
        `SELECT h.id, (h.changed_at AT TIME ZONE 'UTC') at, l.name list_name, h.previous_values, h.new_values, u.full_name actor
         FROM product_price_history h LEFT JOIN product_price_lists l ON l.id = h.price_list_id LEFT JOIN users u ON u.id = h.changed_by
         WHERE h.product_id = $1 AND h.company_id = $2 ORDER BY h.changed_at DESC LIMIT 20`, p),
      this.db.query(
        `SELECT s.id, s.sale_number, s.sale_date, s.status, COALESCE(c.name, 'Consumidor final') customer, SUM(si.quantity)::numeric quantity,
                MAX(si.unit_price)::numeric unit_price, SUM(si.total_amount)::numeric total
         FROM sales s JOIN sales_items si ON si.sale_id = s.id JOIN product_batches b ON b.id = si.batch_id LEFT JOIN customers c ON c.id = s.customer_id
         WHERE b.product_id = $1 AND s.company_id = $2
         GROUP BY s.id, c.name ORDER BY s.sale_date DESC, s.created_at DESC LIMIT 20`, p),
      this.db.query(
        `SELECT to_char(date_trunc('month', s.sale_date), 'YYYY-MM') AS month, SUM(si.quantity)::numeric units, SUM(si.total_amount)::numeric total
         FROM sales s JOIN sales_items si ON si.sale_id = s.id JOIN product_batches b ON b.id = si.batch_id
         WHERE b.product_id = $1 AND s.company_id = $2 AND s.status <> 'cancelled' AND s.sale_date >= date_trunc('month', CURRENT_DATE) - interval '11 months'
         GROUP BY 1 ORDER BY 1`, p),
      this.db.query(
        `SELECT c.id, c.name, SUM(si.quantity)::numeric units, SUM(si.total_amount)::numeric total
         FROM sales s JOIN sales_items si ON si.sale_id = s.id JOIN product_batches b ON b.id = si.batch_id JOIN customers c ON c.id = s.customer_id
         WHERE b.product_id = $1 AND s.company_id = $2 AND s.status <> 'cancelled'
         GROUP BY c.id ORDER BY total DESC LIMIT 5`, p),
      this.db.query(
        `SELECT r.id, r.relation_type, r.quantity, rp.id product_id, rp.name, rp.sku
         FROM product_relations r JOIN products rp ON rp.id = r.related_product_id
         WHERE r.product_id = $1 AND r.company_id = $2 ORDER BY r.relation_type, rp.name`, p),
      this.db.query(
        `SELECT t.id, t.name, t.color FROM product_tag_assignments a JOIN product_tags t ON t.id = a.tag_id WHERE a.product_id = $1 AND a.company_id = $2 ORDER BY t.name`, p),
    ]);

    const lastCost = imports.rows.find((r) => Number(r.unit_cost) > 0)?.unit_cost ?? lots.rows.find((r) => Number(r.unit_cost) > 0)?.unit_cost ?? head.cost_price;
    const price = Number(head.base_price);
    const rate = Number(head.iva_rate);
    const cost = lastCost === null || lastCost === undefined ? null : Number(lastCost);
    const available = stock.rows.reduce((s, r) => s + Number(r.available), 0);
    return {
      product: {
        ...head,
        base_price: price,
        iva_rate: rate,
        ad_valorem_rate: Number(head.ad_valorem_rate ?? 0),
        pvp: Math.round(price * (1 + rate / 100) * 100) / 100,
        last_cost: cost,
        margin_percent: cost && price > 0 ? Math.round(((price - cost) / price) * 1000) / 10 : null,
        available,
        stock_value: stock.rows.reduce((s, r) => s + Number(r.value), 0),
        category_target_margin: n(head.category_target_margin),
        min_stock: n(head.min_stock),
      },
      photos: photos.rows.map((r) => ({ ...r, file_size: Number(r.file_size) })),
      stock: stock.rows.map((r) => ({ ...r, available: Number(r.available), blocked: Number(r.blocked), value: Number(r.value) })),
      lots: lots.rows.map((r) => ({ ...r, unit_cost: n(r.unit_cost), quantity: Number(r.quantity) })),
      kardex: kardex.rows.map((r) => ({ ...r, quantity_change: Number(r.quantity_change) })),
      imports: imports.rows.map((r) => ({ ...r, expected_quantity: Number(r.expected_quantity), received_quantity: Number(r.received_quantity), fob_unit_price: n(r.fob_unit_price), ad_valorem_rate: n(r.ad_valorem_rate), unit_cost: n(r.unit_cost), landed_total: n(r.landed_total), iva_amount: n(r.iva_amount) })),
      suppliers: suppliers.rows.map((r) => ({ ...r, quoted_unit_cost: n(r.quoted_unit_cost), minimum_order_quantity: n(r.minimum_order_quantity) })),
      price_lists: lists.rows.map((r) => ({ ...r, min_quantity: Number(r.min_quantity), unit_price: Number(r.unit_price), discount_percent: Number(r.discount_percent ?? 0) })),
      price_history: priceHistory.rows,
      sales: sales.rows.map((r) => ({ ...r, quantity: Number(r.quantity), unit_price: Number(r.unit_price), total: Number(r.total) })),
      monthly: monthly.rows.map((r) => ({ ...r, units: Number(r.units), total: Number(r.total) })),
      top_customers: customers.rows.map((r) => ({ ...r, units: Number(r.units), total: Number(r.total) })),
      relations: relations.rows.map((r) => ({ ...r, quantity: Number(r.quantity) })),
      tags: tags.rows,
    };
  }

  // ─── Historiales paginados de la ficha ───────────────────────────────────
  /** Kardex, ventas, importaciones e historial de precios crecen sin límite: se paginan en el servidor. */
  async history(companyId: string, id: string, kind: string, pageInput: unknown, sizeInput: unknown, movementType?: string) {
    await this.assertProduct(companyId, id);
    const pageSize = Math.min(100, Math.max(5, Number(sizeInput) || 10));
    const page = Math.max(1, Math.floor(Number(pageInput) || 1));
    const params: unknown[] = [id, companyId, pageSize, (page - 1) * pageSize];
    let sql: string;
    let map: (r: any) => any = (r) => r;
    switch (kind) {
      case 'kardex': {
        let filter = '';
        if (movementType && /^[a-z_]{3,30}$/.test(movementType)) {
          params.push(movementType);
          filter = `AND sm.movement_type = $${params.length}`;
        }
        sql = `SELECT sm.id, (sm.created_at AT TIME ZONE 'UTC') at, sm.movement_type, sm.quantity_change, sm.notes, w.name warehouse, b.batch_number, u.full_name actor,
                      COUNT(*) OVER() total_count
               FROM stock_movements sm JOIN product_batches b ON b.id = sm.batch_id
               LEFT JOIN inventory i ON i.id = sm.inventory_id LEFT JOIN warehouses w ON w.id = i.warehouse_id LEFT JOIN users u ON u.id = sm.created_by
               WHERE b.product_id = $1 AND (w.company_id = $2 OR w.company_id IS NULL) ${filter}
               ORDER BY sm.created_at DESC LIMIT $3 OFFSET $4`;
        map = (r) => ({ ...r, quantity_change: Number(r.quantity_change) });
        break;
      }
      case 'sales':
        sql = `SELECT s.id, s.sale_number, s.sale_date, s.status, COALESCE(c.name, 'Consumidor final') customer, SUM(si.quantity)::numeric quantity,
                      MAX(si.unit_price)::numeric unit_price, SUM(si.total_amount)::numeric total, COUNT(*) OVER() total_count
               FROM sales s JOIN sales_items si ON si.sale_id = s.id JOIN product_batches b ON b.id = si.batch_id LEFT JOIN customers c ON c.id = s.customer_id
               WHERE b.product_id = $1 AND s.company_id = $2
               GROUP BY s.id, c.name ORDER BY s.sale_date DESC, s.created_at DESC LIMIT $3 OFFSET $4`;
        map = (r) => ({ ...r, quantity: Number(r.quantity), unit_price: Number(r.unit_price), total: Number(r.total) });
        break;
      case 'imports':
        sql = `SELECT ii.id, i.id import_id, i.import_date, i.bl_number, i.status, i.liquidation_method, s.name supplier, ii.expected_quantity, ii.received_quantity,
                      ii.fob_unit_price, ii.ad_valorem_rate, ii.unit_cost, ii.landed_total, ii.iva_amount, COUNT(*) OVER() total_count
               FROM import_items ii JOIN imports i ON i.id = ii.import_id JOIN suppliers s ON s.id = i.supplier_id
               WHERE ii.product_id = $1 AND i.company_id = $2 ORDER BY i.import_date DESC NULLS LAST, ii.created_at DESC LIMIT $3 OFFSET $4`;
        map = (r) => ({ ...r, expected_quantity: Number(r.expected_quantity), received_quantity: Number(r.received_quantity), fob_unit_price: n(r.fob_unit_price), ad_valorem_rate: n(r.ad_valorem_rate), unit_cost: n(r.unit_cost), landed_total: n(r.landed_total), iva_amount: n(r.iva_amount) });
        break;
      case 'prices':
        sql = `SELECT h.id, (h.changed_at AT TIME ZONE 'UTC') at, l.name list_name, h.previous_values, h.new_values, u.full_name actor, COUNT(*) OVER() total_count
               FROM product_price_history h LEFT JOIN product_price_lists l ON l.id = h.price_list_id LEFT JOIN users u ON u.id = h.changed_by
               WHERE h.product_id = $1 AND h.company_id = $2 ORDER BY h.changed_at DESC LIMIT $3 OFFSET $4`;
        break;
      default:
        throw new BadRequestException('Historial no válido.');
    }
    const rows = (await this.db.query(sql, params)).rows;
    let total = rows.length ? Number(rows[0].total_count) : 0;
    if (!rows.length && page > 1) {
      // Página fuera de rango: se informa el total para que la pantalla vuelva atrás.
      const again = (await this.db.query(sql, [...params.slice(0, 3), 0, ...params.slice(4)])).rows;
      total = again.length ? Number(again[0].total_count) : 0;
    }
    return { items: rows.map(({ total_count, ...r }) => map(r)), total, page, pageSize };
  }

  /** Deja de comprarle este producto a un proveedor: cierra la vigencia hoy (se conserva el historial). */
  async endSupplierLink(companyId: string, userId: string, linkId: string) {
    const r = await this.db.query(
      `UPDATE product_suppliers SET valid_until = GREATEST(valid_from, (now() AT TIME ZONE 'America/Guayaquil')::date), is_preferred = false, updated_by = $3, updated_at = now()
       WHERE id = $1 AND company_id = $2 AND valid_until IS NULL RETURNING id, product_id`,
      [linkId, companyId, userId],
    );
    if (!r.rowCount) throw new NotFoundException('Proveedor del producto no encontrado o ya terminado.');
    await this.db.query(`INSERT INTO product_supplier_history(company_id, product_supplier_id, changed_by, new_values) VALUES ($1, $2, $3, '{"ended": true}'::jsonb)`, [companyId, linkId, userId]).catch(() => undefined);
    return { success: true };
  }

  // ─── Fotos (en la base de datos) ─────────────────────────────────────────
  async uploadPhoto(companyId: string, userId: string, productId: string, file: any, makePrimary: boolean) {
    await this.assertProduct(companyId, productId);
    if (!file?.buffer?.length) throw new BadRequestException('Elige una foto.');
    if (!PHOTO_TYPES.test(file.mimetype)) throw new BadRequestException('La foto debe ser JPG, PNG, WEBP, GIF o AVIF.');
    const count = (await this.db.query(`SELECT COUNT(*)::int n FROM product_media WHERE company_id = $1 AND product_id = $2 AND archived_at IS NULL AND media_type IN ('primary_image','gallery')`, [companyId, productId])).rows[0].n;
    if (count >= 12) throw new BadRequestException('Cada producto admite hasta 12 fotos.');
    const primary = makePrimary || count === 0;
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      if (primary) await client.query(`UPDATE product_media SET is_primary = false, media_type = 'gallery', updated_at = now() WHERE company_id = $1 AND product_id = $2 AND is_primary AND archived_at IS NULL`, [companyId, productId]);
      const media = (await client.query(
        `INSERT INTO product_media(company_id, product_id, media_type, is_primary, sort_order, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
        [companyId, productId, primary ? 'primary_image' : 'gallery', primary, count, userId],
      )).rows[0];
      const name = String(file.originalname || 'foto').replace(/[\r\n\0/\\]/g, '').slice(0, 200) || 'foto';
      await client.query(
        `INSERT INTO product_media_versions(company_id, media_id, version_number, storage_key, original_filename, mime_type, file_size, checksum_sha256, uploaded_by, content)
         VALUES ($1, $2, 1, $9, $3, $4, $5, $6, $7, $8)`,
        [companyId, media.id, name, file.mimetype, file.size, createHash('sha256').update(file.buffer).digest('hex'), userId, file.buffer, `db:${randomUUID()}`],
      );
      if (primary) await client.query('UPDATE products SET image_url = $3, updated_at = now() WHERE id = $1 AND company_id = $2', [productId, companyId, `/api/product-hub/photos/${media.id}`]);
      await client.query('COMMIT');
      await this.audit(companyId, productId, userId, 'media_added', { media_id: media.id, primary });
      return { id: media.id, is_primary: primary };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async photo(companyId: string, mediaId: string) {
    const row = (await this.db.query(
      `SELECT v.content, v.mime_type, v.storage_key FROM product_media m
       JOIN LATERAL (SELECT * FROM product_media_versions x WHERE x.media_id = m.id ORDER BY x.version_number DESC LIMIT 1) v ON true
       WHERE m.id = $1 AND m.company_id = $2`,
      [mediaId, companyId],
    )).rows[0];
    if (!row?.content) throw new NotFoundException('Foto no encontrada.');
    return row as { content: Buffer; mime_type: string };
  }

  async setPrimary(companyId: string, userId: string, mediaId: string) {
    const media = (await this.db.query(`SELECT product_id FROM product_media WHERE id = $1 AND company_id = $2 AND archived_at IS NULL`, [mediaId, companyId])).rows[0];
    if (!media) throw new NotFoundException('Foto no encontrada.');
    await this.db.query(`UPDATE product_media SET is_primary = false, media_type = 'gallery', updated_at = now() WHERE company_id = $1 AND product_id = $2 AND is_primary AND archived_at IS NULL`, [companyId, media.product_id]);
    await this.db.query(`UPDATE product_media SET is_primary = true, media_type = 'primary_image', updated_by = $3, updated_at = now() WHERE id = $1 AND company_id = $2`, [mediaId, companyId, userId]);
    await this.db.query('UPDATE products SET image_url = $3, updated_at = now() WHERE id = $1 AND company_id = $2', [media.product_id, companyId, `/api/product-hub/photos/${mediaId}`]);
    await this.audit(companyId, media.product_id, userId, 'media_primary', { media_id: mediaId });
    return { success: true };
  }

  async deletePhoto(companyId: string, userId: string, mediaId: string) {
    const media = (await this.db.query(`SELECT product_id, is_primary FROM product_media WHERE id = $1 AND company_id = $2 AND archived_at IS NULL`, [mediaId, companyId])).rows[0];
    if (!media) throw new NotFoundException('Foto no encontrada.');
    await this.db.query('UPDATE product_media SET archived_at = now(), is_primary = false, updated_by = $3 WHERE id = $1 AND company_id = $2', [mediaId, companyId, userId]);
    if (media.is_primary) {
      const next = (await this.db.query(`SELECT id FROM product_media WHERE company_id = $1 AND product_id = $2 AND archived_at IS NULL AND media_type IN ('primary_image','gallery') ORDER BY sort_order, created_at LIMIT 1`, [companyId, media.product_id])).rows[0];
      if (next) await this.setPrimary(companyId, userId, next.id);
      else await this.db.query('UPDATE products SET image_url = NULL, updated_at = now() WHERE id = $1 AND company_id = $2', [media.product_id, companyId]);
    }
    await this.audit(companyId, media.product_id, userId, 'media_archived', { media_id: mediaId });
    return { success: true };
  }

  // ─── Relacionados (kits, sustitutos, relacionados) ───────────────────────
  async addRelation(companyId: string, userId: string, productId: string, body: any) {
    await this.assertProduct(companyId, productId);
    if (!['kit_component', 'substitute', 'related'].includes(body?.relation_type)) throw new BadRequestException('Tipo de relación no válido.');
    if (!UUID.test(String(body?.related_product_id ?? ''))) throw new BadRequestException('Elige el producto relacionado.');
    await this.assertProduct(companyId, body.related_product_id);
    const qty = body.relation_type === 'kit_component' ? Number(body?.quantity ?? 1) : 1;
    if (!Number.isFinite(qty) || qty <= 0) throw new BadRequestException('La cantidad debe ser mayor que cero.');
    try {
      await this.db.query(
        `INSERT INTO product_relations(company_id, product_id, related_product_id, relation_type, quantity, created_by) VALUES ($1, $2, $3, $4, $5, $6)`,
        [companyId, productId, body.related_product_id, body.relation_type, qty, userId],
      );
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '23505') throw new ConflictException('Esa relación ya existe.');
      if (code === '23514') throw new BadRequestException('Un producto no puede relacionarse consigo mismo.');
      throw error;
    }
    return { success: true };
  }

  async removeRelation(companyId: string, relationId: string) {
    const r = await this.db.query('DELETE FROM product_relations WHERE id = $1 AND company_id = $2', [relationId, companyId]);
    if (!r.rowCount) throw new NotFoundException('Relación no encontrada.');
    return { success: true };
  }

  async setTags(companyId: string, userId: string, productId: string, body: any) {
    await this.assertProduct(companyId, productId);
    const names: string[] = Array.from(new Set<string>((Array.isArray(body?.tags) ? body.tags : []).map((t: unknown) => String(t ?? '').trim().slice(0, 40)).filter(Boolean))).slice(0, 20);
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM product_tag_assignments WHERE company_id = $1 AND product_id = $2', [companyId, productId]);
      for (const name of names) {
        const tag = (await client.query(
          `INSERT INTO product_tags(company_id, name, normalized_name) VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING RETURNING id`,
          [companyId, name, name.toLowerCase()],
        )).rows[0] ?? (await client.query('SELECT id FROM product_tags WHERE company_id = $1 AND normalized_name = $2', [companyId, name.toLowerCase()])).rows[0];
        if (tag) await client.query('INSERT INTO product_tag_assignments(company_id, product_id, tag_id, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [companyId, productId, tag.id, userId]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { tags: names };
  }

  // ─── Catálogos: categorías, marcas y fabricantes ─────────────────────────
  private catalog(type: string) {
    const c = CATALOGS[type];
    if (!c) throw new NotFoundException('Catálogo no encontrado.');
    return c;
  }

  async listCatalog(companyId: string, type: string) {
    const c = this.catalog(type);
    const extra = {
      categories: ', x.default_iva_code, x.default_ad_valorem_rate, x.target_margin_percent, x.parent_id, x.description',
      brands: ', x.manufacturer_id, x.origin_country, x.website',
      manufacturers: ', x.country, x.website',
      models: ', x.brand_id, x.description, (SELECT b.name FROM product_brands b WHERE b.id = x.brand_id) brand_name',
      families: ', x.parent_id, x.description',
    }[type];
    return (await this.db.query(
      `SELECT x.id, x.name, x.is_active ${extra},
              (SELECT COUNT(*)::int FROM products p WHERE p.company_id = x.company_id AND p.${c.productColumn} = x.id AND p.archived_at IS NULL) products
       FROM ${c.table} x WHERE x.company_id = $1 ORDER BY x.is_active DESC, x.name`,
      [companyId],
    )).rows.map((r) => ({ ...r, default_ad_valorem_rate: n(r.default_ad_valorem_rate), target_margin_percent: n(r.target_margin_percent) }));
  }

  /** Referencia a otro catálogo de la misma empresa (padre, marca), o null. */
  private async catalogRef(companyId: string, table: string, value: unknown, label: string, selfId?: string) {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const id = String(value);
    if (!UUID.test(id)) throw new BadRequestException(`${label} no válida.`);
    if (id === selfId) throw new BadRequestException(`No puede ser su propia ${label.toLowerCase()}.`);
    const row = (await this.db.query(`SELECT id FROM ${table} WHERE id = $1 AND company_id = $2`, [id, companyId])).rows[0];
    if (!row) throw new BadRequestException(`${label} no encontrada.`);
    if (selfId && (table === 'product_categories' || table === 'product_families')) {
      // Evita ciclos: el nuevo padre no puede colgar de este registro.
      const cycle = (await this.db.query(
        `WITH RECURSIVE up AS (SELECT id, parent_id FROM ${table} WHERE id = $1 UNION ALL SELECT t.id, t.parent_id FROM ${table} t JOIN up ON t.id = up.parent_id)
         SELECT 1 FROM up WHERE id = $2 LIMIT 1`,
        [id, selfId],
      )).rowCount;
      if (cycle) throw new BadRequestException('Ese padre está dentro de esta misma rama.');
    }
    return id;
  }

  private async catalogRefs(companyId: string, type: string, body: any, out: Record<string, unknown>, selfId?: string) {
    if (type === 'categories' || type === 'families') {
      const parent = await this.catalogRef(companyId, CATALOGS[type].table, body?.parent_id, type === 'categories' ? 'Categoría padre' : 'Familia padre', selfId);
      if (parent !== undefined) out.parent_id = parent;
    }
    if (type === 'models') {
      const brand = await this.catalogRef(companyId, 'product_brands', body?.brand_id, 'Marca');
      if (brand !== undefined) out.brand_id = brand;
    }
  }

  private catalogData(type: string, body: any, partial: boolean) {
    const out: Record<string, unknown> = {};
    if (!partial || body?.name !== undefined) {
      const name = String(body?.name ?? '').trim().slice(0, 120);
      if (!name) throw new BadRequestException('Escribe el nombre.');
      out.name = name;
    }
    if (body?.is_active !== undefined) {
      if (typeof body.is_active !== 'boolean') throw new BadRequestException('Indica si está activo.');
      out.is_active = body.is_active;
    }
    const text = (key: string, max: number) => { if (body?.[key] !== undefined) out[key] = String(body[key] ?? '').trim().slice(0, max) || null; };
    if (type === 'categories') {
      text('description', 500);
      if (body?.default_iva_code !== undefined) out.default_iva_code = body.default_iva_code || null;
      for (const [key, max] of [['default_ad_valorem_rate', 100], ['target_margin_percent', 99.99]] as const) {
        if (body?.[key] === undefined) continue;
        if (body[key] === null || body[key] === '') { out[key] = null; continue; }
        const v = Number(body[key]);
        if (!Number.isFinite(v) || v < 0 || v > max || (key === 'target_margin_percent' && v === 0)) throw new BadRequestException(key === 'target_margin_percent' ? 'El margen objetivo debe estar entre 0 y 100 %.' : 'El ad valorem debe estar entre 0 y 100 %.');
        out[key] = v;
      }
    } else if (type === 'brands') {
      text('origin_country', 80); text('website', 200);
    } else if (type === 'manufacturers') {
      text('country', 80); text('website', 200);
    } else {
      text('description', 500);
    }
    return out;
  }

  async createCatalog(companyId: string, type: string, body: any) {
    const c = this.catalog(type);
    const data = this.catalogData(type, body, false);
    await this.catalogRefs(companyId, type, body, data);
    const keys = Object.keys(data);
    try {
      return (await this.db.query(
        `INSERT INTO ${c.table}(company_id, ${keys.join(', ')}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`,
        [companyId, ...keys.map((k) => data[k])],
      )).rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException(`Ya existe ${c.male ? 'un' : 'una'} ${c.label} con ese nombre.`);
      throw error;
    }
  }

  async updateCatalog(companyId: string, type: string, id: string, body: any) {
    const c = this.catalog(type);
    const data = this.catalogData(type, body, true);
    await this.catalogRefs(companyId, type, body, data, id);
    const keys = Object.keys(data);
    if (!keys.length) throw new BadRequestException('No hay cambios.');
    try {
      const r = await this.db.query(
        `UPDATE ${c.table} SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')} WHERE id = $1 AND company_id = $2 RETURNING id`,
        [id, companyId, ...keys.map((k) => data[k])],
      );
      if (!r.rowCount) throw new NotFoundException('Registro no encontrado.');
      // El nombre de la categoría se copia en products.category (texto) para reportes antiguos.
      if (type === 'categories' && data.name) await this.db.query('UPDATE products SET category = $3 WHERE company_id = $1 AND category_id = $2', [companyId, id, data.name]);
      return { id };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException(`Ya existe ${c.male ? 'un' : 'una'} ${c.label} con ese nombre.`);
      throw error;
    }
  }

  async deleteCatalog(companyId: string, type: string, id: string) {
    const c = this.catalog(type);
    const used = (await this.db.query(`SELECT COUNT(*)::int n FROM products WHERE company_id = $1 AND ${c.productColumn} = $2`, [companyId, id])).rows[0].n;
    if (used) throw new ConflictException(`${c.male ? 'Este' : 'Esta'} ${c.label} tiene ${used} productos: muévelos ${c.male ? 'a otro o desactívalo' : 'a otra o desactívala'}.`);
    try {
      const r = await this.db.query(`DELETE FROM ${c.table} WHERE id = $1 AND company_id = $2`, [id, companyId]);
      if (!r.rowCount) throw new NotFoundException('Registro no encontrado.');
    } catch (error) {
      if ((error as { code?: string }).code === '23503') throw new ConflictException(`${c.male ? 'Este' : 'Esta'} ${c.label} está en uso (subcategorías, modelos, marcas o atributos): ${c.male ? 'desactívalo' : 'desactívala'}.`);
      throw error;
    }
    return { success: true };
  }

  /** Mueve todos los productos de una categoría/marca/fabricante a otra. */
  async moveProducts(companyId: string, type: string, id: string, body: any) {
    const c = this.catalog(type);
    const target = String(body?.target_id ?? '');
    if (!UUID.test(target) || target === id) throw new BadRequestException('Elige el destino.');
    const exists = (await this.db.query(`SELECT name FROM ${c.table} WHERE id = $1 AND company_id = $2`, [target, companyId])).rows[0];
    if (!exists) throw new NotFoundException('Destino no encontrado.');
    const r = await this.db.query(
      `UPDATE products SET ${c.productColumn} = $3${type === 'categories' ? ', category = $4' : type === 'brands' ? ', brand = $4' : ''}, updated_at = now() WHERE company_id = $1 AND ${c.productColumn} = $2`,
      type === 'categories' || type === 'brands' ? [companyId, id, target, exists.name] : [companyId, id, target],
    );
    return { moved: r.rowCount };
  }

  // ─── Listas de precios ───────────────────────────────────────────────────
  async deleteList(companyId: string, listId: string) {
    const used = (await this.db.query(
      `SELECT (SELECT COUNT(*)::int FROM sales WHERE company_id = $1 AND price_list_id = $2) sales,
              (SELECT COUNT(*)::int FROM customers WHERE company_id = $1 AND price_list_id = $2) customers`,
      [companyId, listId],
    )).rows[0];
    if (used.sales) throw new ConflictException(`La lista ya se usó en ${used.sales} ventas: desactívala en lugar de eliminarla.`);
    if (used.customers) throw new ConflictException(`La lista está asignada a ${used.customers} clientes: quítasela primero o desactívala.`);
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      for (const t of ['product_price_history', 'product_price_list_events', 'product_price_rules']) await client.query(`DELETE FROM ${t} WHERE company_id = $1 AND price_list_id = $2`, [companyId, listId]);
      const r = await client.query('DELETE FROM product_price_lists WHERE id = $1 AND company_id = $2', [listId, companyId]);
      if (!r.rowCount) throw new NotFoundException('Lista no encontrada.');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { success: true };
  }

  /**
   * Genera (o actualiza) los precios de una lista para muchos productos a la vez:
   * desde el precio base con un % (p. ej. mayorista −10 %) o desde el costo real con un margen.
   */
  async generateList(companyId: string, userId: string, listId: string, body: any) {
    const list = (await this.db.query('SELECT id, rounding_rule FROM product_price_lists WHERE id = $1 AND company_id = $2', [listId, companyId])).rows[0];
    if (!list) throw new NotFoundException('Lista no encontrada.');
    const mode = body?.mode === 'margin' ? 'margin' : 'percent';
    const value = Number(body?.value);
    if (mode === 'percent' && (!Number.isFinite(value) || value <= -90 || value > 500)) throw new BadRequestException('El porcentaje debe estar entre −90 % y 500 %.');
    if (mode === 'margin' && (!Number.isFinite(value) || value <= 0 || value >= 100)) throw new BadRequestException('El margen debe estar entre 0 y 100 %.');
    const category = UUID.test(String(body?.category_id ?? '')) ? body.category_id : null;
    const round = (sql: string) => (list.rounding_rule === 'whole' ? `round(${sql})` : list.rounding_rule === 'five_cents' ? `round(${sql} * 20) / 20` : `round(${sql}, 2)`);
    const costSql = `COALESCE(
      (SELECT b.unit_cost FROM product_batches b WHERE b.product_id = p.id AND b.unit_cost > 0 ORDER BY b.created_at DESC LIMIT 1),
      (SELECT ii.unit_cost FROM import_items ii JOIN imports i ON i.id = ii.import_id AND i.company_id = p.company_id WHERE ii.product_id = p.id AND ii.unit_cost > 0 ORDER BY ii.created_at DESC LIMIT 1),
      NULLIF(p.cost_price, 0))`;
    const priceSql = mode === 'percent' ? round(`COALESCE(p.sale_price, p.price, 0) * (1 + $3 / 100.0)`) : round(`(${costSql}) / (1 - $3 / 100.0)`);
    const result = await this.db.query(
      `INSERT INTO product_price_rules(company_id, price_list_id, product_id, min_quantity, unit_price, discount_percent)
       SELECT p.company_id, $2, p.id, 1, ${priceSql}, 0
       FROM products p
       WHERE p.company_id = $1 AND p.archived_at IS NULL AND p.is_active AND ($4::uuid IS NULL OR p.category_id = $4)
         AND ${mode === 'percent' ? 'COALESCE(p.sale_price, p.price, 0) > 0' : `(${costSql}) IS NOT NULL`}
       ON CONFLICT (price_list_id, product_id, min_quantity) DO UPDATE SET unit_price = EXCLUDED.unit_price
       RETURNING id`,
      [companyId, listId, value, category],
    );
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'pricelist.gen', 'product_price_lists', $3, 200, $4::jsonb)`,
      [companyId, userId, listId, JSON.stringify({ mode, value, category, count: result.rowCount })],
    );
    return { updated: result.rowCount };
  }
}

@Controller('api/product-hub')
export class ProductHubController {
  constructor(private readonly service: ProductHubService) {}

  @Get('products/:id') @Permissions('products.read')
  sheet(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.sheet(req.user.company_id, id); }

  @Post('supplier-links/:linkId/end') @Permissions('products.write')
  endSupplier(@Req() req: any, @Param('linkId', ParseUUIDPipe) linkId: string) { return this.service.endSupplierLink(req.user.company_id, req.user.sub, linkId); }

  @Get('products/:id/history/:kind') @Permissions('products.read')
  history(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Param('kind') kind: string, @Query('page') page?: string, @Query('pageSize') pageSize?: string, @Query('type') type?: string) {
    return this.service.history(req.user.company_id, id, kind, page, pageSize, type);
  }

  @Post('products/:id/photos') @Permissions('products.write') @UseInterceptors(photoInterceptor)
  upload(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: any, @Body('primary') primary?: string) {
    return this.service.uploadPhoto(req.user.company_id, req.user.sub, id, file, primary === 'true');
  }

  /**
   * La foto sale de la base de datos (se pide con el token: la pantalla la carga como blob).
   * Sin permiso específico: la usan el ERP y el POS (el cajero no tiene products.read); sigue acotada a la empresa.
   */
  @Get('photos/:mediaId')
  async photo(@Req() req: any, @Param('mediaId', ParseUUIDPipe) mediaId: string, @Res() res: Response) {
    const photo = await this.service.photo(req.user.company_id, mediaId);
    res.setHeader('Content-Type', photo.mime_type);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(photo.content);
  }

  @Patch('photos/:mediaId/primary') @Permissions('products.write')
  primary(@Req() req: any, @Param('mediaId', ParseUUIDPipe) mediaId: string) { return this.service.setPrimary(req.user.company_id, req.user.sub, mediaId); }

  @Delete('photos/:mediaId') @Permissions('products.write')
  deletePhoto(@Req() req: any, @Param('mediaId', ParseUUIDPipe) mediaId: string) { return this.service.deletePhoto(req.user.company_id, req.user.sub, mediaId); }

  @Post('products/:id/relations') @Permissions('products.write')
  addRelation(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.addRelation(req.user.company_id, req.user.sub, id, body); }

  @Delete('relations/:relationId') @Permissions('products.write')
  removeRelation(@Req() req: any, @Param('relationId', ParseUUIDPipe) relationId: string) { return this.service.removeRelation(req.user.company_id, relationId); }

  @Patch('products/:id/tags') @Permissions('products.write')
  tags(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.setTags(req.user.company_id, req.user.sub, id, body); }

  @Get('catalog/:type') @Permissions('products.read')
  listCatalog(@Req() req: any, @Param('type') type: string) { return this.service.listCatalog(req.user.company_id, type); }

  @Post('catalog/:type') @Permissions('products.write')
  createCatalog(@Req() req: any, @Param('type') type: string, @Body() body: unknown) { return this.service.createCatalog(req.user.company_id, type, body); }

  @Patch('catalog/:type/:id') @Permissions('products.write')
  updateCatalog(@Req() req: any, @Param('type') type: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.updateCatalog(req.user.company_id, type, id, body); }

  @Delete('catalog/:type/:id') @Permissions('products.write')
  deleteCatalog(@Req() req: any, @Param('type') type: string, @Param('id', ParseUUIDPipe) id: string) { return this.service.deleteCatalog(req.user.company_id, type, id); }

  @Post('catalog/:type/:id/move') @Permissions('products.write')
  move(@Req() req: any, @Param('type') type: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.moveProducts(req.user.company_id, type, id, body); }

  @Delete('price-lists/:id') @Permissions('products.write')
  deleteList(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.deleteList(req.user.company_id, id); }

  @Post('price-lists/:id/generate') @Permissions('products.write')
  generate(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.generateList(req.user.company_id, req.user.sub, id, body); }
}
