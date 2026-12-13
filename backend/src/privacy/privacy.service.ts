import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

type Queryable = { query: (text: string, params?: any[]) => Promise<any> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CONSENT_CHANNELS = ['erp', 'pos', 'document', 'email', 'phone', 'other'] as const;
export const REQUEST_KINDS = ['access', 'rectification', 'deletion', 'opposition', 'portability', 'withdrawal'] as const;

/** Tablas con datos del cliente que entran en la exportación (acceso y portabilidad). */
const EXPORT_TABLES: Array<{ key: string; table: string; order: string }> = [
  { key: 'contactos', table: 'customer_contacts', order: 'created_at' },
  { key: 'direcciones', table: 'customer_addresses', order: 'created_at' },
  { key: 'consentimientos', table: 'customer_consents', order: 'created_at' },
  { key: 'ventas', table: 'sales', order: 'created_at' },
  { key: 'cotizaciones', table: 'quotes', order: 'created_at' },
  { key: 'cuentas_por_cobrar', table: 'receivables', order: 'created_at' },
  { key: 'notas_de_credito_y_vales', table: 'customer_credit_notes', order: 'created_at' },
  { key: 'anticipos', table: 'customer_advances', order: 'created_at' },
  { key: 'devoluciones', table: 'returns', order: 'created_at' },
  { key: 'retenciones_recibidas', table: 'customer_withholdings', order: 'created_at' },
  { key: 'solicitudes_de_credito', table: 'customer_credit_requests', order: 'requested_at' },
  { key: 'actividad', table: 'customer_activity', order: 'created_at' },
  { key: 'solicitudes_de_datos', table: 'privacy_requests', order: 'received_at' },
];

/** Datos de contacto y ubicación que se borran al anonimizar (no los exige la ley tributaria). */
const CONTACT_FIELDS = ['email', 'phone', 'address', 'latitude', 'longitude', 'special_notes', 'visit_days', 'legal_representative'];

/** Qué impide anonimizar y si hay que conservar nombre e identificación por los comprobantes emitidos. */
export function anonymizePlan(state: { open_receivables: number; open_credit_notes: number; documents: number; anonymized: boolean }) {
  const reasons: string[] = [];
  if (state.anonymized) reasons.push('El cliente ya está anonimizado.');
  if (state.open_receivables > 0.005) reasons.push(`Tiene ${state.open_receivables.toFixed(2)} por cobrar: primero se cobra o se da de baja la deuda.`);
  if (state.open_credit_notes > 0.005) reasons.push(`Tiene ${state.open_credit_notes.toFixed(2)} en vales o notas de crédito sin usar: primero se usan o se anulan.`);
  return { allowed: reasons.length === 0, reasons, keeps_tax_data: state.documents > 0 };
}

/**
 * Protección de datos personales (LOPDP, D80). Aviso y consentimiento por cliente, exportación de sus datos,
 * anonimización y registro de solicitudes con plazo. Todo queda en la auditoría.
 */
@Injectable()
export class PrivacyService {
  constructor(private readonly db: DatabaseService) {}

  private async audit(companyId: string, userId: string, action: string, resource: string, id: string | null, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, $4, $5, 200, $6::jsonb)`,
      [companyId, userId, action, resource, id, JSON.stringify(changes)],
    );
  }

  /**
   * Registra que se informó el aviso de privacidad o cambió la autorización comercial.
   * Lo usan Clientes, la caja y la ficha del cliente.
   */
  static async recordConsent(
    client: Queryable,
    companyId: string,
    customerId: string,
    userId: string | null,
    input: { privacy_notice?: unknown; marketing_consent?: unknown; channel?: unknown; notes?: unknown },
  ) {
    const channel = CONSENT_CHANNELS.includes(input.channel as any) ? String(input.channel) : 'erp';
    const notes = typeof input.notes === 'string' ? input.notes.trim().slice(0, 300) || null : null;
    const current = (await client.query('SELECT privacy_notice_at, marketing_consent FROM customers WHERE id = $1 AND company_id = $2', [customerId, companyId])).rows[0];
    if (!current) throw new NotFoundException('Cliente no encontrado.');
    const version = (await client.query('SELECT notice_version FROM privacy_settings WHERE company_id = $1', [companyId])).rows[0]?.notice_version ?? 1;
    const changes: string[] = [];
    if (input.privacy_notice === true) {
      await client.query('UPDATE customers SET privacy_notice_at = now() WHERE id = $1', [customerId]);
      await client.query(
        `INSERT INTO customer_consents (company_id, customer_id, kind, granted, channel, notice_version, notes, recorded_by) VALUES ($1, $2, 'privacy_notice', true, $3, $4, $5, $6)`,
        [companyId, customerId, channel, version, notes, userId],
      );
      changes.push('privacy_notice');
    }
    if (typeof input.marketing_consent === 'boolean' && input.marketing_consent !== current.marketing_consent) {
      await client.query('UPDATE customers SET marketing_consent = $2, marketing_consent_at = now() WHERE id = $1', [customerId, input.marketing_consent]);
      await client.query(
        `INSERT INTO customer_consents (company_id, customer_id, kind, granted, channel, notice_version, notes, recorded_by) VALUES ($1, $2, 'marketing', $3, $4, $5, $6, $7)`,
        [companyId, customerId, input.marketing_consent, channel, version, notes, userId],
      );
      changes.push(input.marketing_consent ? 'marketing_on' : 'marketing_off');
    }
    return changes;
  }

  // ─── Aviso y responsable ─────────────────────────────────────────────────
  async settings(companyId: string) {
    const row = (await this.db.query(
      `SELECT notice_text, notice_version, contact_email, contact_name, response_days, updated_at FROM privacy_settings WHERE company_id = $1`,
      [companyId],
    )).rows[0];
    return row ?? { notice_text: null, notice_version: 1, contact_email: null, contact_name: null, response_days: 15, updated_at: null };
  }

  async saveSettings(companyId: string, userId: string, body: any) {
    const before = await this.settings(companyId);
    const text = (key: string, max: number) => (typeof body?.[key] === 'string' ? body[key].trim().slice(0, max) || null : before[key as keyof typeof before] ?? null);
    const notice = text('notice_text', 8000);
    const email = text('contact_email', 180);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email))) throw new BadRequestException('El correo de contacto no es válido.');
    const days = body?.response_days === undefined ? Number(before.response_days) : Number(body.response_days);
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new BadRequestException('El plazo de respuesta va de 1 a 90 días.');
    // Cambiar el texto del aviso es una versión nueva: así se sabe qué aviso conoció cada cliente.
    const version = Number(before.notice_version) + (notice !== before.notice_text && before.updated_at ? 1 : 0);
    await this.db.query(
      `INSERT INTO privacy_settings (company_id, notice_text, notice_version, contact_email, contact_name, response_days, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (company_id) DO UPDATE SET notice_text = EXCLUDED.notice_text, notice_version = EXCLUDED.notice_version, contact_email = EXCLUDED.contact_email,
         contact_name = EXCLUDED.contact_name, response_days = EXCLUDED.response_days, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [companyId, notice, version, email, text('contact_name', 180), days, userId],
    );
    const after = await this.settings(companyId);
    const strip = (s: any) => ({ notice_version: s.notice_version, notice_text: s.notice_text ? `${String(s.notice_text).slice(0, 80)}…` : null, contact_email: s.contact_email, contact_name: s.contact_name, response_days: s.response_days });
    await this.audit(companyId, userId, 'privacy.settings', 'privacy_settings', null, { before: strip(before), after: strip(after) });
    return after;
  }

  // ─── Ficha del cliente ───────────────────────────────────────────────────
  private async customer(companyId: string, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('Cliente no válido.');
    const row = (await this.db.query(
      `SELECT id, code, name, business_name, identification_type, identification_number, privacy_notice_at, marketing_consent, marketing_consent_at, anonymized_at
       FROM customers WHERE id = $1 AND company_id = $2`,
      [id, companyId],
    )).rows[0];
    if (!row) throw new NotFoundException('Cliente no encontrado.');
    return row;
  }

  private async state(client: Queryable, companyId: string, id: string, anonymized: boolean) {
    const r = (await client.query(
      `SELECT
         (SELECT COALESCE(SUM(total - paid_amount), 0)::float FROM receivables WHERE company_id = $1 AND customer_id = $2 AND status IN ('open', 'partial')) open_receivables,
         (SELECT COALESCE(SUM(balance), 0)::float FROM customer_credit_notes WHERE company_id = $1 AND customer_id = $2 AND status = 'open') open_credit_notes,
         (SELECT COUNT(*)::int FROM sales WHERE customer_id = $2)
           + (SELECT COUNT(*)::int FROM receivables WHERE company_id = $1 AND customer_id = $2)
           + (SELECT COUNT(*)::int FROM customer_credit_notes WHERE company_id = $1 AND customer_id = $2) documents`,
      [companyId, id],
    )).rows[0];
    return anonymizePlan({ open_receivables: r.open_receivables, open_credit_notes: r.open_credit_notes, documents: r.documents, anonymized });
  }

  async customerPrivacy(companyId: string, id: string) {
    const c = await this.customer(companyId, id);
    const consents = (await this.db.query(
      `SELECT c.kind, c.granted, c.channel, c.notice_version, c.notes, c.created_at, u.full_name recorded_by_name
       FROM customer_consents c LEFT JOIN users u ON u.id = c.recorded_by WHERE c.company_id = $1 AND c.customer_id = $2 ORDER BY c.created_at DESC LIMIT 100`,
      [companyId, id],
    )).rows;
    const requests = (await this.db.query(
      `SELECT id, kind, status, received_at, due_at, resolved_at, (status = 'open' AND due_at < now()) overdue FROM privacy_requests WHERE company_id = $1 AND customer_id = $2 ORDER BY received_at DESC`,
      [companyId, id],
    )).rows;
    return { ...c, consents, requests, anonymize: await this.state(this.db, companyId, id, Boolean(c.anonymized_at)) };
  }

  async saveConsent(companyId: string, userId: string, id: string, body: any) {
    const c = await this.customer(companyId, id);
    if (c.anonymized_at) throw new ConflictException('El cliente está anonimizado.');
    const changes = await PrivacyService.recordConsent(this.db, companyId, id, userId, body ?? {});
    if (changes.length) await this.audit(companyId, userId, 'privacy.consent', 'customers', id, { changes, channel: body?.channel ?? 'erp' });
    return this.customerPrivacy(companyId, id);
  }

  /** Todos los datos del cliente en un formato estructurado (derecho de acceso y portabilidad). */
  async exportCustomer(companyId: string, userId: string, id: string) {
    await this.customer(companyId, id);
    const cols = (await this.db.query(
      `SELECT table_name, array_agg(column_name::text) cols FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = ANY($1) GROUP BY table_name`,
      [EXPORT_TABLES.map((t) => t.table)],
    )).rows;
    const columns = new Map<string, string[]>(cols.map((r: any) => [r.table_name, r.cols]));
    const data: Record<string, unknown> = {
      cliente: (await this.db.query('SELECT * FROM customers WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0],
    };
    for (const t of EXPORT_TABLES) {
      const has = columns.get(t.table);
      if (!has?.includes('customer_id')) continue;
      const scope = has.includes('company_id') ? ' AND company_id = $2' : '';
      const order = has.includes(t.order) ? ` ORDER BY ${t.order}` : '';
      data[t.key] = (await this.db.query(`SELECT * FROM ${t.table} WHERE customer_id = $1${scope}${order} LIMIT 5000`, scope ? [id, companyId] : [id])).rows;
    }
    data.cambios_registrados = (await this.db.query(
      `SELECT a.created_at, a.action, a.resource, u.full_name usuario FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.company_id = $1 AND a.resource_id = $2 ORDER BY a.created_at LIMIT 2000`,
      [companyId, id],
    )).rows;
    await this.audit(companyId, userId, 'privacy.export', 'customers', id, { sections: Object.keys(data) });
    return { generated_at: new Date().toISOString(), responsable: await this.settings(companyId).then((s) => ({ nombre: s.contact_name, correo: s.contact_email })), datos: data };
  }

  /**
   * Anonimizar (derecho de eliminación). Se borran contactos, direcciones, teléfono, correo y notas.
   * Si el cliente tiene comprobantes, se conservan su nombre e identificación porque la ley tributaria obliga
   * a guardar las facturas (y lo que figura en ellas) por el plazo legal; sin comprobantes se borran también.
   */
  async anonymize(companyId: string, userId: string, id: string, body: any) {
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
    if (reason.length < 5) throw new BadRequestException('Escribe el motivo (por ejemplo, la solicitud del titular).');
    const requestId = body?.request_id && UUID.test(String(body.request_id)) ? String(body.request_id) : null;
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const c = (await client.query('SELECT id, code, anonymized_at FROM customers WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId])).rows[0];
      if (!c) throw new NotFoundException('Cliente no encontrado.');
      const plan = await this.state(client, companyId, id, Boolean(c.anonymized_at));
      if (!plan.allowed) throw new ConflictException(plan.reasons.join(' '));
      // Con comprobantes, nombre e identificación se quedan (CASE con $4 = conservar).
      await client.query(
        `UPDATE customers SET ${CONTACT_FIELDS.map((f) => `${f} = NULL`).join(', ')}, marketing_consent = false, marketing_consent_at = now(),
                is_active = false, anonymized_at = now(), anonymized_by = $3, updated_at = now(),
                name = CASE WHEN $4::boolean THEN name ELSE $5 END,
                business_name = CASE WHEN $4::boolean THEN business_name ELSE NULL END,
                trade_name = CASE WHEN $4::boolean THEN trade_name ELSE NULL END,
                identification_number = CASE WHEN $4::boolean THEN identification_number ELSE NULL END
         WHERE id = $1 AND company_id = $2`,
        [id, companyId, userId, plan.keeps_tax_data, `Cliente anonimizado ${c.code}`],
      );
      await client.query(
        `UPDATE customer_contacts SET full_name = '(anonimizado)', department = NULL, job_title = NULL, phone = NULL, phone_extension = NULL, email = NULL,
                is_primary = false, is_active = false, updated_at = now() WHERE customer_id = $1 AND company_id = $2`,
        [id, companyId],
      );
      await client.query(
        `UPDATE customer_addresses SET label = '(anonimizada)', street = NULL, street_number = NULL, intersection = NULL, reference = NULL, delivery_instructions = NULL,
                postal_code = NULL, is_billing_default = false, is_delivery_default = false, is_active = false, updated_at = now() WHERE customer_id = $1 AND company_id = $2`,
        [id, companyId],
      );
      await client.query(
        `INSERT INTO customer_activity (company_id, customer_id, event_type, description, created_by) VALUES ($1, $2, 'anonymized', $3, $4)`,
        [companyId, id, plan.keeps_tax_data ? 'Datos anonimizados (se conservan nombre e identificación por los comprobantes emitidos)' : 'Datos anonimizados', userId],
      );
      if (requestId) {
        await client.query(
          `UPDATE privacy_requests SET status = 'done', resolution = COALESCE(resolution, $3), resolved_at = now(), resolved_by = $4
           WHERE id = $1 AND company_id = $2 AND status = 'open'`,
          [requestId, companyId, `Cliente anonimizado. ${reason}`, userId],
        );
      }
      await client.query(
        `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, 'privacy.anonym', 'customers', $3, 200, $4::jsonb)`,
        [companyId, userId, id, JSON.stringify({ reason, kept_tax_data: plan.keeps_tax_data, request_id: requestId })],
      );
      await client.query('COMMIT');
      return { anonymized: true, keeps_tax_data: plan.keeps_tax_data };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ─── Solicitudes de los titulares ────────────────────────────────────────
  async requests(companyId: string, query: any) {
    const status = ['open', 'done', 'rejected'].includes(query?.status) ? query.status : null;
    return (await this.db.query(
      `SELECT r.*, c.code customer_code, COALESCE(NULLIF(c.business_name, ''), c.name) customer_name, u.full_name resolved_by_name,
              (r.status = 'open' AND r.due_at < now()) overdue
       FROM privacy_requests r LEFT JOIN customers c ON c.id = r.customer_id LEFT JOIN users u ON u.id = r.resolved_by
       WHERE r.company_id = $1 AND ($2::text IS NULL OR r.status = $2) ORDER BY (r.status = 'open') DESC, r.due_at LIMIT 500`,
      [companyId, status],
    )).rows;
  }

  async createRequest(companyId: string, userId: string, body: any) {
    const kind = String(body?.kind ?? '');
    if (!REQUEST_KINDS.includes(kind as any)) throw new BadRequestException('Elige el tipo de solicitud.');
    const name = typeof body?.requester_name === 'string' ? body.requester_name.trim().slice(0, 180) : '';
    if (name.length < 3) throw new BadRequestException('Escribe el nombre de quien hace la solicitud.');
    let customerId: string | null = null;
    if (body?.customer_id) {
      if (!UUID.test(String(body.customer_id))) throw new BadRequestException('Cliente no válido.');
      customerId = (await this.customer(companyId, String(body.customer_id))).id;
    }
    const received = body?.received_at ? new Date(String(body.received_at)) : new Date();
    if (Number.isNaN(received.getTime()) || received.getTime() > Date.now() + 60_000) throw new BadRequestException('La fecha de recepción no es válida.');
    const days = Number((await this.settings(companyId)).response_days);
    const str = (key: string, max: number) => (typeof body?.[key] === 'string' ? body[key].trim().slice(0, max) || null : null);
    const row = (await this.db.query(
      `INSERT INTO privacy_requests (company_id, customer_id, requester_name, requester_identification, requester_contact, kind, channel, details, received_at, due_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9::timestamptz + make_interval(days => $10), $11) RETURNING id`,
      [companyId, customerId, name, str('requester_identification', 20), str('requester_contact', 180), kind,
        CONSENT_CHANNELS.includes(body?.channel) ? body.channel : 'other', str('details', 2000), received.toISOString(), days, userId],
    )).rows[0];
    await this.audit(companyId, userId, 'privacy.request', 'privacy_requests', row.id, { kind, customer_id: customerId });
    // Retiro del consentimiento: se aplica de inmediato a las comunicaciones comerciales.
    if (kind === 'withdrawal' && customerId) {
      await PrivacyService.recordConsent(this.db, companyId, customerId, userId, { marketing_consent: false, channel: body?.channel, notes: 'Retiro del consentimiento' });
    }
    return (await this.requests(companyId, {})).find((r: any) => r.id === row.id);
  }

  async resolveRequest(companyId: string, userId: string, id: string, body: any) {
    if (!UUID.test(id)) throw new BadRequestException('Solicitud no válida.');
    const status = body?.status === 'rejected' ? 'rejected' : 'done';
    const resolution = typeof body?.resolution === 'string' ? body.resolution.trim().slice(0, 2000) : '';
    if (resolution.length < 5) throw new BadRequestException('Escribe qué se respondió o hizo.');
    const row = (await this.db.query(
      `UPDATE privacy_requests SET status = $3, resolution = $4, resolved_at = now(), resolved_by = $5 WHERE id = $1 AND company_id = $2 AND status = 'open' RETURNING id`,
      [id, companyId, status, resolution, userId],
    )).rows[0];
    if (!row) throw new NotFoundException('La solicitud no existe o ya se respondió.');
    await this.audit(companyId, userId, 'privacy.request', 'privacy_requests', id, { status });
    return (await this.requests(companyId, {})).find((r: any) => r.id === id);
  }
}
