import { fileNameFor, FILE_RE, isDue, normalizeConfig, toPrune } from './backup-schedule';

describe('D86 · copias de seguridad', () => {
  const cfg = normalizeConfig({ enabled: true, time: '19:00', keep: 3 });
  const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

  it('toca después de la hora si no hay copia desde entonces', () => {
    expect(isDue(cfg, at(13, 18, 59), at(12, 19, 0))).toBe(false);
    expect(isDue(cfg, at(13, 19, 0), at(12, 19, 0))).toBe(true);
    expect(isDue(cfg, at(13, 20, 0), at(13, 19, 1))).toBe(false);
    expect(isDue(cfg, at(13, 20, 0), null)).toBe(true);
    expect(isDue(cfg, at(13, 10, 0), null)).toBe(false);
  });

  it('si la PC estuvo apagada a la hora, copia al encender', () => {
    expect(isDue(cfg, at(14, 8, 0), at(12, 19, 0))).toBe(true);
    expect(isDue(cfg, at(14, 8, 0), at(13, 19, 0))).toBe(false);
  });

  it('apagada no copia y la configuración se corrige', () => {
    expect(isDue({ ...cfg, enabled: false }, at(13, 20), null)).toBe(false);
    expect(normalizeConfig({ time: '25:00', keep: 1 })).toEqual({ enabled: true, time: '19:00', keep: 30 });
  });

  it('nombres y limpieza solo de las automáticas más viejas', () => {
    const name = fileNameFor(at(13, 19, 5), 'auto');
    expect(name).toBe('erp-20261213-190500-auto.dump');
    expect(FILE_RE.test(name)).toBe(true);
    expect(FILE_RE.test('../erp-20261213-190500.dump')).toBe(false);
    const names = ['erp-20261210-190000-auto.dump', 'erp-20261211-190000-auto.dump', 'erp-20261212-190000-auto.dump', 'erp-20261213-190000-auto.dump', 'erp-20261201-100000.dump', 'erp-20261202-100000-antes-de-restaurar.dump'];
    expect(toPrune(names, 3)).toEqual(['erp-20261210-190000-auto.dump']);
  });
});
