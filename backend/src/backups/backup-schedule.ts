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
  /** Cada cuántos días se prueba restaurar la última copia en una base aparte (0 = nunca, D88). */
  testEveryDays: number;
}

export const DEFAULT_CONFIG: BackupConfig = { enabled: true, time: '19:00', keep: 30, testEveryDays: 7 };
export const FILE_RE = /^erp-(\d{8})-(\d{6})(?:-([a-z-]{1,30}))?\.dump$/;

export function normalizeConfig(input: Partial<BackupConfig> | null | undefined): BackupConfig {
  const time = typeof input?.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(input.time) ? input.time : DEFAULT_CONFIG.time;
  const keepRaw = Number(input?.keep);
  const keep = Number.isInteger(keepRaw) && keepRaw >= 3 && keepRaw <= 365 ? keepRaw : DEFAULT_CONFIG.keep;
  const testRaw = Number(input?.testEveryDays);
  const testEveryDays = Number.isInteger(testRaw) && testRaw >= 0 && testRaw <= 90 ? testRaw : DEFAULT_CONFIG.testEveryDays;
  return { enabled: input?.enabled === undefined ? DEFAULT_CONFIG.enabled : Boolean(input.enabled), time, keep, testEveryDays };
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

/** Resultado guardado de verificaciones y pruebas (verificaciones.json, junto a las copias). */
export interface BackupCheck {
  ok: boolean;
  at: string;
  message?: string;
}
export interface RestoreTest extends BackupCheck {
  file: string;
  tables?: number;
  rows?: Record<string, number>;
}
export interface BackupState {
  /** Huella SHA-256 y verificación de cada copia. */
  files: Record<string, BackupCheck & { sha256?: string }>;
  last_failure?: BackupCheck | null;
  restore_test?: RestoreTest | null;
}

export interface BackupAlert {
  id: string;
  severity: 'danger' | 'warning';
  title: string;
  detail: string;
}

/**
 * Alertas de copias (D88): no basta con que diga «copia realizada»; hay que saber que se puede recuperar.
 */
export function backupAlerts(config: BackupConfig, state: BackupState, files: Array<{ name: string; created_at: string }>, now: Date): BackupAlert[] {
  const alerts: BackupAlert[] = [];
  const newest = files[0];
  if (state.last_failure && (!newest || new Date(newest.created_at) < new Date(state.last_failure.at))) {
    alerts.push({ id: 'backup-failed', severity: 'danger', title: 'La última copia de seguridad falló', detail: state.last_failure.message ?? 'Revisa Configuración → Copias y nube.' });
  }
  if (config.enabled && (!newest || now.getTime() - new Date(newest.created_at).getTime() > 50 * 3600_000)) {
    alerts.push({ id: 'backup-old', severity: 'warning', title: newest ? 'No hay copia de seguridad en los últimos 2 días' : 'Aún no hay ninguna copia de seguridad', detail: '¿La PC estuvo apagada a la hora de la copia? Haz una copia ahora.' });
  }
  const broken = files.filter((f) => state.files[f.name] && !state.files[f.name].ok);
  if (broken.length) {
    alerts.push({ id: 'backup-corrupt', severity: 'danger', title: `${broken.length} copia(s) no pasaron la verificación`, detail: `Por ejemplo ${broken[0].name}. No la uses para restaurar.` });
  }
  const test = state.restore_test;
  if (test && !test.ok) {
    alerts.push({ id: 'restore-test-failed', severity: 'danger', title: 'La prueba de restauración falló', detail: test.message ?? `Copia ${test.file}.` });
  } else if (config.testEveryDays > 0 && files.length && (!test || now.getTime() - new Date(test.at).getTime() > (config.testEveryDays * 2) * 86400_000)) {
    alerts.push({ id: 'restore-test-due', severity: 'warning', title: test ? 'Hace tiempo que no se prueba restaurar una copia' : 'Aún no se ha probado restaurar una copia', detail: 'Pruébalo en Configuración → Copias y nube.' });
  }
  return alerts;
}

/** ¿Toca la prueba automática de restauración? */
export function restoreTestDue(config: BackupConfig, last: RestoreTest | null | undefined, now: Date) {
  if (!config.testEveryDays) return false;
  if (!last) return true;
  return now.getTime() - new Date(last.at).getTime() >= config.testEveryDays * 86400_000;
}
