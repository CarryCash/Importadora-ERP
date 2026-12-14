'use strict';
/*
 * Servidor interno de la aplicación «Caja» (D84).
 *
 * Sirve la pantalla del POS (compilada en frontend/pos-app/out) en http://127.0.0.1:<puerto> y pasa
 * /api y /uploads al servidor: el de la oficina (puerto de cajas, 3002) o, desde D92, el de la nube por
 * HTTPS (por ejemplo https://erp.tail1234.ts.net:8443 en la red privada), revisando su certificado. Solo escucha en esta computadora.
 * Al ser 127.0.0.1, el navegador de la app lo trata como origen seguro (números de venta, modo sin
 * conexión cifrado), sin certificados.
 */
const http = require('http');
const https = require('https');
const net = require('net');

const OFFICE_PORT = 3002;

/**
 * Dirección que escribe la cajera → { protocol, host, port }.
 * - «192.168.1.10», «192.168.1.10:3002», «http://servidor:3002» o «localhost»: red del local, http, puerto 3002.
 * - Un nombre con dominio: servidor en la nube por HTTPS (D92), por ejemplo «erp.tail1234.ts.net:8443»
 *   (red privada Tailscale) o «caja.sunegocio.com» (puerto 443). Con «http://» escrito se respeta.
 */
function parseAddress(raw) {
  const original = String(raw || '').trim();
  const scheme = /^(https?):\/\//i.exec(original)?.[1]?.toLowerCase();
  const text = original.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const match = /^([a-z0-9.-]+|\[[0-9a-f:]+\])(?::(\d{1,5}))?$/i.exec(text);
  if (!match) return null;
  const host = match[1].replace(/^\[|\]$/g, '').toLowerCase();
  const local = net.isIP(host) !== 0 || host === 'localhost' || !host.includes('.') || /\.(local|lan|home|internal)$/.test(host);
  const protocol = scheme ?? (local ? 'http' : 'https');
  const port = match[2] ? Number(match[2]) : protocol === 'https' ? 443 : OFFICE_PORT;
  if (port < 1 || port > 65535) return null;
  return { protocol, host, port };
}

/** Para mostrarla en la pantalla de configuración. */
function formatAddress(address) {
  if (!address) return '';
  const host = net.isIP(address.host) === 6 ? `[${address.host}]` : address.host;
  if (address.protocol === 'https') return `https://${host}${address.port === 443 ? '' : `:${address.port}`}`;
  return `${host}${address.port === OFFICE_PORT ? '' : `:${address.port}`}`;
}

const clientFor = (server) => (server.protocol === 'https' ? https : http);
const hostHeader = (server) => {
  const host = net.isIP(server.host) === 6 ? `[${server.host}]` : server.host;
  const defaultPort = server.protocol === 'https' ? 443 : 80;
  return server.port === defaultPort ? host : `${host}:${server.port}`;
};
const fs = require('fs');
const path = require('path');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.webp': 'image/webp',
};
// Cabeceras que no se reenvían entre conexiones.
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'origin', 'referer', 'cookie']);

function staticFile(webRoot, urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.includes('\0')) return null;
  const candidates = rel.endsWith('/') ? [rel + 'index.html'] : [rel, rel + '/index.html', rel + '.html'];
  for (const candidate of candidates) {
    const full = path.resolve(webRoot, '.' + candidate);
    if (full !== webRoot && !full.startsWith(webRoot + path.sep)) return null; // fuera de la carpeta
    try { if (fs.statSync(full).isFile()) return full; } catch { /* sigue */ }
  }
  return null;
}

/**
 * @param {{ webRoot: string, port: number, target: () => ({ protocol?: 'http' | 'https', host: string, port: number } | null) }} options
 */
function createLocalServer({ webRoot, port, target }) {
  const root = path.resolve(webRoot);
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  return http.createServer((req, res) => {
    // Evita que una página web cualquiera use este servidor cambiando su DNS hacia 127.0.0.1.
    if (!allowedHosts.has(String(req.headers.host || '').toLowerCase())) { res.writeHead(421); return res.end(); }
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return proxy(req, res, url, target());

    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    const file = staticFile(root, url.pathname) || path.join(root, '404.html');
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const immutable = url.pathname.startsWith('/_next/static/');
    res.writeHead(fs.existsSync(file) && file !== path.join(root, '404.html') ? 200 : 404, {
      'Content-Type': type,
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'no-referrer',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.end()).pipe(res);
  });
}

function proxy(req, res, url, server) {
  const unreachable = (message) => {
    if (res.headersSent) return res.destroy();
    // 502: la caja lo entiende como «sin servidor» y puede pasar al modo sin conexión.
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ statusCode: 502, message }));
  };
  if (!server) return unreachable('La caja no tiene configurado el servidor.');
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) if (!HOP.has(key.toLowerCase()) && value !== undefined) headers[key] = value;
  headers.host = hostHeader(server);
  const upstream = clientFor(server).request(
    { host: server.host, port: server.port, servername: net.isIP(server.host) ? undefined : server.host, method: req.method, path: url.pathname + url.search, headers, timeout: 30000 },
    (answer) => {
      const out = {};
      for (const [key, value] of Object.entries(answer.headers)) if (!HOP.has(key.toLowerCase()) && key.toLowerCase() !== 'set-cookie' && value !== undefined) out[key] = value;
      res.writeHead(answer.statusCode || 502, out);
      answer.pipe(res);
    },
  );
  upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
  upstream.on('error', () => unreachable('No hay conexión con el servidor.'));
  req.pipe(upstream);
}

/** Comprueba que en esa dirección responde la entrada de cajas del ERP. */
function probeServer(server) {
  return new Promise((resolve) => {
    const options = { host: server.host, port: server.port, method: 'GET', path: '/api/pos/settings', timeout: 8000, headers: { host: hostHeader(server) } };
    if (server.protocol === 'https' && !net.isIP(server.host)) options.servername = server.host;
    const req = clientFor(server).request(options, (answer) => {
      answer.resume();
      // Sin sesión el ERP responde 401: significa que es el servidor correcto.
      resolve(answer.statusCode === 401 || answer.statusCode === 200 ? { ok: true } : { ok: false, message: `El equipo respondió con el código ${answer.statusCode}. ¿Es el servidor del ERP?` });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (error) => {
      const code = String(error && error.code || '');
      if (server.protocol === 'https' && /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code)) {
        return resolve({ ok: false, message: 'El certificado de seguridad (HTTPS) del servidor no es válido. Revise la dirección; si es correcta, el servidor debe renovar su certificado.' });
      }
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
        return resolve({ ok: false, message: 'No se encontró esa dirección. Revise que esté bien escrita y que haya internet.' });
      }
      resolve({ ok: false, message: server.protocol === 'https'
        ? 'No se pudo conectar con el servidor. Revise la dirección y la conexión a internet.'
        : 'No se pudo conectar. Revisa la dirección, que el servidor esté prendido y que estén en la misma red.' });
    });
    req.end();
  });
}

module.exports = { createLocalServer, probeServer, staticFile, parseAddress, formatAddress };
