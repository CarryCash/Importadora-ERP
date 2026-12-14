import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';

/**
 * Seguridad HTTP del servidor (D83): cabeceras de seguridad y límite de peticiones por IP.
 * Se aplica en main.ts. Las pruebas de integración no la cargan (hacen muchos inicios de sesión seguidos).
 */

interface Rule {
  name: string;
  /** Peticiones permitidas dentro de la ventana. */
  limit: number;
  windowMs: number;
  match: (method: string, path: string) => boolean;
}

/** Más estricto donde se puede adivinar algo sin sesión: login, invitaciones y vinculación de cajas. */
export const RATE_RULES: Rule[] = [
  { name: 'login', limit: 20, windowMs: 5 * 60_000, match: (m, p) => m === 'POST' && p === '/api/auth/login' },
  {
    name: 'public',
    limit: 30,
    windowMs: 5 * 60_000,
    match: (m, p) => m === 'POST' && (p === '/api/security/accept-invitation' || p === '/api/pos/devices/pair' || p === '/api/setup/first-admin'),
  },
  { name: 'api', limit: 1500, windowMs: 60_000, match: (_m, p) => p.startsWith('/api/') },
];

/** Contador en memoria por IP y regla (ventana fija). Suficiente para un solo servidor. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly rules: Rule[] = RATE_RULES, private readonly now: () => number = Date.now) {}

  /** Devuelve null si pasa, o los segundos que debe esperar. */
  check(ip: string, method: string, path: string): { rule: string; retryAfter: number } | null {
    const rule = this.rules.find((r) => r.match(method.toUpperCase(), path));
    if (!rule) return null;
    const key = `${rule.name}|${ip}`;
    const t = this.now();
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= t) {
      entry = { count: 0, resetAt: t + rule.windowMs };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    if (this.hits.size > 50_000) this.sweep(t);
    return entry.count > rule.limit ? { rule: rule.name, retryAfter: Math.ceil((entry.resetAt - t) / 1000) } : null;
  }

  private sweep(t: number) {
    for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
  }
}

export function applyHttpSecurity(app: INestApplication) {
  const http = app.getHttpAdapter().getInstance();
  // El navegador llega a través del frontend (Next), que corre en esta misma computadora. D84: solo se
  // cree X-Forwarded-For si viene de aquí; antes se aceptaba de la red local y cualquiera podía falsearlo.
  http.set('trust proxy', trustProxyFromEnv());
  http.disable('x-powered-by');
  app.use(
    helmet({
      // Solo responde JSON, PDF e imágenes: la política de contenido la pone el frontend.
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  // D84: el API completo (ERP) solo atiende a esta computadora; las cajas entran por su propio puerto.
  const cashierPort = cashierPortFromEnv();
  const localOnly = process.env.API_LOCAL_ONLY !== 'false';
  app.use((req: Request, res: Response, next: NextFunction) => {
    const onCashierPort = cashierPort > 0 && req.socket.localPort === cashierPort;
    const refused = onCashierPort
      ? !allowedForCashiers(req.method, req.path)
      : localOnly && !isLoopback(req.socket.remoteAddress);
    if (!refused) return next();
    res.status(403).json({
      statusCode: 403,
      message: onCashierPort ? 'Esta entrada del servidor solo atiende a las cajas.' : 'El ERP solo se usa en la computadora de la oficina.',
    });
  });
  const limiter = new RateLimiter();
  app.use((req: Request, res: Response, next: NextFunction) => {
    const blocked = limiter.check(req.ip || req.socket.remoteAddress || 'desconocida', req.method, req.path);
    if (!blocked) return next();
    res.setHeader('Retry-After', String(blocked.retryAfter));
    res.status(429).json({
      statusCode: 429,
      message:
        blocked.rule === 'api'
          ? 'Demasiadas peticiones seguidas. Espera un momento y vuelve a intentar.'
          : `Demasiados intentos. Espera ${Math.ceil(blocked.retryAfter / 60)} minuto(s) y vuelve a intentar.`,
    });
  });
}

/**
 * D92: en la nube el ERP queda detrás de «tailscale serve» (red privada) y del frontend, que llegan desde
 * 127.0.0.1 o la red interna de Docker. TRUST_PROXY="loopback, uniquelocal" les cree la IP del equipo (para el
 * límite de intentos); Tailscale agrega esa IP al final, así que no se puede falsear. Sin la variable: solo esta computadora.
 */
export function trustProxyFromEnv() {
  const raw = (process.env.TRUST_PROXY ?? '').trim();
  return raw || 'loopback';
}

/**
 * D84: puerto por el que entran las cajas desde la red local (aplicación «Caja»). 0 lo apaga.
 */
export function cashierPortFromEnv() {
  const raw = process.env.POS_PORT;
  if (raw === undefined || raw === '') return 3002;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 0 && port < 65536 ? port : 3002;
}

export function isLoopback(address: string | undefined) {
  if (!address) return false;
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
}

/** Lo único que la caja necesita del servidor; todo lo demás es del ERP y no se atiende por el puerto de cajas. */
const CASHIER_ANY = ['/api/pos/'];
const CASHIER_EXACT: Record<string, string[]> = {
  POST: ['/api/auth/login', '/api/auth/logout'],
  GET: ['/api/payment-methods', '/api/privacy/settings', '/api/company/settings'],
};
const CASHIER_GET_PREFIX = ['/api/product-hub/photos/', '/api/sri/taxpayers/', '/uploads/'];

export function allowedForCashiers(method: string, path: string) {
  const m = method.toUpperCase();
  const p = path.length > 1 && path.endsWith('/') && !CASHIER_GET_PREFIX.includes(path) ? path.slice(0, -1) : path;
  if (p.includes('..')) return false;
  if (CASHIER_ANY.some((prefix) => p.startsWith(prefix))) return true;
  if (CASHIER_EXACT[m]?.includes(p)) return true;
  return (m === 'GET' || m === 'HEAD') && CASHIER_GET_PREFIX.some((prefix) => p.startsWith(prefix));
}
