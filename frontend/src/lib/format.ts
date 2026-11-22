/*
 * Formatos comunes (Ecuador: dólar estadounidense, locale es-EC).
 * Sustituye a los fmt/money/currency/formatCurrency duplicados en las páginas.
 * Los Intl.*Format se crean una vez: construirlos en cada render es costoso.
 */

const money = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' });
const moneyNoDecimals = new Intl.NumberFormat('es-EC', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});
const number = new Intl.NumberFormat('es-EC', { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium' });
const dateTime = new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium', timeStyle: 'short' });

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toDate(value: unknown): Date | null {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** 1234.5 → "$1.234,50". Vacío o inválido → "—". */
export function formatMoney(value: unknown, { decimals = true } = {}) {
  const parsed = toNumber(value);
  if (parsed === null) return '—';
  return (decimals ? money : moneyNoDecimals).format(parsed);
}

export function formatNumber(value: unknown) {
  const parsed = toNumber(value);
  return parsed === null ? '—' : number.format(parsed);
}

export function formatDate(value: unknown) {
  const parsed = toDate(value);
  return parsed ? date.format(parsed) : '—';
}

export function formatDateTime(value: unknown) {
  const parsed = toDate(value);
  return parsed ? dateTime.format(parsed) : '—';
}
