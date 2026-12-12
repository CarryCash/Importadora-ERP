import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Permissions } from '../auth/permissions.decorator';
import { DatabaseService } from '../database/database.service';

/*
 * Catálogos tributarios del SRI (D76):
 *  - IVA con vigencia: cada tarifa tiene su historial; un cambio programado se aplica solo el día que rige
 *    (actualiza la tarifa y los productos con ese código). Las ventas guardan su propia tarifa: el historial
 *    no cambia nada de lo ya vendido.
 *  - ICE: código, tarifa ad valorem y valor específico por unidad, con vigencia.
 *  - Códigos de retención (renta e IVA) con porcentaje y vigencia.
 * ICE y retenciones: valores base del sistema (company_id NULL) + los de la empresa, que ganan con el mismo código.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

/** Fecha de hoy en Ecuador (AAAA-MM-DD). */
export function todayEcuador(): string {
  return new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
}

/** Aplica los cambios de IVA programados cuya fecha ya llegó. Devuelve cuántos aplicó. */
export async function applyDueIvaPeriods(db: Db, today = todayEcuador()): Promise<number> {
  const due = (
    await db.query(
      `SELECT id, code, rate, valid_from::text valid_from FROM iva_tariff_periods
       WHERE applied_at IS NULL AND valid_from <= $1::date ORDER BY valid_from, created_at`,
      [today],
    )
  ).rows;
  for (const p of due) {
    // El período anterior de ese código termina el día antes.
    await db.query(
      `UPDATE iva_tariff_periods SET valid_to = $3::date - 1
       WHERE code = $1 AND id <> $2 AND valid_from < $3::date AND (valid_to IS NULL OR valid_to >= $3::date)`,
      [p.code, p.id, p.valid_from],
    );
    await db.query(`UPDATE iva_tariffs SET rate = $2, updated_at = now() WHERE code = $1`, [p.code, p.rate]);
    await db.query(`UPDATE products SET iva_rate = $2, updated_at = now() WHERE iva_code = $1 AND iva_rate <> $2`, [p.code, p.rate]);
    await db.query(`UPDATE iva_tariff_periods SET applied_at = now() WHERE id = $1`, [p.id]);
  }
  return due.length;
}

/** Tarifa de IVA vigente de un código en una fecha (para documentos con fecha pasada). */
export async function ivaRateAt(db: Db, code: string, date: string): Promise<number | null> {
  const row = (
    await db.query(
      `SELECT rate FROM iva_tariff_periods WHERE code = $1 AND valid_from <= $2::date AND (valid_to IS NULL OR valid_to >= $2::date)
       ORDER BY valid_from DESC LIMIT 1`,
      [code, date],
    )
  ).rows[0];
  if (row) return Number(row.rate);
  const t = (await db.query(`SELECT rate FROM iva_tariffs WHERE code = $1`, [code])).rows[0];
  return t ? Number(t.rate) : null;
}

/** ICE vigente de un código para la empresa (la tarifa de la empresa gana a la del sistema). */
export async function iceTariffAt(db: Db, companyId: string, code: string, date: string) {
  return (
    await db.query(
      `SELECT code, name, ad_valorem_rate::float ad_valorem_rate, specific_amount::float specific_amount
       FROM ice_tariffs
       WHERE code = $2 AND is_active AND (company_id = $1 OR company_id IS NULL)
         AND valid_from <= $3::date AND (valid_to IS NULL OR valid_to >= $3::date)
       ORDER BY (company_id IS NULL), valid_from DESC LIMIT 1`,
      [companyId, code, date],
    )
  ).rows[0] as { code: string; name: string; ad_valorem_rate: number; specific_amount: number } | undefined;
}

/** Códigos de retención vigentes para la empresa en una fecha. */
export async function withholdingCodesAt(db: Db, companyId: string, date: string) {
  return (
    await db.query(
      `SELECT DISTINCT ON (w.tax_kind, w.code) w.id, w.tax_kind, w.code, w.name, w.rate::float rate, (w.company_id IS NULL) is_system
       FROM withholding_codes w
       WHERE (w.company_id = $1 OR w.company_id IS NULL) AND w.is_active
         AND w.valid_from <= $2::date AND (w.valid_to IS NULL OR w.valid_to >= $2::date)
       ORDER BY w.tax_kind, w.code, (w.company_id IS NULL), w.valid_from DESC`,
      [companyId, date],
    )
  ).rows as Array<{ id: string; tax_kind: 'renta' | 'iva' | 'isd'; code: string; name: string; rate: number; is_system: boolean }>;
}

@Injectable()
export class TaxCatalogsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('TaxCatalogs');
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly db: DatabaseService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID) return;
    const run = () =>
      applyDueIvaPeriods(this.db)
        .then((n) => n && this.logger.log(`Cambios de IVA aplicados: ${n}`))
        .catch((e) => this.logger.warn(`No se pudo revisar el IVA programado: ${(e as Error).message}`));
    void run();
    this.timer = setInterval(run, 60 * 60 * 1000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async audit(companyId: string, userId: string, action: string, resource: string, id: string, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, $4, $5, 200, $6::jsonb)`,
      [companyId, userId, action, resource, id, JSON.stringify(changes)],
    );
  }

  // ─── IVA ───
  async ivaPeriods() {
    await applyDueIvaPeriods(this.db);
    const rows = (
      await this.db.query(
        `SELECT p.id, p.code, t.name, p.rate::float rate, p.valid_from::text valid_from, p.valid_to::text valid_to, p.note,
                p.applied_at, u.full_name created_by_name,
                (p.valid_from <= CURRENT_DATE AND (p.valid_to IS NULL OR p.valid_to >= CURRENT_DATE)) in_force,
                (SELECT COUNT(*)::int FROM products pr WHERE pr.iva_code = p.code) products
         FROM iva_tariff_periods p JOIN iva_tariffs t ON t.code = p.code LEFT JOIN users u ON u.id = p.created_by
         ORDER BY t.sort_order, p.valid_from DESC`,
      )
    ).rows;
    return { today: todayEcuador(), periods: rows };
  }

  /** Programa (o aplica hoy) un cambio de tarifa de IVA. */
  async scheduleIva(companyId: string, userId: string, body: any) {
    const code = String(body?.code ?? '');
    const rate = Number(body?.rate);
    const from = String(body?.valid_from ?? '');
    const note = String(body?.note ?? '').trim().slice(0, 500);
    const tariff = (await this.db.query(`SELECT code FROM iva_tariffs WHERE code = $1`, [code])).rows[0];
    if (!tariff) throw new BadRequestException('Elige la tarifa de IVA.');
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new BadRequestException('La tarifa debe estar entre 0 y 100 %.');
    if (!DATE.test(from)) throw new BadRequestException('Indica desde qué fecha rige (AAAA-MM-DD).');
    if (!note) throw new BadRequestException('Escribe la base legal del cambio (ley, decreto o resolución).');
    const last = (
      await this.db.query(`SELECT valid_from::text valid_from FROM iva_tariff_periods WHERE code = $1 ORDER BY valid_from DESC LIMIT 1`, [code])
    ).rows[0];
    if (last && from <= last.valid_from) {
      throw new BadRequestException(`La tarifa ${code} ya tiene un período desde ${last.valid_from}: el cambio debe regir después.`);
    }
    const row = (
      await this.db.query(
        `INSERT INTO iva_tariff_periods (code, rate, valid_from, note, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [code, rate, from, note, userId],
      )
    ).rows[0];
    await this.audit(companyId, userId, 'tax.iva.schedule', 'iva_tariff_periods', row.id, { code, rate, valid_from: from, note });
    const applied = await applyDueIvaPeriods(this.db);
    return { id: row.id, applied_now: applied > 0 };
  }

  /** Quita un cambio programado que aún no rige. */
  async cancelIva(companyId: string, userId: string, id: string) {
    const r = await this.db.query(`DELETE FROM iva_tariff_periods WHERE id = $1 AND applied_at IS NULL RETURNING code, rate, valid_from`, [id]);
    if (!r.rowCount) throw new NotFoundException('Solo se quita un cambio programado que aún no rige.');
    await this.audit(companyId, userId, 'tax.iva.cancel', 'iva_tariff_periods', id, r.rows[0]);
    return { success: true };
  }

  // ─── ICE ───
  async iceList(companyId: string) {
    return (
      await this.db.query(
        `SELECT i.id, i.code, i.name, i.ad_valorem_rate::float ad_valorem_rate, i.specific_amount::float specific_amount,
                i.valid_from::text valid_from, i.valid_to::text valid_to, i.is_active, i.source, (i.company_id IS NULL) is_system,
                (SELECT COUNT(*)::int FROM products p WHERE p.company_id = $1 AND p.ice_code = i.code) products
         FROM ice_tariffs i WHERE i.company_id = $1 OR i.company_id IS NULL
         ORDER BY i.code, i.valid_from DESC`,
        [companyId],
      )
    ).rows;
  }

  private iceData(body: any, partial: boolean) {
    const out: Record<string, unknown> = {};
    if (!partial || body?.code !== undefined) {
      if (!/^\d{4}$/.test(String(body?.code ?? ''))) throw new BadRequestException('El código ICE tiene 4 dígitos (tabla del SRI).');
      out.code = String(body.code);
    }
    if (!partial || body?.name !== undefined) {
      const name = String(body?.name ?? '').trim();
      if (!name) throw new BadRequestException('Escribe el nombre del producto gravado.');
      out.name = name.slice(0, 120);
    }
    for (const [key, max] of [['ad_valorem_rate', 400], ['specific_amount', 100000]] as const) {
      if (!partial || body?.[key] !== undefined) {
        const v = Number(body?.[key] ?? 0);
        if (!Number.isFinite(v) || v < 0 || v > max) throw new BadRequestException('Revisa la tarifa ad valorem y el valor específico.');
        out[key] = v;
      }
    }
    if (!partial || body?.valid_from !== undefined) {
      if (!DATE.test(String(body?.valid_from ?? ''))) throw new BadRequestException('Indica desde qué fecha rige.');
      out.valid_from = body.valid_from;
    }
    if (body?.valid_to !== undefined) {
      if (body.valid_to && !DATE.test(String(body.valid_to))) throw new BadRequestException('La fecha final no es válida.');
      out.valid_to = body.valid_to || null;
    }
    if (body?.is_active !== undefined) out.is_active = body.is_active === true;
    if (!partial || body?.source !== undefined) {
      const source = String(body?.source ?? '').trim();
      if (!source) throw new BadRequestException('Escribe la base legal (ley o resolución del SRI).');
      out.source = source.slice(0, 1000);
    }
    return out;
  }

  async iceCreate(companyId: string, userId: string, body: any) {
    const d = this.iceData(body, false);
    try {
      const row = (
        await this.db.query(
          `INSERT INTO ice_tariffs (company_id, code, name, ad_valorem_rate, specific_amount, valid_from, valid_to, source, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [companyId, d.code, d.name, d.ad_valorem_rate, d.specific_amount, d.valid_from, d.valid_to ?? null, d.source, userId],
        )
      ).rows[0];
      await this.audit(companyId, userId, 'tax.ice.create', 'ice_tariffs', row.id, d);
      return row;
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new BadRequestException('Ese código ICE ya tiene una tarifa desde esa fecha.');
      if ((e as { code?: string }).code === '23514') throw new BadRequestException('La fecha final no puede ser anterior a la inicial.');
      throw e;
    }
  }

  async iceUpdate(companyId: string, userId: string, id: string, body: any) {
    const d = this.iceData(body, true);
    delete d.code;
    const keys = Object.keys(d);
    if (!keys.length) throw new BadRequestException('No hay cambios.');
    const r = await this.db.query(
      `UPDATE ice_tariffs SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_by = $${keys.length + 3}, updated_at = now()
       WHERE id = $1 AND company_id = $2 RETURNING id`,
      [id, companyId, ...keys.map((k) => d[k]), userId],
    );
    if (!r.rowCount) throw new NotFoundException('Tarifa no encontrada o es del sistema (crea una de tu empresa con el mismo código).');
    await this.audit(companyId, userId, 'tax.ice.update', 'ice_tariffs', id, d);
    return r.rows[0];
  }

  // ─── Retenciones ───
  async withholdingList(companyId: string, q: any) {
    const date = DATE.test(String(q?.date ?? '')) ? String(q.date) : todayEcuador();
    const [all, current] = await Promise.all([
      this.db.query(
        `SELECT w.id, w.tax_kind, w.code, w.name, w.rate::float rate, w.valid_from::text valid_from, w.valid_to::text valid_to,
                w.is_active, w.source, (w.company_id IS NULL) is_system, w.sort_order
         FROM withholding_codes w WHERE w.company_id = $1 OR w.company_id IS NULL
         ORDER BY w.tax_kind DESC, w.sort_order, w.code, w.valid_from DESC`,
        [companyId],
      ),
      withholdingCodesAt(this.db, companyId, date),
    ]);
    const inUse = new Set(current.map((c) => c.id));
    return { date, codes: all.rows.map((r) => ({ ...r, applies: inUse.has(r.id) })), current };
  }

  private whData(body: any, partial: boolean) {
    const out: Record<string, unknown> = {};
    if (!partial || body?.tax_kind !== undefined) {
      if (!['renta', 'iva', 'isd'].includes(String(body?.tax_kind))) throw new BadRequestException('Elige si es retención de renta o de IVA.');
      out.tax_kind = body.tax_kind;
    }
    if (!partial || body?.code !== undefined) {
      if (!/^[0-9A-Z]{1,6}$/.test(String(body?.code ?? ''))) throw new BadRequestException('Escribe el código del SRI (hasta 6 caracteres).');
      out.code = String(body.code);
    }
    if (!partial || body?.name !== undefined) {
      const name = String(body?.name ?? '').trim();
      if (!name) throw new BadRequestException('Escribe el concepto de la retención.');
      out.name = name.slice(0, 200);
    }
    if (!partial || body?.rate !== undefined) {
      const rate = Number(body?.rate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new BadRequestException('El porcentaje debe estar entre 0 y 100.');
      out.rate = rate;
    }
    if (!partial || body?.valid_from !== undefined) {
      if (!DATE.test(String(body?.valid_from ?? ''))) throw new BadRequestException('Indica desde qué fecha rige.');
      out.valid_from = body.valid_from;
    }
    if (body?.valid_to !== undefined) {
      if (body.valid_to && !DATE.test(String(body.valid_to))) throw new BadRequestException('La fecha final no es válida.');
      out.valid_to = body.valid_to || null;
    }
    if (body?.is_active !== undefined) out.is_active = body.is_active === true;
    if (!partial || body?.source !== undefined) {
      const source = String(body?.source ?? '').trim();
      if (!source) throw new BadRequestException('Escribe la base legal (resolución del SRI).');
      out.source = source.slice(0, 1000);
    }
    return out;
  }

  async withholdingCreate(companyId: string, userId: string, body: any) {
    const d = this.whData(body, false);
    try {
      const row = (
        await this.db.query(
          `INSERT INTO withholding_codes (company_id, tax_kind, code, name, rate, valid_from, valid_to, source, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [companyId, d.tax_kind, d.code, d.name, d.rate, d.valid_from, d.valid_to ?? null, d.source, userId],
        )
      ).rows[0];
      await this.audit(companyId, userId, 'tax.wh.create', 'withholding_codes', row.id, d);
      return row;
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new BadRequestException('Ese código ya tiene un porcentaje desde esa fecha.');
      if ((e as { code?: string }).code === '23514') throw new BadRequestException('La fecha final no puede ser anterior a la inicial.');
      throw e;
    }
  }

  async withholdingUpdate(companyId: string, userId: string, id: string, body: any) {
    const d = this.whData(body, true);
    delete d.code;
    delete d.tax_kind;
    const keys = Object.keys(d);
    if (!keys.length) throw new BadRequestException('No hay cambios.');
    const r = await this.db.query(
      `UPDATE withholding_codes SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_by = $${keys.length + 3}, updated_at = now()
       WHERE id = $1 AND company_id = $2 RETURNING id`,
      [id, companyId, ...keys.map((k) => d[k]), userId],
    );
    if (!r.rowCount) throw new NotFoundException('Código no encontrado o es del sistema (crea uno de tu empresa con el mismo código: gana al del sistema).');
    await this.audit(companyId, userId, 'tax.wh.update', 'withholding_codes', id, d);
    return r.rows[0];
  }
}

@Controller('api/tax')
export class TaxCatalogsController {
  constructor(private readonly service: TaxCatalogsService) {}

  @Get('iva-periods') @Permissions('tax.parameters')
  ivaPeriods() {
    return this.service.ivaPeriods();
  }

  @Post('iva-periods') @Permissions('tax.parameters')
  scheduleIva(@Req() req: any, @Body() body: unknown) {
    return this.service.scheduleIva(req.user.company_id, req.user.sub, body);
  }

  @Post('iva-periods/:id/cancel') @Permissions('tax.parameters')
  cancelIva(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.cancelIva(req.user.company_id, req.user.sub, id);
  }

  @Get('ice') @Permissions('tax.parameters')
  ice(@Req() req: any) {
    return this.service.iceList(req.user.company_id);
  }

  @Post('ice') @Permissions('tax.parameters')
  iceCreate(@Req() req: any, @Body() body: unknown) {
    return this.service.iceCreate(req.user.company_id, req.user.sub, body);
  }

  @Patch('ice/:id') @Permissions('tax.parameters')
  iceUpdate(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.iceUpdate(req.user.company_id, req.user.sub, id, body);
  }

  /** Lectura para quien registra retenciones (Finanzas / SRI), no solo para el administrador tributario. */
  @Get('withholding-codes') @Permissions('sri.read')
  withholding(@Req() req: any, @Query() q: any) {
    return this.service.withholdingList(req.user.company_id, q);
  }

  @Post('withholding-codes') @Permissions('tax.parameters')
  withholdingCreate(@Req() req: any, @Body() body: unknown) {
    return this.service.withholdingCreate(req.user.company_id, req.user.sub, body);
  }

  @Patch('withholding-codes/:id') @Permissions('tax.parameters')
  withholdingUpdate(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.withholdingUpdate(req.user.company_id, req.user.sub, id, body);
  }
}
