'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { Badge, Button, Field, Input, PageHeader, Select, Skeleton, useFeedback } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { useTheme } from '@/components/ThemeProvider';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { ALWAYS_INCLUDED, FeaturePicker, saveFeatures, type FeatureMap, type FeaturesResponse } from '../settings/FeaturesSettings';
import styles from '../_bodega/bodega.module.css';

/*
 * Asistente de configuración inicial (D82): datos de la empresa, tipo de negocio, funciones y resumen.
 * Se ofrece en Inicio al administrador hasta completarlo; se puede volver a abrir desde Configuración.
 */

interface Profile {
  legal_name: string;
  trade_name: string;
  tax_id: string;
  sri_regime: string;
  accounting_required: boolean;
  special_taxpayer: boolean;
  special_taxpayer_resolution: string | null;
  withholding_agent_resolution: string | null;
  main_address: string | null;
  phone: string | null;
  email: string | null;
}

const REGIMES = [
  { value: 'GENERAL', label: 'Régimen general' },
  { value: 'RIMPE_EMPRENDEDOR', label: 'RIMPE · Emprendedor' },
  { value: 'RIMPE_NEGOCIO_POPULAR', label: 'RIMPE · Negocio popular' },
];
const STEPS = ['Datos de la empresa', 'Tipo de negocio', 'Funciones', 'Resumen'];
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

export default function SetupPage() {
  const { user } = useAuth();
  const admin = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r)));
  const profile = useApiQuery<Profile>(admin ? '/api/company/profile' : null, { staleTime: 0 });
  const features = useApiQuery<FeaturesResponse>(admin ? '/api/company/features' : null, { staleTime: 0 });

  if (!admin) {
    return (
      <main className={`dashboard-content ${styles.page}`}>
        <PageHeader title="Configuración inicial" description="Solo el administrador configura la empresa." />
      </main>
    );
  }
  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader eyebrow="Primeros pasos" title="Configuración inicial" description="Cuatro pasos para dejar el ERP listo para tu tipo de negocio. Todo se puede cambiar después." />
      {(profile.error || features.error) && <p className={styles.error}>{(profile.error ?? features.error)!.message}</p>}
      {profile.data && features.data ? <Wizard profile={profile.data} data={features.data} /> : <Skeleton height={360} />}
    </main>
  );
}

function Wizard({ profile, data }: { profile: Profile; data: FeaturesResponse }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const { updatePreferences } = useTheme();
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<Profile>({ ...profile });
  const [type, setType] = useState(data.businessType ?? 'importadora');
  const [features, setFeatures] = useState<FeatureMap>(data.businessType ? data.features : { ...data.types.find((t) => t.key === 'importadora')!.features! });
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Profile>) => setForm((f) => ({ ...f, ...patch }));
  const typeDef = data.types.find((t) => t.key === type);

  async function next() {
    if (step === 0) {
      // Se guardan los datos al pasar de paso: el servidor valida el RUC.
      setBusy(true);
      try {
        const saved = await api.patch<Profile>('/api/company/profile', form);
        setForm({ ...saved });
        updatePreferences({ companyName: saved.trade_name });
        setStep(1);
      } catch (e) {
        toast(message(e, 'No se pudieron guardar los datos.'), 'error');
      } finally {
        setBusy(false);
      }
      return;
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  async function apply() {
    setBusy(true);
    try {
      await saveFeatures(type, features, true, updatePreferences);
      toast('La empresa quedó configurada.', 'success');
      router.push('/dashboard');
    } catch (e) {
      toast(message(e, 'No se pudo aplicar.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <ol className={styles.rowActions} aria-label="Pasos" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {STEPS.map((s, i) => (
          <li key={s}>
            <Badge tone={i === step ? 'info' : i < step ? 'success' : 'neutral'}>{i + 1}. {s}</Badge>
          </li>
        ))}
      </ol>

      {step === 0 && (
        <section className={styles.card}>
          <h3>Datos de la empresa</h3>
          <p className={styles.muted}>Tal como figuran en el RUC. Salen en facturas, notas de venta y reportes. El resto (sucursales, formas de pago, firma electrónica) está en Empresa y SRI.</p>
          <div className={styles.twoCols}>
            <Field label="Razón social" required><Input value={form.legal_name ?? ''} onChange={(e) => set({ legal_name: e.target.value })} /></Field>
            <Field label="Nombre comercial" required><Input value={form.trade_name ?? ''} onChange={(e) => set({ trade_name: e.target.value })} /></Field>
            <Field label="RUC" required><Input value={form.tax_id ?? ''} inputMode="numeric" maxLength={13} onChange={(e) => set({ tax_id: e.target.value.replace(/\D/g, '') })} /></Field>
            <Field label="Régimen tributario" required>
              <Select value={form.sri_regime ?? 'GENERAL'} onChange={(e) => set({ sri_regime: e.target.value })}>
                {REGIMES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
              </Select>
            </Field>
            <Field label="Correo"><Input type="email" value={form.email ?? ''} onChange={(e) => set({ email: e.target.value })} /></Field>
            <Field label="Teléfono"><Input value={form.phone ?? ''} onChange={(e) => set({ phone: e.target.value })} /></Field>
          </div>
          <Field label="Dirección matriz"><Input value={form.main_address ?? ''} onChange={(e) => set({ main_address: e.target.value })} /></Field>
        </section>
      )}

      {step === 1 && (
        <section className={styles.card}>
          <h3>¿Qué tipo de negocio es?</h3>
          <p className={styles.muted}>Según el tipo se encienden las funciones que suele usar. En el siguiente paso puedes ajustarlas una por una.</p>
          <div className={styles.checkGrid}>
            {data.types.map((t) => (
              <label key={t.key} className={styles.checkItem}>
                <input
                  type="radio"
                  name="setup-type"
                  checked={type === t.key}
                  onChange={() => {
                    setType(t.key);
                    if (t.features) setFeatures({ ...t.features });
                  }}
                />
                <span><strong>{t.label}</strong><small>{t.description}</small></span>
              </label>
            ))}
          </div>
        </section>
      )}

      {step === 2 && <FeaturePicker data={data} businessType={type} features={features} onChange={(t, f) => { setType(t); setFeatures(f); }} />}

      {step === 3 && (
        <section className={styles.card}>
          <h3>Resumen</h3>
          <dl className={styles.muted}>
            <dt><strong>Empresa</strong></dt>
            <dd>{form.trade_name} · {form.legal_name} · RUC {form.tax_id}</dd>
            <dt><strong>Tipo de negocio</strong></dt>
            <dd>{typeDef?.label}</dd>
            <dt><strong>Funciones encendidas</strong></dt>
            <dd>{data.catalog.filter((f) => features[f.key]).map((f) => f.label).join(', ') || 'Ninguna opcional'}</dd>
            <dt><strong>Apagadas</strong></dt>
            <dd>{data.catalog.filter((f) => !features[f.key]).map((f) => f.label).join(', ') || 'Ninguna'}</dd>
            <dt><strong>Siempre incluidas</strong></dt>
            <dd>{ALWAYS_INCLUDED}</dd>
          </dl>
          <p className={styles.muted}>
            Siguientes pasos sugeridos: sucursales y formas de pago en Empresa, firma electrónica en SRI, cajas en Cajas y turnos, usuarios en Equipo y productos en Productos.
          </p>
        </section>
      )}

      <div className={styles.rowActions} style={{ justifyContent: 'space-between' }}>
        <Button variant="secondary" icon={<ArrowLeft size={16} />} disabled={step === 0 || busy} onClick={() => setStep((s) => s - 1)}>Atrás</Button>
        {step < STEPS.length - 1 ? (
          <Button icon={<ArrowRight size={16} />} loading={busy} onClick={() => void next()}>Siguiente</Button>
        ) : (
          <Button icon={<Check size={16} />} loading={busy} onClick={() => void apply()}>Aplicar configuración</Button>
        )}
      </div>
    </>
  );
}
