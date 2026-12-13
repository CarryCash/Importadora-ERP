import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { PosActor } from './pos.repository';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Sin letras que se confunden (0/O, 1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PAIRING_MINUTES = 15;
const TICKET_HOURS = 12;
const ONLINE_SECONDS = 180;

export interface DeviceConfig {
  agent_port: number;
  printer: { mode: 'browser' | 'network' | 'windows' | 'device'; host: string; port: number; share: string; path: string; cut: boolean };
  drawer: { enabled: boolean; open_on_cash: boolean; pin: 0 | 1 };
  scale: { enabled: boolean; port: string; baud: number; request: 'none' | 'W' | 'ENQ' | 'P'; unit: 'kg' | 'lb' | 'g' };
  /** Datáfonos integrados de la caja (D67): uno por adquirente (Datafast, Medianet) o el simulador. */
  card_terminals: CardTerminalConfig[];
  card: { allow_manual: boolean; merchant_copy: 'signature' | 'always' | 'never' };
}

export type CardProvider = 'simulator' | 'datafast' | 'medianet';
export interface CardTerminalConfig {
  /** Clave corta y fija del datáfono dentro de la caja (DF1, MN1…). */
  key: string;
  label: string;
  provider: CardProvider;
  environment: 'test' | 'production';
  connection: 'usb' | 'serial' | 'lan';
  /** Puerto serie o USB-serie (COM5, /dev/ttyACM0). */
  port: string;
  /** IP y puerto si el datáfono está en la red. */
  host: string;
  tcp_port: number;
  /** Código de comercio (MID) y de terminal (TID) que asigna el adquirente. */
  merchant_code: string;
  terminal_code: string;
  enabled: boolean;
}

export const CARD_PROVIDERS: Record<CardProvider, string> = { simulator: 'Simulador (pruebas)', datafast: 'Datafast', medianet: 'Medianet' };

export const DEFAULT_CONFIG: DeviceConfig = {
  agent_port: 17800,
  printer: { mode: 'browser', host: '', port: 9100, share: '', path: '', cut: true },
  drawer: { enabled: false, open_on_cash: true, pin: 0 },
  scale: { enabled: false, port: '', baud: 9600, request: 'none', unit: 'kg' },
  card_terminals: [],
  card: { allow_manual: true, merchant_copy: 'signature' },
};

const BAUDS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/**
 * Hardware del POS (D62). Cada caja puede tener un agente local (programa en la PC de la caja) que
 * imprime en la ticketera, abre el cajón y lee la balanza:
 *  - El admin lo crea en el ERP y recibe un código de un solo uso (15 min) para vincularlo.
 *  - El agente lo canjea por un secreto (se guarda cifrado aquí) y con él firma sus avisos (cada minuto):
 *    informa su estado y recibe la configuración.
 *  - El navegador de la caja pide un pase firmado (12 h) y con él le habla al agente en 127.0.0.1:
 *    otra página o programa no puede imprimir ni abrir el cajón sin ese pase.
 *  - Cada apertura del cajón queda registrada; la manual, con motivo.
 */
@Injectable()
export class PosDevicesService {
  constructor(private readonly db: DatabaseService) {}

  // ─── Cifrado del secreto del agente ──────────────────────────────────────
  private key() {
    return createHash('sha256').update(`pos-devices:${process.env.JWT_SECRET || ''}`).digest();
  }

  private encrypt(secret: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return `${iv.toString('hex')}.${cipher.getAuthTag().toString('hex')}.${data.toString('hex')}`;
  }

  private decrypt(payload: string) {
    const [iv, tag, data] = payload.split('.');
    const decipher = createDecipheriv('aes-256-gcm', this.key(), Buffer.from(iv, 'hex'));
    decipher.setAuthTag(Buffer.from(tag, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'hex')), decipher.final()]).toString('utf8');
  }

  static sign(secret: string, message: string) {
    return createHmac('sha256', secret).update(message).digest('hex');
  }

  private static same(a: string, b: string) {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  }

  private static code() {
    return Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  }

  /** Orígenes desde donde se usa el POS: el agente solo atiende a esos. */
  private static origins() {
    const list = (process.env.CORS_ORIGINS || 'http://localhost:3001').split(',').map((o) => o.trim()).filter(Boolean);
    // D84: la aplicación «Caja» sirve la pantalla del POS desde esta dirección en cada computadora.
    return [...new Set([...list, 'http://127.0.0.1:47800'])];
  }

  /** Configuración completa (lo guardado sobre los valores por defecto) más la impresión de la caja. */
  private static effective(row: any): DeviceConfig & { paper_width: number; print_copies: number } {
    const c = row.config ?? {};
    return {
      agent_port: Number(c.agent_port) || DEFAULT_CONFIG.agent_port,
      printer: { ...DEFAULT_CONFIG.printer, ...(c.printer ?? {}) },
      drawer: { ...DEFAULT_CONFIG.drawer, ...(c.drawer ?? {}) },
      scale: { ...DEFAULT_CONFIG.scale, ...(c.scale ?? {}) },
      card_terminals: Array.isArray(c.card_terminals) ? c.card_terminals : [],
      card: { ...DEFAULT_CONFIG.card, ...(c.card ?? {}) },
      paper_width: Number(row.paper_width) === 58 ? 58 : 80,
      print_copies: Number(row.print_copies) || 1,
    };
  }

  /** Valida la configuración que manda el ERP. */
  static validate(input: any): DeviceConfig {
    const p = input?.printer ?? {};
    const mode = ['browser', 'network', 'windows', 'device'].includes(p.mode) ? p.mode : 'browser';
    const printer = { mode, host: str(p.host, 120), port: Number(p.port ?? 9100), share: str(p.share, 200), path: str(p.path, 200), cut: p.cut !== false };
    if (mode === 'network') {
      if (!/^[A-Za-z0-9.-]{1,120}$/.test(printer.host)) throw new BadRequestException('Escribe la IP o el nombre de la impresora de red.');
      if (!Number.isInteger(printer.port) || printer.port < 1 || printer.port > 65535) throw new BadRequestException('El puerto de la impresora no es válido (suele ser 9100).');
    }
    if (mode === 'windows' && !/^\\\\[^\\/:*?"<>|]+\\[^\\/:*?"<>|]+$/.test(printer.share)) {
      throw new BadRequestException('Escribe la impresora compartida de Windows así: \\\\NOMBRE-PC\\Ticketera.');
    }
    if (mode === 'device' && !/^(\/dev\/[A-Za-z0-9/_.-]+|COM\d{1,3}|LPT\d)$/i.test(printer.path)) {
      throw new BadRequestException('Escribe el puerto de la impresora (ej. /dev/usb/lp0, COM3 o LPT1).');
    }
    const d = input?.drawer ?? {};
    const drawer = { enabled: d.enabled === true, open_on_cash: d.open_on_cash !== false, pin: (Number(d.pin) === 1 ? 1 : 0) as 0 | 1 };
    if (drawer.enabled && mode === 'browser') throw new BadRequestException('El cajón se abre por la impresora: elige cómo se conecta la impresora.');
    const s = input?.scale ?? {};
    const scale = {
      enabled: s.enabled === true,
      port: str(s.port, 60),
      baud: Number(s.baud ?? 9600),
      request: (['none', 'W', 'ENQ', 'P'].includes(s.request) ? s.request : 'none') as DeviceConfig['scale']['request'],
      unit: (['kg', 'lb', 'g'].includes(s.unit) ? s.unit : 'kg') as DeviceConfig['scale']['unit'],
    };
    if (scale.enabled && !/^(\/dev\/[A-Za-z0-9/_.-]+|COM\d{1,3})$/i.test(scale.port)) throw new BadRequestException('Escribe el puerto de la balanza (ej. COM4 o /dev/ttyUSB0).');
    if (!BAUDS.includes(scale.baud)) throw new BadRequestException('La velocidad de la balanza no es válida (suele ser 9600).');
    const agentPort = Number(input?.agent_port ?? DEFAULT_CONFIG.agent_port);
    if (!Number.isInteger(agentPort) || agentPort < 1024 || agentPort > 65535) throw new BadRequestException('El puerto del agente va de 1024 a 65535.');
    const { card_terminals, card } = PosDevicesService.validateCard(input);
    return { agent_port: agentPort, printer, drawer, scale, card_terminals, card };
  }

  /** Datáfonos de la caja (D67): hasta 3, con clave única; el simulador siempre es de pruebas. */
  static validateCard(input: any): Pick<DeviceConfig, 'card_terminals' | 'card'> {
    const list = Array.isArray(input?.card_terminals) ? input.card_terminals : [];
    if (list.length > 3) throw new BadRequestException('Una caja tiene como máximo 3 datáfonos.');
    const keys = new Set<string>();
    const card_terminals: CardTerminalConfig[] = list.map((t: any, i: number) => {
      const provider = (['simulator', 'datafast', 'medianet'].includes(t?.provider) ? t.provider : '') as CardProvider;
      if (!provider) throw new BadRequestException(`Datáfono ${i + 1}: elige el proveedor (Datafast, Medianet o simulador).`);
      const key = str(t?.key, 20).toUpperCase() || `${provider === 'datafast' ? 'DF' : provider === 'medianet' ? 'MN' : 'SIM'}${i + 1}`;
      if (!/^[A-Z0-9_-]{2,20}$/.test(key)) throw new BadRequestException(`Datáfono ${i + 1}: la clave usa solo letras y números (ej. DF1).`);
      if (keys.has(key)) throw new BadRequestException(`Dos datáfonos tienen la clave ${key}.`);
      keys.add(key);
      const connection = (['usb', 'serial', 'lan'].includes(t?.connection) ? t.connection : provider === 'simulator' ? 'usb' : 'serial') as CardTerminalConfig['connection'];
      const cfg: CardTerminalConfig = {
        key,
        label: str(t?.label, 60) || CARD_PROVIDERS[provider],
        provider,
        environment: provider === 'simulator' ? 'test' : t?.environment === 'production' ? 'production' : 'test',
        connection,
        port: str(t?.port, 60),
        host: str(t?.host, 120),
        tcp_port: Number(t?.tcp_port ?? 0) || 0,
        merchant_code: str(t?.merchant_code, 30),
        terminal_code: str(t?.terminal_code, 30),
        enabled: t?.enabled !== false,
      };
      if (provider !== 'simulator' && cfg.enabled) {
        if (connection === 'lan') {
          if (!/^[A-Za-z0-9.-]{1,120}$/.test(cfg.host)) throw new BadRequestException(`${cfg.label}: escribe la IP del datáfono.`);
          if (!Number.isInteger(cfg.tcp_port) || cfg.tcp_port < 1 || cfg.tcp_port > 65535) throw new BadRequestException(`${cfg.label}: el puerto de red no es válido.`);
        } else if (!/^(\/dev\/[A-Za-z0-9/_.-]+|COM\d{1,3})$/i.test(cfg.port)) {
          throw new BadRequestException(`${cfg.label}: escribe el puerto del datáfono (ej. COM5 o /dev/ttyACM0).`);
        }
        if (!cfg.terminal_code) throw new BadRequestException(`${cfg.label}: escribe el código de terminal (TID) que dio el adquirente.`);
      }
      return cfg;
    });
    const c = input?.card ?? {};
    const card = {
      allow_manual: c.allow_manual !== false,
      merchant_copy: (['signature', 'always', 'never'].includes(c.merchant_copy) ? c.merchant_copy : 'signature') as DeviceConfig['card']['merchant_copy'],
    };
    return { card_terminals, card };
  }

  // ─── ERP: Cajas → Dispositivos ──────────────────────────────────────────
  async list(actor: PosActor) {
    const rows = (await this.db.query(
      `SELECT d.id, d.name, d.terminal_id, t.code terminal_code, t.name terminal_name, b.name branch_name, t.paper_width, t.print_copies,
              d.config, d.agent_version, d.hostname, d.agent_status, d.last_seen_at, d.paired_at, d.pairing_expires_at, d.is_active, d.created_at,
              (d.last_seen_at > now() - make_interval(secs => ${ONLINE_SECONDS})) online
       FROM pos_devices d JOIN pos_terminals t ON t.id = d.terminal_id JOIN branches b ON b.id = t.branch_id
       WHERE d.company_id = $1 AND d.is_active AND ($2::uuid IS NULL OR t.branch_id = $2)
       ORDER BY t.code`,
      [actor.companyId, actor.branchScope],
    )).rows;
    return rows.map((r: any) => ({
      ...r,
      config: PosDevicesService.effective(r),
      pairing_pending: !r.paired_at || (r.pairing_expires_at && new Date(r.pairing_expires_at) > new Date()),
    }));
  }

  private async terminal(actor: PosActor, terminalId: unknown) {
    if (typeof terminalId !== 'string' || !UUID.test(terminalId)) throw new BadRequestException('Elige la caja.');
    const t = (await this.db.query(
      'SELECT id, code FROM pos_terminals WHERE id = $1 AND company_id = $2 AND ($3::uuid IS NULL OR branch_id = $3)',
      [terminalId, actor.companyId, actor.branchScope],
    )).rows[0];
    if (!t) throw new NotFoundException('Caja no encontrada.');
    return t;
  }

  /** Crea el agente de una caja y devuelve el código para vincularlo. */
  async create(actor: PosActor, body: any) {
    const t = await this.terminal(actor, body?.terminal_id);
    const name = str(body?.name, 80) || `Agente ${t.code}`;
    const config = PosDevicesService.validate(body?.config ?? {});
    const code = PosDevicesService.code();
    try {
      const row = (await this.db.query(
        `INSERT INTO pos_devices(company_id, terminal_id, name, pairing_code_hash, pairing_expires_at, config, created_by)
         VALUES ($1, $2, $3, $4, now() + make_interval(mins => ${PAIRING_MINUTES}), $5::jsonb, $6) RETURNING id, pairing_expires_at`,
        [actor.companyId, t.id, name, sha(code), JSON.stringify(config), actor.userId],
      )).rows[0];
      await this.audit(actor, 'pos.dev_create', row.id, { terminal: t.code, name });
      return { id: row.id, pairing_code: code, pairing_expires_at: row.pairing_expires_at };
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException(`La caja ${t.code} ya tiene un agente: genera un código nuevo o desvincúlalo.`);
      throw error;
    }
  }

  /** Código nuevo para vincular (equipo nuevo o agente reinstalado): el secreto anterior deja de valer al vincular. */
  async newCode(actor: PosActor, id: string) {
    await this.row(actor, id);
    const code = PosDevicesService.code();
    const row = (await this.db.query(
      `UPDATE pos_devices SET pairing_code_hash = $2, pairing_expires_at = now() + make_interval(mins => ${PAIRING_MINUTES}), updated_at = now()
       WHERE id = $1 RETURNING pairing_expires_at`,
      [id, sha(code)],
    )).rows[0];
    await this.audit(actor, 'pos.dev_code', id, {});
    return { id, pairing_code: code, pairing_expires_at: row.pairing_expires_at };
  }

  async update(actor: PosActor, id: string, body: any) {
    const current = await this.row(actor, id);
    const name = body?.name === undefined ? current.name : str(body.name, 80);
    if (name.length < 2) throw new BadRequestException('Escribe el nombre del agente.');
    const config = body?.config === undefined ? PosDevicesService.validate(PosDevicesService.effective(current)) : PosDevicesService.validate(body.config);
    await this.db.query('UPDATE pos_devices SET name = $2, config = $3::jsonb, updated_at = now() WHERE id = $1', [id, name, JSON.stringify(config)]);
    await this.audit(actor, 'pos.dev_update', id, { name, config });
    return (await this.list(actor)).find((d: any) => d.id === id);
  }

  /** Desvincula el agente: su secreto deja de valer y la caja vuelve a imprimir por el navegador. */
  async remove(actor: PosActor, id: string) {
    await this.row(actor, id);
    await this.db.query('UPDATE pos_devices SET is_active = false, secret_ciphertext = NULL, pairing_code_hash = NULL, updated_at = now() WHERE id = $1', [id]);
    await this.audit(actor, 'pos.dev_remove', id, {});
    return { success: true };
  }

  private async row(actor: PosActor, id: string) {
    const row = (await this.db.query(
      `SELECT d.*, t.paper_width, t.print_copies FROM pos_devices d JOIN pos_terminals t ON t.id = d.terminal_id
       WHERE d.id = $1 AND d.company_id = $2 AND d.is_active AND ($3::uuid IS NULL OR t.branch_id = $3)`,
      [id, actor.companyId, actor.branchScope],
    )).rows[0];
    if (!row) throw new NotFoundException('Agente no encontrado.');
    return row;
  }

  // ─── Agente (sin sesión de usuario) ─────────────────────────────────────
  /** Canjea el código de vinculación por el secreto del agente. */
  async pair(body: any) {
    const code = str(body?.code, 20).toUpperCase().replace(/[\s-]/g, '');
    if (!/^[A-Z0-9]{10}$/.test(code)) throw new BadRequestException('El código de vinculación tiene 10 letras y números.');
    const secret = randomBytes(32).toString('hex');
    const row = (await this.db.query(
      `UPDATE pos_devices d SET secret_ciphertext = $2, paired_at = now(), pairing_code_hash = NULL, pairing_expires_at = NULL,
              hostname = $3, agent_version = $4, last_seen_at = now(), updated_at = now()
       FROM pos_terminals t
       WHERE d.pairing_code_hash = $1 AND d.pairing_expires_at > now() AND d.is_active AND t.id = d.terminal_id
       RETURNING d.id, d.company_id, d.config, t.code terminal_code, t.name terminal_name, t.paper_width, t.print_copies`,
      [sha(code), this.encrypt(secret), str(body?.hostname, 120) || null, str(body?.version, 20) || null],
    )).rows[0];
    if (!row) throw new UnauthorizedException('El código no existe, ya se usó o venció: genera otro en el ERP (Cajas → Dispositivos).');
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, NULL, 'pos.dev_paired', 'pos_devices', $2, 200, $3::jsonb)`,
      [row.company_id, row.id, JSON.stringify({ hostname: str(body?.hostname, 120) })],
    );
    return {
      device_id: row.id,
      secret,
      terminal: { code: row.terminal_code, name: row.terminal_name },
      config: PosDevicesService.effective(row),
      allowed_origins: PosDevicesService.origins(),
    };
  }

  /** Aviso del agente (cada minuto): firma «id.hora» con su secreto; informa su estado y recibe la configuración. */
  async heartbeat(signature: unknown, body: any) {
    const [id, ts, mac] = String(signature ?? '').split('.');
    if (!UUID.test(id ?? '') || !/^\d{10}$/.test(ts ?? '') || !mac) throw new UnauthorizedException('Firma del agente no válida.');
    if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw new UnauthorizedException('La hora del equipo de la caja está desfasada más de 5 minutos.');
    const row = (await this.db.query(
      `SELECT d.id, d.secret_ciphertext, d.config, t.code terminal_code, t.name terminal_name, t.paper_width, t.print_copies
       FROM pos_devices d JOIN pos_terminals t ON t.id = d.terminal_id WHERE d.id = $1 AND d.is_active AND d.secret_ciphertext IS NOT NULL`,
      [id],
    )).rows[0];
    if (!row || !PosDevicesService.same(PosDevicesService.sign(this.decrypt(row.secret_ciphertext), `${id}.${ts}`), mac)) {
      throw new UnauthorizedException('El agente no está vinculado: vuelve a vincularlo con un código del ERP.');
    }
    const status = body?.status && typeof body.status === 'object' ? body.status : {};
    await this.db.query(
      `UPDATE pos_devices SET last_seen_at = now(), agent_status = $2::jsonb, agent_version = COALESCE($3, agent_version), hostname = COALESCE($4, hostname) WHERE id = $1`,
      [id, JSON.stringify(status).slice(0, 4000), str(body?.version, 20) || null, str(body?.hostname, 120) || null],
    );
    return { terminal: { code: row.terminal_code, name: row.terminal_name }, config: PosDevicesService.effective(row), allowed_origins: PosDevicesService.origins() };
  }

  /**
   * Firma de un mensaje del agente atado a su contenido (D67): «id.hora.hmac(id.hora.sha256(cuerpo))».
   * Devuelve el dispositivo (con su caja y configuración) o lanza 401.
   */
  async verifyAgent(signature: unknown, rawBody: string) {
    const [id, ts, mac] = String(signature ?? '').split('.');
    if (!UUID.test(id ?? '') || !/^\d{10}$/.test(ts ?? '') || !mac) throw new UnauthorizedException('Firma del agente no válida.');
    if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw new UnauthorizedException('La hora del equipo de la caja está desfasada más de 5 minutos.');
    const row = (await this.db.query(
      `SELECT d.id, d.company_id, d.terminal_id, d.secret_ciphertext, d.config, t.paper_width, t.print_copies
       FROM pos_devices d JOIN pos_terminals t ON t.id = d.terminal_id WHERE d.id = $1 AND d.is_active AND d.secret_ciphertext IS NOT NULL`,
      [id],
    )).rows[0];
    if (!row || !PosDevicesService.same(PosDevicesService.sign(this.decrypt(row.secret_ciphertext), `${id}.${ts}.${sha(rawBody)}`), mac)) {
      throw new UnauthorizedException('Firma del agente no válida: vuelve a vincularlo con un código del ERP.');
    }
    return { id: row.id as string, company_id: row.company_id as string, terminal_id: row.terminal_id as string, config: PosDevicesService.effective(row) };
  }

  /** Agente activo y vinculado de una caja, con su configuración (o null). */
  async forTerminal(client: { query: (sql: string, params?: unknown[]) => Promise<any> }, terminalId: string) {
    const row = (await client.query(
      `SELECT d.id, d.config, t.paper_width, t.print_copies FROM pos_devices d JOIN pos_terminals t ON t.id = d.terminal_id
       WHERE d.terminal_id = $1 AND d.is_active AND d.secret_ciphertext IS NOT NULL`,
      [terminalId],
    )).rows[0];
    return row ? { id: row.id as string, config: PosDevicesService.effective(row) } : null;
  }

  // ─── Caja ────────────────────────────────────────────────────────────────
  /** Agente de la caja abierta del cajero y un pase firmado para hablarle (o null si no hay). */
  async mine(actor: PosActor) {
    const row = (await this.db.query(
      `SELECT d.id, d.name, d.config, d.secret_ciphertext, d.agent_status, d.last_seen_at, d.agent_version, t.paper_width, t.print_copies,
              (d.last_seen_at > now() - make_interval(secs => ${ONLINE_SECONDS})) online
       FROM cash_sessions s JOIN pos_devices d ON d.terminal_id = s.terminal_id AND d.is_active AND d.secret_ciphertext IS NOT NULL
       JOIN pos_terminals t ON t.id = s.terminal_id
       WHERE s.company_id = $1 AND s.cashier_id = $2 AND s.status = 'open' LIMIT 1`,
      [actor.companyId, actor.userId],
    )).rows[0];
    if (!row) return { device: null };
    const config = PosDevicesService.effective(row);
    const expires = Math.floor(Date.now() / 1000) + TICKET_HOURS * 3600;
    const ticket = `${row.id}.${expires}.${PosDevicesService.sign(this.decrypt(row.secret_ciphertext), `${row.id}.${expires}`)}`;
    return {
      device: { id: row.id, name: row.name, agent_url: `http://127.0.0.1:${config.agent_port}`, config, online: Boolean(row.online), agent_status: row.agent_status, agent_version: row.agent_version },
      ticket,
      ticket_expires_at: new Date(expires * 1000).toISOString(),
    };
  }

  /** Apertura del cajón: con la venta en efectivo o manual con motivo. */
  async drawerEvent(actor: PosActor, body: any) {
    const kind = body?.kind === 'sale' ? 'sale' : 'manual';
    const reason = str(body?.reason, 300);
    if (kind === 'manual' && reason.length < 3) throw new BadRequestException('Escribe por qué abres el cajón (ej. cambio de billete).');
    const saleId = typeof body?.sale_id === 'string' && UUID.test(body.sale_id) ? body.sale_id : null;
    const session = (await this.db.query(
      `SELECT id, terminal_id FROM cash_sessions WHERE company_id = $1 AND cashier_id = $2 AND status = 'open' LIMIT 1`,
      [actor.companyId, actor.userId],
    )).rows[0];
    if (!session) throw new ConflictException('No tienes una caja abierta.');
    if (saleId) {
      const ok = await this.db.query('SELECT 1 FROM sales WHERE id = $1 AND company_id = $2 AND cash_session_id = $3', [saleId, actor.companyId, session.id]);
      if (!ok.rowCount) throw new BadRequestException('La venta no es de esta caja.');
    }
    const row = (await this.db.query(
      `INSERT INTO pos_drawer_events(company_id, cash_session_id, terminal_id, user_id, kind, sale_id, reason, opened)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, created_at`,
      [actor.companyId, session.id, session.terminal_id, actor.userId, kind, saleId, reason || null, body?.opened !== false],
    )).rows[0];
    return { id: row.id, created_at: row.created_at };
  }

  /** Aperturas del cajón por fechas (ERP). */
  async drawerEvents(actor: PosActor, query: any) {
    const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const from = day(query?.from);
    const to = day(query?.to);
    const kind = query?.kind === 'manual' || query?.kind === 'sale' ? query.kind : null;
    return (await this.db.query(
      `SELECT e.id, e.kind, e.reason, e.opened, e.created_at, s.sale_number, COALESCE(u.full_name, u.username) user_name, t.code terminal_code, b.name branch_name
       FROM pos_drawer_events e LEFT JOIN sales s ON s.id = e.sale_id LEFT JOIN users u ON u.id = e.user_id
       LEFT JOIN pos_terminals t ON t.id = e.terminal_id LEFT JOIN branches b ON b.id = t.branch_id
       WHERE e.company_id = $1 AND ($2::uuid IS NULL OR t.branch_id = $2)
         AND ($3::date IS NULL OR (e.created_at AT TIME ZONE 'America/Guayaquil')::date >= $3)
         AND ($4::date IS NULL OR (e.created_at AT TIME ZONE 'America/Guayaquil')::date <= $4)
         AND ($5::text IS NULL OR e.kind = $5)
       ORDER BY e.created_at DESC LIMIT 500`,
      [actor.companyId, actor.branchScope, from, to, kind],
    )).rows;
  }

  private async audit(actor: PosActor, action: string, id: string, changes: unknown) {
    await this.db.query(
      `INSERT INTO audit_logs(company_id, actor_id, action, resource, resource_id, status_code, changes) VALUES ($1, $2, $3, 'pos_devices', $4, 200, $5::jsonb)`,
      [actor.companyId, actor.userId, action, id, JSON.stringify(changes)],
    );
  }
}
