import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Permissions } from '../auth/permissions.decorator';
import { DatabaseService } from '../database/database.service';

/*
 * Productos enfocados en una importadora ecuatoriana (2026-11-30):
 *   - lista con costo real de importación, precio sin IVA, PVP con IVA, margen y stock,
 *   - ficha rápida (crear/editar lo esencial: tarifa IVA del SRI, subpartida, ad valorem, precio),
 *   - cambios masivos de precio (por % o por margen sobre costo) y de tarifa IVA,
 *   - catálogo de tarifas IVA del SRI editable por el admin.
 * La ficha completa (variantes, atributos, identificadores…) sigue en ProductEditor.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Costo de referencia: último lote recibido con costo, si no la última línea de importación, si no el costo manual. */
const LAST_COST_SQL = `COALESCE(
  (SELECT b.unit_cost FROM product_batches b WHERE b.product_id = p.id AND b.unit_cost > 0 ORDER BY b.created_at DESC LIMIT 1),
  (SELECT ii.unit_cost FROM import_items ii JOIN imports i ON i.id = ii.import_id AND i.company_id = p.company_id
     WHERE ii.product_id = p.id AND ii.unit_cost > 0 ORDER BY ii.created_at DESC LIMIT 1),
  NULLIF(p.cost_price, 0))`;

@Injectable()
export class ProductAdminService {
  constructor(private readonly db: DatabaseService) {}

  private async audit(companyId: string, userId: string, action: string, id: string | null, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'products', $4, 200, $5::jsonb)`,
      [companyId, userId, action, id, JSON.stringify(changes)],
    );
  }

  // ─── Tarifas IVA (SRI) ───────────────────────────────────────────────────
  async ivaTariffs() {
    return (await this.db.query(
      `SELECT t.code, t.name, t.rate, t.is_active, t.sort_order, t.source, t.updated_at, u.full_name updated_by_name
       FROM iva_tariffs t LEFT JOIN users u ON u.id = t.updated_by ORDER BY t.sort_order, t.code`,
    )).rows.map((r) => ({ ...r, rate: Number(r.rate) }));
  }

  async updateIvaTariff(userId: string, companyId: string, code: string, body: any) {
    const sets: string[] = [];
    const params: unknown[] = [code];
    if (body?.name !== undefined) {
      const name = String(body.name ?? '').trim().slice(0, 60);
      if (!name) throw new BadRequestException('Escribe el nombre de la tarifa.');
      params.push(name); sets.push(`name = $${params.length}`);
    }
    if (body?.rate !== undefined) {
      const rate = Number(body.rate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new BadRequestException('La tarifa debe estar entre 0 y 100 %.');
      params.push(rate); sets.push(`rate = $${params.length}`);
    }
    if (body?.is_active !== undefined) {
      if (typeof body.is_active !== 'boolean') throw new BadRequestException('Indica si la tarifa está activa.');
      params.push(body.is_active); sets.push(`is_active = $${params.length}`);
    }
    if (body?.source !== undefined) { params.push(String(body.source ?? '').trim().slice(0, 1000) || null); sets.push(`source = $${params.length}`); }
    if (!sets.length) throw new BadRequestException('No hay cambios.');
    params.push(userId);
    const result = await this.db.query(`UPDATE iva_tariffs SET ${sets.join(', ')}, updated_by = $${params.length}, updated_at = now() WHERE code = $1 RETURNING code`, params);
    if (!result.rowCount) throw new NotFoundException('Tarifa no encontrada.');
    // Si cambió el porcentaje, los productos con ese código lo heredan (el código SRI es la fuente).
    if (body?.rate !== undefined) await this.db.query('UPDATE products SET iva_rate = $1, updated_at = now() WHERE company_id = $2 AND iva_code = $3', [Number(body.rate), companyId, code]);
    await this.audit(companyId, userId, 'iva.update', null, { code, ...body });
    return { code };
  }

  private async tariff(code: unknown, requireActive: boolean) {
    const row = (await this.db.query('SELECT code, rate, is_active, name FROM iva_tariffs WHERE code = $1', [String(code ?? '')])).rows[0];
    if (!row) throw new BadRequestException('Elige una tarifa de IVA del catálogo.');
    if (requireActive && !row.is_active) throw new BadRequestException(`La tarifa «${row.name}» no está vigente.`);
    return { code: row.code as string, rate: Number(row.rate) };
  }

  // ─── Lista enfocada ──────────────────────────────────────────────────────
  async overview(companyId: string, q: any) {
    const page = Math.max(1, Number(q?.page) || 1);
    const pageSize = Math.min(100, Math.max(10, Number(q?.pageSize) || 25));
    const search = String(q?.search ?? '').trim();
    const status = ['active', 'inactive', 'archived', 'all'].includes(q?.status) ? q.status : 'active';
    const stock = ['out', 'low'].includes(q?.stock) ? q.stock : '';
    const alert = ['no_price', 'iva_invalid', 'no_barcode', 'negative_margin', 'no_tariff'].includes(q?.alert) ? q.alert : '';
    const category = UUID.test(String(q?.category_id ?? '')) ? q.category_id : null;
    const iva = q?.iva_code ? String(q.iva_code) : null;
    const onlyId = UUID.test(String(q?.id ?? '')) ? q.id : null;
    const base = `
      WITH x AS (
        SELECT p.id, p.name, p.commercial_name, p.sku, p.barcode, p.category_id, COALESCE(c.name, p.category) category_name,
               p.iva_code, p.iva_rate, t.name iva_name, COALESCE(t.is_active, false) iva_active,
               p.tariff_code, p.ad_valorem_rate, p.ice_code, COALESCE(p.sale_price, p.price, 0)::numeric sale_price, p.cost_price, p.min_stock, p.has_expiry,
               p.allows_decimals, p.measure_unit, p.scale_plu, p.warranty_months, p.pos_quick, p.tracking_type,
               (SELECT COUNT(*)::int FROM product_presentations pp WHERE pp.product_id = p.id AND pp.is_active) presentation_count,
               p.is_active, p.archived_at, p.created_at,
               (SELECT pm.id FROM product_media pm WHERE pm.product_id = p.id AND pm.company_id = p.company_id AND pm.is_primary AND pm.archived_at IS NULL LIMIT 1) photo_id,
               ${LAST_COST_SQL}::numeric last_cost,
               COALESCE((SELECT SUM(i.quantity) FROM inventory i JOIN product_batches b ON b.id = i.batch_id JOIN warehouses w ON w.id = i.warehouse_id
                 WHERE b.product_id = p.id AND w.company_id = p.company_id AND w.type = 'physical' AND i.stock_status = 'available'), 0)::numeric available
        FROM products p
        LEFT JOIN product_categories c ON c.id = p.category_id AND c.company_id = p.company_id
        LEFT JOIN iva_tariffs t ON t.code = p.iva_code
        WHERE p.company_id = $1
          AND ($2 = '' OR CONCAT_WS(' ', p.name, p.commercial_name, p.sku, p.barcode, p.tariff_code, c.name) ILIKE '%' || $2 || '%')
          AND ($3 = 'all' OR ($3 = 'archived' AND p.archived_at IS NOT NULL) OR ($3 = 'active' AND p.archived_at IS NULL AND p.is_active)
               OR ($3 = 'inactive' AND p.archived_at IS NULL AND NOT p.is_active))
          AND ($4::uuid IS NULL OR p.category_id = $4) AND ($5::text IS NULL OR p.iva_code = $5)
          AND ($8::uuid IS NULL OR p.id = $8)
      )
      SELECT * FROM x WHERE
        ($6 = '' OR ($6 = 'out' AND available <= 0) OR ($6 = 'low' AND available > 0 AND available <= COALESCE(min_stock, 0)))
        AND ($7 = '' OR ($7 = 'no_price' AND sale_price <= 0) OR ($7 = 'iva_invalid' AND (iva_code IS NULL OR NOT iva_active))
             OR ($7 = 'no_barcode' AND COALESCE(barcode, '') = '') OR ($7 = 'no_tariff' AND COALESCE(tariff_code, '') = '')
             OR ($7 = 'negative_margin' AND last_cost IS NOT NULL AND sale_price < last_cost))`;
    const params = [companyId, search, status, category, iva, stock, alert, onlyId];
    const [rows, count, alerts] = await Promise.all([
      this.db.query(`${base} ORDER BY created_at DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, params),
      this.db.query(`SELECT COUNT(*)::int total FROM (${base}) y`, params),
      this.db.query(
        `SELECT COUNT(*) FILTER (WHERE COALESCE(p.sale_price, p.price, 0) <= 0)::int no_price,
                COUNT(*) FILTER (WHERE p.iva_code IS NULL OR NOT COALESCE(t.is_active, false))::int iva_invalid,
                COUNT(*) FILTER (WHERE COALESCE(p.barcode, '') = '')::int no_barcode,
                COUNT(*) FILTER (WHERE COALESCE(p.tariff_code, '') = '')::int no_tariff
         FROM products p LEFT JOIN iva_tariffs t ON t.code = p.iva_code
         WHERE p.company_id = $1 AND p.archived_at IS NULL AND p.is_active`,
        [companyId],
      ),
    ]);
    return {
      items: rows.rows.map((r) => {
        const price = Number(r.sale_price);
        const cost = r.last_cost === null ? null : Number(r.last_cost);
        const rate = Number(r.iva_rate);
        return {
          ...r,
          sale_price: price,
          cost_price: r.cost_price === null ? null : Number(r.cost_price),
          last_cost: cost,
          iva_rate: rate,
          ad_valorem_rate: Number(r.ad_valorem_rate),
          min_stock: r.min_stock === null ? null : Number(r.min_stock),
          available: Number(r.available),
          pvp: r2(price * (1 + rate / 100)),
          margin_percent: cost && price > 0 ? r2(((price - cost) / price) * 100) : null,
        };
      }),
      total: count.rows[0].total,
      page,
      pageSize,
      alerts: alerts.rows[0],
    };
  }

  // ─── Ficha rápida ────────────────────────────────────────────────────────
  private async quickData(companyId: string, body: any, partial: boolean) {
    const out: Record<string, unknown> = {};
    const str = (key: string, max: number) => (body?.[key] === undefined ? undefined : String(body[key] ?? '').trim().slice(0, max) || null);
    if (!partial || body?.name !== undefined) {
      const name = str('name', 200);
      if (!name || name.length < 2) throw new BadRequestException('Escribe el nombre del producto.');
      out.name = name;
    }
    if (!partial || body?.sku !== undefined) {
      const sku = str('sku', 80);
      if (!sku) throw new BadRequestException('Escribe el código (SKU) del producto.');
      out.sku = sku.toUpperCase();
    }
    if (body?.barcode !== undefined) {
      const barcode = str('barcode', 40);
      if (barcode && !/^[0-9A-Za-z-]{4,40}$/.test(barcode)) throw new BadRequestException('El código de barras solo admite letras, números y guiones.');
      out.barcode = barcode;
    }
    if (body?.category_id !== undefined) {
      const categoryId = body.category_id || null;
      if (categoryId) {
        if (!UUID.test(categoryId)) throw new BadRequestException('Categoría no válida.');
        const cat = await this.db.query('SELECT name FROM product_categories WHERE id = $1 AND company_id = $2', [categoryId, companyId]);
        if (!cat.rowCount) throw new BadRequestException('La categoría no pertenece a esta empresa.');
        out.category = cat.rows[0].name;
      }
      out.category_id = categoryId;
    }
    if (!partial || body?.iva_code !== undefined) {
      const t = await this.tariff(body?.iva_code ?? '4', true);
      out.iva_code = t.code;
      out.iva_rate = t.rate;
    }
    if (body?.ice_code !== undefined) {
      // ICE (D76): código de 4 dígitos de la tabla del SRI; la tarifa se configura en Impuestos → ICE.
      const ice = String(body.ice_code ?? '').trim();
      if (ice && !/^\d{4}$/.test(ice)) throw new BadRequestException('El código ICE tiene 4 dígitos (tabla del SRI).');
      out.ice_code = ice || null;
    }
    if (body?.tariff_code !== undefined) {
      const tc = str('tariff_code', 13);
      if (tc && !/^\d{4}(\.?\d{2}){0,3}(\.?\d{2,4})?$/.test(tc.replace(/\s/g, ''))) throw new BadRequestException('La subpartida arancelaria son 10 dígitos (por ejemplo 8421.23.00.00).');
      out.tariff_code = tc ? tc.replace(/\s/g, '') : null;
    }
    for (const [key, label, max] of [['ad_valorem_rate', 'El ad valorem', 100], ['sale_price', 'El precio', 10_000_000], ['cost_price', 'El costo', 10_000_000], ['min_stock', 'El stock mínimo', 10_000_000]] as const) {
      if (body?.[key] === undefined || body[key] === null || body[key] === '') {
        if (!partial && key === 'sale_price') throw new BadRequestException('Escribe el precio de venta.');
        if (body?.[key] === null || body?.[key] === '') out[key] = key === 'ad_valorem_rate' ? 0 : null;
        continue;
      }
      const n = Number(body[key]);
      if (!Number.isFinite(n) || n < 0 || n > max) throw new BadRequestException(`${label} no es válido.`);
      out[key] = key === 'min_stock' ? Math.round(n) : key === 'ad_valorem_rate' ? n : r2(n);
    }
    if (out.sale_price !== undefined) out.price = out.sale_price;
    // Datos completos de la ficha (antes solo en «Avanzado»).
    for (const [key, max] of [['commercial_name', 160], ['short_description', 500], ['description', 4000], ['reference', 120]] as const) {
      const v = str(key, max);
      if (v !== undefined) out[key] = v;
    }
    // ¿Tiene fecha de vencimiento? (D45): solo entonces se pide lote y vencimiento al entrar mercadería.
    if (body?.has_expiry !== undefined) out.has_expiry = body.has_expiry === true;
    // Cómo se vende (D54): por unidad o fraccionable (metros, kilos, litros) con su unidad de medida.
    if (body?.allows_decimals !== undefined) out.allows_decimals = body.allows_decimals === true;
    if (body?.measure_unit !== undefined) {
      const unit = String(body.measure_unit ?? '').trim().slice(0, 12);
      if (!unit) throw new BadRequestException('Escribe la unidad de medida (u, m, kg, l…).');
      out.measure_unit = unit;
    }
    if (body?.scale_plu !== undefined) {
      const plu = String(body.scale_plu ?? '').trim();
      if (plu && !/^\d{1,5}$/.test(plu)) throw new BadRequestException('El PLU de balanza son hasta 5 dígitos.');
      out.scale_plu = plu ? plu.padStart(5, '0') : null;
    }
    // Garantía en meses (D56): se imprime en el ticket y se consulta por serie.
    if (body?.warranty_months !== undefined) {
      const months = Number(body.warranty_months || 0);
      if (!Number.isInteger(months) || months < 0 || months > 120) throw new BadRequestException('La garantía va de 0 a 120 meses.');
      out.warranty_months = months;
    }
    if (body?.pos_quick !== undefined) out.pos_quick = body.pos_quick === true;
    if (body?.tracking_type !== undefined) {
      if (!['none', 'lot', 'serial', 'lot_and_serial'].includes(body.tracking_type)) throw new BadRequestException('Tipo de control no válido.');
      out.tracking_type = body.tracking_type;
    }
    if (body?.product_type !== undefined) {
      if (!['physical', 'service', 'combo', 'sample'].includes(body.product_type)) throw new BadRequestException('Tipo de artículo no válido.');
      out.product_type = body.product_type;
    }
    for (const [key, table, label] of [['brand_id', 'product_brands', 'La marca'], ['manufacturer_id', 'product_manufacturers', 'El fabricante'], ['model_id', 'product_models', 'El modelo'], ['family_id', 'product_families', 'La familia']] as const) {
      if (body?.[key] === undefined) continue;
      const id = body[key] || null;
      if (id) {
        if (!UUID.test(id)) throw new BadRequestException(`${label} no es válido.`);
        const row = (await this.db.query(`SELECT name${key === 'model_id' ? ', brand_id' : ''} FROM ${table} WHERE id = $1 AND company_id = $2`, [id, companyId])).rows[0];
        if (!row) throw new BadRequestException(`${label} no pertenece a esta empresa.`);
        if (key === 'brand_id') out.brand = row.name;
        if (key === 'model_id' && row.brand_id && body.brand_id && row.brand_id !== body.brand_id) throw new BadRequestException('El modelo no pertenece a la marca elegida.');
      } else if (key === 'brand_id') out.brand = null;
      out[key] = id;
    }
    if (body?.is_active !== undefined) {
      if (typeof body.is_active !== 'boolean') throw new BadRequestException('Indica si el producto está activo.');
      out.is_active = body.is_active;
    }
    return out;
  }

  private conflict(error: unknown): never {
    if ((error as { code?: string }).code === '23505') {
      const c = String((error as { constraint?: string }).constraint ?? '');
      throw new ConflictException(c.includes('scale_plu') ? 'Ese PLU de balanza ya lo tiene otro producto.' : c.includes('barcode') ? 'Ese código de barras ya lo tiene otro producto.' : 'Ese código (SKU) ya lo tiene otro producto.');
    }
    throw error;
  }

  async create(companyId: string, userId: string, body: any) {
    // Los productos nuevos heredan la tarifa IVA y el ad valorem por defecto de su categoría.
    if (body?.category_id && UUID.test(String(body.category_id))) {
      const cat = (await this.db.query('SELECT default_iva_code, default_ad_valorem_rate FROM product_categories WHERE id = $1 AND company_id = $2', [body.category_id, companyId])).rows[0];
      if (cat) {
        if ((body.iva_code === undefined || body.iva_code === null || body.iva_code === '') && cat.default_iva_code) body.iva_code = cat.default_iva_code;
        if ((body.ad_valorem_rate === undefined || body.ad_valorem_rate === null || body.ad_valorem_rate === '') && cat.default_ad_valorem_rate !== null) body.ad_valorem_rate = Number(cat.default_ad_valorem_rate);
      }
    }
    const data = await this.quickData(companyId, body, false);
    const keys = Object.keys(data);
    try {
      const row = (await this.db.query(
        `INSERT INTO products(company_id, ${keys.join(', ')}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`,
        [companyId, ...keys.map((k) => data[k])],
      )).rows[0];
      await this.audit(companyId, userId, 'product.quick', row.id, data);
      return row;
    } catch (error) {
      this.conflict(error);
    }
  }

  async update(companyId: string, userId: string, id: string, body: any) {
    const current = (await this.db.query('SELECT archived_at FROM products WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
    if (!current) throw new NotFoundException('Producto no encontrado.');
    if (current.archived_at) throw new ConflictException('El producto está archivado: restáuralo antes de editarlo.');
    const data = await this.quickData(companyId, body, true);
    const keys = Object.keys(data);
    if (!keys.length) throw new BadRequestException('No hay cambios.');
    try {
      await this.db.query(
        `UPDATE products SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = now() WHERE id = $1 AND company_id = $2`,
        [id, companyId, ...keys.map((k) => data[k])],
      );
      await this.audit(companyId, userId, 'product.edit', id, data);
      return { id };
    } catch (error) {
      this.conflict(error);
    }
  }

  // ─── Cambios masivos ─────────────────────────────────────────────────────
  private async targetIds(companyId: string, body: any) {
    if (Array.isArray(body?.product_ids) && body.product_ids.length) {
      if (body.product_ids.length > 2000 || !body.product_ids.every((v: unknown) => typeof v === 'string' && UUID.test(v))) throw new BadRequestException('Selección de productos no válida.');
      return (await this.db.query('SELECT id FROM products WHERE company_id = $1 AND id = ANY($2::uuid[]) AND archived_at IS NULL', [companyId, body.product_ids])).rows.map((r) => r.id as string);
    }
    if (body?.category_id && UUID.test(body.category_id)) {
      return (await this.db.query('SELECT id FROM products WHERE company_id = $1 AND category_id = $2 AND archived_at IS NULL', [companyId, body.category_id])).rows.map((r) => r.id as string);
    }
    if (body?.from_iva_code) {
      return (await this.db.query('SELECT id FROM products WHERE company_id = $1 AND iva_code IS NOT DISTINCT FROM $2 AND archived_at IS NULL', [companyId, body.from_iva_code])).rows.map((r) => r.id as string);
    }
    throw new BadRequestException('Elige los productos (selección, categoría o tarifa actual).');
  }

  /** Precio por porcentaje (+/-) o por margen sobre el costo real de importación. */
  async bulkPrice(companyId: string, userId: string, body: any) {
    const ids = await this.targetIds(companyId, body);
    if (!ids.length) throw new BadRequestException('No hay productos que cumplan la condición.');
    const rounding = ['cent', 'five_cents', 'whole'].includes(body?.rounding) ? body.rounding : 'cent';
    const round = (sql: string) => (rounding === 'whole' ? `round(${sql})` : rounding === 'five_cents' ? `round(${sql} * 20) / 20` : `round(${sql}, 2)`);
    let result;
    if (body?.mode === 'margin') {
      const margin = Number(body?.margin_percent);
      if (!Number.isFinite(margin) || margin <= 0 || margin >= 100) throw new BadRequestException('El margen debe estar entre 0 y 100 % (sobre el precio de venta).');
      // Margen sobre precio: precio = costo / (1 − margen).
      result = await this.db.query(
        `UPDATE products p SET sale_price = ${round(`(${LAST_COST_SQL}) / (1 - $3 / 100.0)`)}, price = ${round(`(${LAST_COST_SQL}) / (1 - $3 / 100.0)`)}, updated_at = now()
         WHERE p.company_id = $1 AND p.id = ANY($2::uuid[]) AND (${LAST_COST_SQL}) IS NOT NULL RETURNING p.id`,
        [companyId, ids, margin],
      );
    } else {
      const percent = Number(body?.percent);
      if (!Number.isFinite(percent) || percent <= -90 || percent > 500 || percent === 0) throw new BadRequestException('El porcentaje debe estar entre −90 % y 500 % (distinto de 0).');
      result = await this.db.query(
        `UPDATE products p SET sale_price = ${round('COALESCE(p.sale_price, p.price, 0) * (1 + $3 / 100.0)')}, price = ${round('COALESCE(p.sale_price, p.price, 0) * (1 + $3 / 100.0)')}, updated_at = now()
         WHERE p.company_id = $1 AND p.id = ANY($2::uuid[]) AND COALESCE(p.sale_price, p.price, 0) > 0 RETURNING p.id`,
        [companyId, ids, percent],
      );
    }
    await this.audit(companyId, userId, 'product.bulkprc', null, { mode: body?.mode ?? 'percent', percent: body?.percent, margin: body?.margin_percent, rounding, count: result.rowCount });
    return { updated: result.rowCount, skipped: ids.length - (result.rowCount ?? 0) };
  }

  async bulkIva(companyId: string, userId: string, body: any) {
    const ids = await this.targetIds(companyId, body);
    if (!ids.length) throw new BadRequestException('No hay productos que cumplan la condición.');
    const t = await this.tariff(body?.to_iva_code, true);
    const result = await this.db.query(
      'UPDATE products SET iva_code = $3, iva_rate = $4, updated_at = now() WHERE company_id = $1 AND id = ANY($2::uuid[]) RETURNING id',
      [companyId, ids, t.code, t.rate],
    );
    await this.audit(companyId, userId, 'product.bulkiva', null, { to: t.code, from: body?.from_iva_code ?? null, count: result.rowCount });
    return { updated: result.rowCount };
  }

  // ─── Códigos de barras internos (EAN-13 con prefijo 20) ──────────────────
  /** Siguiente EAN-13 interno libre de la empresa: 20 + 10 dígitos consecutivos + verificador. */
  private async nextBarcode(client: { query: DatabaseService['query'] }, companyId: string): Promise<string> {
    for (let attempt = 0; attempt < 50; attempt++) {
      const n = (await client.query(
        `INSERT INTO company_barcode_sequences(company_id, last_value) VALUES ($1, 1)
         ON CONFLICT (company_id) DO UPDATE SET last_value = company_barcode_sequences.last_value + 1, updated_at = now()
         RETURNING last_value`,
        [companyId],
      )).rows[0].last_value;
      const base = `20${String(n).padStart(10, '0')}`;
      const sum = base.split('').reduce((t, d, i) => t + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
      const code = `${base}${(10 - (sum % 10)) % 10}`;
      // Por si alguien ya escribió ese número a mano: se salta.
      const used = (await client.query(
        `SELECT 1 FROM products WHERE company_id = $1 AND barcode = $2
         UNION ALL SELECT 1 FROM product_identifiers WHERE company_id = $1 AND normalized_value = $2 LIMIT 1`,
        [companyId, code],
      )).rowCount;
      if (!used) return code;
    }
    throw new ConflictException('No se pudo generar un código de barras libre.');
  }

  /** Un código nuevo para el formulario (queda reservado aunque no se guarde el producto). */
  async generateBarcode(companyId: string) {
    return { barcode: await this.nextBarcode(this.db, companyId) };
  }

  /** Asigna un código interno a los productos indicados que no tienen código de barras. */
  async assignBarcodes(companyId: string, userId: string, body: any) {
    const ids: string[] = Array.isArray(body?.product_ids) ? body.product_ids.filter((v: unknown) => typeof v === 'string' && UUID.test(v)) : [];
    if (!ids.length) throw new BadRequestException('Elige los productos.');
    if (ids.length > 2000) throw new BadRequestException('Máximo 2000 productos a la vez.');
    const client = await this.db.getPool().connect();
    const assigned: Array<{ id: string; barcode: string }> = [];
    try {
      await client.query('BEGIN');
      const rows = (await client.query(
        `SELECT id FROM products WHERE company_id = $1 AND id = ANY($2::uuid[]) AND COALESCE(barcode, '') = '' AND archived_at IS NULL ORDER BY name FOR UPDATE`,
        [companyId, ids],
      )).rows;
      for (const r of rows) {
        const code = await this.nextBarcode(client, companyId);
        await client.query('UPDATE products SET barcode = $3, updated_at = now() WHERE id = $1 AND company_id = $2', [r.id, companyId, code]);
        assigned.push({ id: r.id, barcode: code });
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      this.conflict(error);
    } finally {
      client.release();
    }
    if (assigned.length) await this.audit(companyId, userId, 'product.barcode', null, { count: assigned.length });
    return { assigned: assigned.length, skipped: ids.length - assigned.length, items: assigned };
  }

  // ─── Etiquetas con código de barras ──────────────────────────────────────
  /** Datos para imprimir etiquetas: nombre, SKU, código de barras y PVP con IVA. */
  async labels(companyId: string, body: any) {
    const ids: string[] = Array.isArray(body?.ids) ? body.ids.filter((v: unknown) => typeof v === 'string' && UUID.test(v)) : [];
    if (!ids.length) return [];
    if (ids.length > 500) throw new BadRequestException('Máximo 500 productos por impresión.');
    const company = (await this.db.query('SELECT COALESCE(trade_name, legal_name) name FROM companies WHERE id = $1', [companyId])).rows[0];
    return (await this.db.query(
      `SELECT p.id, p.name, p.commercial_name, p.sku, p.barcode, COALESCE(p.sale_price, p.price, 0)::numeric net, COALESCE(p.iva_rate, 0)::numeric iva_rate, t.name iva_name
       FROM products p LEFT JOIN iva_tariffs t ON t.code = p.iva_code
       WHERE p.company_id = $1 AND p.id = ANY($2::uuid[]) AND p.archived_at IS NULL
       ORDER BY array_position($2::uuid[], p.id)`,
      [companyId, ids],
    )).rows.map((r) => {
      const net = Number(r.net);
      const rate = Number(r.iva_rate);
      return { ...r, net, iva_rate: rate, pvp: r2(net * (1 + rate / 100)), company: company?.name ?? null };
    });
  }

  // ─── Carga masiva desde Excel / CSV ──────────────────────────────────────
  /**
   * Recibe las filas ya leídas del archivo (el navegador lee el Excel) y las valida igual que la
   * ficha. `commit: false` solo devuelve la revisión fila por fila; `commit: true` crea o actualiza
   * las filas válidas (las que tienen error se saltan). Con `create_catalogs` se crean las
   * categorías y marcas que no existan; con `update_existing` un SKU ya registrado se actualiza.
   */
  async importProducts(companyId: string, userId: string, body: any) {
    const rows: any[] = Array.isArray(body?.rows) ? body.rows : [];
    if (!rows.length) throw new BadRequestException('El archivo no tiene filas con productos.');
    if (rows.length > 2000) throw new BadRequestException('Máximo 2000 productos por archivo: divídelo en partes.');
    const commit = body?.commit === true;
    const updateExisting = body?.update_existing === true;
    const createCatalogs = body?.create_catalogs === true;
    const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
    const number = (v: unknown) => {
      if (v === null || v === undefined || String(v).trim() === '') return null;
      const n = Number(String(v).replace(/[$\s%]/g, '').replace(',', '.'));
      return Number.isFinite(n) ? n : NaN;
    };
    const key = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

    const [tariffs, categories, brands, existing] = await Promise.all([
      this.db.query('SELECT code, name, rate, is_active FROM iva_tariffs ORDER BY sort_order, code'),
      this.db.query('SELECT id, name, is_active, default_iva_code, default_ad_valorem_rate FROM product_categories WHERE company_id = $1', [companyId]),
      this.db.query('SELECT id, name FROM product_brands WHERE company_id = $1', [companyId]),
      this.db.query(
        `SELECT id, company_id, upper(btrim(sku)) sku, barcode FROM products
         WHERE company_id = $3 AND (upper(btrim(sku)) = ANY($1::text[]) OR barcode = ANY($2::text[]))`,
        [rows.map((r) => text(r?.sku, 80).toUpperCase()).filter(Boolean), rows.map((r) => text(r?.barcode, 40)).filter(Boolean), companyId],
      ),
    ]);
    const active = tariffs.rows.filter((t) => t.is_active);
    const catByName = new Map(categories.rows.map((c) => [key(c.name), c]));
    const brandByName = new Map(brands.rows.map((b) => [key(b.name), b]));
    const skuOwner = new Map(existing.rows.filter((r) => r.sku).map((r) => [r.sku as string, r]));
    const barcodeOwner = new Map(existing.rows.filter((r) => r.barcode).map((r) => [r.barcode as string, r]));

    /** «15», «15%», «0», «5», «exento», «no objeto» o el código SRI → tarifa vigente. */
    const resolveIva = (raw: unknown, fallback: string | null) => {
      const v = key(String(raw ?? ''));
      if (!v) return active.find((t) => t.code === (fallback ?? '4')) ?? active.find((t) => t.code === '4') ?? null;
      if (v.includes('exent')) return active.find((t) => t.code === '7') ?? null;
      if (v.includes('no objeto')) return active.find((t) => t.code === '6') ?? null;
      const byCode = /^\d{1,2}$/.test(v) && !['0', '5', '15'].includes(v) ? active.find((t) => t.code === v) : null;
      if (byCode) return byCode;
      const rate = number(v);
      if (rate === null || Number.isNaN(rate)) return undefined;
      const matches = active.filter((t) => Number(t.rate) === rate);
      // Con 0 % hay varias (0 %, exento, no objeto): se usa la tarifa 0 % (código 0).
      return matches.find((t) => ['4', '5', '0'].includes(t.code)) ?? matches[0] ?? undefined;
    };

    const seenSku = new Map<string, number>();
    const seenBarcode = new Map<string, number>();
    const newCategories = new Set<string>();
    const newBrands = new Set<string>();
    const result = rows.map((raw, index) => {
      const errors: string[] = [];
      const warnings: string[] = [];
      const line = Number(raw?.__row) || index + 2;
      const sku = text(raw?.sku, 80).toUpperCase();
      const name = text(raw?.name, 200);
      const barcode = text(raw?.barcode, 40);
      if (!name || name.length < 2) errors.push('Falta el nombre.');
      if (!sku) errors.push('Falta el SKU.');
      if (sku && seenSku.has(sku)) errors.push(`SKU repetido en el archivo (fila ${seenSku.get(sku)}).`);
      if (sku) seenSku.set(sku, line);
      if (barcode && !/^[0-9A-Za-z-]{4,40}$/.test(barcode)) errors.push('Código de barras no válido (solo letras, números y guiones).');
      if (barcode && seenBarcode.has(barcode)) errors.push(`Código de barras repetido en el archivo (fila ${seenBarcode.get(barcode)}).`);
      if (barcode) seenBarcode.set(barcode, line);

      const owner = sku ? skuOwner.get(sku) : undefined;
      let action: 'create' | 'update' = 'create';
      if (owner) {
        if (updateExisting) action = 'update';
        else errors.push('Ese SKU ya existe. Marca «Actualizar los que ya existen» para modificarlo.');
      }
      const bOwner = barcode ? barcodeOwner.get(barcode) : undefined;
      if (bOwner && bOwner.id !== owner?.id) errors.push('Ese código de barras ya lo tiene otro producto.');

      const categoryName = text(raw?.category, 120);
      let category = categoryName ? catByName.get(key(categoryName)) : undefined;
      if (categoryName && !category) {
        if (createCatalogs) newCategories.add(categoryName);
        else errors.push(`La categoría «${categoryName}» no existe. Créala o marca «Crear categorías y marcas nuevas».`);
      }
      if (category && !category.is_active) warnings.push(`La categoría «${category.name}» está inactiva.`);
      const brandName = text(raw?.brand, 120);
      if (brandName && !brandByName.get(key(brandName))) {
        if (createCatalogs) newBrands.add(brandName);
        else errors.push(`La marca «${brandName}» no existe. Créala o marca «Crear categorías y marcas nuevas».`);
      }

      const iva = resolveIva(raw?.iva, category?.default_iva_code ?? null);
      if (iva === undefined || iva === null) errors.push(`Tarifa de IVA no reconocida: «${text(raw?.iva, 20)}». Usa 15, 5, 0, exento o no objeto.`);
      const rate = iva ? Number(iva.rate) : 0;

      const net = number(raw?.price);
      const gross = number(raw?.pvp);
      let price: number | null = null;
      if (Number.isNaN(net) || Number.isNaN(gross)) errors.push('El precio no es un número.');
      else if (net !== null) price = r2(net);
      else if (gross !== null) price = r2(gross / (1 + rate / 100));
      if (price === null && action === 'create' && !Number.isNaN(net) && !Number.isNaN(gross)) errors.push('Falta el precio (sin IVA o PVP).');
      if (price !== null && price <= 0) errors.push('El precio debe ser mayor a 0.');

      const numbers: Record<string, number | null> = {};
      for (const [k, label, max] of [['cost', 'costo', 10_000_000], ['min_stock', 'stock mínimo', 10_000_000], ['ad_valorem', 'ad valorem', 100]] as const) {
        const v = number(raw?.[k]);
        if (Number.isNaN(v) || (v !== null && (v < 0 || v > max))) errors.push(`El ${label} no es válido.`);
        numbers[k] = Number.isNaN(v) ? null : v;
      }
      const tariff = text(raw?.tariff_code, 20).replace(/\s/g, '');
      if (tariff && !/^\d{4}(\.?\d{2}){0,3}(\.?\d{2,4})?$/.test(tariff)) errors.push('Subpartida no válida (10 dígitos, p. ej. 8421.23.00.00).');
      if (!tariff) warnings.push('Sin subpartida arancelaria.');
      if (!barcode) warnings.push(body?.generate_barcodes === true && action === 'create' ? 'Se generará un código de barras interno.' : 'Sin código de barras.');
      if (price !== null && numbers.cost && price < numbers.cost) warnings.push('El precio está por debajo del costo.');

      return {
        row: line, sku, name, action: errors.length ? 'error' : action, errors, warnings,
        product_id: owner?.id ?? null,
        category: categoryName || null, category_new: Boolean(categoryName && !category), brand: brandName || null,
        iva_code: iva ? iva.code : null, iva_name: iva ? iva.name : null, price, pvp: price !== null ? r2(price * (1 + rate / 100)) : null,
        data: {
          name, sku, barcode: barcode || null, commercial_name: text(raw?.commercial_name, 160) || undefined, description: text(raw?.description, 4000) || undefined,
          iva_code: iva?.code, tariff_code: tariff || undefined, sale_price: price ?? undefined,
          cost_price: numbers.cost ?? undefined, min_stock: numbers.min_stock ?? undefined, ad_valorem_rate: numbers.ad_valorem ?? undefined,
          _category: categoryName, _brand: brandName,
        },
      };
    });

    const summary = {
      total: result.length,
      create: result.filter((r) => r.action === 'create').length,
      update: result.filter((r) => r.action === 'update').length,
      errors: result.filter((r) => r.action === 'error').length,
      new_categories: [...newCategories],
      new_brands: [...newBrands],
    };
    const strip = (r: (typeof result)[number]) => {
      const { data, ...rest } = r;
      void data;
      return rest;
    };
    if (!commit) return { summary, rows: result.map(strip) };

    // Confirmación: primero los catálogos nuevos, luego cada fila válida por separado.
    for (const name of newCategories) {
      const row = (await this.db.query('INSERT INTO product_categories(company_id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id, name, is_active, default_iva_code, default_ad_valorem_rate', [companyId, name])).rows[0];
      if (row) catByName.set(key(name), row);
    }
    for (const name of newBrands) {
      const row = (await this.db.query('INSERT INTO product_brands(company_id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id, name', [companyId, name])).rows[0];
      if (row) brandByName.set(key(name), row);
    }
    // Por si ON CONFLICT no devolvió fila (nombre repetido con otra capitalización), se recarga.
    if ([...newCategories].some((n) => !catByName.get(key(n))) || [...newBrands].some((n) => !brandByName.get(key(n)))) {
      for (const c of (await this.db.query('SELECT id, name, is_active, default_iva_code, default_ad_valorem_rate FROM product_categories WHERE company_id = $1', [companyId])).rows) catByName.set(key(c.name), c);
      for (const b of (await this.db.query('SELECT id, name FROM product_brands WHERE company_id = $1', [companyId])).rows) brandByName.set(key(b.name), b);
    }

    let created = 0;
    let updated = 0;
    const failed: Array<{ row: number; sku: string; error: string }> = [];
    for (const r of result) {
      if (r.action === 'error') continue;
      const { _category, _brand, ...data } = r.data;
      const payload: Record<string, unknown> = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
      if (_category) payload.category_id = catByName.get(key(_category))?.id ?? null;
      if (_brand) payload.brand_id = brandByName.get(key(_brand))?.id ?? null;
      const source = rows[result.indexOf(r)] ?? {};
      // Columna de IVA vacía: al crear se hereda de la categoría; al actualizar no se toca.
      if (String(source.iva ?? '').trim() === '') delete payload.iva_code;
      // Al actualizar, una celda vacía no borra lo que ya tiene el producto.
      if (r.action === 'update' && String(source.barcode ?? '').trim() === '') delete payload.barcode;
      try {
        if (r.action === 'update' && r.product_id) {
          await this.update(companyId, userId, r.product_id, payload);
          updated++;
        } else {
          const row = await this.create(companyId, userId, payload);
          // Opción de la carga: los que vienen sin código de barras reciben uno interno.
          if (body?.generate_barcodes === true && !payload.barcode && row?.id) {
            await this.db.query('UPDATE products SET barcode = $3 WHERE id = $1 AND company_id = $2', [row.id, companyId, await this.nextBarcode(this.db, companyId)]);
          }
          created++;
        }
      } catch (error) {
        failed.push({ row: r.row, sku: r.sku, error: error instanceof Error ? error.message : 'Error al guardar.' });
      }
    }
    await this.audit(companyId, userId, 'product.import', null, { created, updated, skipped: summary.errors, failed: failed.length, new_categories: summary.new_categories, new_brands: summary.new_brands });
    return { summary: { ...summary, created, updated, failed: failed.length }, failed };
  }
}

@Controller('api/product-admin')
export class ProductAdminController {
  constructor(private readonly service: ProductAdminService) {}

  @Get('products') @Permissions('products.read')
  overview(@Req() req: any, @Query() q: unknown) { return this.service.overview(req.user.company_id, q); }

  @Post('products') @Permissions('products.write')
  create(@Req() req: any, @Body() body: unknown) { return this.service.create(req.user.company_id, req.user.sub, body); }

  @Patch('products/:id') @Permissions('products.write')
  update(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.update(req.user.company_id, req.user.sub, id, body); }

  @Post('bulk-price') @Permissions('products.write')
  bulkPrice(@Req() req: any, @Body() body: unknown) { return this.service.bulkPrice(req.user.company_id, req.user.sub, body); }

  @Post('barcodes/generate') @Permissions('products.write')
  generateBarcode(@Req() req: any) { return this.service.generateBarcode(req.user.company_id); }

  @Post('barcodes/assign') @Permissions('products.write')
  assignBarcodes(@Req() req: any, @Body() body: unknown) { return this.service.assignBarcodes(req.user.company_id, req.user.sub, body); }

  @Post('labels') @Permissions('products.read')
  labels(@Req() req: any, @Body() body: unknown) { return this.service.labels(req.user.company_id, body); }

  @Post('import') @Permissions('products.write')
  importProducts(@Req() req: any, @Body() body: unknown) { return this.service.importProducts(req.user.company_id, req.user.sub, body); }

  @Post('bulk-iva') @Permissions('products.write')
  bulkIva(@Req() req: any, @Body() body: unknown) { return this.service.bulkIva(req.user.company_id, req.user.sub, body); }

  /** Catálogo de tarifas IVA del SRI (lo usan productos, POS y ventas). */
  @Get('iva-tariffs')
  ivaTariffs() { return this.service.ivaTariffs(); }

  @Patch('iva-tariffs/:code') @Permissions('tax.parameters')
  updateIva(@Req() req: any, @Param('code') code: string, @Body() body: unknown) { return this.service.updateIvaTariff(req.user.sub, req.user.company_id, code, body); }
}
