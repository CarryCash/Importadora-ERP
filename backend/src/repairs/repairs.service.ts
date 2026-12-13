import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { CustomersService } from '../customers/customers.service';
import { DatabaseService } from '../database/database.service';
import {
  CHECK_VALUES,
  CHECKLIST,
  OPEN_STATUSES,
  STATUS_LABELS,
  canMove,
  imageType,
  nextStatuses,
  normalizeChecklist,
  phoneKey,
  readRepairSettings,
  type RepairStatus,
  whatsappNumber,
} from './repair-rules';

export interface Actor {
  companyId: string;
  userId: string;
  branchId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const MAX_PHOTOS_PER_FINDING = 12;
const FINDING_KINDS = ['intake', 'finding', 'repair', 'delivery'] as const;
const DEVICE_TYPES = ['celular', 'tablet', 'laptop', 'reloj', 'otro'] as const;

function text(value: unknown, max: number, field: string, required = false): string | null {
  const s = typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : String(value).trim();
  if (!s) {
    if (required) throw new BadRequestException(`Falta «${field}».`);
    return null;
  }
  if (s.length > max) throw new BadRequestException(`«${field}» admite hasta ${max} caracteres.`);
  return s;
}

function money(value: unknown, field: string): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100000) throw new BadRequestException(`«${field}» no es un valor válido.`);
  return Math.round(n * 100) / 100;
}

function days(value: unknown, fallback: number) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 365) throw new BadRequestException('Los días de garantía van de 0 a 365.');
  return n;
}

/** Firma dibujada en pantalla: PNG en data URL, pequeña. */
function signature(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !value.startsWith('data:image/png;base64,') || value.length > 300_000) {
    throw new BadRequestException('La firma no es válida.');
  }
  const buf = Buffer.from(value.slice('data:image/png;base64,'.length), 'base64');
  if (imageType(buf) !== 'image/png') throw new BadRequestException('La firma no es válida.');
  return value;
}

@Injectable()
export class RepairsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly customers: CustomersService,
  ) {}

  private async tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.db.getPool().connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private event(client: PoolClient | DatabaseService, actor: Actor, orderId: string, event: string, detail: Record<string, unknown> = {}) {
    return client.query(`INSERT INTO repair_events (company_id, order_id, event, detail, created_by) VALUES ($1, $2, $3, $4, $5)`, [
      actor.companyId,
      orderId,
      event,
      JSON.stringify(detail),
      actor.userId,
    ]);
  }

  // ── Configuración ─────────────────────────────────────────────────────

  async settings(companyId: string) {
    const r = await this.db.query(`SELECT settings->'repairs' AS repairs FROM company_settings WHERE company_id = $1`, [companyId]);
    return readRepairSettings(r.rows[0]?.repairs);
  }

  async meta(companyId: string) {
    const [settings, technicians] = await Promise.all([
      this.settings(companyId),
      this.db.query(
        `SELECT u.id, COALESCE(NULLIF(u.full_name, ''), u.username) AS name
           FROM company_memberships m JOIN users u ON u.id = m.user_id
          WHERE m.company_id = $1 AND m.is_active AND u.is_active ORDER BY 2`,
        [companyId],
      ),
    ]);
    return {
      settings,
      checklist: CHECKLIST,
      check_values: CHECK_VALUES,
      statuses: STATUS_LABELS,
      technicians: technicians.rows,
    };
  }

  async saveSettings(actor: Actor, body: any) {
    const conditions = text(body?.conditions, 6000, 'Condiciones', true)!;
    const warrantyTerms = text(body?.warrantyTerms, 3000, 'Condiciones de la garantía', true)!;
    const warrantyDays = days(body?.warrantyDays, 30);
    await this.db.query(
      `INSERT INTO company_settings (company_id, settings, updated_by, updated_at)
       VALUES ($1, jsonb_build_object('repairs', $2::jsonb), $3, now())
       ON CONFLICT (company_id) DO UPDATE
         SET settings = COALESCE(company_settings.settings, '{}'::jsonb) || jsonb_build_object('repairs', $2::jsonb),
             updated_by = $3, updated_at = now()`,
      [actor.companyId, JSON.stringify({ conditions, warrantyTerms, warrantyDays }), actor.userId],
    );
    return this.settings(actor.companyId);
  }

  // ── Clientes ──────────────────────────────────────────────────────────

  async findCustomers(companyId: string, q: string) {
    const term = String(q ?? '').trim();
    if (term.length < 3) return [];
    const key = phoneKey(term);
    const r = await this.db.query(
      `SELECT c.id, c.code, c.name, c.phone, c.identification_number,
              (SELECT COUNT(*)::int FROM repair_orders o WHERE o.customer_id = c.id) AS repairs
         FROM customers c
        WHERE c.company_id = $1 AND c.is_active AND c.anonymized_at IS NULL
          AND ( ($2::text IS NOT NULL AND right(regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g'), 9) = $2)
                OR c.name ILIKE '%' || $3 || '%' OR c.identification_number = $3 )
        ORDER BY c.name LIMIT 10`,
      [companyId, key, term],
    );
    return r.rows;
  }

  // ── Órdenes ───────────────────────────────────────────────────────────

  async list(companyId: string, query: any) {
    const status = String(query?.status ?? 'open');
    const q = String(query?.q ?? '').trim().slice(0, 80);
    const statuses = status === 'open' ? OPEN_STATUSES : status === 'all' ? null : [status];
    if (statuses && statuses.some((s) => !(s in STATUS_LABELS))) throw new BadRequestException('Estado no válido.');
    const key = phoneKey(q);
    const r = await this.db.query(
      `SELECT o.id, o.number, o.status, o.brand, o.model, o.imei, o.reported_issue, o.estimated_price, o.final_price,
              o.created_at, o.delivered_at, o.contact_phone, c.name AS customer_name, u.full_name AS technician_name,
              (SELECT COUNT(*)::int FROM repair_findings f WHERE f.order_id = o.id AND f.kind = 'finding') AS findings
         FROM repair_orders o
         JOIN customers c ON c.id = o.customer_id
         LEFT JOIN users u ON u.id = o.technician_id
        WHERE o.company_id = $1
          AND ($2::text[] IS NULL OR o.status = ANY($2))
          AND ($3 = '' OR o.number ILIKE '%' || $3 || '%' OR o.imei ILIKE '%' || $3 || '%' OR c.name ILIKE '%' || $3 || '%'
               OR (o.brand || ' ' || o.model) ILIKE '%' || $3 || '%'
               OR ($4::text IS NOT NULL AND right(regexp_replace(o.contact_phone, '\\D', '', 'g'), 9) = $4))
        ORDER BY o.created_at DESC LIMIT 200`,
      [companyId, statuses, q, key],
    );
    const counts = await this.db.query(`SELECT status, COUNT(*)::int AS n FROM repair_orders WHERE company_id = $1 GROUP BY status`, [companyId]);
    return { items: r.rows, counts: Object.fromEntries(counts.rows.map((x: any) => [x.status, x.n])) };
  }

  async create(actor: Actor, body: any) {
    const brand = text(body?.brand, 60, 'Marca', true)!;
    const model = text(body?.model, 80, 'Modelo', true)!;
    const reported = text(body?.reported_issue, 2000, 'Falla que reporta el cliente', true)!;
    const deviceType = String(body?.device_type ?? 'celular');
    if (!DEVICE_TYPES.includes(deviceType as any)) throw new BadRequestException('Tipo de equipo no válido.');
    const imei = text(body?.imei, 40, 'IMEI o serie');
    if (imei && !/^[0-9A-Za-z-]{4,40}$/.test(imei)) throw new BadRequestException('El IMEI o serie solo lleva letras, números y guiones.');
    let checklist: Record<string, string>;
    try {
      checklist = normalizeChecklist(body?.intake_checklist);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    const estimated = money(body?.estimated_price, 'Precio estimado');
    const advance = money(body?.advance, 'Anticipo') ?? 0;
    if (estimated !== null && advance > estimated) throw new BadRequestException('El anticipo no puede ser mayor que el precio estimado.');
    const settings = await this.settings(actor.companyId);
    const warranty = days(body?.warranty_days, settings.warrantyDays);
    const technicianId = body?.technician_id ? String(body.technician_id) : null;
    if (technicianId && !UUID.test(technicianId)) throw new BadRequestException('Técnico no válido.');
    const sign = signature(body?.signature);
    const signedName = text(body?.signed_name, 150, 'Nombre de quien firma');

    // Cliente: uno existente o se registra en este momento con su WhatsApp.
    let customerId = body?.customer_id ? String(body.customer_id) : null;
    let contactPhone = text(body?.contact_phone, 30, 'WhatsApp del cliente');
    if (customerId) {
      if (!UUID.test(customerId)) throw new BadRequestException('Cliente no válido.');
      const c = await this.db.query(`SELECT phone FROM customers WHERE id = $1 AND company_id = $2 AND is_active AND anonymized_at IS NULL`, [customerId, actor.companyId]);
      if (!c.rowCount) throw new BadRequestException('El cliente no existe o está inactivo.');
      contactPhone = contactPhone ?? c.rows[0].phone ?? null;
    } else {
      const nc = body?.new_customer ?? {};
      const name = text(nc.name, 200, 'Nombre del cliente', true)!;
      contactPhone = contactPhone ?? text(nc.phone, 30, 'WhatsApp del cliente');
      if (!contactPhone) throw new BadRequestException('Falta el WhatsApp del cliente.');
      const idNumber = text(nc.identification_number, 20, 'Cédula o RUC');
      const idType = idNumber ? (idNumber.length === 13 ? 'RUC' : idNumber.length === 10 ? 'CEDULA' : 'PASAPORTE') : 'OTHER';
      const created = await this.customers.create(actor.companyId, actor.userId, {
        name,
        phone: contactPhone,
        email: text(nc.email, 150, 'Correo'),
        party_type: 'natural',
        identification_type: idType,
        identification_number: idNumber,
        customer_type: 'Minorista',
        privacy_notice: nc.privacy_notice === true,
        consent_channel: 'erp',
      });
      customerId = created.id;
    }
    if (!contactPhone || !whatsappNumber(contactPhone)) throw new BadRequestException('El WhatsApp del cliente no parece un número válido.');

    return this.tx(async (client) => {
      if (technicianId) {
        const t = await client.query(`SELECT 1 FROM company_memberships WHERE company_id = $1 AND user_id = $2 AND is_active`, [actor.companyId, technicianId]);
        if (!t.rowCount) throw new BadRequestException('El técnico no pertenece a la empresa.');
      }
      const counter = await client.query(
        `INSERT INTO repair_counters (company_id, last_number) VALUES ($1, 1)
         ON CONFLICT (company_id) DO UPDATE SET last_number = repair_counters.last_number + 1 RETURNING last_number`,
        [actor.companyId],
      );
      const number = `OS-${String(counter.rows[0].last_number).padStart(6, '0')}`;
      const order = await client.query(
        `INSERT INTO repair_orders (company_id, branch_id, number, customer_id, contact_phone, device_type, brand, model, imei, color,
                                    accessories, reported_issue, intake_checklist, intake_notes, estimated_price, advance, warranty_days,
                                    technician_id, conditions_text, signature, signed_name, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) RETURNING id, number`,
        [
          actor.companyId, actor.branchId, number, customerId, contactPhone, deviceType, brand, model, imei,
          text(body?.color, 40, 'Color'), text(body?.accessories, 500, 'Accesorios'), reported, JSON.stringify(checklist),
          text(body?.intake_notes, 2000, 'Observaciones'), estimated, advance, warranty, technicianId, settings.conditions,
          sign, signedName, actor.userId,
        ],
      );
      const orderId = order.rows[0].id;
      // Registro de ingreso: aquí se cuelgan las fotos de cómo llegó el equipo.
      const intake = await client.query(
        `INSERT INTO repair_findings (company_id, order_id, kind, title, description, created_by) VALUES ($1, $2, 'intake', 'Estado al recibir', $3, $4) RETURNING id`,
        [actor.companyId, orderId, text(body?.intake_notes, 2000, 'Observaciones'), actor.userId],
      );
      await this.event(client, actor, orderId, 'created', { number, signed: Boolean(sign) });
      return { id: orderId, number, intake_finding_id: intake.rows[0].id };
    });
  }

  private async order(companyId: string, id: string, client?: PoolClient, lock = false) {
    if (!UUID.test(id)) throw new NotFoundException('La orden no existe.');
    const r = await (client ?? this.db).query(`SELECT * FROM repair_orders WHERE id = $1 AND company_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, companyId]);
    if (!r.rowCount) throw new NotFoundException('La orden no existe.');
    return r.rows[0];
  }

  async detail(companyId: string, id: string) {
    const o = await this.order(companyId, id);
    const [customer, findings, photos, events, history] = await Promise.all([
      this.db.query(`SELECT id, code, name, phone, email, identification_number FROM customers WHERE id = $1`, [o.customer_id]),
      this.db.query(
        `SELECT f.id, f.kind, f.title, f.description, f.created_at, f.notified_at, u.full_name AS created_by_name, n.full_name AS notified_by_name
           FROM repair_findings f LEFT JOIN users u ON u.id = f.created_by LEFT JOIN users n ON n.id = f.notified_by
          WHERE f.order_id = $1 ORDER BY f.created_at`,
        [id],
      ),
      this.db.query(`SELECT id, finding_id, size, created_at FROM repair_photos WHERE order_id = $1 ORDER BY created_at`, [id]),
      this.db.query(
        `SELECT e.event, e.detail, e.created_at, u.full_name AS user_name FROM repair_events e LEFT JOIN users u ON u.id = e.created_by
          WHERE e.order_id = $1 ORDER BY e.created_at`,
        [id],
      ),
      this.db.query(
        `SELECT id, number, status, created_at, reported_issue FROM repair_orders
          WHERE company_id = $1 AND id <> $2 AND ((imei IS NOT NULL AND imei = $3) OR customer_id = $4) ORDER BY created_at DESC LIMIT 10`,
        [companyId, id, o.imei, o.customer_id],
      ),
    ]);
    const names = await this.db.query(`SELECT id, full_name FROM users WHERE id = ANY($1::uuid[])`, [[o.technician_id, o.created_by, o.approved_by, o.delivered_by].filter(Boolean)]);
    const nameOf = (uid: string | null) => names.rows.find((x: any) => x.id === uid)?.full_name ?? null;
    return {
      ...o,
      signature: undefined,
      has_signature: Boolean(o.signature),
      technician_name: nameOf(o.technician_id),
      created_by_name: nameOf(o.created_by),
      approved_by_name: nameOf(o.approved_by),
      delivered_by_name: nameOf(o.delivered_by),
      customer: customer.rows[0] ?? null,
      whatsapp: whatsappNumber(o.contact_phone),
      findings: findings.rows.map((f: any) => ({ ...f, photos: photos.rows.filter((p: any) => p.finding_id === f.id) })),
      events: events.rows,
      history: history.rows,
      next_statuses: nextStatuses(o.status),
    };
  }

  async update(actor: Actor, id: string, body: any) {
    return this.tx(async (client) => {
      const o = await this.order(actor.companyId, id, client, true);
      if (!OPEN_STATUSES.includes(o.status)) throw new ConflictException('La orden ya está cerrada.');
      const fields: Record<string, unknown> = {};
      if ('estimated_price' in (body ?? {})) fields.estimated_price = money(body.estimated_price, 'Precio estimado');
      if ('advance' in (body ?? {})) fields.advance = money(body.advance, 'Anticipo') ?? 0;
      if ('warranty_days' in (body ?? {})) fields.warranty_days = days(body.warranty_days, o.warranty_days);
      if ('technician_id' in (body ?? {})) {
        const t = body.technician_id ? String(body.technician_id) : null;
        if (t) {
          if (!UUID.test(t)) throw new BadRequestException('Técnico no válido.');
          const ok = await client.query(`SELECT 1 FROM company_memberships WHERE company_id = $1 AND user_id = $2 AND is_active`, [actor.companyId, t]);
          if (!ok.rowCount) throw new BadRequestException('El técnico no pertenece a la empresa.');
        }
        fields.technician_id = t;
      }
      if ('contact_phone' in (body ?? {})) {
        const p = text(body.contact_phone, 30, 'WhatsApp del cliente', true);
        if (!whatsappNumber(p)) throw new BadRequestException('El WhatsApp del cliente no parece un número válido.');
        fields.contact_phone = p;
      }
      const keys = Object.keys(fields);
      if (!keys.length) return this.detail(actor.companyId, id);
      const est = keys.includes('estimated_price') ? fields.estimated_price : o.estimated_price;
      const adv = keys.includes('advance') ? fields.advance : o.advance;
      if (est !== null && Number(adv) > Number(est)) throw new BadRequestException('El anticipo no puede ser mayor que el precio estimado.');
      await client.query(
        `UPDATE repair_orders SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, updated_at = now() WHERE id = $1 AND company_id = $2`,
        [id, actor.companyId, ...keys.map((k) => fields[k])],
      );
      const before = Object.fromEntries(keys.map((k) => [k, o[k]]));
      await this.event(client, actor, id, 'updated', { before, after: fields });
      return { ok: true };
    });
  }

  async addFinding(actor: Actor, id: string, body: any) {
    const kind = String(body?.kind ?? 'finding');
    if (!FINDING_KINDS.includes(kind as any) || kind === 'intake') throw new BadRequestException('Tipo de registro no válido.');
    const title = text(body?.title, 150, 'Título', true)!;
    const description = text(body?.description, 3000, 'Detalle');
    return this.tx(async (client) => {
      const o = await this.order(actor.companyId, id, client, true);
      if (!OPEN_STATUSES.includes(o.status) && kind !== 'delivery') throw new ConflictException('La orden ya está cerrada.');
      const r = await client.query(
        `INSERT INTO repair_findings (company_id, order_id, kind, title, description, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at`,
        [actor.companyId, id, kind, title, description, actor.userId],
      );
      await this.event(client, actor, id, 'finding', { kind, title });
      // Un hallazgo nuevo en diagnóstico o reparación deja la orden esperando que el cliente apruebe.
      if (kind === 'finding' && body?.needs_approval === true && ['received', 'diagnosing', 'repairing'].includes(o.status)) {
        await client.query(`UPDATE repair_orders SET status = 'waiting_approval', approved_at = NULL, approved_by = NULL, approval_note = NULL, updated_at = now() WHERE id = $1`, [id]);
        await this.event(client, actor, id, 'status', { from: o.status, to: 'waiting_approval' });
      }
      return r.rows[0];
    });
  }

  async addPhoto(actor: Actor, id: string, findingId: string, file: { buffer?: Buffer; size?: number } | undefined) {
    if (!UUID.test(findingId)) throw new NotFoundException('El registro no existe.');
    const buf = file?.buffer;
    if (!buf?.length) throw new BadRequestException('Adjunta una foto.');
    if (buf.length > MAX_PHOTO_BYTES) throw new BadRequestException('La foto pesa más de 6 MB.');
    const mime = imageType(buf);
    if (!mime) throw new BadRequestException('La foto debe ser JPG o PNG.');
    return this.tx(async (client) => {
      await this.order(actor.companyId, id, client, true);
      const f = await client.query(`SELECT id FROM repair_findings WHERE id = $1 AND order_id = $2`, [findingId, id]);
      if (!f.rowCount) throw new NotFoundException('El registro no existe.');
      const n = await client.query(`SELECT COUNT(*)::int AS n FROM repair_photos WHERE finding_id = $1`, [findingId]);
      if (n.rows[0].n >= MAX_PHOTOS_PER_FINDING) throw new BadRequestException(`Máximo ${MAX_PHOTOS_PER_FINDING} fotos por registro.`);
      const sha = createHash('sha256').update(buf).digest('hex');
      const r = await client.query(
        `INSERT INTO repair_photos (company_id, order_id, finding_id, mime, size, sha256, data, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, size, created_at`,
        [actor.companyId, id, findingId, mime, buf.length, sha, buf, actor.userId],
      );
      await this.event(client, actor, id, 'photo', { finding_id: findingId, sha256: sha });
      return r.rows[0];
    });
  }

  async photo(companyId: string, photoId: string) {
    if (!UUID.test(photoId)) throw new NotFoundException('La foto no existe.');
    const r = await this.db.query(`SELECT mime, data FROM repair_photos WHERE id = $1 AND company_id = $2`, [photoId, companyId]);
    if (!r.rowCount) throw new NotFoundException('La foto no existe.');
    return r.rows[0] as { mime: string; data: Buffer };
  }

  /** Marca que el hallazgo se envió al cliente (WhatsApp). Solo una vez; queda la hora y quién. */
  async markNotified(actor: Actor, id: string, findingId: string) {
    if (!UUID.test(findingId)) throw new NotFoundException('El registro no existe.');
    return this.tx(async (client) => {
      await this.order(actor.companyId, id, client, true);
      const r = await client.query(
        `UPDATE repair_findings SET notified_at = now(), notified_by = $3 WHERE id = $1 AND order_id = $2 AND notified_at IS NULL RETURNING notified_at`,
        [findingId, id, actor.userId],
      );
      if (r.rowCount) await this.event(client, actor, id, 'notified', { finding_id: findingId, channel: 'whatsapp' });
      return { ok: true };
    });
  }

  async setStatus(actor: Actor, id: string, body: any) {
    const to = String(body?.status ?? '') as RepairStatus;
    if (!(to in STATUS_LABELS)) throw new BadRequestException('Estado no válido.');
    const note = text(body?.note, 1000, 'Nota');
    return this.tx(async (client) => {
      const o = await this.order(actor.companyId, id, client, true);
      if (!canMove(o.status, to)) {
        throw new ConflictException(`No se puede pasar de «${STATUS_LABELS[o.status as RepairStatus]}» a «${STATUS_LABELS[to]}».`);
      }
      if (to === 'cancelled' && !note) throw new BadRequestException('Indica por qué se anula la orden.');
      await client.query(`UPDATE repair_orders SET status = $2, updated_at = now() WHERE id = $1`, [id, to]);
      await this.event(client, actor, id, 'status', { from: o.status, to, note });
      return { ok: true, status: to };
    });
  }

  /** El cliente respondió (normalmente por WhatsApp) si se sigue con la reparación. */
  async approval(actor: Actor, id: string, body: any) {
    const approved = body?.approved === true;
    if (body?.approved !== true && body?.approved !== false) throw new BadRequestException('Indica si el cliente aprobó o no.');
    const note = text(body?.note, 1000, 'Detalle de la respuesta del cliente', true)!;
    const price = money(body?.estimated_price, 'Precio estimado');
    return this.tx(async (client) => {
      const o = await this.order(actor.companyId, id, client, true);
      if (o.status !== 'waiting_approval') throw new ConflictException('La orden no está esperando la aprobación del cliente.');
      const to = approved ? 'repairing' : 'ready';
      await client.query(
        `UPDATE repair_orders SET status = $2, approved_at = CASE WHEN $3 THEN now() END, approved_by = CASE WHEN $3 THEN $4::uuid END,
                approval_note = $5, estimated_price = COALESCE($6, estimated_price), updated_at = now() WHERE id = $1`,
        [id, to, approved, actor.userId, note, price],
      );
      await this.event(client, actor, id, approved ? 'approved' : 'rejected', { note, estimated_price: price });
      await this.event(client, actor, id, 'status', { from: o.status, to });
      return { ok: true, status: to };
    });
  }

  /** Entrega al cliente: reparado (con garantía) o devuelto sin reparar. */
  async deliver(actor: Actor, id: string, body: any) {
    const outcome = body?.outcome === 'returned' ? 'returned' : 'delivered';
    const receivedBy = text(body?.received_by_name, 150, 'Nombre de quien retira', true)!;
    const note = text(body?.note, 2000, 'Observaciones de la entrega');
    const finalPrice = money(body?.final_price, 'Precio final');
    return this.tx(async (client) => {
      const o = await this.order(actor.companyId, id, client, true);
      if (outcome === 'delivered' && o.status !== 'ready') throw new ConflictException('Solo se entrega reparado un equipo que está «Listo para retirar».');
      if (!OPEN_STATUSES.includes(o.status)) throw new ConflictException('La orden ya está cerrada.');
      if (outcome === 'delivered' && finalPrice === null) throw new BadRequestException('Indica el precio final.');
      const warranty = outcome === 'delivered' ? days(body?.warranty_days, o.warranty_days) : 0;
      await client.query(
        `UPDATE repair_orders SET status = $2, final_price = $3, warranty_days = $4, delivered_at = now(), delivered_by = $5,
                delivery_note = $6, received_by_name = $7, updated_at = now() WHERE id = $1`,
        [id, outcome, outcome === 'delivered' ? finalPrice : (finalPrice ?? 0), warranty, actor.userId, note, receivedBy],
      );
      await client.query(
        `INSERT INTO repair_findings (company_id, order_id, kind, title, description, created_by) VALUES ($1, $2, 'delivery', $3, $4, $5)`,
        [actor.companyId, id, outcome === 'delivered' ? 'Entrega del equipo reparado' : 'Devolución sin reparar', note, actor.userId],
      );
      await this.event(client, actor, id, 'status', { from: o.status, to: outcome, received_by_name: receivedBy, final_price: finalPrice });
      return { ok: true, status: outcome };
    });
  }

  /** Datos completos para los PDF (incluye las fotos y la firma). */
  async forPdf(companyId: string, id: string) {
    const o = await this.order(companyId, id);
    const [company, customer, findings, photos, settings, names] = await Promise.all([
      this.db.query(
        `SELECT c.legal_name, c.trade_name, c.tax_id, c.main_address, c.phone, c.email, s.settings->>'logoDataUrl' AS logo
           FROM companies c LEFT JOIN company_settings s ON s.company_id = c.id WHERE c.id = $1`,
        [companyId],
      ),
      this.db.query(`SELECT name, phone, identification_number FROM customers WHERE id = $1`, [o.customer_id]),
      this.db.query(
        `SELECT f.id, f.kind, f.title, f.description, f.created_at, f.notified_at, u.full_name AS created_by_name
           FROM repair_findings f LEFT JOIN users u ON u.id = f.created_by WHERE f.order_id = $1 ORDER BY f.created_at`,
        [id],
      ),
      this.db.query(`SELECT finding_id, data FROM repair_photos WHERE order_id = $1 ORDER BY created_at`, [id]),
      this.settings(companyId),
      this.db.query(`SELECT id, full_name FROM users WHERE id = ANY($1::uuid[])`, [[o.technician_id, o.created_by, o.delivered_by].filter(Boolean)]),
    ]);
    const nameOf = (uid: string | null) => names.rows.find((x: any) => x.id === uid)?.full_name ?? null;
    return {
      order: { ...o, technician_name: nameOf(o.technician_id), created_by_name: nameOf(o.created_by), delivered_by_name: nameOf(o.delivered_by) },
      company: company.rows[0],
      customer: customer.rows[0],
      findings: findings.rows.map((f: any) => ({ ...f, photos: photos.rows.filter((p: any) => p.finding_id === f.id).map((p: any) => p.data as Buffer) })),
      settings,
    };
  }
}
