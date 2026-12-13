'use client';

import { Button, Select } from '@/components/ui';
import type { CheckEntry, CheckMethod, CheckResult, RepairMeta } from './repairs';
import styles from './repairs.module.css';

/*
 * Revisión al recibir (D88): cada punto con su resultado y cómo se revisó. La usan «Recibir equipo» y
 * «Completar revisión» de las órdenes que llegaron por la Caja (D89).
 */

const RESULTS: CheckResult[] = ['ok', 'falla', 'no_probado', 'no_accesible'];

/** Primer punto «Bien» o «Con falla» al que le falta decir cómo se revisó. */
export function missingMethod(meta: RepairMeta | undefined, value: Record<string, CheckEntry>) {
  return (meta?.checklist ?? []).find((c) => {
    const e = value[c.key];
    return e && (e.r === 'ok' || e.r === 'falla') && !e.m;
  });
}

export function ChecklistActions({ meta, onChange }: { meta: RepairMeta | undefined; onChange: (v: Record<string, CheckEntry>) => void }) {
  return (
    <div className={styles.actionsRow}>
      <Button variant="ghost" size="sm" onClick={() => onChange(Object.fromEntries((meta?.checklist ?? []).map((c) => [c.key, { r: 'no_probado' as CheckResult }])))}>
        No enciende: marcar todo «No probado»
      </Button>
      <Button variant="ghost" size="sm" onClick={() => onChange({})}>Limpiar</Button>
    </div>
  );
}

export function ChecklistTable({ meta, value, onChange }: { meta: RepairMeta | undefined; value: Record<string, CheckEntry>; onChange: (v: Record<string, CheckEntry>) => void }) {
  /** Al marcar «Bien» o «Con falla»: los puntos que solo se pueden mirar quedan como inspección visual. */
  const setResult = (key: string, r: CheckResult, visualOnly?: boolean) => {
    const prev = value[key];
    const needsMethod = r === 'ok' || r === 'falla';
    const m: CheckMethod | undefined = needsMethod ? (visualOnly ? 'visual' : (prev?.m ?? undefined)) : undefined;
    onChange({ ...value, [key]: m ? { r, m } : { r } });
  };
  const setMethod = (key: string, m: CheckMethod) => onChange({ ...value, [key]: { ...value[key], m } });
  return (
    <table className={styles.checklist}>
      <thead>
        <tr>
          <th>Punto</th>
          {RESULTS.map((k) => <th key={k} className={styles.opt} title={meta?.check_results[k]}>{k === 'no_accesible' ? 'No accesible' : (meta?.check_results[k] ?? k)}</th>)}
          <th className={styles.method}>Cómo se revisó</th>
        </tr>
      </thead>
      <tbody>
        {(meta?.checklist ?? []).map((c) => {
          const entry = value[c.key];
          const needsMethod = entry && (entry.r === 'ok' || entry.r === 'falla');
          return (
            <tr key={c.key}>
              <td>{c.label}</td>
              {RESULTS.map((v) => (
                <td key={v} className={styles.opt}>
                  <input type="radio" name={`chk-${c.key}`} aria-label={`${c.label}: ${meta?.check_results[v]}`} checked={entry?.r === v} onChange={() => setResult(c.key, v, c.visualOnly)} />
                </td>
              ))}
              <td className={styles.method}>
                {needsMethod ? (
                  c.visualOnly ? (
                    <span className={styles.muted}>Inspección visual</span>
                  ) : (
                    <Select aria-label={`Cómo se revisó: ${c.label}`} value={entry.m ?? ''} onChange={(e) => setMethod(c.key, e.target.value as CheckMethod)}>
                      <option value="">Elegir…</option>
                      <option value="funcional">Prueba funcional</option>
                      <option value="visual">Inspección visual</option>
                    </Select>
                  )
                ) : (
                  <span className={styles.muted}>—</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
