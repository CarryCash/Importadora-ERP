'use client';

import { Suspense, useState, type ChangeEvent } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ImagePlus, Palette, RotateCcw, Save } from 'lucide-react';
import { Button, Field, PageHeader, Tabs, useFeedback } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { defaultSidebarModules, useTheme } from '@/components/ThemeProvider';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { useOnChange } from '@/lib/use-on-change';
import { MODULES } from '@/modules/registry';
import { PluginsSection } from './PluginsSection';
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
/** Módulos que se pueden ocultar: los disponibles que no son fijos (Inicio, Cajas, Equipo, Empresa…). */
const OPTIONAL = MODULES.filter((m) => m.status === 'available' && !m.alwaysEnabled);
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

type SettingsTab = 'general' | 'plugins' | 'history';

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
  const initialTab: SettingsTab =
    askedTab === 'plugins' && canReadPlugins ? 'plugins' : (askedTab === 'history' || !canAdmin) && canHistory ? 'history' : 'general';
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  useOnChange(askedTab, (t) => {
    if (t === 'plugins' && canReadPlugins) setTab('plugins');
    else if (t === 'history' && canHistory) setTab('history');
    else if (t === 'general' && canAdmin) setTab('general');
  });

  if (!canAdmin && !canHistory) {
    return (
      <main className={`dashboard-content ${styles.page}`}>
        <PageHeader title="Configuración" description="Solo el administrador cambia la apariencia y los módulos de la empresa." />
      </main>
    );
  }
  // El formulario se arma con la configuración ya cargada (al recargar la página llega un instante después).
  const loaded = [preferences.logoDataUrl.length, preferences.brandColor, preferences.actionColor, preferences.enabledModules.join(',')].join('|');
  const tabs = [
    ...(canAdmin ? [{ id: 'general', label: 'Apariencia y módulos' }] : []),
    ...(canReadPlugins && canAdmin ? [{ id: 'plugins', label: 'Plugins' }] : []),
    ...(canHistory ? [{ id: 'history', label: 'Historial de cambios' }] : []),
  ];

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Plataforma"
        title="Configuración"
        description="Apariencia del sistema, módulos visibles y administración modular de plugins."
      />
      <Tabs value={tab} onChange={(next) => setTab(next as SettingsTab)} label="Secciones de configuración" items={tabs}>
        <div className={styles.tab}>
          {tab === 'general' && canAdmin && <SettingsForm key={loaded} />}
          {tab === 'history' && canHistory && <ConfigHistory />}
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
  const [enabled, setEnabled] = useState<string[]>(preferences.enabledModules);
  const [saving, setSaving] = useState(false);

  function pickLogo(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 1024 * 1024) return toast('El logo debe pesar menos de 1 MB.', 'error');
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type)) return toast('Usa una imagen PNG, JPG, WEBP o SVG.', 'error');
    const reader = new FileReader();
    reader.onload = () => setLogo(String(reader.result || ''));
    reader.onerror = () => toast('No se pudo leer la imagen.', 'error');
    reader.readAsDataURL(file);
  }

  async function persist(body: Omit<SettingsResponse, 'companyName'>, ok: string) {
    setSaving(true);
    try {
      const data = await api.patch<SettingsResponse>('/api/company/settings', body);
      updatePreferences({ companyName: data.companyName, logoDataUrl: data.logoDataUrl, brandColor: data.brandColor, actionColor: data.actionColor, enabledModules: data.enabledModules });
      setLogo(data.logoDataUrl);
      setBrand(data.brandColor);
      setAction(data.actionColor);
      setEnabled(data.enabledModules);
      toast(ok, 'success');
    } catch (err) {
      toast(message(err, 'No se pudo guardar la configuración.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    const ok = await confirm({ title: 'Restablecer apariencia', message: 'Quita el logo y vuelve a los colores y módulos de fábrica. El nombre de la empresa no cambia.', confirmLabel: 'Restablecer' });
    if (ok) void persist({ logoDataUrl: '', brandColor: '#064035', actionColor: '#17365D', enabledModules: [...defaultSidebarModules] }, 'Apariencia restablecida.');
  }

  const toggle = (id: string) => setEnabled((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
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
        <p className={styles.muted}>Cómo se ve el sistema para toda la empresa y qué módulos aparecen en el menú.</p>
        <div className={styles.rowActions}>
          <Button variant="secondary" icon={<RotateCcw size={16} />} disabled={saving} onClick={() => void reset()}>Restablecer</Button>
          <Button icon={<Save size={16} />} loading={saving} onClick={() => void persist({ logoDataUrl: logo, brandColor: brand, actionColor: action, enabledModules: [...new Set(['dashboard', ...enabled])] }, 'Configuración guardada.')}>Guardar</Button>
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
          <Field label="Logo" hint="PNG, JPG, WEBP o SVG de hasta 1 MB. Aparece en el menú.">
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

        <section className={styles.card}>
          <h3>Módulos visibles</h3>
          <p className={styles.muted}>
            Oculta del menú lo que la empresa no usa. Solo cambia el menú, no los permisos: quien tenga permiso aún puede abrir la pantalla.
            Inicio, Cajas y turnos, Equipo, Empresa, Parámetros tributarios y Configuración siempre se muestran.
          </p>
          <div className={styles.checkGrid}>
            {OPTIONAL.map((m) => (
              <label key={m.id} className={styles.checkItem}>
                <input type="checkbox" checked={enabled.includes(m.id)} onChange={() => toggle(m.id)} />
                <span><strong>{m.name}</strong><small>{m.children?.map((c) => c.label).join(' · ') ?? ''}</small></span>
              </label>
            ))}
          </div>
        </section>
      </div>

      <SalesOptions />
    </>
  );
}

/**
 * Cómo vende la empresa (D47). Funciones que se encienden según el tipo de negocio: una distribuidora
 * o importadora suele vender a crédito; un negocio pequeño, solo al contado. Se guarda al instante.
 */
function SalesOptions() {
  const { toast } = useFeedback();
  const { preferences } = useTheme();
  const settings = useApiQuery<SettingsResponse>('/api/company/settings', { staleTime: 0 });
  const [saving, setSaving] = useState(false);
  const on = Boolean(settings.data?.creditSales);
  async function setCredit(value: boolean) {
    setSaving(true);
    try {
      // Se envía la apariencia ya guardada para no cambiarla.
      await api.patch('/api/company/settings', { logoDataUrl: preferences.logoDataUrl, brandColor: preferences.brandColor, actionColor: preferences.actionColor, enabledModules: preferences.enabledModules, creditSales: value });
      await settings.refresh();
      toast(value ? 'Ventas a crédito activadas.' : 'Ventas a crédito desactivadas.', 'success');
    } catch (err) {
      toast(message(err, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className={styles.card}>
      <h3>Cómo vende la empresa</h3>
      <label className={styles.checkItem}>
        <input type="checkbox" checked={on} disabled={!settings.data || saving} onChange={(e) => void setCredit(e.target.checked)} />
        <span>
          <strong>Vendo a crédito</strong>
          <small>
            En el punto de venta aparece la forma de pago «Crédito» para clientes con cupo aprobado (se da en Clientes). La deuda vence según los días de plazo del
            cliente; si la venta pasa el cupo o el cliente tiene deudas vencidas, la autoriza un supervisor. Lo que se debe y los cobros se ven en Finanzas → Por cobrar.
          </small>
        </span>
      </label>
    </section>
  );
}
