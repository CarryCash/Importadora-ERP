import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { Permissions } from '../auth/permissions.decorator';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Campos que una plantilla puede traer para un producto nuevo. */
const TEMPLATE_KEYS = ['category_id', 'iva_code', 'measure_unit', 'allows_decimals', 'tracking_type', 'has_expiry', 'warranty_months', 'pos_quick', 'product_type'] as const;

/** Plantillas de ejemplo por tipo de negocio (se siembran al primer uso; la empresa las edita o desactiva). */
const SAMPLE_TEMPLATES: Array<{ name: string; business_type: string; defaults: Record<string, unknown> }> = [
  { name: 'Minimarket: producto por unidad', business_type: 'Minimarket', defaults: { measure_unit: 'u', allows_decimals: false, has_expiry: true, pos_quick: false, presentations: [{ name: 'Paquete x 6', factor: 6 }] } },
  { name: 'Ferretería: cable o manguera por metro', business_type: 'Ferretería', defaults: { measure_unit: 'm', allows_decimals: true, has_expiry: false, presentations: [{ name: 'Rollo x 100 m', factor: 100 }] } },
  { name: 'Ferretería: tornillos por caja y unidad', business_type: 'Ferretería', defaults: { measure_unit: 'u', allows_decimals: false, has_expiry: false, presentations: [{ name: 'Funda x 50', factor: 50 }, { name: 'Caja x 500', factor: 500 }] } },
  { name: 'Distribuidora: caja y unidad', business_type: 'Distribuidora', defaults: { measure_unit: 'u', allows_decimals: false, presentations: [{ name: 'Caja x 12', factor: 12 }, { name: 'Caja x 24', factor: 24 }] } },
  { name: 'Farmacia: medicamento con lote', business_type: 'Farmacia', defaults: { measure_unit: 'u', allows_decimals: false, tracking_type: 'lot', has_expiry: true, presentations: [{ name: 'Caja x 10', factor: 10 }] } },
  { name: 'Tecnología: celular con IMEI y garantía', business_type: 'Tienda de tecnología', defaults: { measure_unit: 'u', allows_decimals: false, tracking_type: 'serial', has_expiry: false, warranty_months: 12 } },
  { name: 'Ropa: prenda con talla y color', business_type: 'Ropa', defaults: { measure_unit: 'u', allows_decimals: false, has_expiry: false } },
  { name: 'Supermercado: producto pesado en balanza', business_type: 'Supermercado', defaults: { measure_unit: 'kg', allows_decimals: true, has_expiry: true, pos_quick: true } },
  { name: 'Bodega: caja, paquete y unidad', business_type: 'Bodega', defaults: { measure_unit: 'u', allows_decimals: false, presentations: [{ name: 'Paquete x 6', factor: 6 }, { name: 'Caja x 24', factor: 24 }] } },
];

type Presentation = { name: string; factor: number; barcode: string | null; sale_price: number | null; is_active: boolean };

/**
 * Presentaciones y plantillas de productos (D54, D56):
 *  - Presentaciones: unidad, paquete, caja… con su factor (cuántas unidades base trae), su código de
 *    barras y opcionalmente su precio. La caja descuenta el stock en la unidad base.
 *  - Plantillas: valores iniciales de la ficha por tipo de negocio.
 */
@Injectable()
export class ProductSalesService {
  constructor(private readonly db: DatabaseService) {}

  private async audit(companyId: string, userId: string, action: string, id: string | null, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'products', $4, 200, $5::jsonb)`,
      [companyId, userId, action, id, JSON.stringify(changes)],
    );
  }

  async presentations(companyId: string, productId: string) {
    const product = (await this.db.query('SELECT id, measure_unit, sale_price, price FROM products WHERE id = $1 AND company_id = $2', [productId, companyId])).rows[0];
    if (!product) throw new NotFoundException('Producto no encontrado.');
    const rows = (await this.db.query(
      `SELECT id, name, factor::float factor, barcode, sale_price::float sale_price, is_active, sort_order,
              EXISTS (SELECT 1 FROM sales_items si WHERE si.presentation_id = pp.id) used
       FROM product_presentations pp WHERE product_id = $1 AND company_id = $2 ORDER BY sort_order, factor`,
      [productId, companyId],
    )).rows;
    return { measure_unit: product.measure_unit, unit_price: Number(product.sale_price ?? product.price ?? 0), presentations: rows };
  }

  /** Reemplaza las presentaciones del producto. Las ya vendidas no se borran: se desactivan. */
  async savePresentations(companyId: string, userId: string, productId: string, body: any) {
    const list: any[] = Array.isArray(body?.presentations) ? body.presentations : null as never;
    if (!list) throw new BadRequestException('Envía la lista de presentaciones.');
    if (list.length > 20) throw new BadRequestException('Máximo 20 presentaciones por producto.');
    const clean: Array<Presentation & { id: string | null }> = list.map((p, i) => {
      const name = String(p?.name ?? '').trim().slice(0, 60);
      if (name.length < 2) throw new BadRequestException(`Escribe el nombre de la presentación ${i + 1} (ej.: Caja x 24).`);
      const factor = Number(p?.factor);
      if (!Number.isFinite(factor) || factor <= 0 || factor > 1_000_000) throw new BadRequestException(`${name}: escribe cuántas unidades trae.`);
      const barcode = String(p?.barcode ?? '').trim();
      if (barcode && !/^[0-9A-Za-z-]{4,40}$/.test(barcode)) throw new BadRequestException(`${name}: el código de barras solo admite letras, números y guiones.`);
      const price = p?.sale_price === null || p?.sale_price === undefined || p?.sale_price === '' ? null : Number(p.sale_price);
      if (price !== null && (!Number.isFinite(price) || price <= 0)) throw new BadRequestException(`${name}: el precio no es válido.`);
      return { id: typeof p?.id === 'string' && UUID.test(p.id) ? p.id : null, name, factor: Math.round(factor * 1000) / 1000, barcode: barcode || null, sale_price: price, is_active: p?.is_active !== false };
    });
    const names = new Set<string>();
    for (const p of clean) {
      const key = p.name.toLowerCase();
      if (names.has(key)) throw new BadRequestException(`La presentación «${p.name}» está repetida.`);
      names.add(key);
    }
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const product = (await client.query('SELECT id, barcode FROM products WHERE id = $1 AND company_id = $2 FOR UPDATE', [productId, companyId])).rows[0];
      if (!product) throw new NotFoundException('Producto no encontrado.');
      for (const p of clean) {
        if (p.barcode && product.barcode && p.barcode.toLowerCase() === String(product.barcode).toLowerCase()) throw new ConflictException(`${p.name}: ese código de barras es el de la unidad.`);
        if (p.barcode) {
          const taken = await client.query('SELECT name FROM products WHERE company_id = $1 AND lower(barcode) = lower($2) LIMIT 1', [companyId, p.barcode]);
          if (taken.rowCount) throw new ConflictException(`${p.name}: el código ${p.barcode} ya es del producto ${taken.rows[0].name}.`);
        }
      }
      const current = (await client.query(
        `SELECT pp.id, EXISTS (SELECT 1 FROM sales_items si WHERE si.presentation_id = pp.id) used FROM product_presentations pp WHERE product_id = $1`, [productId])).rows;
      const keep = new Set(clean.filter((p) => p.id).map((p) => p.id));
      for (const row of current) {
        if (keep.has(row.id)) continue;
        if (row.used) await client.query('UPDATE product_presentations SET is_active = false, name = name || \' (retirada \' || to_char(now(), \'YYYY-MM-DD HH24:MI\') || \')\', barcode = NULL WHERE id = $1', [row.id]);
        else await client.query('DELETE FROM product_presentations WHERE id = $1', [row.id]);
      }
      for (const [i, p] of clean.entries()) {
        if (p.id && current.some((c: any) => c.id === p.id)) {
          await client.query(
            'UPDATE product_presentations SET name = $2, factor = $3, barcode = $4, sale_price = $5, is_active = $6, sort_order = $7 WHERE id = $1',
            [p.id, p.name, p.factor, p.barcode, p.sale_price, p.is_active, i],
          );
        } else {
          await client.query(
            'INSERT INTO product_presentations (company_id, product_id, name, factor, barcode, sale_price, is_active, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
            [companyId, productId, p.name, p.factor, p.barcode, p.sale_price, p.is_active, i],
          );
        }
      }
      await client.query('COMMIT');
    } catch (error: any) {
      await client.query('ROLLBACK');
      if (error?.code === '23505') throw new ConflictException(String(error.constraint ?? '').includes('barcode') ? 'Ese código de barras ya lo usa otra presentación.' : 'Hay dos presentaciones con el mismo nombre.');
      throw error;
    } finally {
      client.release();
    }
    await this.audit(companyId, userId, 'product.present', productId, { presentations: clean.map(({ id: _id, ...rest }) => rest) });
    return this.presentations(companyId, productId);
  }

  // ─── Plantillas ──────────────────────────────────────────────────────────
  async templates(companyId: string, all = false) {
    const any = await this.db.query('SELECT 1 FROM product_templates WHERE company_id = $1 LIMIT 1', [companyId]);
    if (!any.rowCount) {
      for (const t of SAMPLE_TEMPLATES) {
        await this.db.query(
          'INSERT INTO product_templates (company_id, name, business_type, defaults) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT DO NOTHING',
          [companyId, t.name, t.business_type, JSON.stringify(t.defaults)],
        );
      }
    }
    return (await this.db.query(
      `SELECT id, name, business_type, defaults, is_active FROM product_templates WHERE company_id = $1 ${all ? '' : 'AND is_active'} ORDER BY business_type NULLS LAST, name`,
      [companyId],
    )).rows;
  }

  private templateData(body: any, partial: boolean) {
    const out: Record<string, unknown> = {};
    if (!partial || body?.name !== undefined) {
      const name = String(body?.name ?? '').trim().slice(0, 80);
      if (name.length < 3) throw new BadRequestException('Escribe el nombre de la plantilla.');
      out.name = name;
    }
    if (body?.business_type !== undefined) out.business_type = String(body.business_type ?? '').trim().slice(0, 40) || null;
    if (body?.is_active !== undefined) out.is_active = body.is_active !== false;
    if (!partial || body?.defaults !== undefined) {
      const d = body?.defaults ?? {};
      if (typeof d !== 'object' || Array.isArray(d)) throw new BadRequestException('Los valores de la plantilla no son válidos.');
      const defaults: Record<string, unknown> = {};
      for (const key of TEMPLATE_KEYS) if (d[key] !== undefined && d[key] !== null && d[key] !== '') defaults[key] = d[key];
      if (defaults.category_id !== undefined && !UUID.test(String(defaults.category_id))) delete defaults.category_id;
      if (Array.isArray(d.presentations)) {
        defaults.presentations = d.presentations.slice(0, 20).map((p: any) => ({ name: String(p?.name ?? '').trim().slice(0, 60), factor: Number(p?.factor) }))
          .filter((p: any) => p.name.length >= 2 && Number.isFinite(p.factor) && p.factor > 0);
      }
      out.defaults = JSON.stringify(defaults);
    }
    return out;
  }

  async saveTemplate(companyId: string, userId: string, id: string | null, body: any) {
    const data = this.templateData(body, Boolean(id));
    const keys = Object.keys(data);
    if (!keys.length) throw new BadRequestException('No hay cambios.');
    try {
      const row = id
        ? (await this.db.query(
            `UPDATE product_templates SET ${keys.map((k, i) => `${k} = $${i + 3}${k === 'defaults' ? '::jsonb' : ''}`).join(', ')} WHERE id = $1 AND company_id = $2 RETURNING id`,
            [id, companyId, ...keys.map((k) => data[k])],
          )).rows[0]
        : (await this.db.query(
            `INSERT INTO product_templates (company_id, ${keys.join(', ')}) VALUES ($1, ${keys.map((k, i) => `$${i + 2}${k === 'defaults' ? '::jsonb' : ''}`).join(', ')}) RETURNING id`,
            [companyId, ...keys.map((k) => data[k])],
          )).rows[0];
      if (!row) throw new NotFoundException('Plantilla no encontrada.');
      await this.audit(companyId, userId, 'product.template', row.id, data);
      return row;
    } catch (error: any) {
      if (error?.code === '23505') throw new ConflictException('Ya hay una plantilla con ese nombre.');
      throw error;
    }
  }

  async deleteTemplate(companyId: string, userId: string, id: string) {
    const r = await this.db.query('DELETE FROM product_templates WHERE id = $1 AND company_id = $2 RETURNING name', [id, companyId]);
    if (!r.rowCount) throw new NotFoundException('Plantilla no encontrada.');
    await this.audit(companyId, userId, 'product.template', id, { deleted: r.rows[0].name });
    return { success: true };
  }
}

@Controller('api/product-admin')
export class ProductSalesController {
  constructor(private readonly service: ProductSalesService) {}

  @Get('products/:id/presentations') @Permissions('products.read')
  presentations(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.presentations(req.user.company_id, id); }

  @Put('products/:id/presentations') @Permissions('products.write')
  savePresentations(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.savePresentations(req.user.company_id, req.user.sub, id, body); }

  @Get('templates') @Permissions('products.read')
  templates(@Req() req: any) { return this.service.templates(req.user.company_id, true); }

  @Post('templates') @Permissions('products.write')
  createTemplate(@Req() req: any, @Body() body: unknown) { return this.service.saveTemplate(req.user.company_id, req.user.sub, null, body); }

  @Patch('templates/:id') @Permissions('products.write')
  updateTemplate(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.saveTemplate(req.user.company_id, req.user.sub, id, body); }

  @Delete('templates/:id') @Permissions('products.write')
  deleteTemplate(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.deleteTemplate(req.user.company_id, req.user.sub, id); }
}
