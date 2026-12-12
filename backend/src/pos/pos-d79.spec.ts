import { BadRequestException } from '@nestjs/common';
import { defaultShortcuts, effectiveShortcuts, normalizeShortcut, validateShortcuts } from './pos-shortcuts';
import { cleanPriority } from './pos-policy.service';
import { listRank } from '../products/price-engine';
import { marginOnCost, requiredMargin } from './pos-margin';
import { matchRoute, type CardRoute } from './pos-config.service';
import { diffChanges, moduleOf } from '../config-history/config-history.service';
import { PosOfflineService } from './pos-offline.service';

describe('D79 · atajos de teclado', () => {
  it('normaliza y rechaza teclas que no sirven', () => {
    expect(normalizeShortcut('ctrl + D')).toBe('Ctrl+d');
    expect(normalizeShortcut('shift+f4')).toBe('Shift+F4');
    expect(normalizeShortcut('F12')).toBe('F12');
    expect(normalizeShortcut('d')).toBeNull(); // se escribiría en el buscador
    expect(normalizeShortcut('Shift+d')).toBeNull();
    expect(normalizeShortcut('F13')).toBeNull();
  });

  it('guarda solo lo que cambia y no deja teclas repetidas ni reservadas', () => {
    const base = defaultShortcuts();
    expect(validateShortcuts({ charge: 'F9', search: 'F6' }, base)).toEqual({ search: 'F6' });
    expect(() => validateShortcuts({ search: 'F9' }, base)).toThrow(BadRequestException);
    expect(() => validateShortcuts({ search: 'F5' }, base)).toThrow(/navegador/);
    expect(() => validateShortcuts({ nada: 'F6' }, base)).toThrow(/no existe/);
  });

  it('la caja pisa a la empresa y la empresa a la fábrica', () => {
    const eff = effectiveShortcuts({ charge: 'F6' }, { charge: 'F11x', search: 'Ctrl+b' });
    expect(eff.charge).toBe('F6'); // la de la caja no es válida: queda la de la empresa
    expect(eff.search).toBe('Ctrl+b');
    expect(eff.help).toBe('F1');
  });
});

describe('D79 · orden de precios y margen mínimo', () => {
  it('ordena las listas según la empresa', () => {
    const priority = cleanPriority(['branch', 'customer', 'assigned', 'segment']);
    expect(listRank({ is_branch: true }, priority)).toBe(1);
    expect(listRank({ is_customer: true }, priority)).toBe(2);
    expect(listRank({ is_customer: true, is_branch: true }, priority)).toBe(1);
    expect(listRank({ forced: true, is_branch: true }, priority)).toBe(0);
    expect(listRank({ promo: true }, priority)).toBe(9);
    expect(listRank({}, priority)).toBeNull();
    expect(cleanPriority(['branch', 'branch'])).toEqual(['customer', 'assigned', 'segment', 'branch']);
  });

  it('exige el mayor margen entre marca y categoría, o el general', () => {
    expect(requiredMargin(10, null, null)).toBe(10);
    expect(requiredMargin(10, 25, 15)).toBe(25);
    expect(requiredMargin(30, null, 5)).toBe(5); // la regla específica reemplaza a la general
    expect(marginOnCost(115, 100)).toBeCloseTo(15);
    expect(marginOnCost(10, 0)).toBe(Infinity);
  });
});

describe('D79 · tarjetas por adquirente', () => {
  const route = (r: Partial<CardRoute>): CardRoute => ({
    id: r.id ?? 'x', priority: r.priority ?? 100, card_brand: r.card_brand ?? null, card_type: r.card_type ?? null, credit_mode: r.credit_mode ?? null,
    provider: r.provider ?? 'datafast', payment_method_id: null, deferred_months: [], is_active: r.is_active ?? true,
  });

  it('usa la primera regla activa que coincide', () => {
    const routes = [
      route({ id: 'general', priority: 100, provider: 'datafast' }),
      route({ id: 'diners', priority: 10, card_brand: 'diners', provider: 'medianet' }),
      route({ id: 'visa-dif', priority: 20, card_brand: 'visa', credit_mode: 'deferred', provider: 'medianet' }),
      route({ id: 'apagada', priority: 1, provider: 'simulator', is_active: false }),
    ];
    expect(matchRoute(routes, 'diners', 'credit', 'current')?.id).toBe('diners');
    expect(matchRoute(routes, 'visa', 'credit', 'deferred')?.id).toBe('visa-dif');
    expect(matchRoute(routes, 'visa', 'credit', 'current')?.id).toBe('general');
    expect(matchRoute([route({ card_type: 'debit' })], 'visa', 'credit', 'current')).toBeNull();
  });
});

describe('D79 · historial y apertura sin servidor', () => {
  it('muestra solo los campos que cambiaron', () => {
    expect(diffChanges({ before: { a: 1, b: 2, updated_at: 'x' }, after: { a: 1, b: 3, updated_at: 'y' } })).toEqual([{ field: 'b', before: 2, after: 3 }]);
    expect(diffChanges({ c: true })).toEqual([{ field: 'c', before: null, after: true }]);
    expect(moduleOf({ action: 'PATCH', resource: '/api/payment-methods/:id' })).toBe('payments');
    expect(moduleOf({ action: 'pos.settings', resource: 'pos' })).toBe('pos');
    expect(moduleOf({ action: 'POST', resource: '/api/pos/sales' })).toBeNull();
  });

  it('el permiso firmado no se puede alterar', () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(40);
    const token = PosOfflineService.signGrant({ c: 'c1', u: 'u1', t: 't1', exp: 123 });
    expect(PosOfflineService.readGrant(token)).toEqual({ c: 'c1', u: 'u1', t: 't1', exp: 123 });
    const [body, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ c: 'c1', u: 'u2', t: 't1', exp: 123 })).toString('base64url');
    expect(PosOfflineService.readGrant(`${forged}.${sig}`)).toBeNull();
    expect(PosOfflineService.readGrant(`${body}.abc`)).toBeNull();
  });
});
