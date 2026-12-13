'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Save, Wand2 } from 'lucide-react';
import { Badge, Button, Skeleton, useFeedback } from '@/components/ui';
import { useTheme } from '@/components/ThemeProvider';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime } from '@/lib/format';
import styles from '../_bodega/bodega.module.css';

/*
 * Tipo de negocio y funciones de la empresa (D82). Lo usa Configuración y el asistente inicial (/setup).
 * Apagar una función bloquea sus pantallas y su API; nunca borra datos.
 */

export type FeatureKey = 'suppliers' | 'finance' | 'logistics' | 'imports' | 'creditSales' | 'integrations' | 'repairs';
export type FeatureMap = Record<FeatureKey, boolean>;
export interface FeatureDef { key: FeatureKey; label: string; description: string; requires: FeatureKey[] }
export interface BusinessTypeDef { key: string; label: string; description: string; features: FeatureMap | null }
export interface FeaturesResponse { businessType: string | null; setupCompletedAt: string | null; features: FeatureMap; catalog: FeatureDef[]; types: BusinessTypeDef[] }

export const ALWAYS_INCLUDED = 'Punto de venta y caja, Productos, Inventario, Clientes, SRI y comprobantes electrónicos, Contabilidad, Reportes, Equipo y Configuración.';
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

/** Enciende lo que necesita la función y apaga lo que dependía de ella. */
export function toggleFeature(catalog: FeatureDef[], map: FeatureMap, key: FeatureKey, on: boolean): FeatureMap {
  const next = { ...map, [key]: on };
  if (on) {
    const add = (k: FeatureKey) => catalog.find((f) => f.key === k)?.requires.forEach((r) => { if (!next[r]) { next[r] = true; add(r); } });
    add(key);
  } else {
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of catalog) if (next[f.key] && f.requires.some((r) => !next[r])) { next[f.key] = false; changed = true; }
    }
  }
  return next;
}

export function sameFeatures(a: FeatureMap | null, b: FeatureMap) {
  return Boolean(a) && (Object.keys(b) as FeatureKey[]).every((k) => a![k] === b[k]);
}

/** Selector de tipo de negocio y funciones (controlado). */
export function FeaturePicker({
  data,
  businessType,
  features,
  onChange,
}: {
  data: FeaturesResponse;
  businessType: string;
  features: FeatureMap;
  onChange: (businessType: string, features: FeatureMap) => void;
}) {
  const label = (k: FeatureKey) => data.catalog.find((f) => f.key === k)?.label ?? k;
  function pickType(key: string) {
    const preset = data.types.find((t) => t.key === key)?.features;
    onChange(key, preset ? { ...preset } : features);
  }
  function toggle(key: FeatureKey, on: boolean) {
    const next = toggleFeature(data.catalog, features, key, on);
    const preset = data.types.find((t) => t.key === businessType)?.features ?? null;
    onChange(sameFeatures(preset, next) || businessType === 'personalizado' ? businessType : 'personalizado', next);
  }
  return (
    <>
      <section className={styles.card}>
        <h3>Tipo de negocio</h3>
        <div className={styles.checkGrid}>
          {data.types.map((t) => (
            <label key={t.key} className={styles.checkItem}>
              <input type="radio" name="business-type" checked={businessType === t.key} onChange={() => pickType(t.key)} />
              <span><strong>{t.label}</strong><small>{t.description}</small></span>
            </label>
          ))}
        </div>
      </section>
      <section className={styles.card}>
        <h3>Funciones</h3>
        <p className={styles.muted}>Siempre incluidas: {ALWAYS_INCLUDED}</p>
        <div className={styles.checkGrid}>
          {data.catalog.map((f) => (
            <label key={f.key} className={styles.checkItem}>
              <input type="checkbox" checked={features[f.key]} onChange={(e) => toggle(f.key, e.target.checked)} />
              <span>
                <strong>{f.label}</strong>
                <small>
                  {f.description}
                  {f.requires.length > 0 && ` Necesita: ${f.requires.map(label).join(' y ')}.`}
                </small>
              </span>
            </label>
          ))}
        </div>
        <p className={styles.muted}>Apagar una función oculta sus pantallas y la bloquea, pero no borra nada: al volver a encenderla todo sigue ahí.</p>
      </section>
    </>
  );
}

/** Configuración → Tipo de negocio y funciones. */
export function FeaturesSettings() {
  const { toast, confirm } = useFeedback();
  const { updatePreferences } = useTheme();
  const query = useApiQuery<FeaturesResponse>('/api/company/features', { staleTime: 0 });
  if (query.loading || !query.data) return query.error ? <p className={styles.error}>{query.error.message}</p> : <Skeleton height={320} />;
  return <FeaturesForm key={JSON.stringify([query.data.businessType, query.data.features])} data={query.data} onSaved={() => void query.refresh()} toast={toast} confirm={confirm} updatePreferences={updatePreferences} />;
}

function FeaturesForm({
  data,
  onSaved,
  toast,
  confirm,
  updatePreferences,
}: {
  data: FeaturesResponse;
  onSaved: () => void;
  toast: ReturnType<typeof useFeedback>['toast'];
  confirm: ReturnType<typeof useFeedback>['confirm'];
  updatePreferences: ReturnType<typeof useTheme>['updatePreferences'];
}) {
  const [type, setType] = useState(data.businessType ?? 'personalizado');
  const [features, setFeatures] = useState<FeatureMap>(data.features);
  const [saving, setSaving] = useState(false);
  const turnedOff = data.catalog.filter((f) => data.features[f.key] && !features[f.key]);
  const dirty = type !== (data.businessType ?? 'personalizado') || !sameFeatures(data.features, features);

  async function save() {
    if (turnedOff.length) {
      const ok = await confirm({
        title: 'Apagar funciones',
        message: `Se apagan: ${turnedOff.map((f) => f.label).join(', ')}. Sus pantallas dejan de abrirse para todos; los datos se conservan y vuelven al encenderlas.`,
        confirmLabel: 'Apagar',
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      await saveFeatures(type, features, false, updatePreferences);
      toast('Funciones guardadas.', 'success');
      onSaved();
    } catch (e) {
      toast(message(e, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className={styles.filters} style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <p className={styles.muted}>
          {data.businessType ? <>Tipo actual: <Badge tone="info">{data.types.find((t) => t.key === data.businessType)?.label}</Badge></> : 'Aún no se eligió el tipo de negocio.'}
          {data.setupCompletedAt && ` · Asistente inicial completado el ${formatDateTime(data.setupCompletedAt)}.`}
        </p>
        <div className={styles.rowActions}>
          <Link href="/setup" className={styles.panelMore}><Wand2 size={14} aria-hidden="true" /> Abrir el asistente</Link>
          <Button icon={<Save size={16} />} loading={saving} disabled={!dirty} onClick={() => void save()}>Guardar</Button>
        </div>
      </div>
      <FeaturePicker data={data} businessType={type} features={features} onChange={(t, f) => { setType(t); setFeatures(f); }} />
    </>
  );
}

/** Guarda en el servidor y actualiza el menú al instante. */
export async function saveFeatures(
  businessType: string,
  features: FeatureMap,
  completeSetup: boolean,
  updatePreferences: ReturnType<typeof useTheme>['updatePreferences'],
) {
  await api.put<FeaturesResponse>('/api/company/features', { businessType, features, completeSetup });
  const settings = await api.get<{ enabledModules: string[]; features: FeatureMap; businessType: string | null; setupCompletedAt: string | null }>('/api/company/settings');
  updatePreferences({ enabledModules: settings.enabledModules, features: settings.features, businessType: settings.businessType, setupCompletedAt: settings.setupCompletedAt });
}
