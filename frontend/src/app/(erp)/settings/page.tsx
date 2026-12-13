'use client';

import { Suspense, useState, type ChangeEvent } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ImagePlus, Palette, RotateCcw, Save } from 'lucide-react';
import { Button, Field, PageHeader, Tabs, useFeedback } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { useTheme } from '@/components/ThemeProvider';
import { api, ApiError } from '@/lib/api/client';
import { useOnChange } from '@/lib/use-on-change';
import { PluginsSection } from './PluginsSection';
import { IntegrationsSettings } from './IntegrationsSettings';
import { PrivacySettings } from './PrivacySettings';
import { FeaturesSettings } from './FeaturesSettings';
import { BackupsSettings } from './BackupsSettings';
import { ConfigHistory } from './ConfigHistory';
import styles from '../_bodega/bodega.module.css';

/*
 * Configuración (D43): apariencia del sistema para toda la empresa (logo, color del menú y de los
 * botones) y qué módulos se muestran en el menú. El nombre que se ve es el nombre comercial de
 * Empresa; los roles y sus permisos están en Equipo → Roles y permisos.
 */

interface SettingsResponse { companyName: string; logoDataUrl: string; brandColor: string; actionColor: string; enabledModules: string[]; creditSales?: boolean }

const BRAND_PRESETS = ['#064035', '#123B67', '#4C286B', '#8B3A28'];
const ACTION_PRESETS = ['#17365D', '#B42318', '#047857', '#6D28D9', '#0F766E'];
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

type SettingsTab = 'general' | 'features' | 'backups' | 'plugins' | 'history' | 'privacy' | 'integrations';

export default function SettingsPage() {
  return (
    <Suspense fallback={null}>
      <SettingsView />
    </Suspense>
  );
}

function SettingsView() {
  const { user } = useAuth();
  const { preferences } = useTheme();
  const askedTab = useSearchParams().get('tab');
  const isAdmin = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r)));
  const canAdmin = isAdmin || Boolean(user?.permissions?.includes('settings.manage'));
  const canReadPlugins = isAdmin || Boolean(user?.permissions?.includes('plugins.read'));
  const canManagePlugins = isAdmin || Boolean(user?.permissions?.includes('plugins.manage'));
  const canHistory = isAdmin || Boolean(user?.permissions?.includes('settings.history'));
  const canPrivacy = isAdmin || Boolean(user?.permissions?.includes('privacy.manage'));
  const canIntegrations = (isAdmin || Boolean(user?.permissions?.includes('integrations.manage'))) && preferences.features?.integrations !== false;
  const initialTab: SettingsTab =
    askedTab === 'features' && canAdmin
      ? 'features'
      : askedTab === 'backups' && canAdmin
      ? 'backups'
      : askedTab === 'plugins' && canReadPlugins
      ? 'plugins'
      : askedTab === 'privacy' && canPrivacy
        ? 'privacy'
        : askedTab === 'integrations' && canIntegrations
          ? 'integrations'
        : (askedTab === 'history' || !canAdmin) && canHistory
          ? 'history'
          : !canAdmin && canPrivacy
            ? 'privacy'
            : 'general';
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  useOnChange(askedTab, (t) => {
    if (t === 'plugins' && canReadPlugins) setTab('plugins');
    else if (t === 'history' && canHistory) setTab('history');
    else if (t === 'privacy' && canPrivacy) setTab('privacy');
    else if (t === 'integrations' && canIntegrations) setTab('integrations');
    else if (t === 'general' && canAdmin) setTab('general');
    else if (t === 'features' && canAdmin) setTab('features');
    else if (t === 'backups' && canAdmin) setTab('backups');
  });

  if (!canAdmin && !canHistory && !canPrivacy) {
    return (
      <main className={`dashboard-content ${styles.page}`}>
        <PageHeader title="Configuración" description="Solo el administrador cambia la apariencia y las funciones de la empresa." />
      </main>
    );
  }
  // El formulario se arma con la configuración ya cargada (al recargar la página llega un instante después).
  const loaded = [preferences.logoDataUrl.length, preferences.brandColor, preferences.actionColor, preferences.enabledModules.join(',')].join('|');
  const tabs = [
    ...(canAdmin ? [{ id: 'general', label: 'Apariencia' }, { id: 'features', label: 'Tipo de negocio y funciones' }, { id: 'backups', label: 'Copias y nube' }] : []),
    ...(canReadPlugins && canAdmin ? [{ id: 'plugins', label: 'Plugins' }] : []),
    ...(canHistory ? [{ id: 'history', label: 'Historial de cambios' }] : []),
    ...(canPrivacy ? [{ id: 'privacy', label: 'Protección de datos' }] : []),
    ...(canIntegrations ? [{ id: 'integrations', label: 'Integraciones' }] : []),
  ];

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Plataforma"
        title="Configuración"
        description="Apariencia, tipo de negocio y funciones de la empresa, integraciones y plugins."
      />
      <Tabs value={tab} onChange={(next) => setTab(next as SettingsTab)} label="Secciones de configuración" items={tabs}>
        <div className={styles.tab}>
          {tab === 'general' && canAdmin && <SettingsForm key={loaded} />}
          {tab === 'features' && canAdmin && <FeaturesSettings />}
          {tab === 'backups' && canAdmin && <BackupsSettings />}
          {tab === 'history' && canHistory && <ConfigHistory />}
          {tab === 'privacy' && canPrivacy && <PrivacySettings />}
          {tab === 'integrations' && canIntegrations && <IntegrationsSettings />}
          {tab === 'plugins' && canReadPlugins && <PluginsSection canManage={canManagePlugins} />}
        </div>
      </Tabs>
    </main>
  );
}

function SettingsForm() {
  const { toast, confirm } = useFeedback();
  const { preferences, updatePreferences } = useTheme();
  const [logo, setLogo] = useState(preferences.logoDataUrl);
  const [brand, setBrand] = useState(preferences.brandColor);
  const [action, setAction] = useState(preferences.actionColor);
  const [saving, setSaving] = useState(false);

  function pickLogo(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 1024 * 1024) return toast('El logo debe pesar menos de 1 MB.', 'error');
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type)) return toast('Usa una imagen PNG, JPG, WEBP o SVG.', 'error');
    const reader = new FileReader();
    // Los PDF solo leen PNG o JPG: un WEBP o SVG se convierte a PNG aquí para que el logo salga también en los documentos.
    reader.onload = () => {
      const url = String(reader.result || '');
      if (file.type === 'image/png' || file.type === 'image/jpeg') return setLogo(url);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 600 / Math.max(img.naturalWidth || 600, img.naturalHeight || 600));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round((img.naturalWidth || 600) * scale));
        canvas.height = Math.max(1, Math.round((img.naturalHeight || 600) * scale));
        canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
        setLogo(canvas.toDataURL('image/png'));
      };
      img.onerror = () => toast('No se pudo leer la imagen.', 'error');
      img.src = url;
    };
    reader.onerror = () => toast('No se pudo leer la imagen.', 'error');
    reader.readAsDataURL(file);
  }

  async function persist(body: Pick<SettingsResponse, 'logoDataUrl' | 'brandColor' | 'actionColor'>, ok: string) {
    setSaving(true);
    try {
      const data = await api.patch<SettingsResponse>('/api/company/settings', body);
      updatePreferences({ companyName: data.companyName, logoDataUrl: data.logoDataUrl, brandColor: data.brandColor, actionColor: data.actionColor, enabledModules: data.enabledModules });
      setLogo(data.logoDataUrl);
      setBrand(data.brandColor);
      setAction(data.actionColor);
      toast(ok, 'success');
    } catch (err) {
      toast(message(err, 'No se pudo guardar la configuración.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    const ok = await confirm({ title: 'Restablecer apariencia', message: 'Quita el logo y vuelve a los colores de fábrica. El nombre de la empresa y las funciones no cambian.', confirmLabel: 'Restablecer' });
    if (ok) void persist({ logoDataUrl: '', brandColor: '#064035', actionColor: '#17365D' }, 'Apariencia restablecida.');
  }

  const color = (label: string, value: string, set: (v: string) => void, presets: string[]) => (
    <Field label={label}>
      <div className={styles.rowActions}>
        <input type="color" value={value} onChange={(e) => set(e.target.value)} aria-label={label} />
        <code>{value.toUpperCase()}</code>
        {presets.map((p) => (
          <button key={p} type="button" className={styles.colorDot} style={{ backgroundColor: p }} aria-label={`Usar ${p}`} onClick={() => set(p)} />
        ))}
      </div>
    </Field>
  );

  return (
    <>
      <div className={styles.filters} style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <p className={styles.muted}>Cómo se ve el sistema para toda la empresa. Qué módulos usa se elige en «Tipo de negocio y funciones».</p>
        <div className={styles.rowActions}>
          <Button variant="secondary" icon={<RotateCcw size={16} />} disabled={saving} onClick={() => void reset()}>Restablecer</Button>
          <Button icon={<Save size={16} />} loading={saving} onClick={() => void persist({ logoDataUrl: logo, brandColor: brand, actionColor: action }, 'Configuración guardada.')}>Guardar</Button>
        </div>
      </div>

      <div className={styles.twoCols}>
        <section className={styles.card}>
          <h3><Palette size={16} aria-hidden="true" /> Apariencia</h3>
          <Field label="Nombre que se muestra" hint="Es el nombre comercial: se cambia en Empresa.">
            <div className={styles.rowActions}>
              <strong>{preferences.companyName}</strong>
              <Link href="/company" className={styles.panelMore}>Editar en Empresa</Link>
            </div>
          </Field>
          <Field label="Logo" hint="PNG, JPG, WEBP o SVG de hasta 1 MB. Aparece en el menú y en el encabezado de los documentos PDF (órdenes de servicio técnico).">
            <div className={styles.rowActions}>
              <span className={styles.logoPreview} style={{ backgroundColor: brand }}>
                {logo ? <img src={logo} alt="Logo de la empresa" /> : <span>{preferences.companyName.trim().charAt(0).toUpperCase() || 'I'}</span>}
              </span>
              <label className={styles.panelMore} style={{ cursor: 'pointer' }}>
                <ImagePlus size={14} aria-hidden="true" /> Elegir imagen
                <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden onChange={pickLogo} />
              </label>
              {logo && <Button size="sm" variant="ghost" onClick={() => setLogo('')}>Quitar logo</Button>}
            </div>
          </Field>
          {color('Color del menú', brand, setBrand, BRAND_PRESETS)}
          {color('Color de los botones', action, setAction, ACTION_PRESETS)}
          <p className={styles.muted}>El tema claro u oscuro es de cada persona: se cambia en la barra de arriba.</p>
        </section>

      </div>
    </>
  );
}
