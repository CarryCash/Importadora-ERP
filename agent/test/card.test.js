'use strict';

// Simulador del datáfono (D67): node --test test/card.test.js
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');

process.env.POS_AGENT_CARD_JOURNAL = path.join(os.tmpdir(), `pos-agent-card-test-${process.pid}.json`);
const card = require('../card');

const terminal = { key: 'SIM1', label: 'Simulador', provider: 'simulator', merchant_code: '', terminal_code: '' };
const intent = (amount, id = `i-${amount}`) => ({ id, amount, credit_type: 'current', months: 0 });
const sim = card.driverFor(terminal);

test('aprueba y no devuelve el número completo', async () => {
  const r = await sim.sale({ intent: intent(10), terminal });
  assert.equal(r.status, 'approved');
  assert.match(r.card_last4, /^\d{4}$/);
  assert.ok(r.authorization_code);
  assert.ok(!r.receipt_lines.some((l) => /\d{13,19}/.test(l)));
});

test('rechazo y cancelación por los centavos', async () => {
  assert.equal((await sim.sale({ intent: intent(10.51), terminal })).status, 'declined');
  assert.equal((await sim.sale({ intent: intent(10.52), terminal })).status, 'cancelled');
});

test('respuesta perdida: la recuperación encuentra la aprobación', async () => {
  const i = intent(10.54, 'lost-1');
  await assert.rejects(sim.sale({ intent: i, terminal }), (e) => e.lost === true);
  const found = await sim.lastTransaction({ intent: i, terminal });
  assert.equal(found.status, 'approved');
  assert.equal(await sim.lastTransaction({ intent: intent(1, 'nunca'), terminal }), null);
});

test('cancelar desde la caja corta la espera', async () => {
  const controller = new AbortController();
  const p = sim.sale({ intent: intent(10.55), terminal, signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(p, (e) => e.cancelled === true);
});

test('Datafast y Medianet sin protocolo nunca aprueban', async () => {
  for (const provider of ['datafast', 'medianet']) {
    const r = await card.driverFor({ provider }).sale({ intent: intent(5), terminal });
    assert.equal(r.status, 'error');
  }
});

test('diario: lo no informado queda pendiente', () => {
  card.journal('x1', { status: 'approved' }, false);
  assert.ok(card.unreported().some((e) => e.intent_id === 'x1'));
  card.journal('x1', { status: 'approved' }, true);
  assert.ok(!card.unreported().some((e) => e.intent_id === 'x1'));
});
