import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { Permissions } from '../auth/permissions.decorator';
import { checkRuc } from '../tax/identification';
import { SriTaxpayerService } from '../tax/sri-taxpayer';
import { DatabaseService } from '../database/database.service';

/*
 * Configuración de la empresa por el administrador (D22), sin tocar código:
 *   - datos tributarios (RUC, razón social, régimen, contribuyente especial, agente de retención…),
 *   - sucursales con su código de establecimiento del SRI,
 *   - formas de pago (nombre, tipo, código SRI, si piden referencia, activas o no),
 *   - cuentas de dinero y, por forma de pago, cuenta de destino, comisión y cuadre al cierre (D59).
 */

const REGIMES = ['GENERAL', 'RIMPE_EMPRENDEDOR', 'RIMPE_NEGOCIO_POPULAR'];
const KINDS = ['cash', 'card', 'transfer', 'deposit', 'mobile_payment', 'cheque', 'other'];
const ACCOUNT_KINDS = ['bank', 'processor', 'wallet', 'vault', 'other'];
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

@Injectable()
export class CompanyAdminService {
  constructor(private readonly db: DatabaseService, private readonly sri: SriTaxpayerService) {}

  /** Valores actuales de las columnas que se van a cambiar (D79: historial con antes y después). */
  private async snapshot(table: 'branches' | 'payment_methods' | 'money_accounts', companyId: string, id: string, keys: string[]) {
    const safe = keys.filter((k) => /^[a-z_]+$/.test(k));
    if (!safe.length) return {};
    return (await this.db.query(`SELECT ${safe.join(', ')} FROM ${table} WHERE id = $1 AND company_id = $2`, [id, companyId])).rows[0] ?? {};
  }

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
    if (checkRuc(taxId) !== 'valid') await this.sri.assertIdentification(companyId, userId, 'RUC', taxId, 'El RUC no es válido (13 dígitos, termina en 001 y debe pasar el dígito verificador).');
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
      `SELECT b.id, b.code, b.name, b.establishment_code, b.address, b.city, b.province, b.phone, b.is_active, b.cost_center_id,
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
    if (body?.cost_center_id !== undefined) {
      const cc = body.cost_center_id ? String(body.cost_center_id) : null;
      if (cc && !/^[0-9a-f-]{36}$/i.test(cc)) throw new BadRequestException('Centro de costo no válido.');
      out.cost_center_id = cc;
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

  /** Centro de costo por defecto de la sucursal (D77): debe ser de la empresa y estar activo. */
  private async checkCostCenter(companyId: string, id: unknown) {
    if (!id) return;
    const ok = await this.db.query(`SELECT 1 FROM cost_centers WHERE id = $1 AND company_id = $2 AND is_active`, [id, companyId]);
    if (!ok.rowCount) throw new BadRequestException('El centro de costo no existe o está inactivo.');
  }

  async createBranch(companyId: string, userId: string, body: any) {
    const data = this.branchData(body, false);
    await this.checkCostCenter(companyId, data.cost_center_id);
    try {
      const row = (await this.db.query(
        `INSERT INTO branches(company_id, code, name, establishment_code, address, city, province, phone, cost_center_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [companyId, data.code, data.name, data.establishment_code, data.address, data.city, data.province, data.phone, data.cost_center_id ?? null],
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
    await this.checkCostCenter(companyId, data.cost_center_id);
    if (data.is_active === false) {
      const open = await this.db.query(`SELECT 1 FROM cash_sessions WHERE branch_id = $1 AND status = 'open' LIMIT 1`, [id]);
      if (open.rowCount) throw new ConflictException('Hay cajas con turno abierto en esta sucursal: ciérralas antes de desactivarla.');
    }
    const keys = Object.keys(data);
    if (!keys.length) throw new BadRequestException('No hay cambios.');
    const before = await this.snapshot('branches', companyId, id, keys);
    try {
      const result = await this.db.query(
        `UPDATE branches SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = now() WHERE id = $1 AND company_id = $2 RETURNING id`,
        [id, companyId, ...keys.map((k) => data[k])],
      );
      if (!result.rowCount) throw new NotFoundException('Sucursal no encontrada.');
      await this.audit(companyId, userId, 'branch.update', 'branches', id, { before, after: data });
      return result.rows[0];
    } catch (error) {
      this.conflict(error);
    }
  }

  // ─── Formas de pago ──────────────────────────────────────────────────────
  /**
   * onlyActive = lo que ve la caja (sin cuentas ni comisiones); la lista completa es del administrador.
   */
  async paymentMethods(companyId: string, onlyActive: boolean) {
    const rows = (await this.db.query(
      onlyActive
        ? `SELECT id, name, kind, sri_code, requires_reference, is_active, sort_order, reconcile_at_close
           FROM payment_methods m WHERE company_id = $1 AND is_active ORDER BY sort_order, name`
        : `SELECT m.id, m.name, m.kind, m.sri_code, m.requires_reference, m.is_active, m.sort_order, m.reconcile_at_close,
                  m.account_id, a.name account_name, m.commission_percent::float commission_percent, m.commission_fixed::float commission_fixed,
                  (SELECT COUNT(*)::int FROM sale_payments p WHERE p.payment_method_id = m.id) uses
           FROM payment_methods m LEFT JOIN money_accounts a ON a.id = m.account_id
           WHERE m.company_id = $1 ORDER BY m.sort_order, m.name`,
      [companyId],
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
    for (const key of ['requires_reference', 'is_active', 'reconcile_at_close'] as const) {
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
    // Comisión del banco o procesador (D59): porcentaje del monto y/o valor fijo por operación.
    if (body?.commission_percent !== undefined) {
      const pct = Number(body.commission_percent ?? 0);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new BadRequestException('La comisión debe estar entre 0 y 100 %.');
      out.commission_percent = Math.round(pct * 1000) / 1000;
    }
    if (body?.commission_fixed !== undefined) {
      const fixed = Number(body.commission_fixed ?? 0);
      if (!Number.isFinite(fixed) || fixed < 0 || fixed > 1000) throw new BadRequestException('La comisión fija no es válida.');
      out.commission_fixed = Math.round(fixed * 100) / 100;
    }
    if (body?.account_id !== undefined) {
      if (body.account_id !== null && (typeof body.account_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.account_id))) throw new BadRequestException('Cuenta no válida.');
      out.account_id = body.account_id;
    }
    return out;
  }

  private async checkAccount(companyId: string, accountId: unknown) {
    if (!accountId) return;
    const ok = await this.db.query('SELECT 1 FROM money_accounts WHERE id = $1 AND company_id = $2 AND is_active', [accountId, companyId]);
    if (!ok.rowCount) throw new BadRequestException('La cuenta de destino no existe o está inactiva.');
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
    await this.checkAccount(companyId, data.account_id);
    try {
      const row = (await this.db.query(
        `INSERT INTO payment_methods(company_id, name, kind, sri_code, requires_reference, is_active, sort_order,
                                     reconcile_at_close, commission_percent, commission_fixed, account_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [companyId, data.name, data.kind, data.sri_code, data.requires_reference ?? false, data.is_active ?? true, data.sort_order ?? 100,
          data.reconcile_at_close ?? data.kind === 'card', data.commission_percent ?? 0, data.commission_fixed ?? 0, data.account_id ?? null],
      )).rows[0];
      await this.audit(companyId, userId, 'paymethod.new', 'payment_methods', row.id, data);
      return row;
    } catch (error) {
      this.methodConflict(error);
    }
  }

  async updateMethod(companyId: string, userId: string, id: string, body: any) {
    const data = this.methodData(body, true);
    await this.checkAccount(companyId, data.account_id);
    const current = (await this.db.query('SELECT kind FROM payment_methods WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
    if (!current) throw new NotFoundException('Forma de pago no encontrada.');
    if (current.kind === 'cash' && (data.is_active === false || (data.kind && data.kind !== 'cash'))) {
      throw new ConflictException('El efectivo no se puede desactivar ni cambiar de tipo: lo usa el arqueo de caja.');
    }
    const keys = Object.keys(data);
    if (!keys.length) throw new BadRequestException('No hay cambios.');
    const before = await this.snapshot('payment_methods', companyId, id, keys);
    try {
      await this.db.query(
        `UPDATE payment_methods SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = now() WHERE id = $1 AND company_id = $2`,
        [id, companyId, ...keys.map((k) => data[k])],
      );
      await this.audit(companyId, userId, 'paymethod.edit', 'payment_methods', id, { before, after: data });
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

  // ─── Cuentas de dinero (D59) ─────────────────────────────────────────────
  async accounts(companyId: string) {
    return (await this.db.query(
      `SELECT a.id, a.name, a.kind, a.bank_name, a.account_number, a.notes, a.is_active,
              (SELECT COUNT(*)::int FROM payment_methods m WHERE m.account_id = a.id) methods
       FROM money_accounts a WHERE a.company_id = $1 ORDER BY a.is_active DESC, a.name`,
      [companyId],
    )).rows;
  }

  private accountData(body: any, partial: boolean) {
    const out: Record<string, unknown> = {};
    if (!partial || body?.name !== undefined) {
      const name = text(body?.name, 80);
      if (!name) throw new BadRequestException('Escribe el nombre de la cuenta.');
      out.name = name;
    }
    if (!partial || body?.kind !== undefined) {
      if (!ACCOUNT_KINDS.includes(body?.kind)) throw new BadRequestException('Tipo de cuenta no válido.');
      out.kind = body.kind;
    }
    if (body?.bank_name !== undefined) out.bank_name = text(body.bank_name, 80);
    if (body?.account_number !== undefined) {
      const number = text(body.account_number, 40);
      if (number && !/^[0-9A-Za-z -]+$/.test(number)) throw new BadRequestException('El número de cuenta solo lleva números, letras y guiones.');
      out.account_number = number;
    }
    if (body?.notes !== undefined) out.notes = text(body.notes, 300);
    if (body?.is_active !== undefined) {
      if (typeof body.is_active !== 'boolean') throw new BadRequestException('Valor sí/no inválido.');
      out.is_active = body.is_active;
    }
    return out;
  }

  async createAccount(companyId: string, userId: string, body: any) {
    const data = this.accountData(body, false);
    try {
      const row = (await this.db.query(
        `INSERT INTO money_accounts(company_id, name, kind, bank_name, account_number, notes, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [companyId, data.name, data.kind, data.bank_name ?? null, data.account_number ?? null, data.notes ?? null, data.is_active ?? true],
      )).rows[0];
      await this.audit(companyId, userId, 'account.new', 'money_accounts', row.id, data);
      return row;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Ya existe una cuenta con ese nombre.');
      throw error;
    }
  }

  async updateAccount(companyId: string, userId: string, id: string, body: any) {
    const data = this.accountData(body, true);
    const keys = Object.keys(data);
    if (!keys.length) throw new BadRequestException('No hay cambios.');
    if (data.is_active === false) {
      const used = await this.db.query('SELECT name FROM payment_methods WHERE account_id = $1 AND company_id = $2 AND is_active', [id, companyId]);
      if (used.rowCount) throw new ConflictException(`La usan formas de pago activas (${used.rows.map((r) => r.name).join(', ')}): cámbiales la cuenta antes de desactivarla.`);
    }
    const before = await this.snapshot('money_accounts', companyId, id, keys);
    try {
      const result = await this.db.query(
        `UPDATE money_accounts SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = now() WHERE id = $1 AND company_id = $2`,
        [id, companyId, ...keys.map((k) => data[k])],
      );
      if (!result.rowCount) throw new NotFoundException('Cuenta no encontrada.');
      await this.audit(companyId, userId, 'account.edit', 'money_accounts', id, { before, after: data });
      return { id };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('Ya existe una cuenta con ese nombre.');
      throw error;
    }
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

  /** Cuentas de dinero (D59): a dónde llega lo que se cobra con cada forma de pago. */
  @Get('money-accounts') @Permissions('settings.manage')
  accounts(@Req() req: any) { return this.service.accounts(req.user.company_id); }

  @Post('money-accounts') @Permissions('settings.manage')
  createAccount(@Req() req: any, @Body() body: unknown) { return this.service.createAccount(req.user.company_id, req.user.sub, body); }

  @Patch('money-accounts/:id') @Permissions('settings.manage')
  updateAccount(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { return this.service.updateAccount(req.user.company_id, req.user.sub, id, body); }
}
