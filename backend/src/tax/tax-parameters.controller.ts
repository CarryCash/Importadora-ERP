import { BadRequestException, Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { Permissions } from '../auth/permissions.decorator';
import { DatabaseService } from '../database/database.service';
import { TaxCatalogsController, TaxCatalogsService } from './tax-catalogs.controller';

/*
 * Parámetros tributarios con vigencia (D15). El sistema trae valores base (company_id NULL);
 * el administrador crea, edita y elimina los de su empresa desde la pantalla, que tienen
 * prioridad. Nunca se borra la base del sistema.
 */

export const TAX_PARAMETER_CODES: Record<string, { label: string; unit: '%'; max: number }> = {
  FODINFA_RATE: { label: 'FODINFA (sobre el CIF)', unit: '%', max: 10 },
  ISD_RATE: { label: 'Impuesto a la Salida de Divisas', unit: '%', max: 20 },
  IMPORT_IVA_RATE: { label: 'IVA en la importación', unit: '%', max: 30 },
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

@Injectable()
export class TaxParametersService {
  constructor(private readonly db: DatabaseService) {}

  async list(companyId: string) {
    const rows = (await this.db.query(
      `SELECT p.id, p.code, p.value, to_char(p.valid_from, 'YYYY-MM-DD') valid_from, to_char(p.valid_until, 'YYYY-MM-DD') valid_until,
              p.description, p.source, (p.company_id IS NULL) is_system, p.updated_at, u.full_name updated_by_name,
              (p.valid_from <= CURRENT_DATE AND (p.valid_until IS NULL OR p.valid_until >= CURRENT_DATE)) in_force
       FROM tax_parameters p LEFT JOIN users u ON u.id = p.updated_by
       WHERE p.company_id = $1 OR p.company_id IS NULL
       ORDER BY p.code, p.valid_from DESC, (p.company_id IS NULL)`,
      [companyId],
    )).rows.map((r) => ({ ...r, value: Number(r.value), label: TAX_PARAMETER_CODES[r.code]?.label ?? r.code }));
    // Valor que se aplica hoy por código (el de la empresa gana al del sistema).
    const current: Record<string, string> = {};
    for (const code of Object.keys(TAX_PARAMETER_CODES)) {
      const active = rows.filter((r) => r.code === code && r.in_force).sort((a, b) => Number(a.is_system) - Number(b.is_system) || b.valid_from.localeCompare(a.valid_from))[0];
      if (active) current[code] = active.id;
    }
    return { codes: TAX_PARAMETER_CODES, parameters: rows.map((r) => ({ ...r, applies_today: current[r.code] === r.id })) };
  }

  private validate(body: any, partial: boolean) {
    const out: Record<string, unknown> = {};
    if (!partial || body?.code !== undefined) {
      if (!TAX_PARAMETER_CODES[body?.code]) throw new BadRequestException('Parámetro no reconocido.');
      out.code = body.code;
    }
    if (!partial || body?.value !== undefined) {
      const value = Number(body?.value);
      const max = TAX_PARAMETER_CODES[(out.code as string) ?? body?.code]?.max ?? 100;
      if (!Number.isFinite(value) || value < 0 || value > max) throw new BadRequestException(`La tasa debe estar entre 0 y ${max} %.`);
      out.value = value;
    }
    if (!partial || body?.valid_from !== undefined) {
      if (typeof body?.valid_from !== 'string' || !DATE.test(body.valid_from)) throw new BadRequestException('Indica desde qué fecha rige (AAAA-MM-DD).');
      out.valid_from = body.valid_from;
    }
    if (body?.valid_until !== undefined) {
      if (body.valid_until !== null && body.valid_until !== '' && (typeof body.valid_until !== 'string' || !DATE.test(body.valid_until))) throw new BadRequestException('La fecha final no es válida.');
      out.valid_until = body.valid_until || null;
    }
    if (!partial || body?.source !== undefined) {
      const source = String(body?.source ?? '').trim();
      if (!source) throw new BadRequestException('Escribe la fuente legal (ley, resolución o circular del SRI/SENAE).');
      out.source = source.slice(0, 1000);
    }
    if (body?.description !== undefined || !partial) out.description = String(body?.description ?? '').trim().slice(0, 500) || TAX_PARAMETER_CODES[(out.code as string) ?? body?.code]?.label;
    return out;
  }

  async create(companyId: string, userId: string, body: any) {
    const data = this.validate(body, false);
    try {
      const row = (await this.db.query(
        `INSERT INTO tax_parameters(company_id, code, value, valid_from, valid_until, description, source, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now()) RETURNING id`,
        [companyId, data.code, data.value, data.valid_from, data.valid_until ?? null, data.description, data.source, userId],
      )).rows[0];
      await this.audit(companyId, userId, 'tax.create', row.id, data);
      return row;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new BadRequestException('Ya existe un valor de ese parámetro desde esa fecha. Edítalo en lugar de crear otro.');
      if ((error as { code?: string }).code === '23514') throw new BadRequestException('La fecha final no puede ser anterior a la inicial.');
      throw error;
    }
  }

  async update(companyId: string, userId: string, id: string, body: any) {
    const data = this.validate(body, true);
    delete data.code; // el código no cambia: se crea otro parámetro
    const keys = Object.keys(data);
    if (!keys.length) throw new BadRequestException('No hay cambios.');
    const sets = keys.map((k, i) => `${k} = $${i + 3}`).join(', ');
    try {
      const result = await this.db.query(
        `UPDATE tax_parameters SET ${sets}, updated_by = $${keys.length + 3}, updated_at = now() WHERE id = $1 AND company_id = $2 RETURNING id`,
        [id, companyId, ...keys.map((k) => data[k]), userId],
      );
      if (!result.rowCount) throw new NotFoundException('Parámetro no encontrado o es un valor base del sistema (crea uno de tu empresa).');
      await this.audit(companyId, userId, 'tax.update', id, data);
      return result.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new BadRequestException('Ya existe un valor de ese parámetro desde esa fecha.');
      if ((error as { code?: string }).code === '23514') throw new BadRequestException('La fecha final no puede ser anterior a la inicial.');
      throw error;
    }
  }

  async remove(companyId: string, userId: string, id: string) {
    const result = await this.db.query('DELETE FROM tax_parameters WHERE id = $1 AND company_id = $2 RETURNING code, value, valid_from', [id, companyId]);
    if (!result.rowCount) throw new NotFoundException('Parámetro no encontrado o es un valor base del sistema (no se elimina).');
    await this.audit(companyId, userId, 'tax.delete', id, result.rows[0]);
    return { success: true };
  }

  private async audit(companyId: string, userId: string, action: string, id: string, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'tax_parameters', $4, 200, $5::jsonb)`,
      [companyId, userId, action, id, JSON.stringify(changes)],
    );
  }
}

@Controller('api/tax-parameters')
export class TaxParametersController {
  constructor(private readonly service: TaxParametersService) {}

  @Get() @Permissions('tax.parameters')
  list(@Req() req: any) {
    return this.service.list(req.user.company_id);
  }

  @Post() @Permissions('tax.parameters')
  create(@Req() req: any, @Body() body: unknown) {
    return this.service.create(req.user.company_id, req.user.sub, body);
  }

  @Patch(':id') @Permissions('tax.parameters')
  update(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.update(req.user.company_id, req.user.sub, id, body);
  }

  @Delete(':id') @Permissions('tax.parameters')
  remove(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(req.user.company_id, req.user.sub, id);
  }
}

@Module({
  controllers: [TaxParametersController, TaxCatalogsController],
  providers: [TaxParametersService, TaxCatalogsService],
})
export class TaxModule {}
