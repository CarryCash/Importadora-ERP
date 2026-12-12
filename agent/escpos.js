'use strict';

/*
 * Traduce un documento de la caja (bloques de texto, filas, líneas) a comandos ESC/POS para
 * ticketeras térmicas de 58 mm (32 columnas) y 80 mm (48 columnas). Sin dependencias.
 *
 * Bloques:
 *   { t: 'text', text, align?: 'left'|'center'|'right', bold? }
 *   { t: 'row', left, right, bold? }       → «Subtotal ........ $10.00»
 *   { t: 'rule' }                          → línea de guiones
 *   { t: 'feed', n? }
 *   { t: 'barcode', value }                → CODE128
 */

const ESC = 0x1b;
const GS = 0x1d;

// Página de códigos PC858 (= PC850 con €): tildes, eñe y signos del castellano.
const CP858 = {
  'Ç': 0x80, 'ü': 0x81, 'é': 0x82, 'â': 0x83, 'ä': 0x84, 'à': 0x85, 'ç': 0x87, 'ê': 0x88, 'ë': 0x89, 'è': 0x8a,
  'ï': 0x8b, 'î': 0x8c, 'ì': 0x8d, 'Ä': 0x8e, 'É': 0x90, 'ô': 0x93, 'ö': 0x94, 'ò': 0x95, 'û': 0x96, 'ù': 0x97,
  'Ö': 0x99, 'Ü': 0x9a, '£': 0x9c, '×': 0x9e, 'á': 0xa0, 'í': 0xa1, 'ó': 0xa2, 'ú': 0xa3, 'ñ': 0xa4, 'Ñ': 0xa5,
  'ª': 0xa6, 'º': 0xa7, '¿': 0xa8, '½': 0xab, '¡': 0xad, '«': 0xae, '»': 0xaf, 'Á': 0xb5, 'Â': 0xb6, 'À': 0xb7,
  '©': 0xb8, '€': 0xd5, 'Ê': 0xd2, 'Í': 0xd6, 'Î': 0xd7, 'Ó': 0xe0, 'Ô': 0xe2, 'Ò': 0xe3, 'Ú': 0xe9, '°': 0xf8,
  '·': 0xfa, '±': 0xf1,
};
// Lo que no existe en PC858 se cambia por su equivalente simple.
const SIMPLE = { '−': '-', '–': '-', '—': '-', '→': '->', '←': '<-', '“': '"', '”': '"', '‘': "'", '’': "'", '…': '...', ' ': ' ', ' ': ' ', '✓': 'v', '•': '*' };

function encode(text) {
  const bytes = [];
  for (const raw of String(text ?? '')) {
    const ch = SIMPLE[raw] ?? raw;
    if (ch.length > 1) {
      for (const c of ch) bytes.push(c.charCodeAt(0));
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code < 0x7f) bytes.push(code);
    else if (CP858[ch] !== undefined) bytes.push(CP858[ch]);
    else if (ch === '\n') bytes.push(0x0a);
    else bytes.push(0x3f); // ?
  }
  return bytes;
}

/** Largo visible (cada carácter ocupa una columna en la fuente A). */
const len = (s) => [...String(s ?? '')].length;

/** Parte un texto en líneas de hasta `width` columnas, por palabras. */
function wrap(text, width) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ');
  const lines = [];
  let line = '';
  for (let word of words) {
    while (len(word) > width) {
      if (line) {
        lines.push(line);
        line = '';
      }
      lines.push([...word].slice(0, width).join(''));
      word = [...word].slice(width).join('');
    }
    if (!line) line = word;
    else if (len(line) + 1 + len(word) <= width) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}

/** Fila de dos columnas: el texto de la izquierda se parte si no cabe; el importe va a la derecha. */
function row(left, right, width) {
  const r = String(right ?? '');
  const room = Math.max(width - len(r) - 1, 8);
  const lines = wrap(left, room);
  const last = lines.pop() ?? '';
  const out = [...lines];
  if (len(last) + 1 + len(r) <= width) out.push(last + ' '.repeat(width - len(last) - len(r)) + r);
  else out.push(last, ' '.repeat(Math.max(width - len(r), 0)) + r);
  return out;
}

/**
 * Documento → bytes ESC/POS.
 * opts: width (32 o 48), cut, openDrawer, drawerPin (0 o 1), copies (1 a 3).
 */
function render(blocks, opts = {}) {
  const width = opts.width === 32 ? 32 : 48;
  const copies = Math.min(Math.max(Number(opts.copies) || 1, 1), 3);
  const out = [];
  const push = (...b) => out.push(...b);
  const align = (a) => push(ESC, 0x61, a === 'center' ? 1 : a === 'right' ? 2 : 0);
  const bold = (on) => push(ESC, 0x45, on ? 1 : 0);
  const line = (text) => push(...encode(text), 0x0a);

  if (opts.openDrawer) push(ESC, 0x70, opts.drawerPin === 1 ? 1 : 0, 25, 250);
  for (let copy = 0; copy < copies; copy++) {
    push(ESC, 0x40); // reinicia
    push(ESC, 0x74, 19); // PC858
    for (const b of Array.isArray(blocks) ? blocks : []) {
      if (!b || typeof b !== 'object') continue;
      if (b.t === 'rule') {
        align('left');
        line('-'.repeat(width));
      } else if (b.t === 'feed') {
        push(ESC, 0x64, Math.min(Math.max(Number(b.n) || 1, 1), 10));
      } else if (b.t === 'row') {
        align('left');
        bold(Boolean(b.bold));
        for (const l of row(b.left, b.right, width)) line(l);
        bold(false);
      } else if (b.t === 'barcode') {
        const data = String(b.value ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 40);
        if (!data) continue;
        align('center');
        push(GS, 0x68, 60, GS, 0x77, 2, GS, 0x48, 2); // alto, ancho, texto debajo
        push(GS, 0x6b, 73, data.length + 2, 0x7b, 0x42, ...encode(data)); // CODE128 juego B
        push(0x0a);
      } else {
        align(b.align);
        bold(Boolean(b.bold));
        for (const l of wrap(b.text, width)) line(l);
        bold(false);
      }
    }
    align('left');
    push(ESC, 0x64, 4); // avanza para cortar
    if (opts.cut !== false) push(GS, 0x56, 66, 0); // corte parcial
  }
  return Buffer.from(out);
}

/** Solo abrir el cajón (pulso por el conector RJ11 de la impresora). */
const drawerPulse = (pin = 0) => Buffer.from([ESC, 0x40, ESC, 0x70, pin === 1 ? 1 : 0, 25, 250]);

module.exports = { render, drawerPulse, wrap, row, encode };
