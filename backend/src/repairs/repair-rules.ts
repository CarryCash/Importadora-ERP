/**
 * Reglas del servicio técnico (D87), sin base de datos: estados, lista de revisión al recibir,
 * teléfono para WhatsApp y textos por defecto. Se prueban en repair-rules.spec.ts.
 */

export type RepairStatus = 'received' | 'diagnosing' | 'waiting_approval' | 'repairing' | 'ready' | 'delivered' | 'returned' | 'cancelled';

export const STATUS_LABELS: Record<RepairStatus, string> = {
  received: 'Recibido',
  diagnosing: 'En diagnóstico',
  waiting_approval: 'Esperando aprobación del cliente',
  repairing: 'En reparación',
  ready: 'Listo para retirar',
  delivered: 'Entregado',
  returned: 'Devuelto sin reparar',
  cancelled: 'Anulado',
};

export const OPEN_STATUSES: RepairStatus[] = ['received', 'diagnosing', 'waiting_approval', 'repairing', 'ready'];

/**
 * Cambios de estado permitidos desde la pantalla. «Entregado» y «Devuelto» se hacen con la entrega;
 * pasar de «Esperando aprobación» a «En reparación» se hace registrando la aprobación del cliente.
 */
const MOVES: Record<RepairStatus, RepairStatus[]> = {
  received: ['diagnosing', 'waiting_approval', 'repairing', 'cancelled'],
  diagnosing: ['waiting_approval', 'repairing', 'ready', 'cancelled'],
  waiting_approval: ['ready'],
  repairing: ['waiting_approval', 'ready'],
  ready: ['repairing'],
  delivered: [],
  returned: [],
  cancelled: [],
};

export function canMove(from: RepairStatus, to: RepairStatus) {
  return MOVES[from]?.includes(to) ?? false;
}

export function nextStatuses(from: RepairStatus) {
  return MOVES[from] ?? [];
}

/** Lista de revisión al recibir el equipo. */
export const CHECKLIST: Array<{ key: string; label: string }> = [
  { key: 'enciende', label: 'Enciende' },
  { key: 'pantalla', label: 'Pantalla (imagen, sin manchas ni líneas)' },
  { key: 'tactil', label: 'Táctil' },
  { key: 'vidrio', label: 'Vidrio sin roturas' },
  { key: 'carcasa', label: 'Carcasa y tapa sin golpes' },
  { key: 'humedad', label: 'Sin señales de humedad' },
  { key: 'carga', label: 'Carga (pin de carga)' },
  { key: 'bateria', label: 'Batería sin hinchazón visible' },
  { key: 'camaras', label: 'Cámaras' },
  { key: 'audio', label: 'Micrófono y parlantes' },
  { key: 'botones', label: 'Botones' },
  { key: 'senal', label: 'Señal, WiFi y Bluetooth' },
  { key: 'biometria', label: 'Huella o reconocimiento facial' },
];

export const CHECK_VALUES = { ok: 'Bien', falla: 'Con falla', no_verifica: 'No se pudo revisar' } as const;
export type CheckValue = keyof typeof CHECK_VALUES;

/** Deja solo claves conocidas con valores válidos. Lanza un mensaje si llega algo raro. */
export function normalizeChecklist(input: unknown): Record<string, CheckValue> {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('La lista de revisión no es válida.');
  const out: Record<string, CheckValue> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!CHECKLIST.some((c) => c.key === key)) throw new Error(`«${key}» no está en la lista de revisión.`);
    if (value === '' || value === null || value === undefined) continue;
    if (!(typeof value === 'string' && value in CHECK_VALUES)) throw new Error(`Valor no válido en «${key}».`);
    out[key] = value as CheckValue;
  }
  return out;
}

/** Solo dígitos, con 593 al inicio para WhatsApp. «0991234567» → «593991234567». Null si no parece un número. */
export function whatsappNumber(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return null;
  let n = digits;
  if (n.startsWith('00')) n = n.slice(2);
  else if (n.startsWith('0') && n.length === 10) n = `593${n.slice(1)}`;
  else if (n.length === 9 && n.startsWith('9')) n = `593${n}`;
  return n.length >= 10 && n.length <= 15 ? n : null;
}

/** Últimos 9 dígitos: sirve para encontrar al cliente aunque el número se haya guardado con 0, +593 o espacios. */
export function phoneKey(raw: unknown) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : null;
}

export const DEFAULT_CONDITIONS = [
  'El cliente declara que la falla del equipo es la descrita en esta orden y que el estado en que lo entrega es el registrado arriba y en las fotos.',
  'Al abrir el equipo pueden aparecer daños que no se ven por fuera (humedad, batería inflada, golpes internos, piezas cambiadas antes). Se avisarán al cliente con fotos antes de continuar.',
  'Un equipo con humedad, golpes o abierto antes por otra persona puede presentar fallas nuevas durante o después de la reparación que no se deben al trabajo realizado.',
  'El local no responde por la información guardada en el equipo (fotos, contactos, mensajes). Se recomienda respaldarla antes de dejarlo.',
  'Si el equipo no se retira dentro de 90 días desde el aviso de que está listo, el local no se hace responsable por él.',
].join('\n');

export const DEFAULT_WARRANTY_TERMS =
  'La garantía cubre solo la pieza cambiada y el trabajo realizado, durante los días indicados. No cubre golpes, humedad, pantallas o vidrios rotos después de la entrega, ni equipos abiertos por otras personas.';

export interface RepairSettings {
  conditions: string;
  warrantyDays: number;
  warrantyTerms: string;
}

export function readRepairSettings(raw: unknown): RepairSettings {
  const s = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const days = Number(s.warrantyDays);
  return {
    conditions: typeof s.conditions === 'string' && s.conditions.trim() ? s.conditions : DEFAULT_CONDITIONS,
    warrantyDays: Number.isInteger(days) && days >= 0 && days <= 365 ? days : 30,
    warrantyTerms: typeof s.warrantyTerms === 'string' && s.warrantyTerms.trim() ? s.warrantyTerms : DEFAULT_WARRANTY_TERMS,
  };
}

/** Reconoce JPEG o PNG por sus primeros bytes (no se confía en el nombre ni en el tipo que manda el navegador). */
export function imageType(buf: Buffer): 'image/jpeg' | 'image/png' | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}
