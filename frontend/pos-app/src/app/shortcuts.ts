/*
 * Atajos de teclado de la caja (D79). El administrador cambia la tecla de cada acción para la empresa
 * o para una caja (Cajas → Parámetros → Atajos). La caja recibe los atajos efectivos en
 * /api/pos/settings?terminal_id=… y, si no llegan, usa los de fábrica.
 */
export type ShortcutAction =
  | 'help'
  | 'search'
  | 'product'
  | 'hold'
  | 'held'
  | 'customer'
  | 'line_discount'
  | 'general_discount'
  | 'charge'
  | 'return'
  | 'more'
  | 'duplicate'
  | 'advanced';

export const DEFAULT_SHORTCUTS: Record<ShortcutAction, string> = {
  help: 'F1',
  search: 'F2',
  product: 'F3',
  hold: 'F4',
  held: 'Shift+F4',
  customer: 'F7',
  line_discount: 'F8',
  general_discount: 'Shift+F8',
  charge: 'F9',
  return: 'F10',
  more: 'F12',
  duplicate: 'Ctrl+d',
  advanced: 'Ctrl+f',
};

export type ShortcutMap = Record<ShortcutAction, string>;

export function withDefaults(map: Partial<Record<string, string>> | null | undefined): ShortcutMap {
  return { ...DEFAULT_SHORTCUTS, ...(map ?? {}) } as ShortcutMap;
}

/** Cómo se ve la tecla: «Shift+F4» → «⇧F4», «Ctrl+d» → «Ctrl D». */
export function keyLabel(key: string | undefined): string {
  if (!key) return '';
  return key.replace('Shift+', '⇧').replace(/Ctrl\+([a-z0-9])$/, (_, k: string) => `Ctrl ${k.toUpperCase()}`).replace('Ctrl+', 'Ctrl ');
}

/** Nombre de la tecla de un evento, en el mismo formato que los atajos guardados. */
export function eventKeyName(event: KeyboardEvent): string {
  const ctrl = event.ctrlKey || event.metaKey;
  const isF = /^F\d{1,2}$/.test(event.key);
  const key = isF ? event.key : event.key.length === 1 ? event.key.toLowerCase() : event.key;
  return `${ctrl ? 'Ctrl+' : ''}${event.shiftKey && isF ? 'Shift+' : ''}${key}`;
}

/** Captura una tecla para el editor de atajos: null si no sirve (sin Ctrl y no es F1–F12). */
export function captureShortcut(event: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): string | null {
  const isF = /^F([1-9]|1[0-2])$/.test(event.key);
  const ctrl = event.ctrlKey || event.metaKey;
  if (isF) return `${ctrl ? 'Ctrl+' : ''}${event.shiftKey ? 'Shift+' : ''}${event.key}`;
  if (ctrl && /^[a-z0-9]$/i.test(event.key)) return `Ctrl+${event.key.toLowerCase()}`;
  return null;
}
