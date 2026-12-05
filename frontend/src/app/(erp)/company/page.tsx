'use client';

import { useState } from 'react';
import { Pencil, Plus, Power, Save, Trash2 } from 'lucide-react';
import { Badge, Button, DataTable, Dialog, Field, Input, PageHeader, Select, Skeleton, Tabs, useFeedback, type Column } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { validateEcuadorianID } from '@/lib/ecuador-id-validator';
import { ecuadorData } from '@/lib/ecuador-data';
import { useTheme } from '@/components/ThemeProvider';
import styles from './company.module.css';

/*
 * Empresa (D22): el administrador configura sin programadores
 *   - datos tributarios que salen en los comprobantes,
 *   - sucursales y su código de establecimiento del SRI,
 *   - formas de pago que ofrecen el POS y las ventas.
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
  { value: 'card', label: 'Tarjeta', hint: 'Débito o crédito; pide voucher o lote.' },
  { value: 'transfer', label: 'Transferencia', hint: 'Depósito o transferencia bancaria.' },
  { value: 'mobile_payment', label: 'Pago móvil', hint: 'DeUna, Payphone, billeteras.' },
  { value: 'cheque', label: 'Cheque', hint: 'Número de cheque como referencia.' },
  { value: 'other', label: 'Otro', hint: 'Compensación, crédito comercial u otros.' },
];

export default function CompanyPage() {
  const [tab, setTab] = useState('profile');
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
        ]}
      >
        <div className={styles.tabBody}>
          {tab === 'profile' && <ProfileTab />}
          {tab === 'branches' && <BranchesTab />}
          {tab === 'payments' && <PaymentsTab />}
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
  const ruc = validateEcuadorianID(form.tax_id.trim());
  const rucError = form.tax_id.trim().length !== 13 ? 'El RUC tiene 13 dígitos.' : ruc.isValid ? null : ruc.error ?? 'RUC no válido.';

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
          <Field label="RUC" error={form.tax_id && rucError ? rucError : undefined} hint={!rucError ? '✓ RUC válido' : undefined}>
            <Input value={form.tax_id} inputMode="numeric" maxLength={13} onChange={(e) => set({ tax_id: e.target.value.replace(/\D/g, '') })} />
          </Field>
          <Field label="Razón social">
            <Input value={form.legal_name} onChange={(e) => set({ legal_name: e.target.value })} />
          </Field>
          <Field label="Nombre comercial">
            <Input value={form.trade_name} onChange={(e) => set({ trade_name: e.target.value })} />
          </Field>
        </div>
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
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  async function save() {
    setSaving(true);
    try {
      if (editing) await api.patch(`/api/company/branches/${branch.id}`, form);
      else await api.post('/api/company/branches', form);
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
}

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
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const isCash = method.kind === 'cash';

  async function save() {
    setSaving(true);
    const body = { ...form, sort_order: Number.parseInt(form.sort_order, 10) || 100 };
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
          <Button loading={saving} disabled={!form.name.trim()} onClick={() => void save()}>Guardar</Button>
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
      </div>
    </Dialog>
  );
}
