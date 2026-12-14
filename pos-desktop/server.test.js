'use strict';
// Pruebas de la dirección del servidor y del paso de peticiones (D84, D92).  npm test
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { parseAddress, formatAddress, createLocalServer } = require('./server');

test('red del local: IP o nombre de equipo → http', () => {
  assert.deepStrictEqual(parseAddress('192.168.100.99'), { protocol: 'http', host: '192.168.100.99', port: 3002 });
  assert.deepStrictEqual(parseAddress(' 192.168.1.10:4000 '), { protocol: 'http', host: '192.168.1.10', port: 4000 });
  assert.deepStrictEqual(parseAddress('http://servidor:3002/'), { protocol: 'http', host: 'servidor', port: 3002 });
  assert.deepStrictEqual(parseAddress('localhost'), { protocol: 'http', host: 'localhost', port: 3002 });
  assert.deepStrictEqual(parseAddress('oficina.local'), { protocol: 'http', host: 'oficina.local', port: 3002 });
  assert.deepStrictEqual(parseAddress('[::1]:3002'), { protocol: 'http', host: '::1', port: 3002 });
});

test('nube: un nombre con dominio → https (D92)', () => {
  assert.deepStrictEqual(parseAddress('caja.sunegocio.com'), { protocol: 'https', host: 'caja.sunegocio.com', port: 443 });
  assert.deepStrictEqual(parseAddress('HTTPS://Caja.SuNegocio.com/abc'), { protocol: 'https', host: 'caja.sunegocio.com', port: 443 });
  assert.deepStrictEqual(parseAddress('https://caja.sunegocio.com:8443'), { protocol: 'https', host: 'caja.sunegocio.com', port: 8443 });
  // Red privada Tailscale: el nombre del servidor con el puerto de cajas.
  assert.deepStrictEqual(parseAddress('erp.tail1234.ts.net:8443'), { protocol: 'https', host: 'erp.tail1234.ts.net', port: 8443 });
  assert.deepStrictEqual(parseAddress('servidor.lan:3002'), { protocol: 'http', host: 'servidor.lan', port: 3002 });
  // Con http:// escrito a propósito se respeta (por ejemplo un servidor de pruebas).
  assert.deepStrictEqual(parseAddress('http://caja.sunegocio.com'), { protocol: 'http', host: 'caja.sunegocio.com', port: 3002 });
});

test('direcciones no válidas', () => {
  for (const raw of ['', '   ', 'caja sunegocio', 'user@caja.com', '192.168.1.10:0', '192.168.1.10:70000', 'ftp://x']) {
    assert.strictEqual(parseAddress(raw), null, raw);
  }
});

test('se muestra igual que se escribe', () => {
  assert.strictEqual(formatAddress(parseAddress('192.168.100.99')), '192.168.100.99');
  assert.strictEqual(formatAddress(parseAddress('192.168.100.99:4000')), '192.168.100.99:4000');
  assert.strictEqual(formatAddress(parseAddress('caja.sunegocio.com')), 'https://caja.sunegocio.com');
  assert.strictEqual(formatAddress(parseAddress('[::1]:3002')), '[::1]');
  assert.strictEqual(formatAddress(null), '');
  // Lo que se guarda y se vuelve a leer da la misma dirección.
  for (const raw of ['192.168.100.99', 'caja.sunegocio.com', 'https://caja.sunegocio.com:8443', 'erp.tail1234.ts.net:8443']) {
    assert.deepStrictEqual(parseAddress(formatAddress(parseAddress(raw))), parseAddress(raw));
  }
});

/** Un puerto libre de esta computadora. */
async function freePort() {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}

async function start(server, port) {
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return server;
}

test('pasa /api al servidor sin cookies ni encabezados de reenvío', async (t) => {
  let seen = null;
  const upstream = await start(http.createServer((req, res) => {
    seen = { url: req.url, host: req.headers.host, cookie: req.headers.cookie, xff: req.headers['x-forwarded-for'], auth: req.headers.authorization };
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'a=b' });
    res.end('{"ok":true}');
  }), 0);
  t.after(() => upstream.close());
  const target = { protocol: 'http', host: '127.0.0.1', port: upstream.address().port };
  const port = await freePort();
  const local = await start(createLocalServer({ webRoot: __dirname, port, target: () => target }), port);
  t.after(() => local.close());

  const res = await fetch(`http://127.0.0.1:${port}/api/pos/settings?x=1`, {
    headers: { Cookie: 'sesion=1', 'X-Forwarded-For': '1.2.3.4', Authorization: 'Bearer t' },
  });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('set-cookie'), null);
  assert.deepStrictEqual(seen, { url: '/api/pos/settings?x=1', host: `127.0.0.1:${target.port}`, cookie: undefined, xff: undefined, auth: 'Bearer t' });
});

test('sin servidor configurado responde 502 (la caja pasa al modo sin conexión)', async (t) => {
  const port = await freePort();
  const local = await start(createLocalServer({ webRoot: __dirname, port, target: () => null }), port);
  t.after(() => local.close());
  const res = await fetch(`http://127.0.0.1:${port}/api/pos/settings`);
  assert.strictEqual(res.status, 502);
});

test('rechaza otro Host (una página web no puede usar la caja)', async (t) => {
  const port = await freePort();
  const local = await start(createLocalServer({ webRoot: __dirname, port, target: () => null }), port);
  t.after(() => local.close());
  const status = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: '/', headers: { host: `malo.com:${port}` } }, (r) => { r.resume(); resolve(r.statusCode); });
  });
  assert.strictEqual(status, 421);
});
