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
    match: (m, p) => m === 'POST' && (p === '/api/security/accept-invitation' || p === '/api/pos/devices/pair'),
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
  // El navegador llega a través del frontend (Next) o de Docker: la IP real viene en X-Forwarded-For
  // solo cuando la petición entra desde esta computadora o una red privada.
  http.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal']);
  http.disable('x-powered-by');
  app.use(
    helmet({
      // Solo responde JSON, PDF e imágenes: la política de contenido la pone el frontend.
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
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
