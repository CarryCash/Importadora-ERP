import { RateLimiter } from './http-security';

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
