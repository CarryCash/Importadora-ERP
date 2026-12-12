#!/usr/bin/env node
'use strict';

/*
 * Agente local del POS (D62). Corre en la PC de cada caja y atiende solo en 127.0.0.1:
 *   - Imprime los tickets en la ticketera (ESC/POS) por red (puerto 9100), impresora compartida de
 *     Windows (\\PC\Ticketera) o puerto (/dev/usb/lp0, COM3, LPT1). Corta el papel.
 *   - Abre el cajón (pulso por la impresora).
 *   - Lee la balanza por puerto serie (complemento opcional «serialport»).
 *   - Cobra con el datáfono integrado de la caja (D67, card.js): Datafast, Medianet o el simulador.
 * Seguridad: se vincula a una caja con un código de un solo uso del ERP; solo acepta pedidos del
 * navegador de la caja con un pase firmado por el servidor y desde los orígenes del ERP.
 * Uso:
 *   node pos-agent.js vincular --servidor https://erp.miempresa.com --codigo ABCDE23456
 *   node pos-agent.js            (arranca; dejarlo como tarea al iniciar sesión, ver README)
 *   node pos-agent.js probar     (imprime una página de prueba)
 * Requiere Node.js 18 o superior.
 */

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { render, drawerPulse } = require('./escpos');
const { readScale } = require('./scale');
const card = require('./card');

const VERSION = '1.1.0';
const CONFIG_FILE = process.env.POS_AGENT_CONFIG || path.join(os.homedir(), '.pos-agent.json');
const status = { printer: 'sin usar', printer_error: null, scale: 'sin usar', scale_error: null, card: 'sin usar', card_error: null, started_at: new Date().toISOString() };

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function saveState(state) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
}

const sign = (secret, message) => crypto.createHmac('sha256', secret).update(message).digest('hex');

function same(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function arg(name, alias) {
  const i = process.argv.findIndex((a) => a === `--${name}` || a === `--${alias}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

// ─── Vinculación y avisos al servidor ─────────────────────────────────────
async function pair() {
  const server = String(arg('servidor', 'server') || '').replace(/\/+$/, '');
  const code = arg('codigo', 'code');
  if (!/^https?:\/\//.test(server) || !code) {
    console.error('Uso: node pos-agent.js vincular --servidor https://erp.miempresa.com --codigo ABCDE23456');
    process.exit(1);
  }
  const res = await fetch(`${server}/api/pos/devices/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, hostname: os.hostname(), version: VERSION }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`No se pudo vincular: ${body.message || res.status}`);
    process.exit(1);
  }
  saveState({ server, device_id: body.device_id, secret: body.secret, terminal: body.terminal, config: body.config, allowed_origins: body.allowed_origins });
  console.log(`Vinculado a la caja ${body.terminal.code} (${body.terminal.name}). Ahora arranca el agente: node pos-agent.js`);
}

async function heartbeat(state) {
  const ts = Math.floor(Date.now() / 1000);
  try {
    const res = await fetch(`${state.server}/api/pos/devices/heartbeat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-device-signature': `${state.device_id}.${ts}.${sign(state.secret, `${state.device_id}.${ts}`)}` },
      body: JSON.stringify({ version: VERSION, hostname: os.hostname(), status }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return log('Aviso rechazado:', body.message || res.status);
    const portChanged = body.config.agent_port !== state.config.agent_port;
    Object.assign(state, { config: body.config, terminal: body.terminal, allowed_origins: body.allowed_origins });
    saveState(state);
    if (portChanged) log('Cambió el puerto del agente: reinícialo para usar el nuevo.');
    // Respuestas del datáfono que el servidor aún no recibió (se cortó la red a mitad del cobro).
    for (const entry of card.unreported()) {
      await reportCard(state, entry.intent_id, entry.result).catch(() => undefined);
    }
  } catch (error) {
    log('Sin conexión con el servidor:', error.message);
  }
}

// ─── Impresora ────────────────────────────────────────────────────────────
function send(printer, data) {
  if (printer.mode === 'network') {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host: printer.host, port: printer.port || 9100 });
      socket.setTimeout(8000);
      socket.on('connect', () => socket.end(data));
      socket.on('close', (hadError) => (hadError ? null : resolve()));
      socket.on('timeout', () => {
        socket.destroy();
        reject(new Error(`La impresora ${printer.host}:${printer.port} no responde.`));
      });
      socket.on('error', (err) => reject(new Error(`Impresora de red: ${err.message}`)));
    });
  }
  if (printer.mode === 'windows') return fs.promises.writeFile(printer.share, data);
  if (printer.mode === 'device') {
    const target = /^COM\d+$/i.test(printer.path) || /^LPT\d$/i.test(printer.path) ? `\\\\.\\${printer.path.toUpperCase()}` : printer.path;
    return fs.promises.writeFile(target, data);
  }
  return Promise.reject(new Error('La caja imprime por el navegador: configura la impresora en el ERP (Cajas → Dispositivos).'));
}

async function print(state, job) {
  const cfg = state.config;
  const data = render(job.blocks, {
    width: cfg.paper_width === 58 ? 32 : 48,
    cut: cfg.printer.cut !== false,
    copies: job.copies || 1,
    openDrawer: Boolean(job.open_drawer && cfg.drawer.enabled),
    drawerPin: cfg.drawer.pin,
  });
  try {
    await send(cfg.printer, data);
    status.printer = 'ok';
    status.printer_error = null;
  } catch (error) {
    status.printer = 'error';
    status.printer_error = error.message;
    throw error;
  }
}

async function openDrawer(state) {
  const cfg = state.config;
  if (!cfg.drawer.enabled) throw new Error('El cajón no está activado para esta caja (Cajas → Dispositivos).');
  await send(cfg.printer, drawerPulse(cfg.drawer.pin));
}

// ─── Datáfono (D67) ───────────────────────────────────────────────────────
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const charging = new Map(); // id del cobro → AbortController (para cancelar desde la caja)

/** Firma atada al contenido: «id.hora.hmac(id.hora.sha256(cuerpo))». */
function signBody(state, raw) {
  const ts = Math.floor(Date.now() / 1000);
  const digest = crypto.createHash('sha256').update(raw).digest('hex');
  return `${state.device_id}.${ts}.${sign(state.secret, `${state.device_id}.${ts}.${digest}`)}`;
}

async function serverCall(state, method, route, payload) {
  const raw = payload === undefined ? `GET ${route}` : JSON.stringify(payload);
  const res = await fetch(`${state.server}${route}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-device-signature': signBody(state, raw) },
    ...(payload === undefined ? {} : { body: raw }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.message || `El servidor respondió ${res.status}.`), { status: res.status });
  return body;
}

/** Pide al servidor el cobro: monto, datáfono y (en anulaciones) el cobro original. */
function fetchIntent(state, id) {
  return serverCall(state, 'GET', `/api/pos/card/agent/intents/${id}`);
}

/** Envía la respuesta del datáfono al servidor y la marca como recibida en el diario. */
async function reportCard(state, id, result) {
  const provider = result.provider;
  const view = await serverCall(state, 'POST', `/api/pos/card/agent/intents/${id}/result`, { ...result, intent_id: id, provider });
  card.journal(id, result, true);
  return view;
}

async function runCard(state, id, operation) {
  if (!UUID.test(String(id))) throw Object.assign(new Error('Cobro no válido.'), { code: 400 });
  const info = await fetchIntent(state, id);
  if (info.done) return info.intent;
  // El datáfono y el monto vienen del servidor (no del navegador).
  const terminal = info.terminal;
  const driver = card.driverFor(terminal);
  if ([...charging.keys()].length) throw Object.assign(new Error('El datáfono está ocupado con otro cobro: espera o cancélalo.'), { code: 409 });
  const controller = new AbortController();
  charging.set(id, controller);
  let result;
  try {
    result =
      operation === 'void'
        ? await driver.void({ intent: info.intent, parent: info.parent, terminal, signal: controller.signal })
        : await driver.sale({ intent: info.intent, terminal, signal: controller.signal });
  } catch (error) {
    if (error.cancelled) result = { status: 'cancelled', response_code: 'CC', response_message: 'Cancelado desde la caja.' };
    else if (error.lost) result = { status: 'unknown', response_code: 'NR', response_message: error.message };
    else result = { status: 'error', response_code: 'ER', response_message: error.message };
  } finally {
    charging.delete(id);
  }
  result = { amount: info.intent.amount, ...result, provider: terminal.provider };
  Object.assign(status, result.status === 'error' ? { card: 'error', card_error: result.response_message } : { card: 'ok', card_error: null });
  card.journal(id, result, false);
  log(`Datáfono ${terminal.key} ${operation} ${info.intent.amount}: ${result.status} ${result.response_message || ''}`);
  try {
    return await reportCard(state, id, result);
  } catch (error) {
    // La respuesta queda en el diario y se reenvía en el próximo aviso o con «Consultar».
    throw Object.assign(new Error(`El datáfono respondió «${result.status}», pero no se pudo avisar al servidor (${error.message}). Usa «Consultar de nuevo».`), { code: 502 });
  }
}

/** Recupera un cobro sin respuesta: primero el diario local, luego el propio datáfono. */
async function recoverCard(state, id) {
  if (!UUID.test(String(id))) throw Object.assign(new Error('Cobro no válido.'), { code: 400 });
  const info = await fetchIntent(state, id);
  if (info.done && info.intent.status !== 'unknown') return info.intent;
  const saved = card.journaled(id);
  if (saved && saved.result.status !== 'unknown') return reportCard(state, id, saved.result);
  const driver = card.driverFor(info.terminal);
  const found = await driver.lastTransaction({ intent: info.intent, parent: info.parent, terminal: info.terminal });
  if (found === undefined) {
    throw Object.assign(new Error('No se pudo confirmar con el datáfono si el cobro pasó: revisa el último voucher del datáfono antes de volver a cobrar.'), { code: 409 });
  }
  const result = found
    ? { amount: info.intent.amount, ...found, provider: info.terminal.provider }
    : { status: 'cancelled', response_code: 'NF', response_message: 'El datáfono no registró ese cobro.', amount: info.intent.amount, provider: info.terminal.provider };
  card.journal(id, result, false);
  return reportCard(state, id, result);
}

// ─── Servidor local ───────────────────────────────────────────────────────
function serve(state) {
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    const allowed = !origin || (state.allowed_origins || []).includes(origin);
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      ...(origin && allowed
        ? {
            'access-control-allow-origin': origin,
            'access-control-allow-headers': 'content-type, x-agent-ticket',
            'access-control-allow-methods': 'GET, POST, OPTIONS',
            // Chrome pide este permiso para que una página web hable con 127.0.0.1.
            'access-control-allow-private-network': 'true',
            vary: 'Origin',
          }
        : {}),
    };
    const reply = (code, body) => {
      res.writeHead(code, headers);
      res.end(JSON.stringify(body));
    };
    if (!allowed) return reply(403, { message: 'Origen no permitido.' });
    if (req.method === 'OPTIONS') return reply(204, {});
    const url = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/status') {
      return reply(200, {
        agent: 'pos-agent',
        version: VERSION,
        terminal: state.terminal?.code ?? null,
        printer: state.config.printer.mode,
        drawer: state.config.drawer.enabled,
        scale: state.config.scale.enabled,
        card_terminals: (state.config.card_terminals || []).filter((t) => t.enabled).length,
        status,
      });
    }

    // Todo lo demás exige el pase que el servidor firmó para esta caja.
    const [id, exp, mac] = String(req.headers['x-agent-ticket'] || '').split('.');
    if (id !== state.device_id || !(Number(exp) > Date.now() / 1000) || !mac || !same(sign(state.secret, `${id}.${exp}`), mac)) {
      return reply(401, { message: 'Pase de la caja no válido o vencido: recarga el POS.' });
    }

    let body = {};
    if (req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 512 * 1024) return reply(413, { message: 'Documento demasiado grande.' });
      }
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return reply(400, { message: 'JSON no válido.' });
      }
    }
    try {
      if (req.method === 'POST' && url.pathname === '/print') {
        await print(state, body);
        return reply(200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/drawer') {
        await openDrawer(state);
        return reply(200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/scale') {
        if (!state.config.scale.enabled) return reply(409, { message: 'La balanza no está activada para esta caja.' });
        try {
          const weight = await readScale(state.config.scale);
          Object.assign(status, { scale: 'ok', scale_error: null });
          return reply(200, weight);
        } catch (error) {
          Object.assign(status, { scale: 'error', scale_error: error.message });
          throw error;
        }
      }
      if (req.method === 'GET' && url.pathname === '/card/terminals') {
        return reply(200, (state.config.card_terminals || []).filter((t) => t.enabled).map((t) => ({ key: t.key, label: t.label, provider: t.provider, environment: t.environment })));
      }
      if (req.method === 'POST' && url.pathname === '/card/sale') return reply(200, await runCard(state, body.intent_id, 'sale'));
      if (req.method === 'POST' && url.pathname === '/card/void') return reply(200, await runCard(state, body.intent_id, 'void'));
      if (req.method === 'POST' && url.pathname === '/card/recover') return reply(200, await recoverCard(state, body.intent_id));
      if (req.method === 'POST' && url.pathname === '/card/cancel') {
        const controller = charging.get(String(body.intent_id));
        if (controller) controller.abort();
        return reply(200, { cancelled: Boolean(controller) });
      }
      return reply(404, { message: 'Ruta no encontrada.' });
    } catch (error) {
      log('Error:', error.message);
      return reply(error.code && error.code >= 400 && error.code < 600 ? error.code : 502, { message: error.message });
    }
  });
  const port = state.config.agent_port || 17800;
  server.listen(port, '127.0.0.1', () => log(`Agente ${VERSION} de la caja ${state.terminal?.code} escuchando en http://127.0.0.1:${port}`));
  server.on('error', (err) => {
    console.error(`No se pudo usar el puerto ${port}: ${err.message}`);
    process.exit(1);
  });
}

async function main() {
  const command = process.argv[2];
  if (command === 'vincular' || command === 'pair') return pair();
  const state = loadState();
  if (!state?.device_id) {
    console.error('El agente no está vinculado. Genera un código en el ERP (Cajas → Dispositivos) y ejecuta:');
    console.error('  node pos-agent.js vincular --servidor https://erp.miempresa.com --codigo ABCDE23456');
    process.exit(1);
  }
  await heartbeat(state);
  if (command === 'probar' || command === 'test') {
    await print(state, {
      blocks: [
        { t: 'text', text: 'PRUEBA DE IMPRESIÓN', align: 'center', bold: true },
        { t: 'text', text: `Caja ${state.terminal?.code ?? ''} · ${os.hostname()}`, align: 'center' },
        { t: 'rule' },
        { t: 'row', left: 'Tildes y eñe: áéíóú ñÑ ¿¡', right: '$1.00' },
        { t: 'row', left: 'TOTAL', right: '$1.00', bold: true },
        { t: 'barcode', value: 'PRUEBA-001' },
      ],
    });
    return log('Página de prueba enviada.');
  }
  serve(state);
  setInterval(() => void heartbeat(state), 60_000);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
