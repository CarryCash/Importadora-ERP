import { BadRequestException } from '@nestjs/common';

/**
 * Atajos de teclado de la caja (D79). La empresa puede cambiar la tecla de cada acción y una caja
 * puede tener los suyos (null = los de la empresa). Las teclas que el navegador no deja usar o que
 * cierran la ventana no se aceptan.
 */
export const SHORTCUT_ACTIONS: Array<{ key: string; label: string; default: string }> = [
  { key: 'help', label: 'Ayuda', default: 'F1' },
  { key: 'search', label: 'Buscar producto', default: 'F2' },
  { key: 'product', label: 'Ficha del producto', default: 'F3' },
  { key: 'hold', label: 'Dejar en espera', default: 'F4' },
  { key: 'held', label: 'Ventas en espera', default: 'Shift+F4' },
  { key: 'customer', label: 'Cliente', default: 'F7' },
  { key: 'line_discount', label: 'Descuento de la línea', default: 'F8' },
  { key: 'general_discount', label: 'Descuento general', default: 'Shift+F8' },
  { key: 'charge', label: 'Cobrar', default: 'F9' },
  { key: 'return', label: 'Devolución', default: 'F10' },
  { key: 'more', label: 'Menú «Más»', default: 'F12' },
  { key: 'duplicate', label: 'Duplicar la línea', default: 'Ctrl+d' },
  { key: 'advanced', label: 'Búsqueda avanzada', default: 'Ctrl+f' },
];

/** Teclas que el navegador o Windows se reservan (recargar, cerrar, pantalla completa, herramientas…). */
export const RESERVED_SHORTCUTS = ['F5', 'F11', 'Ctrl+r', 'Ctrl+w', 'Ctrl+t', 'Ctrl+n', 'Ctrl+q', 'Ctrl+Tab', 'Ctrl+F4', 'Ctrl+F5', 'Shift+F5', 'Ctrl+l', 'Ctrl+p', 'Ctrl+s'];

const KEY_RE = /^(Ctrl\+)?(Shift\+)?(F([1-9]|1[0-2])|[a-z0-9])$/;

/** Normaliza «ctrl + D» → «Ctrl+d»; «shift+f4» → «Shift+F4». Null si no es una tecla válida. */
export function normalizeShortcut(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.split('+').map((p) => p.trim()).filter(Boolean);
  if (!parts.length || parts.length > 3) return null;
  let ctrl = false;
  let shift = false;
  let key = '';
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') ctrl = true;
    else if (lower === 'shift' || lower === 'mayús' || lower === 'mayus') shift = true;
    else if (key) return null;
    else key = /^f\d{1,2}$/i.test(part) ? part.toUpperCase() : lower;
  }
  if (!key) return null;
  // Shift solo con teclas F (Shift+letra escribe una mayúscula en el buscador).
  if (shift && !key.startsWith('F')) return null;
  // Una letra o número sin Ctrl se escribiría en el buscador.
  if (!ctrl && !key.startsWith('F')) return null;
  const value = `${ctrl ? 'Ctrl+' : ''}${shift ? 'Shift+' : ''}${key}`;
  return KEY_RE.test(value) ? value : null;
}

/**
 * Valida un mapa {acción: tecla}. Solo guarda lo que cambia respecto a la base (fábrica o empresa).
 * Rechaza teclas reservadas, inválidas o repetidas en el resultado final.
 */
export function validateShortcuts(input: unknown, base: Record<string, string>): Record<string, string> {
  if (input === null || input === undefined) return {};
  if (typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Los atajos no son válidos.');
  const known = new Map(SHORTCUT_ACTIONS.map((a) => [a.key, a]));
  const out: Record<string, string> = {};
  for (const [action, raw] of Object.entries(input as Record<string, unknown>)) {
    const def = known.get(action);
    if (!def) throw new BadRequestException(`La acción «${action}» no existe en la caja.`);
    if (raw === null || raw === '' || raw === undefined) continue;
    const key = normalizeShortcut(raw);
    if (!key) throw new BadRequestException(`«${String(raw)}» no sirve como atajo de ${def.label}: usa F1–F12 (con o sin Mayús) o Ctrl + una letra.`);
    if (RESERVED_SHORTCUTS.includes(key)) throw new BadRequestException(`${key} lo usa el navegador: elige otra tecla para ${def.label}.`);
    if (key !== base[action]) out[action] = key;
  }
  const final = { ...base, ...out };
  const seen = new Map<string, string>();
  for (const a of SHORTCUT_ACTIONS) {
    const key = final[a.key];
    const other = seen.get(key);
    if (other) throw new BadRequestException(`${key} quedaría para «${other}» y para «${a.label}»: cada tecla hace una sola cosa.`);
    seen.set(key, a.label);
  }
  return out;
}

export const defaultShortcuts = () => Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a.key, a.default]));

/** Atajos efectivos: fábrica ← empresa ← caja. */
export function effectiveShortcuts(company: unknown, terminal: unknown): Record<string, string> {
  const clean = (map: unknown) =>
    map && typeof map === 'object' && !Array.isArray(map)
      ? Object.fromEntries(Object.entries(map as Record<string, unknown>).filter(([k, v]) => SHORTCUT_ACTIONS.some((a) => a.key === k) && typeof v === 'string' && normalizeShortcut(v)).map(([k, v]) => [k, normalizeShortcut(v)!]))
      : {};
  return { ...defaultShortcuts(), ...clean(company), ...clean(terminal) };
}
