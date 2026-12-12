import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { createCipheriv, createHash, randomBytes } from 'crypto';
import { Permissions } from '../auth/permissions.decorator';
import { DatabaseService } from '../database/database.service';
import { checkRuc } from '../tax/identification';
import { SriTaxpayerService } from '../tax/sri-taxpayer';

/*
 * Proveedores reducidos y enfocados en Ecuador (2026-12-01, aprobado por el propietario):
 * una lista paginada y un formulario corto. Nacionales con RUC validado y su perfil tributario
 * SRI (tipo de contribuyente, contabilidad, agente de retención, contribuyente especial);
 * del exterior con país, Incoterm, puerto, plazos, anticipo y banco (SWIFT/IBAN).
 * Los proveedores quedan activos al guardarlos (sin flujo de aprobación de varios pasos).
 * La cuenta bancaria se guarda cifrada en supplier_bank_accounts (mismo formato que antes).
 */

const TAXPAYER = ['sociedad', 'persona_natural', 'rimpe_emprendedor', 'rimpe_negocio_popular'];
const INCOTERMS = ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'];
const CURRENCIES = ['USD', 'EUR', 'CNY', 'GBP', 'JPY', 'COP', 'PEN', 'MXN', 'BRL'];
const STATUS = ['active', 'suspended', 'archived'];
const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

@Injectable()
export class SupplierAdminService {
  constructor(private readonly db: DatabaseService, private readonly sri: SriTaxpayerService) {}

  private encrypt(value: string) {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('No está configurada la clave de cifrado de cuentas bancarias.');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(secret).digest(), iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `${iv.toString('hex')}.${cipher.getAuthTag().toString('hex')}.${encrypted.toString('hex')}`;
  }

  async list(companyId: string, q: any) {
    const pageSize = Math.min(100, Math.max(10, Number(q?.pageSize) || 10));
    const page = Math.max(1, Math.floor(Number(q?.page) || 1));
    const params: unknown[] = [companyId];
    const where = ['s.company_id = $1'];
    if (q?.type === 'national' || q?.type === 'international') {
      params.push(q.type);
      where.push(`s.supplier_type = $${params.length}`);
    }
    const status = String(q?.status ?? 'current');
    if (status === 'current') where.push(`s.supplier_status <> 'archived'`);
    else if (status === 'pending') where.push(`s.supplier_status = 'draft'`);
    else if (['active', 'suspended', 'archived'].includes(status)) {
      params.push(status);
      where.push(`s.supplier_status = $${params.length}`);
    }
    const search = String(q?.search ?? '').trim();
    if (search) {
      params.push(`%${search.toLowerCase()}%`);
      where.push(`(lower(s.name) LIKE $${params.length} OR lower(COALESCE(s.legal_name,'')) LIKE $${params.length} OR lower(COALESCE(s.trade_name,'')) LIKE $${params.length} OR COALESCE(s.tax_id,'') LIKE $${params.length} OR lower(COALESCE(s.country,'')) LIKE $${params.length})`);
    }
    const alertSql: Record<string, string> = {
      no_tax_id: `COALESCE(s.tax_id, '') = ''`,
      no_contact: `COALESCE(s.email, '') = '' AND COALESCE(s.phone, '') = ''`,
      no_bank: `NOT EXISTS (SELECT 1 FROM supplier_bank_accounts b WHERE b.supplier_id = s.id AND b.company_id = s.company_id AND b.is_active)`,
    };
    const base = `FROM suppliers s WHERE ${where.join(' AND ')}`;
    const alert = alertSql[String(q?.alert ?? '')];
    const filtered = alert ? `${base} AND ${alert}` : base;
    const [rows, count, alerts] = await Promise.all([
      this.db.query(
        `SELECT s.id, s.supplier_code, s.supplier_type, s.name, s.legal_name, s.trade_name, s.tax_id, s.country, s.contact_person, s.email, s.phone,
                s.supplier_status, s.incoterm_default, s.payment_currency, s.national_profile, s.international_profile,
                (SELECT COUNT(*)::int FROM product_suppliers ps WHERE ps.supplier_id = s.id AND ps.company_id = s.company_id AND (ps.valid_until IS NULL OR ps.valid_until >= CURRENT_DATE)) products,
                (SELECT COUNT(*)::int FROM imports i WHERE i.supplier_id = s.id AND i.company_id = s.company_id) imports,
                (SELECT COALESCE(SUM(i.fob_value), 0) FROM imports i WHERE i.supplier_id = s.id AND i.company_id = s.company_id AND upper(COALESCE(i.status, '')) <> 'CANCELED') fob_total,
                (SELECT MAX(i.import_date) FROM imports i WHERE i.supplier_id = s.id AND i.company_id = s.company_id) last_import,
                (SELECT COUNT(*)::int FROM goods_receipts g WHERE g.supplier_id = s.id AND g.company_id = s.company_id AND g.supplier_invoice_number IS NOT NULL AND g.status <> 'cancelled') purchases,
                (SELECT MAX(g.supplier_invoice_date) FROM goods_receipts g WHERE g.supplier_id = s.id AND g.company_id = s.company_id AND g.supplier_invoice_number IS NOT NULL AND g.status <> 'cancelled') last_purchase,
                EXISTS (SELECT 1 FROM supplier_bank_accounts b WHERE b.supplier_id = s.id AND b.company_id = s.company_id AND b.is_active) has_bank
         ${filtered} ORDER BY (s.supplier_status = 'active') DESC, lower(s.name) LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        params,
      ),
      this.db.query(`SELECT COUNT(*)::int n ${filtered}`, params),
      this.db.query(
        `SELECT COUNT(*) FILTER (WHERE ${alertSql.no_tax_id})::int no_tax_id, COUNT(*) FILTER (WHERE ${alertSql.no_contact})::int no_contact,
                COUNT(*) FILTER (WHERE ${alertSql.no_bank})::int no_bank, COUNT(*) FILTER (WHERE s.supplier_status = 'draft')::int pending,
                COUNT(*) FILTER (WHERE s.supplier_type = 'national')::int national, COUNT(*) FILTER (WHERE s.supplier_type = 'international')::int international
         ${base}`,
        params,
      ),
    ]);
    return {
      items: rows.rows.map((r) => ({ ...r, fob_total: Number(r.fob_total) })),
      total: count.rows[0].n,
      page,
      pageSize,
      alerts: alerts.rows[0],
    };
  }

  async detail(companyId: string, id: string) {
    const supplier = (await this.db.query(
      `SELECT s.*, (SELECT row_to_json(b) FROM (SELECT bank_name, account_holder, account_last_four, account_type, currency, country_code
                                               FROM supplier_bank_accounts WHERE supplier_id = s.id AND company_id = s.company_id AND is_active
                                               ORDER BY created_at DESC LIMIT 1) b) bank
       FROM suppliers s WHERE s.id = $1 AND s.company_id = $2`,
      [id, companyId],
    )).rows[0];
    if (!supplier) throw new NotFoundException('Proveedor no encontrado.');
    const p = [id, companyId];
    const [products, imports, totals, orders, purchases] = await Promise.all([
      this.db.query(
        `SELECT ps.id, p.id product_id, p.name, p.sku, ps.supplier_product_code, ps.quoted_unit_cost, ps.currency, ps.lead_time_days, ps.is_preferred
         FROM product_suppliers ps JOIN products p ON p.id = ps.product_id
         WHERE ps.supplier_id = $1 AND ps.company_id = $2 AND (ps.valid_until IS NULL OR ps.valid_until >= CURRENT_DATE)
         ORDER BY ps.is_preferred DESC, p.name LIMIT 200`, p),
      this.db.query(
        `SELECT i.id, i.import_date, i.bl_number, i.status, i.incoterm, i.fob_value, i.total_cost
         FROM imports i WHERE i.supplier_id = $1 AND i.company_id = $2 ORDER BY i.import_date DESC NULLS LAST, i.created_at DESC LIMIT 50`, p),
      this.db.query(
        `SELECT COUNT(*)::int imports, COALESCE(SUM(fob_value), 0) fob_total, COALESCE(SUM(total_cost), 0) landed_total, MAX(import_date) last_import
         FROM imports WHERE supplier_id = $1 AND company_id = $2 AND upper(COALESCE(status, '')) <> 'CANCELED'`, p),
      this.db.query(`SELECT COUNT(*)::int n FROM purchase_orders WHERE supplier_id = $1 AND company_id = $2`, p).catch(() => ({ rows: [{ n: 0 }] })),
      // Compras nacionales: facturas del proveedor recibidas en Bodega → Recepción (monto sin IVA = cantidad facturada × costo).
      this.db.query(
        `SELECT g.id, g.receipt_number, g.supplier_invoice_number invoice_number, g.supplier_invoice_date invoice_date, g.supplier_invoice_authorization authorization,
                g.status, w.name warehouse,
                COALESCE((SELECT SUM(gi.expected_quantity * COALESCE(gi.unit_cost, 0)) FROM goods_receipt_items gi WHERE gi.receipt_id = g.id), 0) subtotal,
                COALESCE((SELECT SUM(gi.damaged_quantity) FROM goods_receipt_items gi WHERE gi.receipt_id = g.id), 0) damaged
         FROM goods_receipts g LEFT JOIN warehouses w ON w.id = g.target_warehouse_id
         WHERE g.supplier_id = $1 AND g.company_id = $2 AND g.supplier_invoice_number IS NOT NULL
         ORDER BY g.supplier_invoice_date DESC NULLS LAST, g.created_at DESC LIMIT 100`, p),
    ]);
    const bought = purchases.rows.filter((r) => r.status !== 'cancelled');
    const t = totals.rows[0];
    return {
      supplier,
      products: products.rows.map((r) => ({ ...r, quoted_unit_cost: num(r.quoted_unit_cost) })),
      imports: imports.rows.map((r) => ({ ...r, fob_value: Number(r.fob_value ?? 0), total_cost: num(r.total_cost) })),
      purchases: purchases.rows.map((r) => ({ ...r, subtotal: Number(r.subtotal), damaged: Number(r.damaged) })),
      totals: {
        imports: t.imports, fob_total: Number(t.fob_total), landed_total: Number(t.landed_total), last_import: t.last_import, purchase_orders: orders.rows[0].n,
        purchases: bought.length,
        purchases_total: Math.round(bought.reduce((a, r) => a + Number(r.subtotal), 0) * 100) / 100,
        last_purchase: bought[0]?.invoice_date ?? null,
      },
    };
  }

  /** Valida y arma las columnas y perfiles. */
  private data(body: any, type: 'national' | 'international') {
    const str = (v: unknown, max: number) => {
      const s = String(v ?? '').trim();
      return s ? s.slice(0, max) : null;
    };
    const legal = str(body?.legal_name, 200);
    const trade = str(body?.trade_name, 200);
    if (!legal || legal.length < 2) throw new BadRequestException('Escribe la razón social.');
    const email = str(body?.email, 100);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('El correo no tiene un formato válido.');
    const phone = str(body?.phone, 20);
    const cols: Record<string, unknown> = {
      legal_name: legal,
      trade_name: trade,
      name: (trade || legal).slice(0, 100),
      contact_person: str(body?.contact_person, 100),
      email,
      phone,
      website: str(body?.website, 255),
    };
    const p = body?.profile ?? {};
    if (type === 'national') {
      const ruc = String(body?.tax_id ?? '').replace(/\D/g, '');
      if (checkRuc(ruc) === 'invalid') throw new BadRequestException('El RUC no es válido: son 13 dígitos que terminan en 001 y pasan la verificación del SRI.');
      if (p.taxpayer_type && !TAXPAYER.includes(p.taxpayer_type)) throw new BadRequestException('Tipo de contribuyente no válido.');
      const credit = num(p.credit_days);
      if (credit !== null && (!Number.isInteger(credit) || credit < 0 || credit > 365)) throw new BadRequestException('Los días de crédito van de 0 a 365.');
      const limit = num(p.credit_limit);
      if (limit !== null && (!Number.isFinite(limit) || limit < 0)) throw new BadRequestException('El cupo de crédito no es válido.');
      Object.assign(cols, {
        tax_id: ruc,
        tax_id_type: 'RUC',
        country: 'Ecuador',
        payment_currency: 'USD',
        payment_terms: credit ? `Crédito ${credit} días` : 'Contado',
        national_profile: {
          taxpayer_type: p.taxpayer_type || (ruc[2] === '9' || ruc[2] === '6' ? 'sociedad' : 'persona_natural'),
          keeps_accounting: Boolean(p.keeps_accounting),
          withholding_agent: Boolean(p.withholding_agent),
          special_taxpayer: Boolean(p.special_taxpayer),
          province: str(p.province, 60),
          city: str(p.city, 80),
          address: str(p.address, 250),
          credit_days: credit,
          credit_limit: limit,
          bank_name: str(p.bank_name, 160),
          account_type: p.account_type === 'corriente' ? 'corriente' : p.account_type === 'ahorros' ? 'ahorros' : null,
          account_holder: str(p.account_holder, 180),
        },
      });
    } else {
      const country = str(body?.country, 80);
      if (!country) throw new BadRequestException('Indica el país del proveedor.');
      if (country.toLowerCase() === 'ecuador') throw new BadRequestException('Un proveedor de Ecuador se registra como nacional (con RUC).');
      const incoterm = str(body?.incoterm_default, 3)?.toUpperCase() ?? null;
      if (incoterm && !INCOTERMS.includes(incoterm)) throw new BadRequestException('Incoterm no válido.');
      const currency = (str(body?.payment_currency, 3) ?? 'USD').toUpperCase();
      if (!CURRENCIES.includes(currency)) throw new BadRequestException('Moneda no válida.');
      const advance = num(p.advance_percent);
      if (advance !== null && (!Number.isFinite(advance) || advance < 0 || advance > 100)) throw new BadRequestException('El anticipo va de 0 a 100 %.');
      const production = num(p.production_days);
      const transit = num(p.transit_days);
      for (const [v, l] of [[production, 'producción'], [transit, 'tránsito']] as const) {
        if (v !== null && (!Number.isInteger(v) || v < 0 || v > 365)) throw new BadRequestException(`Los días de ${l} van de 0 a 365.`);
      }
      const swift = str(p.swift_bic, 11)?.toUpperCase().replace(/\s/g, '') ?? null;
      if (swift && !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(swift)) throw new BadRequestException('El código SWIFT/BIC tiene 8 u 11 caracteres (p. ej. BKCHCNBJ).');
      Object.assign(cols, {
        country,
        tax_id: str(body?.tax_id, 40),
        tax_id_type: 'FOREIGN',
        incoterm_default: incoterm,
        shipping_port: str(body?.shipping_port, 100),
        payment_currency: currency,
        estimated_lead_time: production !== null || transit !== null ? (production ?? 0) + (transit ?? 0) : null,
        payment_terms: advance !== null ? `${advance}% anticipo, ${100 - advance}% contra BL` : null,
        international_profile: {
          advance_percent: advance,
          production_days: production,
          transit_days: transit,
          freight_forwarder: str(p.freight_forwarder, 120),
          bank_name: str(p.bank_name, 160),
          bank_country: str(p.bank_country, 80),
          swift_bic: swift,
          account_holder: str(p.account_holder, 180),
        },
      });
    }
    return cols;
  }

  private async saveBank(client: any, companyId: string, userId: string, supplierId: string, type: string, body: any, cols: Record<string, any>) {
    const account = String(body?.profile?.account_number ?? '').replace(/\s/g, '');
    if (!account) return;
    const profile = type === 'national' ? cols.national_profile : cols.international_profile;
    if (!profile.bank_name || !profile.account_holder) throw new BadRequestException('Para guardar la cuenta indica el banco y el titular.');
    if (type === 'national' && !/^\d{5,20}$/.test(account)) throw new BadRequestException('El número de cuenta solo lleva dígitos (5 a 20).');
    if (type === 'international' && !/^[A-Z0-9]{5,34}$/i.test(account)) throw new BadRequestException('La cuenta o IBAN solo lleva letras y números (hasta 34).');
    await client.query('UPDATE supplier_bank_accounts SET is_active = false WHERE company_id = $1 AND supplier_id = $2 AND is_active', [companyId, supplierId]);
    await client.query(
      `INSERT INTO supplier_bank_accounts(company_id, supplier_id, bank_name, account_holder, account_number_ciphertext, account_last_four, account_type, currency, country_code, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [companyId, supplierId, profile.bank_name, profile.account_holder, this.encrypt(account), account.slice(-4), type === 'national' ? profile.account_type : 'swift', cols.payment_currency ?? 'USD', type === 'national' ? 'EC' : null, userId],
    );
  }

  private conflict(error: unknown): never {
    if ((error as { code?: string }).code === '23505') throw new ConflictException('Ya existe un proveedor con ese RUC o identificación fiscal.');
    throw error;
  }

  async create(companyId: string, userId: string, body: any) {
    const type = body?.supplier_type === 'international' ? 'international' : body?.supplier_type === 'national' ? 'national' : null;
    if (!type) throw new BadRequestException('Indica si el proveedor es nacional o del exterior.');
    const cols = this.data(body, type);
    if (type === 'national' && checkRuc(String(cols.tax_id)) === 'check_digit') await this.sri.assertIdentification(companyId, userId, 'RUC', String(cols.tax_id), 'El RUC no es válido: son 13 dígitos que terminan en 001 y pasan la verificación del SRI.');
    if (type === 'national') {
      const dup = (await this.db.query('SELECT name FROM suppliers WHERE company_id = $1 AND tax_id = $2 LIMIT 1', [companyId, cols.tax_id])).rows[0];
      if (dup) throw new ConflictException(`Ese RUC ya está registrado: ${dup.name}.`);
    }
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const keys = Object.keys(cols);
      const values = keys.map((k) => (k.endsWith('_profile') ? JSON.stringify(cols[k]) : cols[k]));
      const row = (await client.query(
        `INSERT INTO suppliers(company_id, supplier_type, supplier_status, approval_status, risk_level, created_by, updated_by, approved_at, ${keys.join(', ')})
         VALUES ($1, $2, 'active', 'approved', 'unrated', $3, $3, now(), ${keys.map((k, i) => `$${i + 4}${k.endsWith('_profile') ? '::jsonb' : ''}`).join(', ')}) RETURNING id`,
        [companyId, type, userId, ...values],
      )).rows[0];
      const code = `${type === 'national' ? 'NAC' : 'EXT'}-${String(row.id).replace(/-/g, '').slice(0, 8).toUpperCase()}`;
      await client.query('UPDATE suppliers SET supplier_code = $3 WHERE id = $1 AND company_id = $2', [row.id, companyId, code]);
      await this.saveBank(client, companyId, userId, row.id, type, body, cols);
      await client.query(`INSERT INTO supplier_events(company_id, supplier_id, event_type, actor_id, after_values) VALUES ($1, $2, 'created', $3, $4::jsonb)`, [companyId, row.id, userId, JSON.stringify(cols)]);
      await client.query('COMMIT');
      return { id: row.id, supplier_code: code };
    } catch (error) {
      await client.query('ROLLBACK');
      this.conflict(error);
    } finally {
      client.release();
    }
  }

  async update(companyId: string, userId: string, id: string, body: any) {
    const current = (await this.db.query('SELECT supplier_type, national_profile, international_profile FROM suppliers WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
    if (!current) throw new NotFoundException('Proveedor no encontrado.');
    const type = current.supplier_type as 'national' | 'international';
    const cols = this.data(body, type);
    if (type === 'national' && checkRuc(String(cols.tax_id)) === 'check_digit') await this.sri.assertIdentification(companyId, userId, 'RUC', String(cols.tax_id), 'El RUC no es válido: son 13 dígitos que terminan en 001 y pasan la verificación del SRI.');
    // Conserva los datos del perfil anterior que este formulario no maneja.
    const key = type === 'national' ? 'national_profile' : 'international_profile';
    cols[key] = { ...(current[key] ?? {}), ...(cols[key] as object) };
    if (type === 'national') {
      const dup = (await this.db.query('SELECT name FROM suppliers WHERE company_id = $1 AND tax_id = $2 AND id <> $3 LIMIT 1', [companyId, cols.tax_id, id])).rows[0];
      if (dup) throw new ConflictException(`Ese RUC ya está registrado: ${dup.name}.`);
    }
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const keys = Object.keys(cols);
      await client.query(
        `UPDATE suppliers SET ${keys.map((k, i) => `${k} = $${i + 4}${k.endsWith('_profile') ? '::jsonb' : ''}`).join(', ')}, updated_by = $3, updated_at = now() WHERE id = $1 AND company_id = $2`,
        [id, companyId, userId, ...keys.map((k) => (k.endsWith('_profile') ? JSON.stringify(cols[k]) : cols[k]))],
      );
      await this.saveBank(client, companyId, userId, id, type, body, cols);
      await client.query(`INSERT INTO supplier_events(company_id, supplier_id, event_type, actor_id, after_values) VALUES ($1, $2, 'updated', $3, $4::jsonb)`, [companyId, id, userId, JSON.stringify(cols)]);
      await client.query('COMMIT');
      return { id };
    } catch (error) {
      await client.query('ROLLBACK');
      this.conflict(error);
    } finally {
      client.release();
    }
  }

  async setStatus(companyId: string, userId: string, id: string, status: string) {
    if (!STATUS.includes(status)) throw new BadRequestException('Estado no válido.');
    const r = await this.db.query(
      `UPDATE suppliers SET supplier_status = $3::varchar, approval_status = CASE WHEN $3::varchar = 'active' THEN 'approved' ELSE approval_status END,
              approved_at = CASE WHEN $3::varchar = 'active' THEN COALESCE(approved_at, now()) ELSE approved_at END, updated_by = $4, updated_at = now()
       WHERE id = $1 AND company_id = $2 RETURNING id`,
      [id, companyId, status, userId],
    );
    if (!r.rowCount) throw new NotFoundException('Proveedor no encontrado.');
    await this.db.query(`INSERT INTO supplier_events(company_id, supplier_id, event_type, actor_id, after_values) VALUES ($1, $2, 'status_changed', $3, $4::jsonb)`, [companyId, id, userId, JSON.stringify({ supplier_status: status })]).catch(() => undefined);
    return { id, status };
  }
}

@Controller('api/supplier-admin')
export class SupplierAdminController {
  constructor(private readonly service: SupplierAdminService) {}

  @Get('suppliers') @Permissions('suppliers.read')
  list(@Req() req: any, @Query() q: any) { return this.service.list(req.user.company_id, q); }

  @Get('suppliers/:id') @Permissions('suppliers.read')
  detail(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.detail(req.user.company_id, id); }

  @Post('suppliers') @Permissions('suppliers.write')
  create(@Req() req: any, @Body() body: any) { return this.service.create(req.user.company_id, req.user.sub, body); }

  @Patch('suppliers/:id') @Permissions('suppliers.write')
  update(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: any) { return this.service.update(req.user.company_id, req.user.sub, id, body); }

  @Post('suppliers/:id/status') @Permissions('suppliers.write')
  status(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body('status') status: string) { return this.service.setStatus(req.user.company_id, req.user.sub, id, status); }
}
