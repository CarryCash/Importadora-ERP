'use strict';

/*
 * Balanza por puerto serie (COM en Windows, /dev/ttyUSB* en Linux). Usa el complemento opcional
 * «serialport» (npm install serialport); sin él, la balanza queda desactivada con un aviso claro.
 * La mayoría de balanzas comerciales manda tramas de texto como «ST,GS,+  1.234kg» (continuo) o
 * contesta a un pedido (W, P o ENQ). Se toma la última trama completa.
 */

const LB = 0.45359237;

/**
 * Interpreta la última trama de la balanza. Devuelve el peso en kilos y si está estable,
 * o null si no hay un número. `unit` es la unidad que manda la balanza si la trama no la dice.
 */
function parseWeight(text, unit = 'kg') {
  const frames = String(text ?? '').split(/[\r\n\x02\x03]+/).map((f) => f.trim()).filter(Boolean);
  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i];
    const m = frame.match(/([-+]?)\s*(\d+(?:[.,]\d+)?)\s*(kg|g|lb)?/i);
    if (!m) continue;
    let value = Number(m[2].replace(',', '.'));
    if (!Number.isFinite(value)) continue;
    if (m[1] === '-') value = -value;
    const u = (m[3] || unit).toLowerCase();
    const kg = u === 'g' ? value / 1000 : u === 'lb' ? value * LB : value;
    // «US» (inestable), «?» o «M» (en movimiento) según la marca; «ST» o sin marca: estable.
    const stable = !/\bUS\b|\?|\bM\b|MOTION/i.test(frame);
    return { weight: Math.round(kg * 1000) / 1000, unit: 'kg', stable, raw: frame.slice(0, 60) };
  }
  return null;
}

const REQUESTS = { none: null, W: Buffer.from('W\r'), P: Buffer.from('P\r'), ENQ: Buffer.from([0x05]) };

/** Lee un peso: abre el puerto, pide (si hace falta), escucha hasta 1.5 s y cierra. */
async function readScale(cfg) {
  let SerialPort;
  try {
    ({ SerialPort } = require('serialport'));
  } catch {
    throw new Error('Falta el complemento de balanza: en la carpeta del agente ejecuta «npm install serialport».');
  }
  const port = new SerialPort({ path: cfg.port, baudRate: cfg.baud || 9600, autoOpen: false });
  await new Promise((resolve, reject) => port.open((err) => (err ? reject(new Error(`No se pudo abrir ${cfg.port}: ${err.message}`)) : resolve())));
  try {
    let data = '';
    port.on('data', (chunk) => {
      data += chunk.toString('latin1');
    });
    const request = REQUESTS[cfg.request] ?? null;
    if (request) port.write(request);
    const started = Date.now();
    while (Date.now() - started < 1500) {
      await new Promise((r) => setTimeout(r, 150));
      const parsed = parseWeight(data, cfg.unit);
      if (parsed && parsed.stable && Date.now() - started > 300) return parsed;
    }
    const parsed = parseWeight(data, cfg.unit);
    if (!parsed) throw new Error('La balanza no respondió: revisa el cable, el puerto y la velocidad.');
    return parsed;
  } finally {
    await new Promise((r) => port.close(() => r()));
  }
}

module.exports = { parseWeight, readScale };
