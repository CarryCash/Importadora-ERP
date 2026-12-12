'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Pencil, Plus, Power, Save, Trash2 } from 'lucide-react';
import { Badge, Button, DataTable, Dialog, Field, Input, PageHeader, Select, Skeleton, Tabs, useFeedback, type Column } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { validateEcuadorianID } from '@/lib/ecuador-id-validator';
import { SriLookup } from '@/components/SriLookup';
import type { SriEstablishment, SriTaxpayer } from '@/lib/sri';
import { ecuadorData } from '@/lib/ecuador-data';
import { useTheme } from '@/components/ThemeProvider';
import styles from './company.module.css';
import { useOnChange } from '@/lib/use-on-change';

/*
 * Empresa (D22): el administrador configura sin programadores
 *   - datos tributarios que salen en los comprobantes,
 *   - sucursales y su código de establecimiento del SRI,
 *   - formas de pago que ofrecen el POS y las ventas,
 *   - cuentas de dinero y, por forma de pago, cuenta de destino, comisión y cuadre al cierre (D59).
 */

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const PROVINCES = ecuadorData.provincias.map((p) => p.nombre);
const cantonsOf = (province: string | null | undefined) => ecuadorData.provincias.find((p) => p.nombre === province)?.cantones ?? [];

const REGIMES = [
  { value: 'GENERAL', label: 'Régimen general' },
  { value: 'RIMPE_EMPRENDEDOR', label: 'RIMPE · Emprendedor' },
  { value: 'RIMPE_NEGOCIO_POPULAR', label: 'RIMPE · Negocio popular' },
];

const KINDS: Array<{ value: string; label: string; hint: string }> = [
  { value: 'cash', label: 'Efectivo', hint: 'Entra al arqueo de caja y permite vuelto.' },
  { value: 'card', label: 'Tarjeta', hint: 'Débito o crédito: pide autorización del voucher, últimos 4 dígitos y lote (nunca el número completo).' },
  { value: 'transfer', label: 'Transferencia', hint: 'Transferencia bancaria: pide banco y número; se puede adjuntar el comprobante.' },
  { value: 'deposit', label: 'Depósito', hint: 'Depósito en ventanilla: pide banco y número de depósito.' },
  { value: 'mobile_payment', label: 'Pago móvil', hint: 'DeUna, Payphone, billeteras.' },
  { value: 'cheque', label: 'Cheque', hint: 'Número de cheque como referencia.' },
  { value: 'other', label: 'Otro', hint: 'Compensación, crédito comercial u otros.' },
];

export default function CompanyPage() {
  return (
    <Suspense fallback={null}>
      <CompanyView />
    </Suspense>
  );
}

function CompanyView() {
  // Enlace del buscador (D66): /company?tab=branches|payments|accounts.
  const askedTab = useSearchParams().get('tab');
  const known = ['profile', 'branches', 'payments', 'accounts'];
  const [tab, setTab] = useState(askedTab && known.includes(askedTab) ? askedTab : 'profile');
  useOnChange(askedTab, (t) => {
    if (t && known.includes(t)) setTab(t);
  });
  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader eyebrow="Administración" title="Empresa" description="Datos tributarios, sucursales y formas de pago. Todo lo que cambies aquí se aplica de inmediato en el ERP y el POS." />
      <Tabs
        value={tab}
        onChange={setTab}
        label="Secciones de la empresa"
        items={[
          { id: 'profile', label: 'Datos tributarios' },
          { id: 'branches', label: 'Sucursales' },
          { id: 'payments', label: 'Formas de pago' },
          { id: 'accounts', label: 'Cuentas de dinero' },
        ]}
      >
        <div className={styles.tabBody}>
          {tab === 'profile' && <ProfileTab />}
          {tab === 'branches' && <BranchesTab />}
          {tab === 'payments' && <PaymentsTab />}
          {tab === 'accounts' && <AccountsTab />}
        </div>
      </Tabs>
    </main>
  );
}

/* ─── Datos tributarios ───────────────────────────────────────────────────── */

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

function ProfileTab() {
  const profile = useApiQuery<Profile>('/api/company/profile', { staleTime: 0 });
  if (profile.loading) return <Skeleton height={300} />;
  if (profile.error || !profile.data) return <p className={styles.error}>{profile.error?.message ?? 'No se pudo cargar la empresa.'}</p>;
  return <ProfileForm key={JSON.stringify(profile.data)} initial={profile.data} onSaved={() => void profile.refresh()} />;
}

function ProfileForm({ initial, onSaved }: { initial: Profile; onSaved: () => void }) {
  const { toast } = useFeedback();
  const { updatePreferences } = useTheme();
  const [form, setForm] = useState({
    ...initial,
    special_taxpayer_resolution: initial.special_taxpayer_resolution ?? '',
    withholding_agent_resolution: initial.withholding_agent_resolution ?? '',
    main_address: initial.main_address ?? '',
    phone: initial.phone ?? '',
    email: initial.email ?? '',
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const [establishments, setEstablishments] = useState<{ list: SriEstablishment[]; total: number } | null>(null);
  const ruc = validateEcuadorianID(form.tax_id.trim());
  const rucError = form.tax_id.trim().length !== 13 ? 'El RUC tiene 13 dígitos.' : ruc.isValid ? null : ruc.error ?? 'RUC no válido.';

  /** Copia lo que trae el SRI (D65) y muestra los establecimientos registrados. */
  function fillFromSri(t: SriTaxpayer) {
    const main = t.establishments.find((e) => e.main && e.open) ?? t.establishments.find((e) => e.number === '001');
    set({
      ...(t.legal_name ? { legal_name: t.legal_name } : {}),
      ...(t.trade_name && !form.trade_name.trim() ? { trade_name: t.trade_name } : {}),
      ...(t.sri_regime ? { sri_regime: t.sri_regime } : {}),
      ...(t.accounting_required !== null ? { accounting_required: t.accounting_required } : {}),
      ...(t.special_taxpayer !== null ? { special_taxpayer: t.special_taxpayer } : {}),
      ...(main?.address ? { main_address: main.address } : {}),
    });
    setEstablishments({ list: t.establishments, total: t.establishments_total });
  }

  async function save() {
    setSaving(true);
    try {
      await api.patch('/api/company/profile', {
        ...form,
        tax_id: form.tax_id.trim(),
        special_taxpayer_resolution: form.special_taxpayer ? form.special_taxpayer_resolution : null,
      });
      toast('Datos de la empresa guardados.', 'success');
      // El nombre comercial es el que se ve en el menú (D43): se actualiza sin recargar.
      if (form.trade_name.trim()) updatePreferences({ companyName: form.trade_name.trim() });
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudieron guardar los datos.'), 'error');
      setSaving(false);
    }
  }

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <fieldset className={styles.fieldset}>
        <legend>Identificación (como figura en el RUC)</legend>
        <div className={styles.grid3}>
          <Field label="RUC" error={form.tax_id && rucError ? rucError : undefined} hint={!rucError ? (ruc.unverified ? '✓ Formato válido · se confirmará con el SRI al guardar' : '✓ RUC válido') : undefined}>
            <Input value={form.tax_id} inputMode="numeric" maxLength={13} onChange={(e) => set({ tax_id: e.target.value.replace(/\D/g, '') })} />
          </Field>
          <Field label="Razón social">
            <Input value={form.legal_name} onChange={(e) => set({ legal_name: e.target.value })} />
          </Field>
          <Field label="Nombre comercial">
            <Input value={form.trade_name} onChange={(e) => set({ trade_name: e.target.value })} />
          </Field>
        </div>
        <SriLookup key={form.tax_id} number={rucError ? '' : form.tax_id} onFound={fillFromSri} />
        {establishments && establishments.list.length > 0 && (
          <div className={styles.sriEstablishments}>
            <strong>
              Establecimientos en el SRI ({establishments.total}
              {establishments.total > establishments.list.length ? `, se muestran ${establishments.list.length}` : ''}). Cada sucursal del ERP usará uno de estos códigos al facturar.
            </strong>
            <table>
              <thead>
                <tr><th>Código</th><th>Dirección</th><th>Estado</th></tr>
              </thead>
              <tbody>
                {establishments.list.map((e) => (
                  <tr key={e.number}>
                    <td>{e.number}{e.main ? ' · matriz' : ''}</td>
                    <td>{e.trade_name ? `${e.trade_name} — ` : ''}{e.address}</td>
                    <td>{e.open ? 'Abierto' : 'Cerrado'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </fieldset>
      <fieldset className={styles.fieldset}>
        <legend>Condición tributaria</legend>
        <div className={styles.grid3}>
          <Field label="Régimen">
            <Select value={form.sri_regime} onChange={(e) => set({ sri_regime: e.target.value })}>
              {REGIMES.map((r) => (
                <option key={r.value} value={r.value}>{r.label}</option>
              ))}
            </Select>
          </Field>
          <Field label="Resolución de agente de retención (si aplica)">
            <Input value={form.withholding_agent_resolution} onChange={(e) => set({ withholding_agent_resolution: e.target.value })} placeholder="NAC-DNCRASC20-00000001" />
          </Field>
          {form.special_taxpayer && (
            <Field label="Resolución de contribuyente especial">
              <Input value={form.special_taxpayer_resolution} onChange={(e) => set({ special_taxpayer_resolution: e.target.value })} />
            </Field>
          )}
        </div>
        <div className={styles.checks}>
          <label>
            <input type="checkbox" checked={form.accounting_required} onChange={(e) => set({ accounting_required: e.target.checked })} /> Obligada a llevar contabilidad
          </label>
          <label>
            <input type="checkbox" checked={form.special_taxpayer} onChange={(e) => set({ special_taxpayer: e.target.checked })} /> Contribuyente especial
          </label>
        </div>
      </fieldset>
      <fieldset className={styles.fieldset}>
        <legend>Matriz y contacto</legend>
        <div className={styles.grid3}>
          <Field label="Dirección de la matriz">
            <Input value={form.main_address} onChange={(e) => set({ main_address: e.target.value })} />
          </Field>
          <Field label="Teléfono">
            <Input value={form.phone} onChange={(e) => set({ phone: e.target.value })} />
          </Field>
          <Field label="Correo">
            <Input value={form.email} inputMode="email" onChange={(e) => set({ email: e.target.value })} />
          </Field>
        </div>
      </fieldset>
      <div className={styles.actions}>
        <Button type="submit" icon={<Save size={16} />} loading={saving} disabled={Boolean(rucError) || !form.legal_name.trim() || !form.trade_name.trim()}>
          Guardar datos
        </Button>
      </div>
    </form>
  );
}

/* ─── Sucursales ──────────────────────────────────────────────────────────── */

interface Branch {
  id: string;
  code: string;
  name: string;
  establishment_code: string | null;
  address: string | null;
  city: string | null;
  province: string | null;
  phone: string | null;
  is_active: boolean;
  cost_center_id?: string | null;
  terminals: number;
  warehouses: number;
}

function BranchesTab() {
  const { toast } = useFeedback();
  const branches = useApiQuery<Branch[]>('/api/company/branches', { staleTime: 0 });
  const [editing, setEditing] = useState<Partial<Branch> | null>(null);
  const rows = branches.data ?? [];

  async function toggle(b: Branch) {
    try {
      await api.patch(`/api/company/branches/${b.id}`, { is_active: !b.is_active });
      toast(b.is_active ? `${b.name} desactivada.` : `${b.name} activada.`, 'success');
      void branches.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar la sucursal.'), 'error');
    }
  }

  const columns: Column<Branch>[] = [
    { key: 'establishment_code', header: 'Establecimiento SRI', render: (b) => <strong className={styles.mono}>{b.establishment_code ?? '—'}</strong>, sortValue: (b) => b.establishment_code },
    { key: 'name', header: 'Sucursal', render: (b) => <>{b.name}<span className={styles.muted}>Código {b.code}</span></>, sortValue: (b) => b.name },
    { key: 'city', header: 'Ubicación', render: (b) => [b.address, b.city, b.province].filter(Boolean).join(', ') || '—' },
    { key: 'terminals', header: 'Cajas / bodegas', render: (b) => `${b.terminals} / ${b.warehouses}` },
    { key: 'is_active', header: 'Estado', render: (b) => <Badge tone={b.is_active ? 'success' : 'neutral'}>{b.is_active ? 'Activa' : 'Inactiva'}</Badge> },
    {
      key: 'actions',
      header: '',
      render: (b) => (
        <span className={styles.rowActions}>
          <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(b)}>Editar</Button>
          <Button variant="ghost" size="sm" icon={<Power size={14} />} onClick={() => void toggle(b)}>{b.is_active ? 'Desactivar' : 'Activar'}</Button>
        </span>
      ),
    },
  ];

  const nextEstablishment = String(Math.max(0, ...rows.map((b) => Number(b.establishment_code) || 0)) + 1).padStart(3, '0');

  return (
    <div className={styles.stack}>
      <div className={styles.sectionHead}>
        <p className={styles.hint}>
          El establecimiento (3 dígitos) es la primera parte del número de los comprobantes del SRI: <span className={styles.mono}>001</span>-001-000000123. Las sucursales no se eliminan
          porque guardan ventas e inventario: desactívalas.
        </p>
        <Button icon={<Plus size={16} />} onClick={() => setEditing({ establishment_code: nextEstablishment })}>Nueva sucursal</Button>
      </div>
      <DataTable caption="Sucursales" columns={columns} rows={rows} getRowKey={(b) => b.id} loading={branches.loading} emptyTitle="Sin sucursales" />
      {editing && <BranchDialog branch={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void branches.refresh(); }} />}
    </div>
  );
}

function BranchDialog({ branch, onClose, onSaved }: { branch: Partial<Branch>; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const editing = Boolean(branch.id);
  const [form, setForm] = useState({
    code: branch.code ?? '',
    name: branch.name ?? '',
    establishment_code: branch.establishment_code ?? '',
    province: branch.province ?? '',
    city: branch.city ?? '',
    address: branch.address ?? '',
    phone: branch.phone ?? '',
    cost_center_id: branch.cost_center_id ?? '',
  });
  const centers = useApiQuery<Array<{ id: string; code: string; name: string }>>('/api/accounting/cost-centers', { staleTime: 60_000 }).data ?? [];
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  async function save() {
    setSaving(true);
    try {
      const body = { ...form, cost_center_id: form.cost_center_id || null };
      if (editing) await api.patch(`/api/company/branches/${branch.id}`, body);
      else await api.post('/api/company/branches', body);
      toast(editing ? 'Sucursal actualizada.' : 'Sucursal creada. Crea su bodega en Bodega → Bodegas y ubicaciones y su caja en Cajas y turnos.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar la sucursal.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={editing ? `Editar ${branch.name}` : 'Nueva sucursal'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!form.name.trim() || !/^\d{3}$/.test(form.establishment_code) || (!editing && !form.code.trim())} onClick={() => void save()}>
            Guardar
          </Button>
        </>
      }
    >
      <div className={styles.grid3}>
        <Field label="Código interno" hint={editing ? 'No se cambia: lo usa la numeración de ventas.' : 'Ej.: NORTE, GYE-01'}>
          <Input value={form.code} disabled={editing} onChange={(e) => set({ code: e.target.value.toUpperCase() })} maxLength={20} />
        </Field>
        <Field label="Nombre">
          <Input value={form.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="Establecimiento SRI">
          <Input value={form.establishment_code} inputMode="numeric" maxLength={3} onChange={(e) => set({ establishment_code: e.target.value.replace(/\D/g, '') })} />
        </Field>
        <Field label="Provincia">
          <Select value={form.province} onChange={(e) => set({ province: e.target.value, city: '' })}>
            <option value="">Elige…</option>
            {PROVINCES.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </Select>
        </Field>
        <Field label="Cantón">
          <Select value={form.city} disabled={!form.province} onChange={(e) => set({ city: e.target.value })}>
            <option value="">Elige…</option>
            {cantonsOf(form.province).map((c) => (
              <option key={c}>{c}</option>
            ))}
            {form.city && !cantonsOf(form.province).includes(form.city) && <option>{form.city}</option>}
          </Select>
        </Field>
        <Field label="Teléfono">
          <Input value={form.phone} onChange={(e) => set({ phone: e.target.value })} />
        </Field>
        <Field label="Centro de costo contable" hint="Ventas y gastos de esta sucursal se asignan a este centro. Se crean en Finanzas → Centros de costo.">
          <Select value={form.cost_center_id} onChange={(e) => set({ cost_center_id: e.target.value })}>
            <option value="">Sin centro de costo</option>
            {centers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} · {c.name}
              </option>
            ))}
            {form.cost_center_id && !centers.some((c) => c.id === form.cost_center_id) && <option value={form.cost_center_id}>Asignado</option>}
          </Select>
        </Field>
      </div>
      <Field label="Dirección">
        <Input value={form.address} onChange={(e) => set({ address: e.target.value })} />
      </Field>
    </Dialog>
  );
}

/* ─── Formas de pago ──────────────────────────────────────────────────────── */

interface Method {
  id: string;
  name: string;
  kind: string;
  sri_code: string;
  requires_reference: boolean;
  is_active: boolean;
  sort_order: number;
  uses: number;
  reconcile_at_close: boolean;
  account_id: string | null;
  account_name: string | null;
  commission_percent: number;
  commission_fixed: number;
}

const commissionText = (m: Pick<Method, 'commission_percent' | 'commission_fixed'>) =>
  [m.commission_percent > 0 ? `${m.commission_percent} %` : null, m.commission_fixed > 0 ? `$${m.commission_fixed.toFixed(2)} por operación` : null].filter(Boolean).join(' + ') || 'Sin comisión';

function PaymentsTab() {
  const { toast, confirm } = useFeedback();
  const data = useApiQuery<{ methods: Method[]; sri_codes: Record<string, string> }>('/api/payment-methods/all', { staleTime: 0 });
  const [editing, setEditing] = useState<Partial<Method> | null>(null);
  const sriCodes = data.data?.sri_codes ?? {};

  async function toggle(m: Method) {
    try {
      await api.patch(`/api/payment-methods/${m.id}`, { is_active: !m.is_active });
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar.'), 'error');
    }
  }

  async function remove(m: Method) {
    const ok = await confirm({ title: `Eliminar «${m.name}»`, message: 'Solo se elimina si nunca se usó en una venta; si ya se usó, desactívala.', confirmLabel: 'Eliminar', danger: true });
    if (!ok) return;
    try {
      await api.post(`/api/payment-methods/${m.id}/delete`);
      toast('Forma de pago eliminada.', 'success');
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo eliminar.'), 'error');
    }
  }

  const columns: Column<Method>[] = [
    { key: 'name', header: 'Forma de pago', render: (m) => <><strong>{m.name}</strong><span className={styles.muted}>{KINDS.find((k) => k.value === m.kind)?.label}{m.requires_reference ? ' · pide referencia' : ''}</span></>, sortValue: (m) => m.sort_order },
    { key: 'sri_code', header: 'Forma de pago SRI', render: (m) => <><span className={styles.mono}>{m.sri_code}</span> · {sriCodes[m.sri_code] ?? ''}</> },
    {
      key: 'account',
      header: 'Llega a',
      render: (m) =>
        m.kind === 'cash' ? (
          <span className={styles.muted}>Arqueo de caja</span>
        ) : (
          <>
            {m.account_name ?? <span className={styles.muted}>Sin cuenta</span>}
            <span className={styles.muted}>{commissionText(m)}{m.reconcile_at_close ? ' · se cuadra al cerrar' : ''}</span>
          </>
        ),
    },
    { key: 'uses', header: 'Usos', align: 'right', render: (m) => m.uses },
    { key: 'is_active', header: 'Estado', render: (m) => <Badge tone={m.is_active ? 'success' : 'neutral'}>{m.is_active ? 'Activa' : 'Inactiva'}</Badge> },
    {
      key: 'actions',
      header: '',
      render: (m) => (
        <span className={styles.rowActions}>
          <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(m)}>Editar</Button>
          {m.kind !== 'cash' && (
            <>
              <Button variant="ghost" size="sm" icon={<Power size={14} />} onClick={() => void toggle(m)}>{m.is_active ? 'Desactivar' : 'Activar'}</Button>
              <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} onClick={() => void remove(m)}>Eliminar</Button>
            </>
          )}
        </span>
      ),
    },
  ];

  return (
    <div className={styles.stack}>
      <div className={styles.sectionHead}>
        <p className={styles.hint}>Estas son las opciones que ve el cajero al cobrar. El código SRI es la forma de pago que irá en la factura electrónica. El efectivo es único y no se desactiva: lo usa el arqueo.</p>
        <Button icon={<Plus size={16} />} onClick={() => setEditing({ kind: 'transfer', sri_code: '20', requires_reference: true, is_active: true, sort_order: 100 })}>Nueva forma de pago</Button>
      </div>
      {data.loading ? <Skeleton height={200} /> : <DataTable caption="Formas de pago" columns={columns} rows={data.data?.methods ?? []} getRowKey={(m) => m.id} emptyTitle="Sin formas de pago" />}
      {editing && <MethodDialog method={editing} sriCodes={sriCodes} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void data.refresh(); }} />}
    </div>
  );
}

function MethodDialog({ method, sriCodes, onClose, onSaved }: { method: Partial<Method>; sriCodes: Record<string, string>; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const editing = Boolean(method.id);
  const [form, setForm] = useState({
    name: method.name ?? '',
    kind: method.kind ?? 'transfer',
    sri_code: method.sri_code ?? '20',
    requires_reference: method.requires_reference ?? false,
    sort_order: String(method.sort_order ?? 100),
    reconcile_at_close: method.reconcile_at_close ?? method.kind === 'card',
    account_id: method.account_id ?? '',
    commission_percent: String(method.commission_percent ?? 0),
    commission_fixed: String(method.commission_fixed ?? 0),
  });
  const accounts = useApiQuery<Account[]>('/api/money-accounts');
  const pct = Number(form.commission_percent.replace(',', '.'));
  const fixed = Number(form.commission_fixed.replace(',', '.'));
  const badCommission = !Number.isFinite(pct) || pct < 0 || pct > 100 || !Number.isFinite(fixed) || fixed < 0;
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const isCash = method.kind === 'cash';

  async function save() {
    setSaving(true);
    const body = {
      ...form,
      sort_order: Number.parseInt(form.sort_order, 10) || 100,
      account_id: form.account_id || null,
      commission_percent: isCash ? 0 : pct,
      commission_fixed: isCash ? 0 : fixed,
      reconcile_at_close: isCash ? false : form.reconcile_at_close,
    };
    try {
      if (editing) await api.patch(`/api/payment-methods/${method.id}`, body);
      else await api.post('/api/payment-methods', body);
      toast('Forma de pago guardada.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={editing ? `Editar ${method.name}` : 'Nueva forma de pago'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!form.name.trim() || badCommission} onClick={() => void save()}>Guardar</Button>
        </>
      }
    >
      <div className={styles.form}>
        <Field label="Nombre que ve el cajero">
          <Input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Payphone, Tarjeta Diners…" data-autofocus />
        </Field>
        <div className={styles.grid2}>
          <Field label="Tipo" hint={KINDS.find((k) => k.value === form.kind)?.hint}>
            <Select value={form.kind} disabled={isCash} onChange={(e) => set({ kind: e.target.value })}>
              {KINDS.filter((k) => isCash || k.value !== 'cash').map((k) => (
                <option key={k.value} value={k.value}>{k.label}</option>
              ))}
            </Select>
          </Field>
          <Field label="Forma de pago SRI">
            <Select value={form.sri_code} onChange={(e) => set({ sri_code: e.target.value })}>
              {Object.entries(sriCodes).map(([code, label]) => (
                <option key={code} value={code}>{code} · {label}</option>
              ))}
            </Select>
          </Field>
          <Field label="Orden en la lista">
            <Input inputMode="numeric" value={form.sort_order} onChange={(e) => set({ sort_order: e.target.value.replace(/\D/g, '') })} />
          </Field>
        </div>
        <label className={styles.checkInline}>
          <input type="checkbox" checked={form.requires_reference} onChange={(e) => set({ requires_reference: e.target.checked })} /> Exigir referencia al cobrar (voucher, lote, n.º de transacción o de cheque)
        </label>
        {!isCash && form.kind !== 'cash' && (
          <>
            <h3 className={styles.subTitle}>Dinero y cuadre</h3>
            <div className={styles.grid2}>
              <Field label="Cuenta a la que llega" hint="Banco, procesador de tarjetas o billetera. Se crean en «Cuentas de dinero».">
                <Select value={form.account_id} onChange={(e) => set({ account_id: e.target.value })}>
                  <option value="">Sin cuenta asignada</option>
                  {(accounts.data ?? []).filter((a) => a.is_active || a.id === form.account_id).map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Comisión (%)" hint="Lo que cobra el banco o procesador sobre el monto.">
                <Input inputMode="decimal" value={form.commission_percent} onChange={(e) => set({ commission_percent: e.target.value })} />
              </Field>
              <Field label="Comisión fija por operación ($)">
                <Input inputMode="decimal" value={form.commission_fixed} onChange={(e) => set({ commission_fixed: e.target.value })} />
              </Field>
            </div>
            {badCommission && <p className={styles.errorText}>La comisión debe estar entre 0 y 100 % y la fija no puede ser negativa.</p>}
            <label className={styles.checkInline}>
              <input type="checkbox" checked={form.reconcile_at_close} onChange={(e) => set({ reconcile_at_close: e.target.checked })} /> Se cuadra al cerrar la caja: el cajero declara el total del datáfono, la app o los comprobantes
            </label>
          </>
        )}
      </div>
    </Dialog>
  );
}

/* ─── Cuentas de dinero (D59) ─────────────────────────────────────────────── */

interface Account {
  id: string;
  name: string;
  kind: string;
  bank_name: string | null;
  account_number: string | null;
  notes: string | null;
  is_active: boolean;
  methods: number;
}

const ACCOUNT_KINDS: Array<{ value: string; label: string }> = [
  { value: 'bank', label: 'Cuenta bancaria' },
  { value: 'processor', label: 'Procesador de tarjetas' },
  { value: 'wallet', label: 'Billetera o pago móvil' },
  { value: 'vault', label: 'Caja fuerte' },
  { value: 'other', label: 'Otra' },
];

function AccountsTab() {
  const { toast } = useFeedback();
  const data = useApiQuery<Account[]>('/api/money-accounts', { staleTime: 0 });
  const [editing, setEditing] = useState<Partial<Account> | null>(null);

  async function toggle(account: Account) {
    try {
      await api.patch(`/api/money-accounts/${account.id}`, { is_active: !account.is_active });
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar.'), 'error');
    }
  }

  const columns: Column<Account>[] = [
    {
      key: 'name',
      header: 'Cuenta',
      render: (a) => <><strong>{a.name}</strong><span className={styles.muted}>{ACCOUNT_KINDS.find((k) => k.value === a.kind)?.label}</span></>,
      sortValue: (a) => a.name,
    },
    { key: 'bank', header: 'Banco y número', render: (a) => [a.bank_name, a.account_number].filter(Boolean).join(' · ') || '—' },
    { key: 'methods', header: 'Formas de pago', align: 'right', render: (a) => a.methods },
    { key: 'is_active', header: 'Estado', render: (a) => <Badge tone={a.is_active ? 'success' : 'neutral'}>{a.is_active ? 'Activa' : 'Inactiva'}</Badge> },
    {
      key: 'actions',
      header: '',
      render: (a) => (
        <span className={styles.rowActions}>
          <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(a)}>Editar</Button>
          <Button variant="ghost" size="sm" icon={<Power size={14} />} onClick={() => void toggle(a)}>{a.is_active ? 'Desactivar' : 'Activar'}</Button>
        </span>
      ),
    },
  ];

  return (
    <div className={styles.stack}>
      <div className={styles.sectionHead}>
        <p className={styles.hint}>A dónde llega lo que se cobra: la cuenta del banco, el procesador de tarjetas o la billetera. Asigna cada forma de pago a su cuenta para saber cuánto debe llegar (descontada la comisión) en cada cierre de caja.</p>
        <Button icon={<Plus size={16} />} onClick={() => setEditing({ kind: 'bank', is_active: true })}>Nueva cuenta</Button>
      </div>
      {data.loading ? <Skeleton height={160} /> : <DataTable caption="Cuentas de dinero" columns={columns} rows={data.data ?? []} getRowKey={(a) => a.id} emptyTitle="Sin cuentas" emptyDescription="Crea la cuenta del banco o del procesador de tarjetas." />}
      {editing && <AccountDialog account={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void data.refresh(); }} />}
    </div>
  );
}

function AccountDialog({ account, onClose, onSaved }: { account: Partial<Account>; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const editing = Boolean(account.id);
  const [form, setForm] = useState({
    name: account.name ?? '',
    kind: account.kind ?? 'bank',
    bank_name: account.bank_name ?? '',
    account_number: account.account_number ?? '',
    notes: account.notes ?? '',
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  async function save() {
    setSaving(true);
    try {
      if (editing) await api.patch(`/api/money-accounts/${account.id}`, form);
      else await api.post('/api/money-accounts', form);
      toast('Cuenta guardada.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={editing ? `Editar ${account.name}` : 'Nueva cuenta de dinero'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!form.name.trim()} onClick={() => void save()}>Guardar</Button>
        </>
      }
    >
      <div className={styles.form}>
        <div className={styles.grid2}>
          <Field label="Nombre">
            <Input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Banco Pichincha corriente, Datafast…" data-autofocus />
          </Field>
          <Field label="Tipo">
            <Select value={form.kind} onChange={(e) => set({ kind: e.target.value })}>
              {ACCOUNT_KINDS.map((k) => (
                <option key={k.value} value={k.value}>{k.label}</option>
              ))}
            </Select>
          </Field>
          <Field label="Banco o entidad">
            <Input value={form.bank_name} onChange={(e) => set({ bank_name: e.target.value })} />
          </Field>
          <Field label="Número de cuenta de la empresa" hint="Opcional. Solo la cuenta propia de la empresa.">
            <Input value={form.account_number} onChange={(e) => set({ account_number: e.target.value })} maxLength={40} />
          </Field>
        </div>
        <Field label="Notas">
          <Input value={form.notes} onChange={(e) => set({ notes: e.target.value })} maxLength={300} />
        </Field>
      </div>
    </Dialog>
  );
}
