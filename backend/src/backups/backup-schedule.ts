/**
 * Reglas puras de las copias (D86), separadas para probarlas sin base ni archivos.
 */
export interface BackupConfig {
  /** Copia automática diaria. */
  enabled: boolean;
  /** Hora local de la copia diaria, «HH:MM». */
  time: string;
  /** Cuántas copias automáticas se conservan (las más nuevas). */
  keep: number;
}

export const DEFAULT_CONFIG: BackupConfig = { enabled: true, time: '19:00', keep: 30 };
export const FILE_RE = /^erp-(\d{8})-(\d{6})(?:-([a-z-]{1,30}))?\.dump$/;

export function normalizeConfig(input: Partial<BackupConfig> | null | undefined): BackupConfig {
  const time = typeof input?.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(input.time) ? input.time : DEFAULT_CONFIG.time;
  const keepRaw = Number(input?.keep);
  const keep = Number.isInteger(keepRaw) && keepRaw >= 3 && keepRaw <= 365 ? keepRaw : DEFAULT_CONFIG.keep;
  return { enabled: input?.enabled === undefined ? DEFAULT_CONFIG.enabled : Boolean(input.enabled), time, keep };
}

/** Nombre de archivo con la fecha local: erp-20261213-190000[-motivo].dump */
export function fileNameFor(date: Date, reason?: string) {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  return `erp-${stamp}${reason ? `-${reason}` : ''}.dump`;
}

/**
 * ¿Toca la copia automática? Sí si ya pasó la hora de hoy y no hay copia desde esa hora, o si la
 * última tiene más de 26 horas (la PC estuvo apagada a la hora programada).
 */
export function isDue(config: BackupConfig, now: Date, lastAutomatic: Date | null) {
  if (!config.enabled) return false;
  const [h, m] = config.time.split(':').map(Number);
  const todayAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0, 0);
  if (!lastAutomatic) return now >= todayAt;
  if (now.getTime() - lastAutomatic.getTime() > 26 * 3600_000) return true;
  return now >= todayAt && lastAutomatic < todayAt;
}

/** Copias automáticas que sobran (las más viejas). Las manuales y las de antes de restaurar no se borran solas. */
export function toPrune(names: string[], keep: number) {
  const automatic = names.filter((n) => FILE_RE.exec(n)?.[3] === 'auto').sort();
  return automatic.slice(0, Math.max(0, automatic.length - keep));
}
