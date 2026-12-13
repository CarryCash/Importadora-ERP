'use strict';
/*
 * Servidor interno de la aplicación «Caja» (D84).
 *
 * Sirve la pantalla del POS (compilada en frontend/pos-app/out) en http://127.0.0.1:<puerto> y pasa
 * /api y /uploads al servidor de la oficina (puerto de cajas, 3002). Solo escucha en esta computadora.
 * Al ser 127.0.0.1, el navegador de la app lo trata como origen seguro (números de venta, modo sin
 * conexión cifrado), sin certificados.
 */
const http = require('http');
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
 * @param {{ webRoot: string, port: number, target: () => ({ host: string, port: number } | null) }} options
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
  if (!server) return unreachable('La caja no tiene configurado el servidor de la oficina.');
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) if (!HOP.has(key.toLowerCase()) && value !== undefined) headers[key] = value;
  headers.host = `${server.host}:${server.port}`;
  const upstream = http.request(
    { host: server.host, port: server.port, method: req.method, path: url.pathname + url.search, headers, timeout: 30000 },
    (answer) => {
      const out = {};
      for (const [key, value] of Object.entries(answer.headers)) if (!HOP.has(key.toLowerCase()) && key.toLowerCase() !== 'set-cookie' && value !== undefined) out[key] = value;
      res.writeHead(answer.statusCode || 502, out);
      answer.pipe(res);
    },
  );
  upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
  upstream.on('error', () => unreachable('No hay conexión con el servidor de la oficina.'));
  req.pipe(upstream);
}

/** Comprueba que en esa dirección responde el puerto de cajas del ERP. */
function probeServer(host, port) {
  return new Promise((resolve) => {
    const req = http.request({ host, port, method: 'GET', path: '/api/pos/settings', timeout: 5000 }, (answer) => {
      answer.resume();
      // Sin sesión el ERP responde 401: significa que es el servidor correcto.
      resolve(answer.statusCode === 401 || answer.statusCode === 200 ? { ok: true } : { ok: false, message: `El equipo respondió con el código ${answer.statusCode}. ¿Es el servidor del ERP?` });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ ok: false, message: 'No se pudo conectar. Revisa la dirección, que el servidor esté prendido y que estén en la misma red.' }));
    req.end();
  });
}

module.exports = { createLocalServer, probeServer, staticFile };
