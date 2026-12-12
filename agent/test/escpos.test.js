'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { render, drawerPulse, wrap, row, encode } = require('../escpos');
const { parseWeight } = require('../scale');

test('tildes, eñe y signos en PC858', () => {
  assert.deepEqual(encode('ñÑáé¿¡€'), [0xa4, 0xa5, 0xa0, 0x82, 0xa8, 0xad, 0xd5]);
  assert.deepEqual(encode('−→'), [0x2d, 0x2d, 0x3e]);
  assert.deepEqual(encode('漢'), [0x3f]);
});

test('parte el texto por palabras sin pasar el ancho', () => {
  const lines = wrap('Taladro percutor inalámbrico de 20 V con dos baterías', 16);
  assert.ok(lines.every((l) => [...l].length <= 16));
  assert.equal(lines.join(' '), 'Taladro percutor inalámbrico de 20 V con dos baterías');
});

test('fila con el importe alineado a la derecha', () => {
  assert.deepEqual(row('Subtotal', '$10.00', 20), ['Subtotal      $10.00']);
  const long = row('Producto con un nombre muy largo', '$1,234.56', 20);
  assert.ok(long.every((l) => [...l].length <= 20));
  assert.ok(long[long.length - 1].endsWith('$1,234.56'));
});

test('ticket: reinicia, código de página, corte y cajón', () => {
  const buf = render([{ t: 'text', text: 'Hola', align: 'center', bold: true }, { t: 'rule' }, { t: 'row', left: 'TOTAL', right: '$1.00' }], { width: 32, openDrawer: true });
  const bytes = [...buf];
  assert.deepEqual(bytes.slice(0, 5), [0x1b, 0x70, 0, 25, 250]); // cajón primero
  assert.ok(buf.includes(Buffer.from([0x1b, 0x74, 19]))); // PC858
  assert.ok(buf.includes(Buffer.from('-'.repeat(32) + '\n')));
  assert.ok(buf.includes(Buffer.from([0x1d, 0x56, 66, 0]))); // corte
  const noCut = render([{ t: 'text', text: 'x' }], { cut: false, copies: 2 });
  assert.ok(!noCut.includes(Buffer.from([0x1d, 0x56, 66, 0])));
  assert.equal(noCut.toString('latin1').split('\x1b@').length - 1, 2); // dos copias
});

test('pulso del cajón por el pin 2 o 5', () => {
  assert.deepEqual([...drawerPulse(1)], [0x1b, 0x40, 0x1b, 0x70, 1, 25, 250]);
});

test('balanza: tramas comunes', () => {
  assert.deepEqual(parseWeight('ST,GS,+  1.234kg\r\n'), { weight: 1.234, unit: 'kg', stable: true, raw: 'ST,GS,+  1.234kg' });
  assert.equal(parseWeight('US,GS,+  0.900kg').stable, false);
  assert.equal(parseWeight('  0450 g').weight, 0.45);
  assert.equal(parseWeight('2.00 lb').weight, 0.907);
  assert.equal(parseWeight('\x02 1,500\x03', 'kg').weight, 1.5);
  assert.equal(parseWeight('ERROR'), null);
});
