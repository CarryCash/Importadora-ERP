import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { DatabaseService } from '../database/database.service';
import { WEBHOOK_EVENTS } from './webhook-outbox';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Espera antes de cada reintento (segundos): 1 min, 5 min, 15 min, 1 h, 6 h; luego queda fallido. */
export const RETRY_DELAYS = [60, 300, 900, 3600, 21600];
const MAX_ENDPOINTS = 20;
/** Tras tantos fallos seguidos el destino se apaga solo y el admin lo ve. */
const AUTO_DISABLE_AFTER = 30;

/** Firma de un envío: HMAC-SHA256 del «momento.cuerpo» con el secreto del destino. */
export function signPayload(secret: string, timestamp: number, body: string) {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/** Direcciones que nunca reciben avisos en producción: red interna, equipo local, nube (metadatos). */
export function isPrivateAddress(address: string) {
  const ip = address.toLowerCase().replace(/^::ffff:/, '');
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (isIP(ip) === 6) return ip === '::1' || ip === '::' || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80') || ip.startsWith('ff');
  return true;
}

const allowPrivate = () => process.env.NODE_ENV !== 'production' || process.env.WEBHOOKS_ALLOW_PRIVATE === 'on';

/** Revisa la dirección del destino: https en producción y nunca hacia la red interna. */
export async function checkUrl(raw: unknown, resolve: (host: string) => Promise<string[]> = async (h) => (await lookup(h, { all: true })).map((r) => r.address)) {
  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    throw new BadRequestException('La dirección no es válida (ejemplo: https://mi-tienda.com/webhooks/erp).');
  }
  if (!['https:', 'http:'].includes(url.protocol)) throw new BadRequestException('La dirección debe empezar con https://.');
  if (url.protocol === 'http:' && !allowPrivate()) throw new BadRequestException('Por seguridad, la dirección debe usar https://.');
  if (url.username || url.password) throw new BadRequestException('No pongas usuario ni clave en la dirección: el envío va firmado.');
  if (url.toString().length > 500) throw new BadRequestException('La dirección es demasiado larga.');
  if (!allowPrivate()) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(host) ? [host] : await resolve(host).catch(() => [] as string[]);
    if (!addresses.length) throw new BadRequestException('No se encontró ese dominio.');
    if (addresses.some(isPrivateAddress)) throw new BadRequestException('Esa dirección apunta a una red interna: no se permite.');
  }
  return url.toString();
}

/**
 * Integraciones por webhooks (D81). El ERP no ejecuta código de terceros: avisa a otros sistemas por HTTPS
 * con envíos firmados, desde una bandeja de salida con reintentos.
 */
@Injectable()
export class WebhooksService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WebhooksService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly db: DatabaseService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.WEBHOOKS_WORKER === 'off') return;
    this.timer = setInterval(() => void this.runDue(), 10_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── Secreto cifrado ─────────────────────────────────────────────────────
  private key() {
    return createHash('sha256').update(`webhooks:${process.env.JWT_SECRET ?? ''}`).digest();
  }

  private encrypt(plain: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }

  private decrypt(value: string) {
    const raw = Buffer.from(value, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  }

  private newSecret() {
    return `whsec_${randomBytes(24).toString('base64url')}`;
  }

  private async audit(companyId: string, userId: string, action: string, id: string | null, before: unknown, after: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'webhook_endpoints', $4, 200, $5::jsonb)`,
      [companyId, userId, action, id, JSON.stringify({ before, after })],
    );
  }

  // ─── Destinos ────────────────────────────────────────────────────────────
  private static readonly COLUMNS = `e.id, e.name, e.url, e.events, e.is_active, e.consecutive_failures, e.disabled_reason, e.last_success_at, e.last_failure_at, e.created_at,
    (SELECT COUNT(*)::int FROM webhook_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'pending') pending,
    (SELECT COUNT(*)::int FROM webhook_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'failed' AND d.created_at > now() - interval '7 days') failed_7d`;

  async list(companyId: string) {
    const endpoints = (await this.db.query(`SELECT ${WebhooksService.COLUMNS} FROM webhook_endpoints e WHERE e.company_id = $1 ORDER BY e.created_at`, [companyId])).rows;
    return { endpoints, events: Object.entries(WEBHOOK_EVENTS).map(([key, label]) => ({ key, label })) };
  }

  private async one(companyId: string, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('Destino no válido.');
    const row = (await this.db.query(`SELECT ${WebhooksService.COLUMNS}, e.secret_encrypted FROM webhook_endpoints e WHERE e.id = $1 AND e.company_id = $2`, [id, companyId])).rows[0];
    if (!row) throw new NotFoundException('Destino no encontrado.');
    return row;
  }

  private readEvents(raw: unknown) {
    const events = Array.isArray(raw) ? [...new Set(raw.map(String))] : [];
    if (!events.length) throw new BadRequestException('Elige al menos un evento.');
    const bad = events.find((e) => !(e in WEBHOOK_EVENTS));
    if (bad) throw new BadRequestException(`El evento «${bad}» no existe.`);
    return events;
  }

  private readName(raw: unknown) {
    const name = typeof raw === 'string' ? raw.trim().slice(0, 120) : '';
    if (name.length < 2) throw new BadRequestException('Escribe un nombre (por ejemplo, «Tienda en línea»).');
    return name;
  }

  async create(companyId: string, userId: string, body: any) {
    const count = (await this.db.query('SELECT COUNT(*)::int n FROM webhook_endpoints WHERE company_id = $1', [companyId])).rows[0].n;
    if (count >= MAX_ENDPOINTS) throw new ConflictException(`Se permiten hasta ${MAX_ENDPOINTS} destinos por empresa.`);
    const name = this.readName(body?.name);
    const url = await checkUrl(body?.url);
    const events = this.readEvents(body?.events);
    const secret = this.newSecret();
    const id = (await this.db.query(
      `INSERT INTO webhook_endpoints (company_id, name, url, secret_encrypted, events, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [companyId, name, url, this.encrypt(secret), events, userId],
    )).rows[0].id;
    await this.audit(companyId, userId, 'webhook.create', id, null, { name, url, events });
    const { secret_encrypted: _omit, ...row } = await this.one(companyId, id);
    return { ...row, secret };
  }

  async update(companyId: string, userId: string, id: string, body: any) {
    const current = await this.one(companyId, id);
    const name = body?.name === undefined ? current.name : this.readName(body.name);
    const url = body?.url === undefined ? current.url : await checkUrl(body.url);
    const events = body?.events === undefined ? current.events : this.readEvents(body.events);
    const active = body?.is_active === undefined ? current.is_active : body.is_active === true;
    // Reactivar limpia el contador de fallos y el motivo del apagado automático.
    await this.db.query(
      `UPDATE webhook_endpoints SET name = $3, url = $4, events = $5, is_active = $6, updated_at = now(),
              consecutive_failures = CASE WHEN $6 AND NOT is_active THEN 0 ELSE consecutive_failures END,
              disabled_reason = CASE WHEN $6 THEN NULL ELSE disabled_reason END
       WHERE id = $1 AND company_id = $2`,
      [id, companyId, name, url, events, active],
    );
    await this.audit(companyId, userId, 'webhook.update', id, { name: current.name, url: current.url, events: current.events, is_active: current.is_active }, { name, url, events, is_active: active });
    const { secret_encrypted: _omit, ...row } = await this.one(companyId, id);
    return row;
  }

  async remove(companyId: string, userId: string, id: string) {
    const current = await this.one(companyId, id);
    await this.db.query('DELETE FROM webhook_endpoints WHERE id = $1 AND company_id = $2', [id, companyId]);
    await this.audit(companyId, userId, 'webhook.delete', id, { name: current.name, url: current.url, events: current.events }, null);
    return { deleted: true };
  }

  async rotateSecret(companyId: string, userId: string, id: string) {
    await this.one(companyId, id);
    const secret = this.newSecret();
    await this.db.query('UPDATE webhook_endpoints SET secret_encrypted = $3, updated_at = now() WHERE id = $1 AND company_id = $2', [id, companyId, this.encrypt(secret)]);
    await this.audit(companyId, userId, 'webhook.secret', id, null, { rotated: true });
    return { secret };
  }

  /** Envío de prueba inmediato (evento «ping»), registrado como cualquier otro. */
  async test(companyId: string, userId: string, id: string) {
    const endpoint = await this.one(companyId, id);
    const eventId = (await this.db.query('SELECT gen_random_uuid() id')).rows[0].id;
    const payload = { id: eventId, event: 'ping', created_at: new Date().toISOString(), data: { message: 'Prueba de conexión desde el ERP.', endpoint: endpoint.name } };
    const delivery = (await this.db.query(
      `INSERT INTO webhook_deliveries (company_id, endpoint_id, event, event_id, payload) VALUES ($1, $2, 'ping', $3, $4::jsonb) RETURNING id`,
      [companyId, id, eventId, JSON.stringify(payload)],
    )).rows[0].id;
    await this.deliver(delivery);
    return this.delivery(companyId, delivery);
  }

  // ─── Envíos ──────────────────────────────────────────────────────────────
  async deliveries(companyId: string, query: any) {
    const endpoint = query?.endpoint_id && UUID.test(String(query.endpoint_id)) ? String(query.endpoint_id) : null;
    const status = ['pending', 'success', 'failed'].includes(query?.status) ? query.status : null;
    return (await this.db.query(
      `SELECT d.id, d.endpoint_id, e.name endpoint_name, d.event, d.event_id, d.status, d.attempts, d.next_attempt_at, d.last_status_code, d.last_error,
              d.last_response, d.last_duration_ms, d.delivered_at, d.created_at
       FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
       WHERE d.company_id = $1 AND ($2::uuid IS NULL OR d.endpoint_id = $2) AND ($3::text IS NULL OR d.status = $3)
       ORDER BY d.created_at DESC LIMIT 200`,
      [companyId, endpoint, status],
    )).rows;
  }

  async delivery(companyId: string, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('Envío no válido.');
    const row = (await this.db.query(
      `SELECT d.*, e.name endpoint_name FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id WHERE d.id = $1 AND d.company_id = $2`,
      [id, companyId],
    )).rows[0];
    if (!row) throw new NotFoundException('Envío no encontrado.');
    return row;
  }

  /** Reintento manual de un envío fallido: vuelve a la cola con intentos nuevos. */
  async retry(companyId: string, userId: string, id: string) {
    const row = await this.delivery(companyId, id);
    if (row.status === 'success') throw new ConflictException('Ese envío ya llegó.');
    await this.db.query(`UPDATE webhook_deliveries SET status = 'pending', attempts = 0, next_attempt_at = now() WHERE id = $1`, [id]);
    await this.deliver(id);
    return this.delivery(companyId, id);
  }

  /** Envía lo que toca (lo llama el temporizador cada 10 s; las pruebas lo llaman directo). */
  async runDue(limit = 25) {
    if (this.running) return 0;
    this.running = true;
    try {
      // Se reservan por 2 minutos: con varios servidores, cada envío lo toma uno solo.
      const due = (await this.db.query(
        `UPDATE webhook_deliveries SET next_attempt_at = now() + interval '2 minutes'
         WHERE id IN (SELECT d.id FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
                      WHERE d.status = 'pending' AND d.next_attempt_at <= now() AND e.is_active
                      ORDER BY d.next_attempt_at LIMIT $1 FOR UPDATE OF d SKIP LOCKED)
         RETURNING id`,
        [limit],
      )).rows;
      for (const d of due) await this.deliver(d.id);
      // Limpieza: lo entregado se guarda 30 días.
      await this.db.query(`DELETE FROM webhook_deliveries WHERE id IN (SELECT id FROM webhook_deliveries WHERE status = 'success' AND created_at < now() - interval '30 days' LIMIT 500)`);
      return due.length;
    } catch (error) {
      this.logger.warn(`Webhooks: ${(error as Error).message}`);
      return 0;
    } finally {
      this.running = false;
    }
  }

  private async deliver(id: string) {
    const d = (await this.db.query(
      `SELECT d.id, d.event, d.event_id, d.payload, d.attempts, e.id endpoint_id, e.url, e.secret_encrypted, e.is_active
       FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id WHERE d.id = $1`,
      [id],
    )).rows[0];
    if (!d) return;
    const body = JSON.stringify(d.payload);
    const timestamp = Math.floor(Date.now() / 1000);
    const started = Date.now();
    let code: number | null = null;
    let error: string | null = null;
    let response: string | null = null;
    try {
      const url = await checkUrl(d.url); // otra vez: el dominio pudo cambiar de dirección (DNS)
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'ERP-Webhooks/1.0',
          'X-ERP-Event': d.event,
          'X-ERP-Event-Id': d.event_id,
          'X-ERP-Delivery': d.id,
          'X-ERP-Timestamp': String(timestamp),
          'X-ERP-Signature': signPayload(this.decrypt(d.secret_encrypted), timestamp, body),
        },
        body,
      });
      code = res.status;
      response = (await res.text().catch(() => '')).slice(0, 1000) || null;
      if (res.status >= 300 && res.status < 400) error = 'El destino respondió con una redirección: usa la dirección final.';
      else if (!res.ok) error = `El destino respondió ${res.status}.`;
    } catch (e) {
      const err = e as Error;
      error = err.name === 'TimeoutError' ? 'El destino no respondió en 10 segundos.' : err instanceof BadRequestException ? err.message : `No se pudo conectar: ${err.message}`.slice(0, 300);
    }
    const duration = Date.now() - started;
    const attempts = Number(d.attempts) + 1;
    if (!error) {
      await this.db.query(
        `UPDATE webhook_deliveries SET status = 'success', attempts = $2, last_status_code = $3, last_error = NULL, last_response = $4, last_duration_ms = $5, delivered_at = now() WHERE id = $1`,
        [id, attempts, code, response, duration],
      );
      await this.db.query(`UPDATE webhook_endpoints SET consecutive_failures = 0, last_success_at = now() WHERE id = $1`, [d.endpoint_id]);
      return;
    }
    const delay = RETRY_DELAYS[attempts - 1];
    await this.db.query(
      `UPDATE webhook_deliveries SET status = $2, attempts = $3, last_status_code = $4, last_error = $5, last_response = $6, last_duration_ms = $7,
              next_attempt_at = now() + make_interval(secs => $8) WHERE id = $1`,
      [id, delay === undefined || d.event === 'ping' ? 'failed' : 'pending', attempts, code, error.slice(0, 300), response, duration, delay ?? 0],
    );
    await this.db.query(
      `UPDATE webhook_endpoints SET consecutive_failures = consecutive_failures + 1, last_failure_at = now(),
              is_active = CASE WHEN consecutive_failures + 1 >= $2 THEN false ELSE is_active END,
              disabled_reason = CASE WHEN consecutive_failures + 1 >= $2 THEN $3 ELSE disabled_reason END
       WHERE id = $1`,
      [d.endpoint_id, AUTO_DISABLE_AFTER, `Apagado solo tras ${AUTO_DISABLE_AFTER} fallos seguidos. Revisa el destino y vuelve a activarlo.`],
    );
  }
}
