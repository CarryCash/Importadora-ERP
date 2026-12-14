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

/**
 * Lista de revisión al recibir el equipo (D88). Cada punto dice cómo se revisó: no es lo mismo
 * «sin humedad visible» por fuera que comprobar que no hay humedad adentro.
 * `visualOnly`: puntos que sin abrir el equipo solo se pueden mirar.
 */
export const CHECKLIST: Array<{ key: string; label: string; visualOnly?: boolean }> = [
  { key: 'enciende', label: 'Enciende' },
  { key: 'pantalla', label: 'Pantalla (imagen, sin manchas ni líneas)' },
  { key: 'tactil', label: 'Táctil' },
  { key: 'vidrio', label: 'Vidrio sin roturas', visualOnly: true },
  { key: 'carcasa', label: 'Carcasa y tapa sin golpes', visualOnly: true },
  { key: 'humedad', label: 'Sin humedad visible (inspección externa)', visualOnly: true },
  { key: 'carga', label: 'Carga (pin de carga)' },
  { key: 'bateria', label: 'Batería sin hinchazón visible', visualOnly: true },
  { key: 'camaras', label: 'Cámaras' },
  { key: 'audio', label: 'Micrófono y parlantes' },
  { key: 'botones', label: 'Botones' },
  { key: 'senal', label: 'Señal, WiFi y Bluetooth' },
  { key: 'biometria', label: 'Huella o reconocimiento facial' },
];

export const CHECK_RESULTS = {
  ok: 'Bien',
  falla: 'Con falla',
  no_probado: 'No probado',
  no_accesible: 'No accesible sin abrir el equipo',
} as const;
export const CHECK_METHODS = { visual: 'Inspección visual', funcional: 'Prueba funcional' } as const;
export type CheckResult = keyof typeof CHECK_RESULTS;
export type CheckMethod = keyof typeof CHECK_METHODS;
export interface CheckEntry {
  r: CheckResult;
  m?: CheckMethod;
}

/** Valores de órdenes anteriores a D88 («ok», «falla», «no_verifica»). */
export function readCheck(value: unknown): CheckEntry | null {
  if (typeof value === 'string') {
    if (value === 'ok' || value === 'falla') return { r: value };
    if (value === 'no_verifica') return { r: 'no_probado' };
    const [r, m] = value.split(':');
    if (r in CHECK_RESULTS && (!m || m in CHECK_METHODS)) return { r: r as CheckResult, ...(m ? { m: m as CheckMethod } : {}) };
    return null;
  }
  if (value && typeof value === 'object') {
    const { r, m } = value as Record<string, unknown>;
    if (typeof r === 'string' && r in CHECK_RESULTS && (m === undefined || (typeof m === 'string' && m in CHECK_METHODS))) return { r: r as CheckResult, ...(m ? { m: m as CheckMethod } : {}) };
  }
  return null;
}

/** Texto para documentos: «Bien (prueba funcional)». */
export function checkText(entry: CheckEntry | null) {
  if (!entry) return '—';
  return entry.m ? `${CHECK_RESULTS[entry.r]} (${CHECK_METHODS[entry.m].toLowerCase()})` : CHECK_RESULTS[entry.r];
}

/** Deja solo claves conocidas con valores válidos. «Bien» o «Con falla» exigen decir cómo se revisó. */
export function normalizeChecklist(input: unknown): Record<string, CheckEntry> {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('La lista de revisión no es válida.');
  const out: Record<string, CheckEntry> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const item = CHECKLIST.find((c) => c.key === key);
    if (!item) throw new Error(`«${key}» no está en la lista de revisión.`);
    if (value === '' || value === null || value === undefined) continue;
    const entry = readCheck(value);
    if (!entry) throw new Error(`Valor no válido en «${item.label}».`);
    if (entry.r === 'ok' || entry.r === 'falla') {
      const m = entry.m ?? (item.visualOnly ? 'visual' : undefined);
      if (!m) throw new Error(`Indique si «${item.label}» se revisó a la vista o con una prueba.`);
      if (item.visualOnly && m === 'funcional') throw new Error(`«${item.label}» solo se puede revisar a la vista sin abrir el equipo.`);
      out[key] = { r: entry.r, m };
    } else {
      out[key] = { r: entry.r };
    }
  }
  return out;
}

/**
 * Nunca se registra el PIN, patrón o contraseña del cliente. Detecta textos como «pin 1234»,
 * «clave: 0000» o «patrón 1-4-7-8» (no bloquea «desbloqueo de patrón» como servicio).
 */
export function containsUnlockCode(text: unknown) {
  return /(\bpin\b|\bclave\b|contrase(ñ|n)a|patr[oó]n|password|c[oó]digo de desbloqueo)\s*(del?\s+\w+\s*)?[:=]?\s*\d[\d\s.-]{2,}/i.test(String(text ?? ''));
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
  'El local no pide ni registra el PIN, patrón o contraseña del equipo. Si hace falta para probarlo, el cliente lo ingresa en persona.',
].join('\n');

export const DEFAULT_WARRANTY_TERMS =
  'La garantía cubre solo la pieza cambiada y el trabajo realizado, durante los días indicados. No cubre golpes, humedad, pantallas o vidrios rotos después de la entrega, ni equipos abiertos por otras personas.';

/**
 * Aviso de privacidad del servicio técnico (se imprime en la orden de recepción). {empresa}, {ruc} y
 * {contacto} se reemplazan al imprimir. Si la empresa ya tiene su aviso en Configuración → Protección
 * de datos, ese contacto se usa aquí.
 */
export const DEFAULT_PRIVACY_NOTICE = [
  'Responsable: {empresa} ({ruc}).',
  'Datos: nombre, cédula o RUC, WhatsApp, datos y fotos del equipo.',
  'Para qué: prestar el servicio técnico que usted pidió, avisarle del estado, atender la garantía y cumplir obligaciones tributarias. No se usan para publicidad sin su autorización.',
  'Base: la ejecución del servicio solicitado y las obligaciones legales del local.',
  'Conservación: mientras dure el servicio y la garantía, y hasta 3 años después de la entrega para atender reclamos; los comprobantes, el tiempo que exige la ley tributaria.',
  'Derechos: puede pedir acceso, rectificación, eliminación u oposición. Contacto: {contacto}.',
].join('\n');

/** Garantía comercial por defecto (el administrador la cambia). */
export const DEFAULT_WARRANTY_DAYS = 7;

/** Trabajos frecuentes: botones rápidos de la recepción en la Caja (D89). El administrador los cambia. */
export const DEFAULT_QUICK_JOBS = ['Pantalla (DP)', 'Batería (BAT)', 'Pin de carga', 'Tapa trasera', 'Vidrio de cámara', 'Software', 'Parlante', 'Micrófono', 'Mojado', 'Revisión'];

export interface RepairSettings {
  conditions: string;
  warrantyDays: number;
  warrantyTerms: string;
  privacyNotice: string;
  quickJobs: string[];
  /** Imprimir el código QR en los PDF (D90). Hoy abre la orden dentro del ERP; más adelante, la página pública. */
  showQr: boolean;
  /** D91: producto de tipo servicio con el que la Caja factura el saldo de una orden. */
  balanceProductId: string | null;
}

/** Lista de trabajos rápidos: una por línea, sin repetidos, máximo 24 de 40 caracteres. */
export function readQuickJobs(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split('\n') : null;
  if (!list) return DEFAULT_QUICK_JOBS;
  const out: string[] = [];
  for (const item of list) {
    const t = String(item ?? '').trim().slice(0, 40);
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, 24);
}

export function readRepairSettings(raw: unknown): RepairSettings {
  const s = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const days = Number(s.warrantyDays);
  return {
    conditions: typeof s.conditions === 'string' && s.conditions.trim() ? s.conditions : DEFAULT_CONDITIONS,
    warrantyDays: Number.isInteger(days) && days >= 0 && days <= 365 ? days : DEFAULT_WARRANTY_DAYS,
    warrantyTerms: typeof s.warrantyTerms === 'string' && s.warrantyTerms.trim() ? s.warrantyTerms : DEFAULT_WARRANTY_TERMS,
    privacyNotice: typeof s.privacyNotice === 'string' && s.privacyNotice.trim() ? s.privacyNotice : DEFAULT_PRIVACY_NOTICE,
    quickJobs: s.quickJobs === undefined ? DEFAULT_QUICK_JOBS : readQuickJobs(s.quickJobs),
    showQr: !(s.showQr === false || s.showQr === 'false'),
    balanceProductId: typeof s.balanceProductId === 'string' && /^[0-9a-f-]{36}$/i.test(s.balanceProductId) ? s.balanceProductId : null,
  };
}

/** Reconoce JPEG o PNG por sus primeros bytes (no se confía en el nombre ni en el tipo que manda el navegador). */
export function imageType(buf: Buffer): 'image/jpeg' | 'image/png' | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

/** Vencimiento de la garantía: desde la fecha de entrega (día en Ecuador), nunca desde la recepción. */
export function warrantyExpiry(deliveredAt: Date, days: number): string | null {
  if (!days) return null;
  const local = new Date(deliveredAt.toLocaleString('en-US', { timeZone: 'America/Guayaquil' }));
  local.setDate(local.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`;
}

export const NOTICE_METHODS = { whatsapp: 'WhatsApp', llamada: 'Llamada', presencial: 'En persona' } as const;
export type NoticeMethod = keyof typeof NOTICE_METHODS;
