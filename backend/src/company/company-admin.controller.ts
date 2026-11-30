import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { Permissions } from '../auth/permissions.decorator';
import { DatabaseService } from '../database/database.service';

/*
 * Configuración de la empresa por el administrador (D22), sin tocar código:
 *   - datos tributarios (RUC, razón social, régimen, contribuyente especial, agente de retención…),
 *   - sucursales con su código de establecimiento del SRI,
 *   - formas de pago (nombre, tipo, código SRI, si piden referencia, activas o no).
 */

const REGIMES = ['GENERAL', 'RIMPE_EMPRENDEDOR', 'RIMPE_NEGOCIO_POPULAR'];
const KINDS = ['cash', 'card', 'transfer', 'mobile_payment', 'cheque', 'other'];
/** Formas de pago del comprobante electrónico (catálogo del SRI). */
export const SRI_PAYMENT_CODES: Record<string, string> = {
  '01': 'Sin utilización del sistema financiero',
  '15': 'Compensación de deudas',
  '16': 'Tarjeta de débito',
  '17': 'Dinero electrónico',
  '18': 'Tarjeta prepago',
  '19': 'Tarjeta de crédito',
  '20': 'Otros con utilización del sistema financiero',
  '21': 'Endoso de títulos',
};

const text = (value: unknown, max: number) => {
  const v = String(value ?? '').trim();
  return v ? v.slice(0, max) : null;
};

/** RUC: 13 dígitos, termina en 001; verificador módulo 10 (natural) u 11 (sociedad/pública). */
function validRuc(ruc: string) {
  if (!/^\d{13}$/.test(ruc) || !ruc.endsWith('001')) return false;
  const province = Number(ruc.slice(0, 2));
  if (province < 1 || province > 24) return false;
  const third = Number(ruc[2]);
  const d = ruc.split('').map(Number);
  if (third < 6) {
    const sum = [2, 1, 2, 1, 2, 1, 2, 1, 2].reduce((acc, c, i) => { let v = d[i] * c; if (v >= 10) v -= 9; return acc + v; }, 0);
    return (10 - (sum % 10)) % 10 === d[9];
  }
  const weights = third === 6 ? [3, 2, 7, 6, 5, 4, 3, 2] : third === 9 ? [4, 3, 2, 7, 6, 5, 4, 3, 2] : null;
  if (!weights) return false;
  const sum = weights.reduce((acc, w, i) => acc + d[i] * w, 0);
  return (11 - (sum % 11)) % 11 === d[third === 6 ? 8 : 9];
}

@Injectable()
export class CompanyAdminService {
  constructor(private readonly db: DatabaseService) {}

  private async audit(companyId: string, userId: string, action: string, resource: string, id: string, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, $4, $5, 200, $6::jsonb)`,
      [companyId, userId, action, resource, id, JSON.stringify(changes)],
    );
  }

  // ─── Datos de la empresa ─────────────────────────────────────────────────
  async profile(companyId: string) {
    const row = (await this.db.query(
      `SELECT id, legal_name, trade_name, tax_id, sri_regime, accounting_required, special_taxpayer, special_taxpayer_resolution,
              withholding_agent_resolution, main_address, phone, email, timezone, currency_code
       FROM companies WHERE id = $1`,
      [companyId],
    )).rows[0];
    if (!row) throw new NotFoundException('Empresa no encontrada.');
    return row;
  }

  async updateProfile(companyId: string, userId: string, body: any) {
    const legalName = text(body?.legal_name, 200);
    const tradeName = text(body?.trade_name, 120);
    const taxId = String(body?.tax_id ?? '').trim();
    if (!legalName) throw new BadRequestException('Escribe la razón social tal como figura en el RUC.');
    if (!tradeName) throw new BadRequestException('Escribe el nombre comercial.');
    if (!validRuc(taxId)) throw new BadRequestException('El RUC no es válido (13 dígitos, termina en 001 y debe pasar el dígito verificador).');
    if (!REGIMES.includes(body?.sri_regime)) throw new BadRequestException('Elige el régimen tributario.');
    const special = body?.special_taxpayer === true;
    const resolution = text(body?.special_taxpayer_resolution, 40);
    if (special && !resolution) throw new BadRequestException('Escribe el número de resolución de contribuyente especial.');
    const email = text(body?.email, 160);
    if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new BadRequestException('El correo no es válido.');
    const values = [
      companyId, legalName, tradeName, taxId, body.sri_regime, body?.accounting_required !== false, special,
      special ? resolution : null, text(body?.withholding_agent_resolution, 40), text(body?.main_address, 300), text(body?.phone, 40), email,
    ];
    await this.db.query(
      `UPDATE companies SET legal_name = $2, trade_name = $3, tax_id = $4, sri_regime = $5, accounting_required = $6, special_taxpayer = $7,
              special_taxpayer_resolution = $8, withholding_agent_resolution = $9, main_address = $10, phone = $11, email = $12, updated_at = now()
       WHERE id = $1`,
      values,
    );
    await this.audit(companyId, userId, 'company.update', 'companies', companyId, { legal_name: legalName, tax_id: taxId, sri_regime: body.sri_regime });
    return this.profile(companyId);
  }

  // ─── Sucursales ──────────────────────────────────────────────────────────
  async branches(companyId: string) {
    return (await this.db.query(
      `SELECT b.id, b.code, b.name, b.establishment_code, b.address, b.city, b.province, b.phone, b.is_active,
              (SELECT COUNT(*)::int FROM pos_terminals t WHERE t.branch_id = b.id) terminals,
              (SELECT COUNT(*)::int FROM warehouses w WHERE w.branch_id = b.id) warehouses
       FROM branches b WHERE b.company_id = $1 ORDER BY b.establishment_code NULLS LAST, b.name`,
      [companyId],
    )).rows;
  }

  private branchData(body: any, partial: boolean) {
    const out: Record<string, unknown> = {};
    if (!partial || body?.code !== undefined) {
      const code = String(body?.code ?? '').trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9-]{1,19}$/.test(code)) throw new BadRequestException('El código usa letras, números y guiones (2 a 20).');
      out.code = code;
    }
    if (!partial || body?.name !== undefined) {
      const name = text(body?.name, 120);
      if (!name) throw new BadRequestException('Escribe el nombre de la sucursal.');
      out.name = name;
    }
    if (!partial || body?.establishment_code !== undefined) {
      const est = String(body?.establishment_code ?? '').trim();
      if (!/^\d{3}$/.test(est) || est === '000') throw new BadRequestException('El establecimiento del SRI tiene 3 dígitos (001, 002…).');
      out.establishment_code = est;
    }
    for (const [key, max] of [['address', 300], ['city', 80], ['province', 80], ['phone', 40]] as const) {
      if (body?.[key] !== undefined || !partial) out[key] = text(body?.[key], max);
    }
    if (body?.is_active !== undefined) {
      if (typeof body.is_active !== 'boolean') throw new BadRequestException('Indica si la sucursal está activa.');
      out.is_active = body.is_active;
    }
    return out;
  }

  private conflict(error: unknown): never {
    if ((error as { code?: string }).code === '23505') {
      const detail = String((error as { constraint?: string }).constraint ?? '');
      throw new ConflictException(detail.includes('establishment') ? 'Ese código de establecimiento ya lo usa otra sucursal.' : 'Ya existe una sucursal con ese código.');
    }
    throw error;
  }

  async createBranch(companyId: string, userId: string, body: any) {
    const data = this.branchData(body, false);
    try {
      const row = (await this.db.query(
        `INSERT INTO branches(company_id, code, name, establishment_code, address, city, province, phone)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [companyId, data.code, data.name, data.establishment_code, data.address, data.city, data.province, data.phone],
      )).rows[0];
      await this.audit(companyId, userId, 'branch.create', 'branches', row.id, data);
      return row;
    } catch (error) {
      this.conflict(error);
    }
  }

  async updateBranch(companyId: string, userId: string, id: string, body: any) {
    const data = this.branchData(body, true);
    delete data.code; // el código interno se usa en la numeración de ventas: no se cambia
    if (data.is_active === false) {
      const open = await this.db.query(`SELECT 1 FROM cash_sessions WHERE branch_id = $1 AND status = 'open' LIMIT 1`, [id]);
      if (open.rowCount) throw new ConflictException('Hay cajas con turno abierto en esta sucursal: ciérralas antes de desactivarla.');
    }
    const keys = Object.keys(data);
    if (!keys.length) throw new BadRequestException('No hay cambios.');
    try {
      const result = await this.db.query(
        `UPDATE branches SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = now() WHERE id = $1 AND company_id = $2 RETURNING id`,
        [id, companyId, ...keys.map((k) => data[k])],
      );
      if (!result.rowCount) throw new NotFoundException('Sucursal no encontrada.');
      await this.audit(companyId, userId, 'branch.update', 'branches', id, data);
      return result.rows[0];
    } catch (error) {
      this.conflict(error);
    }
  }

  // ─── Formas de pago ──────────────────────────────────────────────────────
  async paymentMethods(companyId: string, onlyActive: boolean) {
    const rows = (await this.db.query(
      `SELECT id, name, kind, sri_code, requires_reference, is_active, sort_order,
              (SELECT COUNT(*)::int FROM sale_payments p WHERE p.payment_method_id = m.id) uses
       FROM payment_methods m WHERE company_id = $1 AND ($2 = false OR is_active) ORDER BY sort_order, name`,
      [companyId, onlyActive],
    )).rows;
    return { methods: rows, sri_codes: SRI_PAYMENT_CODES };
  }

  private methodData(body: any, partial: boolean) {
    const out: Record<string, unknown> = {};
    if (!partial || body?.name !== undefined) {
      const name = text(body?.name, 60);
      if (!name) throw new BadRequestException('Escribe el nombre de la forma de pago.');
      out.name = name;
    }
    if (!partial || body?.kind !== undefined) {
      if (!KINDS.includes(body?.kind)) throw new BadRequestException('Tipo de forma de pago no válido.');
      out.kind = body.kind;
    }
    if (!partial || body?.sri_code !== undefined) {
      if (!SRI_PAYMENT_CODES[body?.sri_code]) throw new BadRequestException('Elige la forma de pago del SRI.');
      out.sri_code = body.sri_code;
    }
    for (const key of ['requires_reference', 'is_active'] as const) {
      if (body?.[key] !== undefined) {
        if (typeof body[key] !== 'boolean') throw new BadRequestException('Valor sí/no inválido.');
        out[key] = body[key];
      }
    }
    if (body?.sort_order !== undefined) {
      const order = Number(body.sort_order);
      if (!Number.isInteger(order) || order < 0 || order > 9999) throw new BadRequestException('Orden inválido.');
      out.sort_order = order;
    }
    return out;
  }

  private methodConflict(error: unknown): never {
    if ((error as { code?: string }).code === '23505') {
      const constraint = String((error as { constraint?: string }).constraint ?? '');
      throw new ConflictException(constraint.includes('one_cash') ? 'Solo puede haber una forma de pago en efectivo (es la que cuenta el arqueo).' : 'Ya existe una forma de pago con ese nombre.');
    }
    throw error;
  }

  async createMethod(companyId: string, userId: string, body: any) {
    const data = this.methodData(body, false);
    try {
      const row = (await this.db.query(
        `INSERT INTO payment_methods(company_id, name, kind, sri_code, requires_reference, is_active, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [companyId, data.name, data.kind, data.sri_code, data.requires_reference ?? false, data.is_active ?? true, data.sort_order ?? 100],
      )).rows[0];
      await this.audit(companyId, userId, 'paymethod.new', 'payment_methods', row.id, data);
      return row;
    } catch (error) {
      this.methodConflict(error);
    }
  }

  async updateMethod(companyId: string, userId: string, id: string, body: any) {
    const data = this.methodData(body, true);
    const current = (await this.db.query('SELECT kind FROM payment_methods WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
    if (!current) throw new NotFoundException('Forma de pago no encontrada.');
    if (current.kind === 'cash' && (data.is_active === false || (data.kind && data.kind !== 'cash'))) {
      throw new ConflictException('El efectivo no se puede desactivar ni cambiar de tipo: lo usa el arqueo de caja.');
    }
    const keys = Object.keys(data);
    if (!keys.length) throw new BadRequestException('No hay cambios.');
    try {
      await this.db.query(
        `UPDATE payment_methods SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = now() WHERE id = $1 AND company_id = $2`,
        [id, companyId, ...keys.map((k) => data[k])],
      );
      await this.audit(companyId, userId, 'paymethod.edit', 'payment_methods', id, data);
      return { id };
    } catch (error) {
      this.methodConflict(error);
    }
  }

  /** Elimina si nunca se usó; si ya tiene pagos, se desactiva (los pagos antiguos la conservan). */
  async deleteMethod(companyId: string, userId: string, id: string) {
    const row = (await this.db.query(
      `SELECT kind, (SELECT COUNT(*)::int FROM sale_payments p WHERE p.payment_method_id = m.id) uses FROM payment_methods m WHERE id = $1 AND company_id = $2`,
      [id, companyId],
    )).rows[0];
    if (!row) throw new NotFoundException('Forma de pago no encontrada.');
    if (row.kind === 'cash') throw new ConflictException('El efectivo no se elimina: lo usa el arqueo de caja.');
    if (row.uses > 0) throw new ConflictException('Esta forma de pago ya se usó en ventas: desactívala en lugar de eliminarla.');
    await this.db.query('DELETE FROM payment_methods WHERE id = $1 AND company_id = $2', [id, companyId]);
    await this.audit(companyId, userId, 'paymethod.del', 'payment_methods', id, {});
    return { success: true };
  }
}

@Controller('api')
export class CompanyAdminController {
  constructor(private readonly service: CompanyAdminService) {}

  @Get('company/profile') @Permissions('settings.read')
  profile(@Req() req: any) { return this.service.profile(req.user.company_id); }

  @Patch('company/profile') @Permissions('settings.manage')
  updateProfile(@Req() req: any, @Body() body: unknown) { return this.service.updateProfile(req.user.company_id, req.user.sub, body); }

  @Get('company/branches') @Permissions('settings.read')
  branches(@Req() req: any) { return this.service.branches(req.user.company_id); }

  @Post('company/branches') @Permissions('settings.manage')
  createBranch(@Req() req: any, @Body() body: unknown) { return this.service.createBranch(req.user.company_id, req.user.sub, body); }

  @Patch('company/branches/:id') @Permissions('settings.manage')
  updateBranch(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.updateBranch(req.user.company_id, req.user.sub, id, body); }

  /** Formas de pago activas: las usan el POS y las ventas (cualquier usuario con sesión). */
  @Get('payment-methods')
  activeMethods(@Req() req: any) { return this.service.paymentMethods(req.user.company_id, true); }

  @Get('payment-methods/all') @Permissions('settings.manage')
  allMethods(@Req() req: any) { return this.service.paymentMethods(req.user.company_id, false); }

  @Post('payment-methods') @Permissions('settings.manage')
  createMethod(@Req() req: any, @Body() body: unknown) { return this.service.createMethod(req.user.company_id, req.user.sub, body); }

  @Patch('payment-methods/:id') @Permissions('settings.manage')
  updateMethod(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.updateMethod(req.user.company_id, req.user.sub, id, body); }

  @Post('payment-methods/:id/delete') @Permissions('settings.manage')
  deleteMethod(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.deleteMethod(req.user.company_id, req.user.sub, id); }
}
