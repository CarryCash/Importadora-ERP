import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { PosActor, PosRepository } from './pos.repository';
import { PosPolicyService } from './pos-policy.service';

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
  constructor(
    private readonly repository: PosRepository,
    private readonly policy: PosPolicyService,
  ) {}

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
    const patch: { name?: string; emission_point?: string; is_active?: boolean; paper_width?: number; print_copies?: number; auto_print?: boolean; default_mode?: string; opening_fund?: number | null } = {};
    // Fondo fijo de la caja (D64): vacío = sin fondo fijo.
    if (data?.opening_fund !== undefined) {
      patch.opening_fund = data.opening_fund === null || data.opening_fund === '' ? null : money(data.opening_fund, 'El fondo fijo');
    }
    // Modo de pantalla con que arranca la caja (D57).
    if (data?.default_mode !== undefined) {
      if (!['keyboard', 'touch'].includes(data.default_mode)) throw new BadRequestException('El modo de la caja es teclado o táctil.');
      patch.default_mode = data.default_mode;
    }
    // Impresora de la caja (D56).
    if (data?.paper_width !== undefined) {
      const width = Number(data.paper_width);
      if (width !== 58 && width !== 80) throw new BadRequestException('El papel de la impresora es de 58 o de 80 mm.');
      patch.paper_width = width;
    }
    if (data?.print_copies !== undefined) {
      const copies = Number(data.print_copies);
      if (!Number.isInteger(copies) || copies < 1 || copies > 3) throw new BadRequestException('Se imprimen de 1 a 3 copias del ticket.');
      patch.print_copies = copies;
    }
    if (data?.auto_print !== undefined) patch.auto_print = data.auto_print === true;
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

  /** Apertura (D52): el fondo sale del desglose por denominación si viene; si no, del total escrito. */
  openSession(actor: PosActor, data: any) {
    const hasDetail = data?.opening_detail !== undefined && data?.opening_detail !== null;
    const detail = hasDetail ? this.denominations(data.opening_detail, 'El fondo por denominación') : null;
    if (detail && data?.opening_float !== undefined && money(data.opening_float, 'El fondo inicial') !== detail.total) {
      throw new BadRequestException('El fondo inicial no coincide con el desglose por denominación.');
    }
    // D64: si el conteo no cuadra con el fondo fijo (o con lo que entregó el cajero anterior), aprueba un supervisor.
    const supervisor = data?.supervisor && typeof data.supervisor === 'object' ? data.supervisor : null;
    return this.repository.openSession(actor, {
      terminal_id: uuid(data?.terminal_id, 'La caja'),
      opening_float: detail ? detail.total : money(data?.opening_float, 'El fondo inicial'),
      opening_detail: detail ? detail.detail : null,
      notes: text(data?.notes, 500),
      approve: supervisor
        ? async (branchId: string) =>
            (await this.policy.verifySupervisor(
              actor, String(supervisor.username ?? '').trim(), String(supervisor.password ?? ''), 'pos.supervise', branchId,
              'Ese usuario no puede aprobar aperturas de caja.',
            )).id
        : null,
    });
  }

  handoverCandidates(actor: PosActor) {
    return this.repository.handoverCandidates(actor);
  }

  pendingHandover(actor: PosActor) {
    return this.repository.pendingHandover(actor);
  }

  /**
   * Movimientos (D52): ingreso, egreso, retiro parcial, gasto menor y pago autorizado (este pide supervisor).
   * Todos con motivo y responsable; referencia y comprobante opcionales.
   */
  addMovement(actor: PosActor, sessionId: string, data: any) {
    if (!['cash_in', 'cash_out', 'withdrawal', 'expense', 'payout'].includes(data?.movement_type)) throw new BadRequestException('Indica el tipo de movimiento de caja.');
    const reason = text(data?.reason, 500);
    if (!reason) throw new BadRequestException('Escribe el motivo del movimiento.');
    return this.repository.addMovement(actor, sessionId, {
      movement_type: data.movement_type,
      amount: money(data?.amount, 'El importe', { positive: true }),
      reason,
      reference: text(data?.reference, 100),
      attachment_id: typeof data?.attachment_id === 'string' && UUID.test(data.attachment_id) ? data.attachment_id : null,
      authorization_id: typeof data?.authorization_id === 'string' && UUID.test(data.authorization_id) ? data.authorization_id : null,
    });
  }

  /** Arqueo parcial (D52): se cuenta a mitad del turno, queda la diferencia de ese momento y se sigue vendiendo. */
  partialCount(actor: PosActor, sessionId: string, data: any) {
    return this.repository.partialCount(actor, sessionId, this.count(data));
  }

  addIncident(actor: PosActor, sessionId: string, data: any) {
    const description = text(data?.description, 1000);
    if (!description) throw new BadRequestException('Describe la incidencia.');
    return this.repository.addIncident(actor, sessionId, description);
  }

  /** Desglose por denominación → total exacto en centavos. */
  private denominations(value: any, field: string) {
    if (typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException(`${field} no es válido.`);
    const detail: Record<string, number> = {};
    let cents = 0;
    for (const [denomination, quantity] of Object.entries(value)) {
      if (!CASH_DENOMINATIONS.includes(denomination)) throw new BadRequestException(`Denominación no reconocida: ${denomination}.`);
      if (!Number.isInteger(quantity) || (quantity as number) < 0) throw new BadRequestException('Las cantidades por denominación deben ser enteros iguales o mayores que cero.');
      if ((quantity as number) > 0) detail[denomination] = quantity as number;
      cents += Math.round(Number(denomination) * 100) * (quantity as number);
    }
    return { detail, total: cents / 100 };
  }

  cashReports(actor: PosActor, query: any) {
    const from = date(query?.from, 'La fecha inicial');
    const to = date(query?.to, 'La fecha final');
    if (to < from) throw new BadRequestException('La fecha final es anterior a la inicial.');
    return this.repository.cashReports(actor, { from, to });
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

  /**
   * Cierre (D52): una diferencia se justifica siempre; si pasa el monto que fijó el admin, la aprueba un supervisor
   * (difference_authorization_id). handover_to: relevo, el efectivo contado pasa como fondo al cajero que entra.
   */
  closeSession(actor: PosActor, sessionId: string, data: any) {
    return this.repository.closeSession(actor, sessionId, {
      ...this.count(data),
      difference_authorization_id: typeof data?.difference_authorization_id === 'string' && UUID.test(data.difference_authorization_id) ? data.difference_authorization_id : null,
      handover_to: data?.handover_to ? uuid(data.handover_to, 'El cajero que recibe la caja') : null,
      declared: this.declared(data?.declared),
    }, false);
  }

  /** Totales declarados por forma de pago al cerrar (D59): { id de la forma de pago: monto }. */
  private declared(value: unknown) {
    if (value === undefined || value === null) return {};
    if (typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Los totales por forma de pago no son válidos.');
    const out: Record<string, number> = {};
    for (const [id, amount] of Object.entries(value as Record<string, unknown>)) {
      if (!UUID.test(id)) throw new BadRequestException('Forma de pago no válida en el cuadre.');
      out[id] = money(amount, 'El total declarado');
    }
    return out;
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
