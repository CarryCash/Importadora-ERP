import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { PosDevicesService, type CardTerminalConfig, type DeviceConfig } from './pos-devices.service';
import { PosPolicyService } from './pos-policy.service';
import { PosActor } from './pos.repository';
import { CARD_BRANDS, matchRoute, PosConfigService } from './pos-config.service';

const PROVIDER_NAMES: Record<string, string> = { datafast: 'Datafast', medianet: 'Medianet', simulator: 'el simulador' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FINAL = ['approved', 'declined', 'cancelled', 'reversed', 'voided'];
const RESULT_STATUSES = ['approved', 'declined', 'cancelled', 'error', 'unknown'];
const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) || null : null);
const r2 = (n: number) => Math.round(n * 100) / 100;
type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

/** ¿Se permite el simulador? En desarrollo sí; en producción solo con POS_CARD_SIMULATOR=on. */
const simulatorAllowed = () => process.env.NODE_ENV !== 'production' || process.env.POS_CARD_SIMULATOR === 'on';

/**
 * Datáfono integrado (D67). El cobro con tarjeta en una caja con datáfono va así:
 *  1. La caja pide un «intento» por el monto exacto (aquí).
 *  2. El navegador le pasa al agente local solo el id del intento; el agente le pide al servidor el
 *     monto y el datáfono (firmado con su secreto), lo cobra y devuelve aquí la respuesta firmada.
 *  3. La venta solo acepta el pago con tarjeta si su intento quedó aprobado (PosSalesService).
 * Así una página o un cajero no pueden fingir una aprobación ni cambiar el monto. Las anulaciones y los
 * reversos son intentos «void» del cobro original. Si el datáfono no funciona, la tarjeta se registra a
 * mano solo con la clave de un supervisor y queda marcada (contingencia).
 */
@Injectable()
export class PosCardService {
  constructor(
    private readonly db: DatabaseService,
    private readonly devices: PosDevicesService,
    private readonly policy: PosPolicyService,
  ) {}

  /** Datáfonos activos de una configuración (los del simulador solo donde se permite). */
  static activeTerminals(config: DeviceConfig | undefined | null): CardTerminalConfig[] {
    return (config?.card_terminals ?? []).filter((t) => t.enabled && (t.provider !== 'simulator' || simulatorAllowed()));
  }

  private async openSession(actor: PosActor, client: Db = this.db) {
    const s = (await client.query(
      `SELECT s.id, s.terminal_id FROM cash_sessions s WHERE s.company_id = $1 AND s.cashier_id = $2 AND s.status = 'open' LIMIT 1`,
      [actor.companyId, actor.userId],
    )).rows[0];
    if (!s) throw new ConflictException('Abre tu caja antes de cobrar.');
    return s as { id: string; terminal_id: string };
  }

  private static view(row: any) {
    return {
      id: row.id,
      kind: row.kind,
      parent_id: row.parent_id,
      status: row.status,
      amount: Number(row.amount),
      card_terminal_key: row.card_terminal_key,
      card_terminal_label: row.card_terminal_label,
      provider: row.provider,
      environment: row.environment,
      credit_type: row.credit_type,
      months: row.months,
      response_code: row.response_code,
      response_message: row.response_message,
      authorization_code: row.authorization_code,
      reference: row.reference,
      batch: row.batch,
      card_brand: row.card_brand,
      card_last4: row.card_last4,
      card_type: row.card_type,
      cvm: row.cvm,
      acquirer: row.acquirer,
      route_id: row.route_id ?? null,
      payment_method_id: row.payment_method_id ?? null,
      requested_brand: row.requested_brand ?? null,
      receipt_lines: row.receipt_lines ?? [],
      sale_id: row.sale_id,
      created_at: row.created_at,
      responded_at: row.responded_at,
    };
  }

  // ─── Caja (navegador) ────────────────────────────────────────────────────
  /** Crea el intento de cobro por el monto exacto en un datáfono de la caja. */
  async create(actor: PosActor, body: any) {
    const amount = r2(Number(body?.amount));
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new BadRequestException('El monto a cobrar con tarjeta no es válido.');
    const creditType = ['current', 'deferred_interest', 'deferred_no_interest'].includes(body?.credit_type) ? body.credit_type : 'current';
    const months = creditType === 'current' ? 0 : Number(body?.months);
    if (creditType !== 'current' && (!Number.isInteger(months) || months < 2 || months > 48)) throw new BadRequestException('El diferido va de 2 a 48 meses.');
    const session = await this.openSession(actor);
    const device = await this.devices.forTerminal(this.db, session.terminal_id);
    const terminals = PosCardService.activeTerminals(device?.config);
    if (!device || !terminals.length) throw new ConflictException('Esta caja no tiene un datáfono integrado: configúralo en Cajas → Dispositivos.');
    // Varios adquirentes (D79): con reglas activas, la marca, el tipo y el plazo deciden el datáfono.
    const routed = await this.pickRoute(actor.companyId, terminals, body, creditType, months);
    const key = routed ? routed.terminal.key : typeof body?.card_terminal_key === 'string' ? body.card_terminal_key : terminals[0].key;
    const terminal = terminals.find((t) => t.key === key);
    if (!terminal) throw new BadRequestException('Ese datáfono no está activo en esta caja.');
    // Un cobro a la vez por caja: si hay uno esperando la tarjeta, primero se termina o se cancela.
    const busy = (await this.db.query(
      `SELECT id FROM pos_card_intents WHERE cash_session_id = $1 AND card_terminal_key = $2 AND status = 'pending' AND created_at > now() - interval '3 minutes'`,
      [session.id, terminal.key],
    )).rows[0];
    if (busy) await this.db.query(`UPDATE pos_card_intents SET status = 'unknown', response_message = 'Reemplazado por un cobro nuevo', updated_at = now() WHERE id = $1`, [busy.id]);
    const row = (await this.db.query(
      `INSERT INTO pos_card_intents (company_id, cash_session_id, terminal_id, device_id, card_terminal_key, card_terminal_label, provider, environment,
                                     kind, amount, credit_type, months, requested_by, route_id, payment_method_id, requested_brand, requested_card_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'sale', $9, $10, $11, $12, $13, $14, $15, $16) RETURNING *`,
      [actor.companyId, session.id, session.terminal_id, device.id, terminal.key, terminal.label, terminal.provider, terminal.environment, amount, creditType, months, actor.userId,
        routed?.route.id ?? null, routed?.route.payment_method_id ?? null, routed?.brand ?? null, routed?.cardType ?? null],
    )).rows[0];
    return PosCardService.view(row);
  }

  /**
   * Regla de adquirente para una tarjeta (D79). Sin reglas activas: null (el cajero elige el datáfono).
   * Con reglas, la marca y el tipo son obligatorios y el datáfono de la caja debe ser del adquirente.
   */
  private async pickRoute(companyId: string, terminals: CardTerminalConfig[], body: any, creditType: string, months: number) {
    const routes = (await PosConfigService.routes(this.db, companyId)).filter((r) => r.is_active);
    if (!routes.length) return null;
    const brand = typeof body?.card_brand === 'string' && (CARD_BRANDS as readonly string[]).includes(body.card_brand) ? body.card_brand : null;
    const cardType = body?.card_type === 'debit' || body?.card_type === 'credit' ? body.card_type : null;
    if (!brand || !cardType) throw new BadRequestException('Elige la marca y si la tarjeta es de crédito o débito: con eso el sistema escoge el adquirente.');
    if (cardType === 'debit' && creditType !== 'current') throw new BadRequestException('La tarjeta de débito no se difiere.');
    const route = matchRoute(routes, brand, cardType, creditType === 'current' ? 'current' : 'deferred');
    if (!route) throw new BadRequestException('No hay un adquirente configurado para esa tarjeta y plazo: revisa Cajas → Tarjetas por adquirente.');
    if (creditType !== 'current' && route.deferred_months.length && !route.deferred_months.includes(months)) {
      throw new BadRequestException(`Con esa tarjeta se difiere a ${route.deferred_months.join(', ')} meses.`);
    }
    const terminal = terminals.find((t) => t.provider === route.provider && (typeof body?.card_terminal_key !== 'string' || t.key === body.card_terminal_key))
      ?? terminals.find((t) => t.provider === route.provider);
    if (!terminal) throw new ConflictException(`Esa tarjeta se cobra por ${PROVIDER_NAMES[route.provider] ?? route.provider} y esta caja no tiene ese datáfono.`);
    return { route, terminal, brand, cardType };
  }

  /** Vista previa para la caja: qué datáfono y qué plazos le tocan a una tarjeta. */
  async route(actor: PosActor, query: any) {
    const routes = (await PosConfigService.routes(this.db, actor.companyId)).filter((r) => r.is_active);
    if (!routes.length) return { routing: false };
    const session = await this.openSession(actor);
    const device = await this.devices.forTerminal(this.db, session.terminal_id);
    const terminals = PosCardService.activeTerminals(device?.config);
    const brand = typeof query?.card_brand === 'string' ? query.card_brand : null;
    const cardType = query?.card_type === 'debit' || query?.card_type === 'credit' ? query.card_type : null;
    if (!brand || !cardType) return { routing: true, ready: false };
    const mode = query?.credit_mode === 'deferred' ? 'deferred' : 'current';
    const route = matchRoute(routes, brand, cardType, mode);
    if (!route) return { routing: true, ready: true, error: 'No hay un adquirente configurado para esa tarjeta y plazo.' };
    const terminal = terminals.find((t) => t.provider === route.provider);
    const method = route.payment_method_id ? (await this.db.query('SELECT name FROM payment_methods WHERE id = $1', [route.payment_method_id])).rows[0]?.name ?? null : null;
    return {
      routing: true,
      ready: true,
      provider: route.provider,
      provider_name: PROVIDER_NAMES[route.provider] ?? route.provider,
      card_terminal_key: terminal?.key ?? null,
      card_terminal_label: terminal?.label ?? null,
      deferred_months: route.deferred_months,
      payment_method_name: method,
      error: terminal ? null : `Esa tarjeta se cobra por ${PROVIDER_NAMES[route.provider] ?? route.provider} y esta caja no tiene ese datáfono.`,
    };
  }

  /** Estado de un intento de la caja abierta del cajero. */
  async get(actor: PosActor, id: string) {
    const row = (await this.db.query(
      `SELECT i.* FROM pos_card_intents i JOIN cash_sessions s ON s.id = i.cash_session_id
       WHERE i.id = $1 AND i.company_id = $2 AND s.cashier_id = $3`,
      [id, actor.companyId, actor.userId],
    )).rows[0];
    if (!row) throw new NotFoundException('Cobro con tarjeta no encontrado.');
    return PosCardService.view(row);
  }

  /** Cobros con tarjeta de una venta (para anularla en el datáfono). */
  async forSale(actor: PosActor, saleId: string) {
    const rows = (await this.db.query(
      `SELECT i.*, (SELECT v.status FROM pos_card_intents v WHERE v.parent_id = i.id AND v.kind = 'void' ORDER BY v.created_at DESC LIMIT 1) void_status
       FROM pos_card_intents i JOIN sales s ON s.id = i.sale_id
       WHERE i.sale_id = $1 AND i.company_id = $2 AND i.kind = 'sale' AND ($3::uuid IS NULL OR s.branch_id = $3) ORDER BY i.created_at`,
      [saleId, actor.companyId, actor.branchScope],
    )).rows;
    return rows.map((r: any) => ({ ...PosCardService.view(r), void_status: r.void_status }));
  }

  /**
   * Anulación o reverso de un cobro aprobado: crea el intento «void» que el agente manda al datáfono.
   *  - Cobro sin venta (la venta no se registró o el cajero volvió atrás): reverso, sin clave.
   *  - Cobro de una venta registrada: con permiso pos.void o la clave de un supervisor (acción «void»),
   *    que luego se usa para anular la venta.
   */
  async createVoid(actor: PosActor, parentId: string, body: any) {
    const session = await this.openSession(actor);
    const parent = (await this.db.query(
      `SELECT * FROM pos_card_intents WHERE id = $1 AND company_id = $2 AND kind = 'sale'`,
      [parentId, actor.companyId],
    )).rows[0];
    if (!parent) throw new NotFoundException('Cobro con tarjeta no encontrado.');
    if (parent.terminal_id !== session.terminal_id) throw new ConflictException('Ese cobro se hizo en otra caja: anúlalo desde esa caja (el datáfono está allí).');
    if (parent.status === 'voided' || parent.status === 'reversed') throw new ConflictException('Ese cobro ya se anuló en el datáfono.');
    if (parent.status !== 'approved') throw new ConflictException('Solo se anula un cobro aprobado.');
    let reason = str(body?.reason, 200);
    if (parent.sale_id) {
      const sale = (await this.db.query('SELECT status FROM sales WHERE id = $1', [parent.sale_id])).rows[0];
      if (sale?.status === 'cancelled') {
        reason = reason ?? 'Venta anulada';
      } else if (!(await this.policy.hasPermission(actor, 'pos.void'))) {
        const auth = (await this.db.query(
          `SELECT 1 FROM pos_authorizations WHERE id = $1 AND company_id = $2 AND session_id = $3 AND requested_by = $4 AND action = 'void' AND used_at IS NULL AND expires_at > now()`,
          [typeof body?.authorization_id === 'string' && UUID.test(body.authorization_id) ? body.authorization_id : null, actor.companyId, session.id, actor.userId],
        )).rowCount;
        if (!auth) throw new ForbiddenException('Anular un cobro de una venta registrada necesita la clave de un supervisor.');
      }
      if (!reason || reason.length < 3) throw new BadRequestException('Escribe el motivo de la anulación.');
    } else {
      reason = reason ?? 'Reverso: la venta no se registró';
    }
    await this.db.query(
      `UPDATE pos_card_intents SET status = 'unknown', response_message = 'Reemplazado por otro intento', updated_at = now()
       WHERE parent_id = $1 AND kind = 'void' AND status = 'pending'`,
      [parentId],
    );
    const row = (await this.db.query(
      `INSERT INTO pos_card_intents (company_id, cash_session_id, terminal_id, device_id, card_terminal_key, card_terminal_label, provider, environment,
                                     kind, parent_id, amount, credit_type, months, reversal_reason, requested_by)
       SELECT company_id, $2, terminal_id, device_id, card_terminal_key, card_terminal_label, provider, environment,
              'void', id, amount, credit_type, months, $3, $4
       FROM pos_card_intents WHERE id = $1 RETURNING *`,
      [parentId, session.id, reason, actor.userId],
    )).rows[0];
    await this.audit(actor, 'pos.card_voidreq', row.id, { parent: parentId, reason, sale_id: parent.sale_id });
    return PosCardService.view(row);
  }

  // ─── Agente local (firma del dispositivo) ───────────────────────────────
  /** El agente pide el intento: monto y datáfono los dice el servidor, no el navegador. */
  async agentGet(signature: unknown, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('Cobro no válido.');
    const device = await this.devices.verifyAgent(signature, `GET /api/pos/card/agent/intents/${id}`);
    const row = (await this.db.query(`SELECT * FROM pos_card_intents WHERE id = $1 AND device_id = $2`, [id, device.id])).rows[0];
    if (!row) throw new NotFoundException('Ese cobro no es de esta caja.');
    const terminal = PosCardService.activeTerminals(device.config).find((t) => t.key === row.card_terminal_key);
    if (!terminal) throw new ConflictException('El datáfono de este cobro ya no está activo en la caja.');
    if (terminal.provider !== row.provider) throw new ConflictException('El datáfono cambió de proveedor: vuelve a cobrar.');
    const parent = row.parent_id ? (await this.db.query('SELECT * FROM pos_card_intents WHERE id = $1', [row.parent_id])).rows[0] : null;
    if (row.status !== 'pending') return { intent: PosCardService.view(row), terminal, parent: parent ? PosCardService.view(parent) : null, done: true };
    const minutes = (Date.now() - new Date(row.created_at).getTime()) / 60_000;
    if (minutes > 10) throw new ConflictException('El cobro venció: vuelve a cobrar.');
    return { intent: PosCardService.view(row), terminal, parent: parent ? PosCardService.view(parent) : null, done: false, card: device.config.card };
  }

  /** Respuesta del datáfono que informa el agente (firmada sobre el cuerpo exacto). */
  async agentResult(signature: unknown, rawBody: string | undefined, id: string, body: any) {
    if (!UUID.test(id)) throw new BadRequestException('Cobro no válido.');
    if (typeof rawBody !== 'string') throw new BadRequestException('Mensaje del agente sin cuerpo.');
    const device = await this.devices.verifyAgent(signature, rawBody);
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const row = (await client.query(`SELECT * FROM pos_card_intents WHERE id = $1 AND device_id = $2 FOR UPDATE`, [id, device.id])).rows[0];
      if (!row) throw new NotFoundException('Ese cobro no es de esta caja.');
      const status = RESULT_STATUSES.includes(body?.status) ? body.status : null;
      if (!status) throw new BadRequestException('Estado del datáfono no válido.');
      if (body?.provider !== row.provider) throw new BadRequestException('El proveedor del datáfono no coincide con el cobro.');
      if (body?.intent_id !== id) throw new BadRequestException('La respuesta no es de este cobro.');
      // Ya resuelto: se devuelve tal cual (el agente puede reenviar la misma respuesta).
      if (FINAL.includes(row.status)) {
        await client.query('COMMIT');
        return PosCardService.view(row);
      }
      const amount = r2(Number(body?.amount));
      if (status === 'approved' && Math.abs(amount - Number(row.amount)) > 0.001) {
        // No debería pasar (el agente cobra el monto que le dio el servidor): se marca para revisar.
        await client.query(
          `UPDATE pos_card_intents SET status = 'error', response_message = $2, responded_at = now(), updated_at = now() WHERE id = $1`,
          [id, `Monto aprobado distinto (${amount.toFixed(2)}): anúlalo en el datáfono`],
        );
        await client.query('COMMIT');
        throw new ConflictException('El datáfono aprobó un monto distinto: anula ese voucher en el datáfono.');
      }
      const last4 = str(body?.card_last4, 4);
      const lines = Array.isArray(body?.receipt_lines) ? body.receipt_lines.slice(0, 80).map((l: unknown) => String(l ?? '').slice(0, 64)) : null;
      // Nunca el número completo: si el texto del voucher trae 13 a 19 dígitos seguidos, se enmascara.
      const safeLines = lines?.map((l: string) => l.replace(/\d{9,15}(\d{4})/g, (_m: string, end: string) => `****${end}`));
      const next = status === 'approved' && row.kind === 'void' ? 'approved' : status;
      const updated = (await client.query(
        `UPDATE pos_card_intents SET status = $2, response_code = $3, response_message = $4, authorization_code = $5, reference = $6, batch = $7,
                card_brand = $8, card_last4 = $9, card_type = $10, cvm = $11, acquirer = $12, receipt_lines = $13::jsonb, responded_at = now(), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [
          id, next, str(body?.response_code, 20), str(body?.response_message, 200), str(body?.authorization_code, 30), str(body?.reference, 60), str(body?.batch, 30),
          str(body?.card_brand, 30), last4 && /^\d{4}$/.test(last4) ? last4 : null,
          ['credit', 'debit'].includes(body?.card_type) ? body.card_type : null,
          ['pin', 'signature', 'none'].includes(body?.cvm) ? body.cvm : null,
          str(body?.acquirer, 40), safeLines ? JSON.stringify(safeLines) : null,
        ],
      )).rows[0];
      // Anulación aprobada: el cobro original queda anulado (o reversado si nunca se usó en una venta).
      if (row.kind === 'void' && status === 'approved' && row.parent_id) {
        await client.query(
          `UPDATE pos_card_intents SET status = CASE WHEN sale_id IS NULL THEN 'reversed' ELSE 'voided' END, reversal_reason = $2, updated_at = now() WHERE id = $1`,
          [row.parent_id, row.reversal_reason],
        );
      }
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, NULL, $2, 'pos_card_intents', $3, 200, $4::jsonb)`,
        // audit_logs.action tiene 16 caracteres: el estado va en los cambios.
        [row.company_id, `pos.card_${row.kind}`, id, JSON.stringify({ status, amount: Number(row.amount), provider: row.provider, response_code: str(body?.response_code, 20) })],
      );
      await client.query('COMMIT');
      return PosCardService.view(updated);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  // ─── Venta (lo usa PosSalesService dentro de su transacción) ──────────────
  /**
   * Revisa los pagos con tarjeta de una venta del POS y los completa con los datos del datáfono.
   * Con datáfono integrado activo en la caja, cada tarjeta debe traer su intento aprobado o, como
   * contingencia, la clave de un supervisor y el motivo. Devuelve los intentos que la venta usa.
   */
  async preparePayments(client: Db, actor: PosActor, session: { id: string; terminal_id: string }, payments: any[]) {
    const cards = payments.filter((p) => p?.method === 'card');
    const used: string[] = [];
    if (!cards.length) return used;
    const device = await this.devices.forTerminal(client, session.terminal_id);
    const integrated = PosCardService.activeTerminals(device?.config).length > 0;
    for (const pay of cards) {
      const intentId = typeof pay.card_intent_id === 'string' && UUID.test(pay.card_intent_id) ? pay.card_intent_id : null;
      if (intentId) {
        const intent = (await client.query(
          `SELECT * FROM pos_card_intents WHERE id = $1 AND company_id = $2 AND cash_session_id = $3 AND kind = 'sale' FOR UPDATE`,
          [intentId, actor.companyId, session.id],
        )).rows[0];
        if (!intent) throw new BadRequestException('El cobro con tarjeta no es de esta caja.');
        if (intent.status !== 'approved') throw new ConflictException('El datáfono no aprobó ese cobro: vuelve a cobrar la tarjeta.');
        if (intent.sale_id) throw new ConflictException('Ese cobro con tarjeta ya se usó en otra venta.');
        if (Math.abs(Number(intent.amount) - r2(Number(pay.amount))) > 0.001) throw new BadRequestException('El importe de la tarjeta no coincide con lo cobrado en el datáfono.');
        if (used.includes(intentId)) throw new BadRequestException('El mismo cobro con tarjeta aparece dos veces.');
        used.push(intentId);
        Object.assign(pay, {
          card_brand: intent.card_brand,
          card_last4: intent.card_last4,
          authorization_code: intent.authorization_code,
          card_batch: intent.batch,
          reference: intent.reference,
          card_terminal: intent.card_terminal_label,
          card_intent_id: intentId,
          card_source: 'integrated',
          manual_authorization_id: null,
          manual_reason: null,
          // D79: la regla del adquirente fija la forma de pago (su cuenta y comisión cuadran la liquidación).
          ...(intent.payment_method_id ? { payment_method_id: intent.payment_method_id } : {}),
        });
        continue;
      }
      pay.card_intent_id = null;
      pay.card_source = 'manual';
      if (!integrated) {
        pay.manual_authorization_id = null;
        pay.manual_reason = null;
        continue; // Caja sin datáfono integrado: se registra el voucher a mano como siempre (D52).
      }
      if (!device?.config.card.allow_manual) throw new ForbiddenException('Esta caja cobra las tarjetas solo por el datáfono integrado.');
      const reason = str(pay.manual_reason, 200);
      if (!reason || reason.length < 3) throw new BadRequestException('Tarjeta registrada a mano: escribe por qué no se usó el datáfono.');
      await this.policy.consumeAuthorization(client, actor, session.id, 'card_manual', pay.manual_authorization_id);
      pay.manual_reason = reason;
    }
    return used;
  }

  /** Marca los intentos como usados por la venta. */
  static async markUsed(client: Db, saleId: string, intentIds: string[]) {
    if (!intentIds.length) return;
    await client.query(`UPDATE pos_card_intents SET sale_id = $1, used_at = now(), updated_at = now() WHERE id = ANY($2::uuid[])`, [saleId, intentIds]);
  }

  /**
   * Al anular una venta: los cobros integrados deben estar anulados en el datáfono. Devuelve la
   * referencia del reverso (las del datáfono) o null si la venta no tiene cobros integrados.
   */
  static async integratedReversal(client: Db, saleId: string) {
    const rows = (await client.query(
      `SELECT i.id, i.status, i.card_terminal_label, i.amount,
              (SELECT string_agg(COALESCE(v.authorization_code, v.reference, ''), ' ') FROM pos_card_intents v WHERE v.parent_id = i.id AND v.kind = 'void' AND v.status = 'approved') void_ref
       FROM pos_card_intents i WHERE i.sale_id = $1 AND i.kind = 'sale'`,
      [saleId],
    )).rows;
    if (!rows.length) return null;
    const pending = rows.filter((r: any) => r.status !== 'voided');
    if (pending.length) {
      throw new ConflictException(
        `La venta se cobró en el datáfono (${pending.map((r: any) => `${r.card_terminal_label} $${Number(r.amount).toFixed(2)}`).join(', ')}): anula primero ese cobro desde la caja con «Anular en el datáfono».`,
      );
    }
    return rows.map((r: any) => `Datáfono ${r.void_ref || 'anulado'}`).join(' · ').slice(0, 100);
  }

  // ─── ERP: reporte de tarjetas ────────────────────────────────────────────
  async report(actor: PosActor, query: any) {
    const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const from = day(query?.from);
    const to = day(query?.to);
    const status = typeof query?.status === 'string' && [...RESULT_STATUSES, 'pending', 'reversed', 'voided', 'orphan'].includes(query.status) ? query.status : null;
    const intents = (await this.db.query(
      `SELECT i.id, i.kind, i.status, i.amount::float amount, i.card_terminal_label, i.provider, i.environment, i.credit_type, i.months,
              i.response_code, i.response_message, i.authorization_code, i.reference, i.batch, i.card_brand, i.card_last4, i.card_type, i.cvm,
              i.reversal_reason, i.created_at, i.responded_at, s.sale_number, i.sale_id, t.code terminal_code, b.name branch_name,
              COALESCE(u.full_name, u.username) cashier_name,
              (i.kind = 'sale' AND i.status = 'approved' AND i.sale_id IS NULL AND i.created_at < now() - interval '10 minutes') orphan
       FROM pos_card_intents i JOIN pos_terminals t ON t.id = i.terminal_id JOIN branches b ON b.id = t.branch_id
       LEFT JOIN sales s ON s.id = i.sale_id LEFT JOIN users u ON u.id = i.requested_by
       WHERE i.company_id = $1 AND ($2::uuid IS NULL OR t.branch_id = $2)
         AND ($3::date IS NULL OR (i.created_at AT TIME ZONE 'America/Guayaquil')::date >= $3)
         AND ($4::date IS NULL OR (i.created_at AT TIME ZONE 'America/Guayaquil')::date <= $4)
         AND ($5::text IS NULL OR ($5 = 'orphan' AND i.kind = 'sale' AND i.status = 'approved' AND i.sale_id IS NULL) OR i.status = $5)
       ORDER BY i.created_at DESC LIMIT 500`,
      [actor.companyId, actor.branchScope, from, to, status],
    )).rows;
    const manual = (await this.db.query(
      `SELECT p.id, p.amount::float amount, p.card_brand, p.card_last4, p.authorization_code, p.card_batch, p.manual_reason, p.payment_date,
              s.id sale_id, s.sale_number, t.code terminal_code, COALESCE(c.full_name, c.username) cashier_name, COALESCE(sv.full_name, sv.username) supervisor_name
       FROM sale_payments p JOIN sales s ON s.id = p.sale_id
       JOIN pos_authorizations a ON a.id = p.manual_authorization_id
       LEFT JOIN pos_terminals t ON t.id = s.pos_terminal_id LEFT JOIN users c ON c.id = s.cashier_id LEFT JOIN users sv ON sv.id = a.supervisor_id
       WHERE s.company_id = $1 AND ($2::uuid IS NULL OR s.branch_id = $2)
         AND ($3::date IS NULL OR (p.payment_date AT TIME ZONE 'America/Guayaquil')::date >= $3)
         AND ($4::date IS NULL OR (p.payment_date AT TIME ZONE 'America/Guayaquil')::date <= $4)
       ORDER BY p.payment_date DESC LIMIT 300`,
      [actor.companyId, actor.branchScope, from, to],
    )).rows;
    return { intents, manual };
  }

  private async audit(actor: PosActor, action: string, id: string, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'pos_card_intents', $4, 200, $5::jsonb)`,
      [actor.companyId, actor.userId, action, id, JSON.stringify(changes)],
    );
  }
}
