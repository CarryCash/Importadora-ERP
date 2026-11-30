import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { PosActor, PosRepository } from './pos.repository';

/** Denominaciones de USD aceptadas en el arqueo (billetes y monedas; la moneda de $1 y el billete de $1 se cuentan juntos). */
export const CASH_DENOMINATIONS = ['100', '50', '20', '10', '5', '2', '1', '0.50', '0.25', '0.10', '0.05', '0.01'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Importe en USD: número finito, no negativo y con máximo 2 decimales. */
function money(value: unknown, field: string, { positive = false } = {}) {
  const amount = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || (positive && amount === 0)) {
    throw new BadRequestException(`${field} debe ser un importe ${positive ? 'mayor que cero' : 'igual o mayor que cero'}.`);
  }
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) throw new BadRequestException(`${field} admite hasta 2 decimales.`);
  if (amount > 1_000_000) throw new BadRequestException(`${field} es demasiado alto.`);
  return Math.round(amount * 100) / 100;
}

function text(value: unknown, max: number) {
  const result = String(value ?? '').trim();
  return result ? result.slice(0, max) : null;
}

function date(value: unknown, field: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new BadRequestException(`${field} debe tener el formato AAAA-MM-DD.`);
  }
  return value;
}

function uuid(value: unknown, field: string) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new BadRequestException(`${field} no es válido.`);
  return value;
}

@Injectable()
export class PosService {
  constructor(private readonly repository: PosRepository) {}

  listTerminals(actor: PosActor) {
    return this.repository.listTerminals(actor);
  }

  createTerminal(actor: PosActor, data: any) {
    const code = String(data?.code ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9-]{0,19}$/.test(code)) throw new BadRequestException('El código de caja usa letras, números y guiones (máximo 20).');
    const name = text(data?.name, 80);
    if (!name) throw new BadRequestException('Escribe el nombre de la caja.');
    return this.repository.createTerminal(actor, {
      branch_id: uuid(data?.branch_id, 'La sucursal'),
      code,
      name,
      emission_point: this.emissionPoint(data?.emission_point),
    });
  }

  updateTerminal(actor: PosActor, id: string, data: any) {
    const patch: { name?: string; emission_point?: string; is_active?: boolean } = {};
    if (data?.name !== undefined) {
      const name = text(data.name, 80);
      if (!name) throw new BadRequestException('Escribe el nombre de la caja.');
      patch.name = name;
    }
    if (data?.emission_point !== undefined) patch.emission_point = this.emissionPoint(data.emission_point);
    if (data?.is_active !== undefined) {
      if (typeof data.is_active !== 'boolean') throw new BadRequestException('Indica si la caja está activa.');
      patch.is_active = data.is_active;
    }
    return this.repository.updateTerminal(actor, id, patch);
  }

  currentSession(actor: PosActor) {
    return this.repository.currentSession(actor);
  }

  openSession(actor: PosActor, data: any) {
    return this.repository.openSession(actor, {
      terminal_id: uuid(data?.terminal_id, 'La caja'),
      opening_float: money(data?.opening_float, 'El fondo inicial'),
      notes: text(data?.notes, 500),
    });
  }

  addMovement(actor: PosActor, sessionId: string, data: any) {
    if (!['cash_in', 'cash_out'].includes(data?.movement_type)) throw new BadRequestException('Indica si es un ingreso o un egreso de efectivo.');
    const reason = text(data?.reason, 500);
    if (!reason) throw new BadRequestException('Escribe el motivo del movimiento.');
    return this.repository.addMovement(actor, sessionId, {
      movement_type: data.movement_type,
      amount: money(data?.amount, 'El importe', { positive: true }),
      reason,
    });
  }

  async report(actor: PosActor, sessionId: string) {
    const canSeeAll = await this.repository.hasPermission(actor, 'pos.reports');
    return this.repository.report(actor, sessionId, !canSeeAll);
  }

  listSessions(actor: PosActor, query: any) {
    const status = query?.status;
    if (status !== undefined && !['open', 'closed'].includes(status)) throw new BadRequestException('Estado de sesión inválido.');
    return this.repository.listSessions(actor, {
      status,
      terminal_id: query?.terminal_id ? uuid(query.terminal_id, 'La caja') : undefined,
      from: query?.from ? date(query.from, 'La fecha inicial') : undefined,
      to: query?.to ? date(query.to, 'La fecha final') : undefined,
    });
  }

  listCashiers(actor: PosActor) {
    return this.repository.listCashiers(actor);
  }

  setCashierHours(actor: PosActor, userId: string, data: any) {
    if (data?.shift_hours === null || data?.shift_hours === '') return this.repository.setCashierHours(actor, userId, null);
    const hours = Number(data?.shift_hours);
    if (!Number.isFinite(hours) || hours < 1 || hours > 24) throw new BadRequestException('Las horas de turno deben estar entre 1 y 24.');
    return this.repository.setCashierHours(actor, userId, Math.round(hours * 100) / 100);
  }

  listBranches(actor: PosActor) {
    return this.repository.listBranches(actor);
  }

  deleteTerminal(actor: PosActor, id: string) {
    return this.repository.deleteTerminal(actor, id);
  }

  setAssignment(actor: PosActor, userId: string, data: any) {
    const terminalId = data?.terminal_id === null || data?.terminal_id === '' ? null : uuid(data?.terminal_id, 'La caja');
    return this.repository.setAssignment(actor, userId, terminalId);
  }

  async salesReport(actor: PosActor, query: any) {
    const today = await this.repository.businessDate(actor);
    const from = query?.from ? date(query.from, 'La fecha inicial') : today;
    const to = query?.to ? date(query.to, 'La fecha final') : from;
    if (to < from) throw new BadRequestException('La fecha final es anterior a la inicial.');
    return this.repository.salesReport(actor, {
      from,
      to,
      terminal_id: query?.terminal_id ? uuid(query.terminal_id, 'La caja') : undefined,
      cashier_id: query?.cashier_id ? uuid(query.cashier_id, 'El cajero') : undefined,
    });
  }

  closeSession(actor: PosActor, sessionId: string, data: any) {
    return this.repository.closeSession(actor, sessionId, this.count(data), false);
  }

  async forceClose(actor: PosActor, sessionId: string, data: any) {
    const count = this.count(data);
    if (!count.notes) throw new BadRequestException('Explica por qué se fuerza el cierre de la sesión.');
    return this.repository.closeSession(actor, sessionId, count, true);
  }

  /** Arqueo: conteo por denominación (preferido) o total contado. */
  private count(data: any) {
    const notes = text(data?.notes, 1000);
    if (data?.count_detail !== undefined && data?.count_detail !== null) {
      if (typeof data.count_detail !== 'object' || Array.isArray(data.count_detail)) throw new BadRequestException('El conteo por denominación no es válido.');
      const detail: Record<string, number> = {};
      let cents = 0;
      for (const [denomination, quantity] of Object.entries(data.count_detail)) {
        if (!CASH_DENOMINATIONS.includes(denomination)) throw new BadRequestException(`Denominación no reconocida: ${denomination}.`);
        if (!Number.isInteger(quantity) || (quantity as number) < 0) throw new BadRequestException('Las cantidades contadas deben ser enteros iguales o mayores que cero.');
        if ((quantity as number) > 0) detail[denomination] = quantity as number;
        cents += Math.round(Number(denomination) * 100) * (quantity as number);
      }
      const counted = cents / 100;
      if (data?.counted_cash !== undefined && money(data.counted_cash, 'El total contado') !== counted) {
        throw new BadRequestException('El total contado no coincide con el conteo por denominación.');
      }
      return { counted_cash: counted, count_detail: detail, notes };
    }
    if (data?.counted_cash === undefined) throw new BadRequestException('Registra el efectivo contado.');
    return { counted_cash: money(data.counted_cash, 'El efectivo contado'), count_detail: null, notes };
  }

  private emissionPoint(value: unknown) {
    const point = String(value ?? '001').trim();
    if (!/^[0-9]{3}$/.test(point)) throw new BadRequestException('El punto de emisión tiene 3 dígitos (por ejemplo 001).');
    return point;
  }

  /** Construye el actor desde el token; sin empresa no se opera (no hay empresa por defecto). */
  static actor(user: any): PosActor {
    if (!user?.sub || !user?.company_id) throw new ForbiddenException('La sesión no tiene un contexto de empresa válido.');
    const isAdmin = Array.isArray(user.roles) && user.roles.some((role: string) => ['admin', 'erp_admin'].includes(role));
    return { userId: user.sub, companyId: user.company_id, branchScope: isAdmin ? null : user.branch_id || null };
  }
}
