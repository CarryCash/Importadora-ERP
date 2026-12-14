import { RateLimiter, trustProxyFromEnv } from './http-security';

describe('D83 · límite de peticiones', () => {
  it('bloquea el login tras 20 intentos por IP en 5 minutos y se libera después', () => {
    let t = 0;
    const limiter = new RateLimiter(undefined, () => t);
    for (let i = 0; i < 20; i++) expect(limiter.check('1.1.1.1', 'POST', '/api/auth/login')).toBeNull();
    expect(limiter.check('1.1.1.1', 'POST', '/api/auth/login')).toMatchObject({ rule: 'login' });
    expect(limiter.check('2.2.2.2', 'POST', '/api/auth/login')).toBeNull(); // otra IP no se ve afectada
    expect(limiter.check('1.1.1.1', 'GET', '/api/products')).toBeNull(); // el resto del API tiene su propio cupo
    t = 5 * 60_000 + 1;
    expect(limiter.check('1.1.1.1', 'POST', '/api/auth/login')).toBeNull();
  });

  it('cupo general del API y rutas fuera del API', () => {
    const limiter = new RateLimiter(undefined, () => 0);
    for (let i = 0; i < 1500; i++) limiter.check('3.3.3.3', 'GET', '/api/products');
    expect(limiter.check('3.3.3.3', 'GET', '/api/products')?.retryAfter).toBe(60);
    expect(limiter.check('3.3.3.3', 'GET', '/uploads/products/x.jpg')).toBeNull();
  });
});

import { allowedForCashiers, isLoopback } from './http-security';

describe('D84 · puerto de cajas', () => {
  it('atiende solo lo que usa la caja', () => {
    expect(allowedForCashiers('POST', '/api/pos/sales')).toBe(true);
    expect(allowedForCashiers('GET', '/api/pos/sessions/current')).toBe(true);
    expect(allowedForCashiers('POST', '/api/auth/login')).toBe(true);
    expect(allowedForCashiers('GET', '/api/payment-methods')).toBe(true);
    expect(allowedForCashiers('GET', '/uploads/products/a.jpg')).toBe(true);
    expect(allowedForCashiers('GET', '/api/product-hub/photos/1/file')).toBe(true);
  });
  it('rechaza el resto del ERP', () => {
    expect(allowedForCashiers('GET', '/api/users')).toBe(false);
    expect(allowedForCashiers('POST', '/api/auth/register')).toBe(false);
    expect(allowedForCashiers('PUT', '/api/company/settings')).toBe(false);
    expect(allowedForCashiers('POST', '/api/payment-methods')).toBe(false);
    expect(allowedForCashiers('GET', '/api/accounting/journal')).toBe(false);
    expect(allowedForCashiers('GET', '/api/pos/../users')).toBe(false);
    expect(allowedForCashiers('GET', '/api/posx')).toBe(false);
  });
  it('reconoce esta computadora', () => {
    expect(isLoopback('127.0.0.1')).toBe(true);
    expect(isLoopback('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopback('::1')).toBe(true);
    expect(isLoopback('192.168.1.20')).toBe(false);
    expect(isLoopback(undefined)).toBe(false);
  });
});

describe('D92 — proxy de confianza', () => {
  const before = process.env.TRUST_PROXY;
  afterEach(() => {
    if (before === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = before;
  });

  it('por defecto solo confía en esta computadora', () => {
    delete process.env.TRUST_PROXY;
    expect(trustProxyFromEnv()).toBe('loopback');
    process.env.TRUST_PROXY = '  ';
    expect(trustProxyFromEnv()).toBe('loopback');
  });

  it('en la nube confía en la red interna de Docker y en este servidor', () => {
    process.env.TRUST_PROXY = 'loopback, uniquelocal';
    expect(trustProxyFromEnv()).toBe('loopback, uniquelocal');
  });
});
