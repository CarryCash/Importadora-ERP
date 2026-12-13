import { createHmac } from 'node:crypto';
import { checkUrl, isPrivateAddress, RETRY_DELAYS, signPayload } from './webhooks.service';

describe('D81 · webhooks', () => {
  it('firma HMAC-SHA256 de «momento.cuerpo»', () => {
    const body = '{"a":1}';
    const expected = createHmac('sha256', 'whsec_x').update(`1700000000.${body}`).digest('hex');
    expect(signPayload('whsec_x', 1700000000, body)).toBe(`v1=${expected}`);
    expect(signPayload('whsec_y', 1700000000, body)).not.toBe(`v1=${expected}`);
  });

  it('reconoce la red interna, el equipo local y los metadatos de la nube', () => {
    for (const ip of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '172.20.1.1', '192.168.1.10', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.1.2.3']) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '200.105.1.1', '2800:3f0:4005::200e']) expect(isPrivateAddress(ip)).toBe(false);
  });

  it('en producción exige https y bloquea direcciones internas (también por DNS)', async () => {
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(checkUrl('http://tienda.example.com/hook', async () => ['93.184.216.34'])).rejects.toThrow(/https/);
      await expect(checkUrl('https://10.0.0.1/hook')).rejects.toThrow(/red interna/);
      await expect(checkUrl('https://interno.example.com/hook', async () => ['93.184.216.34', '192.168.0.4'])).rejects.toThrow(/red interna/);
      await expect(checkUrl('https://user:pw@tienda.example.com/hook', async () => ['93.184.216.34'])).rejects.toThrow(/usuario/);
      await expect(checkUrl('ftp://tienda.example.com')).rejects.toThrow(/https/);
      expect(await checkUrl('https://tienda.example.com/hook', async () => ['93.184.216.34'])).toBe('https://tienda.example.com/hook');
    } finally {
      process.env.NODE_ENV = env;
    }
  });

  it('reintenta 5 veces en algo más de 7 horas', () => {
    expect(RETRY_DELAYS).toHaveLength(5);
    expect(RETRY_DELAYS.reduce((t, s) => t + s, 0) / 3600).toBeCloseTo(7.35, 2);
  });
});
