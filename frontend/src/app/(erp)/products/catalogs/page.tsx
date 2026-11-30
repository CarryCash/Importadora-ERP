'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRightLeft, Pencil, Plus, Power, Settings2, Trash2 } from 'lucide-react';
import { Badge, Button, DataTable, Dialog, Field, Input, PageHeader, Select, Tabs, useFeedback, type Column } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatNumber } from '@/lib/format';
import type { IvaTariff } from '../_lib/products';
import styles from '../_lib/products.module.css';

/*
 * Categorías, marcas y fabricantes. Cada categoría puede tener IVA, ad valorem y margen objetivo
 * por defecto, que heredan sus productos nuevos. Solo se elimina lo que no tiene productos
 * (si tiene, se mueven a otra o se desactiva). Modelos, familias y atributos: Avanzado.
 */

type CatalogType = 'categories' | 'brands' | 'manufacturers';

interface CatalogRow {
  id: string;
  name: string;
  is_active: boolean;
  products: number;
  description?: string | null;
  default_iva_code?: string | null;
  default_ad_valorem_rate?: number | null;
  target_margin_percent?: number | null;
  origin_country?: string | null;
  country?: string | null;
  website?: string | null;
}

const LABEL: Record<CatalogType, { one: string; many: string }> = {
  categories: { one: 'categoría', many: 'Categorías' },
  brands: { one: 'marca', many: 'Marcas' },
  manufacturers: { one: 'fabricante', many: 'Fabricantes' },
};

const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

export default function CatalogsPage() {
  const router = useRouter();
  const [tab, setTab] = useState<CatalogType>('categories');
  return (
    <main className={`dashboard-content ${styles.page}`}>
      <Button variant="ghost" size="sm" icon={<ArrowLeft size={16} />} onClick={() => router.push('/products')}>Productos</Button>
      <PageHeader
        eyebrow="Productos"
        title="Categorías y marcas"
        description="Organiza el catálogo. Las categorías definen el IVA, el ad valorem y el margen objetivo que heredan sus productos nuevos."
        actions={
          <Button variant="ghost" icon={<Settings2 size={16} />} onClick={() => router.push('/products/catalogs/avanzado')}>
            Atributos, modelos y familias
          </Button>
        }
      />
      <Tabs
        value={tab}
        onChange={(id) => setTab(id as CatalogType)}
        label="Catálogos"
        items={[
          { id: 'categories', label: 'Categorías' },
          { id: 'brands', label: 'Marcas' },
          { id: 'manufacturers', label: 'Fabricantes' },
        ]}
      >
        <CatalogTab key={tab} type={tab} />
      </Tabs>
    </main>
  );
}

function CatalogTab({ type }: { type: CatalogType }) {
  const { user } = useAuth();
  const { toast, confirm } = useFeedback();
  const canWrite = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) || Boolean(user?.permissions?.includes('products.write'));
  const data = useApiQuery<CatalogRow[]>(`/api/product-hub/catalog/${type}`, { staleTime: 0 });
  const tariffs = useApiQuery<IvaTariff[]>(type === 'categories' ? '/api/product-admin/iva-tariffs' : null);
  const [editing, setEditing] = useState<Partial<CatalogRow> | null>(null);
  const [moving, setMoving] = useState<CatalogRow | null>(null);
  const label = LABEL[type];
  const rows = data.data ?? [];

  async function toggle(r: CatalogRow) {
    try {
      await api.patch(`/api/product-hub/catalog/${type}/${r.id}`, { is_active: !r.is_active });
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar.'), 'error');
    }
  }

  async function remove(r: CatalogRow) {
    if (!(await confirm({ title: `Eliminar ${label.one} «${r.name}»`, message: 'Solo se puede si no tiene productos.', confirmLabel: 'Eliminar', danger: true }))) return;
    try {
      await api.delete(`/api/product-hub/catalog/${type}/${r.id}`);
      toast(`${r.name} eliminada.`, 'success');
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo eliminar.'), 'error');
    }
  }

  const tariffName = (code?: string | null) => tariffs.data?.find((t) => t.code === code)?.name ?? null;

  const columns: Column<CatalogRow>[] = [
    { key: 'name', header: label.many.slice(0, -1) || 'Nombre', render: (r) => <><strong>{r.name}</strong>{r.description && <span className={styles.muted}>{r.description}</span>}</>, sortValue: (r) => r.name },
    ...(type === 'categories'
      ? [
          {
            key: 'defaults',
            header: 'Por defecto para productos nuevos',
            render: (r: CatalogRow) => (
              <span className={styles.muted} style={{ fontSize: 'var(--text-sm)' }}>
                {[tariffName(r.default_iva_code), r.default_ad_valorem_rate !== null && r.default_ad_valorem_rate !== undefined && `ad valorem ${formatNumber(r.default_ad_valorem_rate)} %`, r.target_margin_percent && `margen objetivo ${formatNumber(r.target_margin_percent)} %`].filter(Boolean).join(' · ') || '—'}
              </span>
            ),
          } as Column<CatalogRow>,
        ]
      : [{ key: 'country', header: 'País', render: (r: CatalogRow) => r.origin_country ?? r.country ?? '—' } as Column<CatalogRow>]),
    { key: 'products', header: 'Productos', align: 'right', render: (r) => formatNumber(r.products), sortValue: (r) => r.products },
    { key: 'is_active', header: 'Estado', render: (r) => <Badge tone={r.is_active ? 'success' : 'neutral'}>{r.is_active ? 'Activa' : 'Inactiva'}</Badge> },
    ...(canWrite
      ? [
          {
            key: 'actions',
            header: '',
            render: (r: CatalogRow) => (
              <span className={styles.rowActions}>
                <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(r)}>Editar</Button>
                {r.products > 0 && <Button variant="ghost" size="sm" icon={<ArrowRightLeft size={14} />} onClick={() => setMoving(r)}>Mover productos</Button>}
                <Button variant="ghost" size="sm" icon={<Power size={14} />} onClick={() => void toggle(r)}>{r.is_active ? 'Desactivar' : 'Activar'}</Button>
                {r.products === 0 && <Button variant="ghost" size="sm" aria-label={`Eliminar ${r.name}`} icon={<Trash2 size={14} />} onClick={() => void remove(r)} />}
              </span>
            ),
          } as Column<CatalogRow>,
        ]
      : []),
  ];

  return (
    <div style={{ display: 'grid', gap: 'var(--space-3)', paddingTop: 'var(--space-4)' }}>
      {canWrite && (
        <div>
          <Button icon={<Plus size={16} />} onClick={() => setEditing({ is_active: true })}>Nueva {label.one}</Button>
        </div>
      )}
      <DataTable caption={label.many} columns={columns} rows={rows} getRowKey={(r) => r.id} loading={data.loading} emptyTitle={`Sin ${label.many.toLowerCase()}`} />
      {editing && (
        <CatalogDialog
          type={type}
          row={editing}
          tariffs={tariffs.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void data.refresh();
          }}
        />
      )}
      {moving && (
        <MoveDialog
          type={type}
          from={moving}
          options={rows.filter((r) => r.id !== moving.id && r.is_active)}
          onClose={() => setMoving(null)}
          onDone={() => {
            setMoving(null);
            void data.refresh();
          }}
        />
      )}
    </div>
  );
}

function CatalogDialog({ type, row, tariffs, onClose, onSaved }: { type: CatalogType; row: Partial<CatalogRow>; tariffs: IvaTariff[]; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const editing = Boolean(row.id);
  const [form, setForm] = useState({
    name: row.name ?? '',
    description: row.description ?? '',
    default_iva_code: row.default_iva_code ?? '',
    default_ad_valorem_rate: row.default_ad_valorem_rate != null ? String(row.default_ad_valorem_rate) : '',
    target_margin_percent: row.target_margin_percent != null ? String(row.target_margin_percent) : '',
    country: row.origin_country ?? row.country ?? '',
    website: row.website ?? '',
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  async function save() {
    setSaving(true);
    const body: Record<string, unknown> = { name: form.name };
    if (type === 'categories') {
      Object.assign(body, {
        description: form.description,
        default_iva_code: form.default_iva_code || null,
        default_ad_valorem_rate: form.default_ad_valorem_rate === '' ? null : Number(form.default_ad_valorem_rate.replace(',', '.')),
        target_margin_percent: form.target_margin_percent === '' ? null : Number(form.target_margin_percent.replace(',', '.')),
      });
    } else {
      Object.assign(body, { [type === 'brands' ? 'origin_country' : 'country']: form.country, website: form.website });
    }
    try {
      if (editing) await api.patch(`/api/product-hub/catalog/${type}/${row.id}`, body);
      else await api.post(`/api/product-hub/catalog/${type}`, body);
      toast('Guardado.', 'success');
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
      title={editing ? `Editar ${row.name}` : `Nueva ${LABEL[type].one}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!form.name.trim()} onClick={() => void save()}>Guardar</Button>
        </>
      }
    >
      <div className={styles.form}>
        <Field label="Nombre">
          <Input value={form.name} onChange={(e) => set({ name: e.target.value })} data-autofocus />
        </Field>
        {type === 'categories' ? (
          <>
            <Field label="Descripción (opcional)">
              <Input value={form.description} onChange={(e) => set({ description: e.target.value })} />
            </Field>
            <div className={styles.grid3}>
              <Field label="IVA por defecto">
                <Select value={form.default_iva_code} onChange={(e) => set({ default_iva_code: e.target.value })}>
                  <option value="">Sin definir (15 %)</option>
                  {tariffs.filter((t) => t.is_active).map((t) => (
                    <option key={t.code} value={t.code}>{t.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Ad valorem por defecto (%)">
                <Input inputMode="decimal" value={form.default_ad_valorem_rate} onChange={(e) => set({ default_ad_valorem_rate: e.target.value })} />
              </Field>
              <Field label="Margen objetivo (%)" hint="Lo propone la calculadora de precios.">
                <Input inputMode="decimal" value={form.target_margin_percent} onChange={(e) => set({ target_margin_percent: e.target.value })} />
              </Field>
            </div>
          </>
        ) : (
          <div className={styles.grid2}>
            <Field label={type === 'brands' ? 'País de origen' : 'País'}>
              <Input value={form.country} onChange={(e) => set({ country: e.target.value })} />
            </Field>
            <Field label="Sitio web">
              <Input value={form.website} onChange={(e) => set({ website: e.target.value })} />
            </Field>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function MoveDialog({ type, from, options, onClose, onDone }: { type: CatalogType; from: CatalogRow; options: CatalogRow[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const [target, setTarget] = useState('');
  const [saving, setSaving] = useState(false);

  async function move() {
    setSaving(true);
    try {
      const result = await api.post<{ moved: number }>(`/api/product-hub/catalog/${type}/${from.id}/move`, { target_id: target });
      toast(`${result.moved} productos movidos.`, 'success');
      onDone();
    } catch (error) {
      toast(message(error, 'No se pudieron mover.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={`Mover los ${from.products} productos de «${from.name}»`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!target} onClick={() => void move()}>Mover</Button>
        </>
      }
    >
      <Field label={`Nueva ${LABEL[type].one}`}>
        <Select value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Elige…</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>{o.name}</option>
          ))}
        </Select>
      </Field>
    </Dialog>
  );
}
