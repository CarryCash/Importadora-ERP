'use strict';

/*
 * Datáfono integrado (D67). El agente cobra en el datáfono de la caja lo que el servidor le dice
 * (monto y datáfono los pide al ERP con su firma; el navegador solo pasa el id del cobro) y le
 * devuelve la respuesta firmada. Cada proveedor es un «driver» con la misma forma:
 *
 *   sale({ intent, terminal, signal })          → resultado del cobro
 *   void({ intent, parent, terminal, signal })  → resultado de la anulación o el reverso
 *   lastTransaction({ intent, terminal })       → resultado ya conocido de ese cobro, o null si el
 *                                                 datáfono no lo registró (no se cobró)
 *
 * Resultado: { status: approved|declined|cancelled|error, response_code, response_message,
 *   authorization_code, reference, batch, card_brand, card_last4, card_type, cvm, acquirer,
 *   amount, receipt_lines[] }. El número completo de la tarjeta nunca sale del datáfono.
 *
 * Drivers:
 *   simulator — solo pruebas. Responde según los centavos del monto (ver SIMULATOR_RULES).
 *   datafast, medianet — la estructura está lista; los mensajes del protocolo se completan con la
 *     documentación técnica que entrega cada adquirente (docs/pos/datafono-integrado.md §8).
 *     Mientras tanto responden con un error claro: nunca aprueban nada.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const JOURNAL_FILE = process.env.POS_AGENT_CARD_JOURNAL || path.join(os.homedir(), '.pos-agent-card.json');

// ─── Diario local: lo que respondió el datáfono, aunque el servidor no lo haya recibido ─────────
function readJournal() {
  try {
    return JSON.parse(fs.readFileSync(JOURNAL_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function writeJournal(entries) {
  fs.writeFileSync(JOURNAL_FILE, JSON.stringify(entries.slice(-200), null, 1), { mode: 0o600 });
}

/** Guarda (o actualiza) la respuesta de un cobro. reported = ya la recibió el servidor. */
function journal(intentId, result, reported) {
  const entries = readJournal().filter((e) => e.intent_id !== intentId);
  entries.push({ intent_id: intentId, result, reported, at: new Date().toISOString() });
  writeJournal(entries);
}

function journaled(intentId) {
  return readJournal().find((e) => e.intent_id === intentId) || null;
}

function unreported() {
  return readJournal().filter((e) => !e.reported);
}

// ─── Simulador ────────────────────────────────────────────────────────────────────────────────
/** Según los centavos del monto. */
const SIMULATOR_RULES = {
  51: 'declined', // rechazada por el banco
  52: 'cancelled', // el cliente canceló en el datáfono
  53: 'no_link', // sin comunicación con el datáfono
  54: 'lost', // aprueba pero la respuesta se pierde (prueba la recuperación)
  55: 'slow', // espera la tarjeta 60 s (prueba el botón Cancelar)
  56: 'signature', // aprueba con firma (banda o chip sin PIN)
};
const BRANDS = ['VISA', 'MASTERCARD', 'DINERS', 'DISCOVER', 'AMEX'];
const pad = (n, size) => String(n).padStart(size, '0');
const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Cancelado en la caja.'), { cancelled: true }));
    });
  });

const simulated = new Map();

function voucher(terminal, intent, r, title) {
  const now = new Date();
  const amount = Number(intent.amount).toFixed(2);
  const lines = [
    '*** SIMULADOR - SIN VALOR ***',
    title,
    `${terminal.label}`,
    `MID ${terminal.merchant_code || 'PRUEBAS'}  TID ${terminal.terminal_code || 'SIM00001'}`,
    `${now.toLocaleDateString('es-EC')} ${now.toLocaleTimeString('es-EC')}`,
    `${r.card_brand} ${r.card_type === 'debit' ? 'DEBITO' : 'CREDITO'} ****${r.card_last4}`,
    `AUT ${r.authorization_code}  REF ${r.reference}  LOTE ${r.batch}`,
    intent.credit_type === 'current' || !intent.months ? 'CORRIENTE' : `DIFERIDO ${intent.months} MESES ${intent.credit_type === 'deferred_no_interest' ? 'SIN' : 'CON'} INTERESES`,
    `MONTO USD ${amount}`,
  ];
  if (r.cvm === 'pin') lines.push('PIN VERIFICADO');
  else if (r.cvm === 'none') lines.push('SIN CONTACTO - NO REQUIERE FIRMA');
  else lines.push('', 'FIRMA: ______________________', 'C.I.: ______________________');
  return lines;
}

const simulator = {
  name: 'Simulador',
  async sale({ intent, terminal, signal }) {
    const cents = Math.round(Number(intent.amount) * 100) % 100;
    const rule = SIMULATOR_RULES[cents];
    if (rule === 'no_link') {
      await wait(800, signal);
      return { status: 'error', response_code: 'NC', response_message: 'Sin comunicación con el datáfono (simulado).', amount: intent.amount };
    }
    await wait(rule === 'slow' ? 60_000 : 2500, signal);
    if (rule === 'declined') return { status: 'declined', response_code: '05', response_message: 'Transacción negada por el banco (simulado).', amount: intent.amount };
    if (rule === 'cancelled') return { status: 'cancelled', response_code: 'CA', response_message: 'El cliente canceló en el datáfono (simulado).', amount: intent.amount };
    const day = new Date();
    const r = {
      status: 'approved',
      response_code: '00',
      response_message: 'Aprobada (simulador)',
      authorization_code: pad(Math.floor(Math.random() * 1e6), 6),
      reference: pad(Math.floor(Math.random() * 1e6), 6),
      batch: `${pad(day.getMonth() + 1, 2)}${pad(day.getDate(), 2)}`,
      card_brand: BRANDS[Math.floor(Math.random() * BRANDS.length)],
      card_last4: pad(Math.floor(Math.random() * 1e4), 4),
      card_type: Math.random() < 0.5 ? 'credit' : 'debit',
      cvm: rule === 'signature' ? 'signature' : Number(intent.amount) >= 50 ? 'pin' : 'none',
      acquirer: 'SIMULADOR',
      amount: intent.amount,
    };
    r.receipt_lines = voucher(terminal, intent, r, 'VENTA');
    simulated.set(intent.id, r);
    if (rule === 'lost') {
      // El datáfono aprobó pero la respuesta no llegó a la caja: la recuperación la encuentra.
      throw Object.assign(new Error('Se perdió la respuesta del datáfono (simulado).'), { lost: true });
    }
    return r;
  },
  async void({ intent, parent, terminal, signal }) {
    await wait(1500, signal);
    const r = {
      status: 'approved',
      response_code: '00',
      response_message: 'Anulación aprobada (simulador)',
      authorization_code: pad(Math.floor(Math.random() * 1e6), 6),
      reference: parent.reference,
      batch: parent.batch,
      card_brand: parent.card_brand,
      card_last4: parent.card_last4,
      card_type: parent.card_type,
      cvm: 'none',
      acquirer: 'SIMULADOR',
      amount: intent.amount,
    };
    r.receipt_lines = voucher(terminal, intent, r, 'ANULACION');
    simulated.set(intent.id, r);
    return r;
  },
  async lastTransaction({ intent }) {
    return simulated.get(intent.id) || null;
  },
};

// ─── Datafast y Medianet ──────────────────────────────────────────────────────────────────────
function pendingProtocol(name) {
  const message = `El protocolo de ${name} todavía no está integrado: falta la documentación técnica del adquirente (docs/pos/datafono-integrado.md §8). Usa el registro manual con clave de supervisor.`;
  return {
    name,
    async sale() {
      return { status: 'error', response_code: 'NI', response_message: message };
    },
    async void() {
      return { status: 'error', response_code: 'NI', response_message: message };
    },
    async lastTransaction() {
      // Sin protocolo no se puede preguntar: «no se sabe» (el ERP lo deja para revisar, no lo da por cobrado).
      return undefined;
    },
  };
}

const DRIVERS = {
  simulator,
  datafast: pendingProtocol('Datafast'),
  medianet: pendingProtocol('Medianet'),
};

function driverFor(terminal) {
  const driver = DRIVERS[terminal?.provider];
  if (!driver) throw new Error('Proveedor de datáfono desconocido.');
  return driver;
}

module.exports = { driverFor, journal, journaled, unreported, SIMULATOR_RULES };
