'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRightLeft, ListChecks, Pencil, Plus, Power, Trash2, X } from 'lucide-react';
import { Badge, Button, DataTable, Dialog, Field, Input, PageHeader, Select, Tabs, useFeedback, type Column } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatNumber } from '@/lib/format';
import type { IvaTariff } from '../_lib/products';
import styles from '../_lib/products.module.css';
import { TemplatesTab } from './TemplatesTab';

/*
 * Categorías (con subcategorías y atributos), familias, marcas, modelos y fabricantes.
 * Las categorías definen el IVA, el ad valorem y el margen objetivo que heredan sus productos
 * nuevos, y los atributos que se llenan en la ficha (voltaje, material, talla…). Solo se elimina
 * lo que no tiene productos; si tiene, se mueven a otro o se desactiva.
 */

type CatalogType = 'categories' | 'families' | 'brands' | 'models' | 'manufacturers';

interface CatalogRow {
  id: string;
  name: string;
  is_active: boolean;
  products: number;
  description?: string | null;
  parent_id?: string | null;
  brand_id?: string | null;
  brand_name?: string | null;
  default_iva_code?: string | null;
  default_ad_valorem_rate?: number | null;
  target_margin_percent?: number | null;
  origin_country?: string | null;
  country?: string | null;
  website?: string | null;
}

const LABEL: Record<CatalogType, { one: string; many: string; male?: boolean; help: string }> = {
  categories: { one: 'categoría', many: 'Categorías', help: 'Agrupan el catálogo y definen IVA, ad valorem, margen objetivo y atributos. Pueden tener subcategorías.' },
  families: { one: 'familia', many: 'Familias', help: 'Agrupación comercial transversal (línea de productos, temporada, campaña).' },
  brands: { one: 'marca', many: 'Marcas', help: 'Marca comercial que verá el cliente.' },
  models: { one: 'modelo', many: 'Modelos', male: true, help: 'Modelos de cada marca: al elegir la marca en la ficha solo aparecen sus modelos.' },
  manufacturers: { one: 'fabricante', many: 'Fabricantes', male: true, help: 'Quién fabrica el producto (útil para la clasificación aduanera y certificados).' },
};

const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const nuevo = (t: CatalogType) => (LABEL[t].male ? 'Nuevo' : 'Nueva');

/** Ordena como árbol (padre, luego sus hijos) y calcula la profundidad. */
function asTree(rows: CatalogRow[]) {
  const children = new Map<string | null, CatalogRow[]>();
  const ids = new Set(rows.map((r) => r.id));
  for (const r of rows) {
    const key = r.parent_id && ids.has(r.parent_id) ? r.parent_id : null;
    children.set(key, [...(children.get(key) ?? []), r]);
  }
  const out: Array<CatalogRow & { depth: number; path: string }> = [];
  const walk = (parent: string | null, depth: number, prefix: string) => {
    for (const r of (children.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name, 'es'))) {
      const path = prefix ? `${prefix} › ${r.name}` : r.name;
      out.push({ ...r, depth, path });
      if (depth < 8) walk(r.id, depth + 1, path);
    }
  };
  walk(null, 0, '');
  return out;
}

export default function CatalogsPage() {
  const router = useRouter();
  const { user } = useAuth();
  const canWrite = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) || Boolean(user?.permissions?.includes('products.write'));
  const [tab, setTab] = useState<CatalogType | 'templates'>('categories');
  return (
    <main className={`dashboard-content ${styles.page}`}>
      <Button variant="ghost" size="sm" icon={<ArrowLeft size={16} />} onClick={() => router.push('/products')}>Productos</Button>
      <PageHeader
        eyebrow="Productos"
        title="Categorías y marcas"
        description="Organiza el catálogo. Las categorías definen el IVA, el ad valorem, el margen objetivo y los atributos que heredan sus productos."
      />
      <Tabs
        value={tab}
        onChange={(id) => setTab(id as CatalogType | 'templates')}
        label="Catálogos"
        items={[...(Object.keys(LABEL) as CatalogType[]).map((id) => ({ id, label: LABEL[id].many })), { id: 'templates', label: 'Plantillas por negocio' }]}
      >
        {tab === 'templates' ? <TemplatesTab canWrite={canWrite} /> : <CatalogTab key={tab} type={tab} />}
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
  const brands = useApiQuery<CatalogRow[]>(type === 'models' ? '/api/product-hub/catalog/brands' : null);
  const [editing, setEditing] = useState<Partial<CatalogRow> | null>(null);
  const [moving, setMoving] = useState<CatalogRow | null>(null);
  const [attributes, setAttributes] = useState<CatalogRow | null>(null);
  const [search, setSearch] = useState('');
  const label = LABEL[type];
  const hierarchical = type === 'categories' || type === 'families';
  const tree = useMemo(() => (hierarchical ? asTree(data.data ?? []) : (data.data ?? []).map((r) => ({ ...r, depth: 0, path: r.name }))), [data.data, hierarchical]);
  const q = search.trim().toLowerCase();
  const rows = q ? tree.filter((r) => r.path.toLowerCase().includes(q) || (r.brand_name ?? '').toLowerCase().includes(q)) : tree;

  async function toggle(r: CatalogRow) {
    try {
      await api.patch(`/api/product-hub/catalog/${type}/${r.id}`, { is_active: !r.is_active });
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar.'), 'error');
    }
  }

  async function remove(r: CatalogRow) {
    if (!(await confirm({ title: `Eliminar ${label.one} «${r.name}»`, message: 'Solo se puede si no tiene productos ni registros que dependan de ella.', confirmLabel: 'Eliminar', danger: true }))) return;
    try {
      await api.delete(`/api/product-hub/catalog/${type}/${r.id}`);
      toast(`${r.name} eliminado.`, 'success');
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo eliminar.'), 'error');
    }
  }

  const tariffName = (code?: string | null) => tariffs.data?.find((t) => t.code === code)?.name ?? null;
  const children = (id: string) => (data.data ?? []).filter((r) => r.parent_id === id).length;

  const columns: Column<(typeof tree)[number]>[] = [
    {
      key: 'name',
      header: 'Nombre',
      render: (r) => (
        <span style={{ paddingLeft: `calc(${r.depth} * 1.4rem)`, display: 'block' }}>
          {r.depth > 0 && <span className={styles.muted} style={{ display: 'inline' }}>└ </span>}
          <strong>{r.name}</strong>
          {r.description && <span className={styles.muted}>{r.description}</span>}
        </span>
      ),
    },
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
          } as Column<(typeof tree)[number]>,
        ]
      : type === 'models'
        ? [{ key: 'brand', header: 'Marca', render: (r: CatalogRow) => r.brand_name ?? '—', sortValue: (r: CatalogRow) => r.brand_name ?? '' } as Column<(typeof tree)[number]>]
        : type === 'brands' || type === 'manufacturers'
          ? [{ key: 'country', header: 'País', render: (r: CatalogRow) => r.origin_country ?? r.country ?? '—' } as Column<(typeof tree)[number]>]
          : []),
    { key: 'products', header: 'Productos', align: 'right', render: (r) => formatNumber(r.products) },
    { key: 'is_active', header: 'Estado', render: (r) => <Badge tone={r.is_active ? 'success' : 'neutral'}>{r.is_active ? 'Activo' : 'Inactivo'}</Badge> },
    ...(canWrite
      ? [
          {
            key: 'actions',
            header: '',
            render: (r: CatalogRow) => (
              <span className={styles.rowActions}>
                <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(r)}>Editar</Button>
                {type === 'categories' && <Button variant="ghost" size="sm" icon={<ListChecks size={14} />} onClick={() => setAttributes(r)}>Atributos</Button>}
                {hierarchical && <Button variant="ghost" size="sm" icon={<Plus size={14} />} onClick={() => setEditing({ is_active: true, parent_id: r.id })} title={`Agregar dentro de ${r.name}`}>Sub{label.one}</Button>}
                {r.products > 0 && <Button variant="ghost" size="sm" icon={<ArrowRightLeft size={14} />} onClick={() => setMoving(r)}>Mover productos</Button>}
                <Button variant="ghost" size="sm" icon={<Power size={14} />} onClick={() => void toggle(r)}>{r.is_active ? 'Desactivar' : 'Activar'}</Button>
                {r.products === 0 && !children(r.id) && <Button variant="ghost" size="sm" aria-label={`Eliminar ${r.name}`} icon={<Trash2 size={14} />} onClick={() => void remove(r)} />}
              </span>
            ),
          } as Column<(typeof tree)[number]>,
        ]
      : []),
  ];

  return (
    <div style={{ display: 'grid', gap: 'var(--space-3)', paddingTop: 'var(--space-4)' }}>
      <p className={styles.hint}>{label.help}</p>
      <div className={styles.bulkBar}>
        <Input aria-label={`Buscar ${label.many.toLowerCase()}`} placeholder={`Buscar ${label.many.toLowerCase()}…`} value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 320 }} />
        {canWrite && <Button icon={<Plus size={16} />} onClick={() => setEditing({ is_active: true })}>{nuevo(type)} {label.one}</Button>}
      </div>
      <DataTable caption={label.many} columns={columns} rows={rows} getRowKey={(r) => r.id} loading={data.loading} emptyTitle={q ? 'Sin resultados' : `Sin ${label.many.toLowerCase()}`} />
      {editing && (
        <CatalogDialog
          type={type}
          row={editing}
          tariffs={tariffs.data ?? []}
          parents={tree.filter((r) => r.id !== editing.id)}
          brands={brands.data ?? []}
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
          options={tree.filter((r) => r.id !== moving.id && r.is_active)}
          onClose={() => setMoving(null)}
          onDone={() => {
            setMoving(null);
            void data.refresh();
          }}
        />
      )}
      {attributes && <AttributesDialog category={attributes} onClose={() => setAttributes(null)} />}
    </div>
  );
}

function CatalogDialog({ type, row, tariffs, parents, brands, onClose, onSaved }: { type: CatalogType; row: Partial<CatalogRow>; tariffs: IvaTariff[]; parents: Array<CatalogRow & { path: string }>; brands: CatalogRow[]; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const editing = Boolean(row.id);
  const [form, setForm] = useState({
    name: row.name ?? '',
    description: row.description ?? '',
    parent_id: row.parent_id ?? '',
    brand_id: row.brand_id ?? '',
    default_iva_code: row.default_iva_code ?? '',
    default_ad_valorem_rate: row.default_ad_valorem_rate != null ? String(row.default_ad_valorem_rate) : '',
    target_margin_percent: row.target_margin_percent != null ? String(row.target_margin_percent) : '',
    country: row.origin_country ?? row.country ?? '',
    website: row.website ?? '',
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const label = LABEL[type];

  async function save() {
    setSaving(true);
    const body: Record<string, unknown> = { name: form.name };
    if (type === 'categories') {
      Object.assign(body, {
        description: form.description,
        parent_id: form.parent_id || null,
        default_iva_code: form.default_iva_code || null,
        default_ad_valorem_rate: form.default_ad_valorem_rate === '' ? null : Number(form.default_ad_valorem_rate.replace(',', '.')),
        target_margin_percent: form.target_margin_percent === '' ? null : Number(form.target_margin_percent.replace(',', '.')),
      });
    } else if (type === 'families') {
      Object.assign(body, { description: form.description, parent_id: form.parent_id || null });
    } else if (type === 'models') {
      Object.assign(body, { description: form.description, brand_id: form.brand_id || null });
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
      title={editing ? `Editar ${row.name}` : `${nuevo(type)} ${label.one}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!form.name.trim()} onClick={() => void save()}>Guardar</Button>
        </>
      }
    >
      <div className={styles.form}>
        <Field label="Nombre" required>
          <Input value={form.name} onChange={(e) => set({ name: e.target.value })} data-autofocus />
        </Field>
        {(type === 'categories' || type === 'families') && (
          <Field label={type === 'categories' ? 'Dentro de la categoría' : 'Dentro de la familia'} hint="Vacío = queda en el primer nivel.">
            <Select value={form.parent_id} onChange={(e) => set({ parent_id: e.target.value })}>
              <option value="">Primer nivel</option>
              {parents.map((p) => <option key={p.id} value={p.id}>{p.path}</option>)}
            </Select>
          </Field>
        )}
        {type === 'models' && (
          <Field label="Marca" hint="El modelo solo aparecerá para esta marca.">
            <Select value={form.brand_id} onChange={(e) => set({ brand_id: e.target.value })}>
              <option value="">Cualquier marca</option>
              {brands.filter((b) => b.is_active || b.id === form.brand_id).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        )}
        {(type === 'categories' || type === 'families' || type === 'models') && (
          <Field label="Descripción (opcional)">
            <Input value={form.description} onChange={(e) => set({ description: e.target.value })} />
          </Field>
        )}
        {type === 'categories' && (
          <div className={styles.grid3}>
            <Field label="IVA por defecto">
              <Select value={form.default_iva_code} onChange={(e) => set({ default_iva_code: e.target.value })}>
                <option value="">Sin definir (15 %)</option>
                {tariffs.filter((t) => t.is_active).map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
              </Select>
            </Field>
            <Field label="Ad valorem por defecto (%)">
              <Input inputMode="decimal" value={form.default_ad_valorem_rate} onChange={(e) => set({ default_ad_valorem_rate: e.target.value })} />
            </Field>
            <Field label="Margen objetivo (%)" hint="Lo propone la calculadora de precios.">
              <Input inputMode="decimal" value={form.target_margin_percent} onChange={(e) => set({ target_margin_percent: e.target.value })} />
            </Field>
          </div>
        )}
        {(type === 'brands' || type === 'manufacturers') && (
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

// ─── Atributos de una categoría ─────────────────────────────────────────────

interface Definition { id: string; category_id: string; code: string; name: string; data_type: string; unit: string | null; is_required: boolean; options: string[]; depth: number }
const DATA_TYPE: Record<string, string> = { text: 'Texto', number: 'Número entero', decimal: 'Número con decimales', boolean: 'Sí / No', date: 'Fecha', select: 'Lista (una opción)', multiselect: 'Lista (varias opciones)' };

function AttributesDialog({ category, onClose }: { category: CatalogRow; onClose: () => void }) {
  const { toast, confirm } = useFeedback();
  const defs = useApiQuery<Definition[]>(`/api/product-catalog/categories/${category.id}/attributes`, { staleTime: 0 });
  const empty = { id: '', name: '', code: '', data_type: 'text', unit: '', is_required: false, options: '' };
  const [form, setForm] = useState(empty);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const own = (defs.data ?? []).filter((d) => d.category_id === category.id);
  const inherited = (defs.data ?? []).filter((d) => d.category_id !== category.id);
  const needsOptions = form.data_type === 'select' || form.data_type === 'multiselect';

  const codeFrom = (name: string) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

  async function save() {
    setSaving(true);
    const body = {
      name: form.name.trim(),
      code: form.code.trim() || codeFrom(form.name),
      data_type: form.data_type,
      unit: form.unit.trim() || null,
      is_required: form.is_required,
      options: needsOptions ? form.options.split(',').map((o) => o.trim()).filter(Boolean) : [],
    };
    try {
      if (form.id) await api.patch(`/api/product-catalog/categories/${category.id}/attributes/${form.id}`, body);
      else await api.post(`/api/product-catalog/categories/${category.id}/attributes`, body);
      toast('Atributo guardado.', 'success');
      setForm(empty);
      void defs.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo guardar el atributo.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function retire(d: Definition) {
    if (!(await confirm({ title: `Quitar «${d.name}»`, message: 'Deja de pedirse en la ficha. Los valores ya guardados en los productos se conservan.', confirmLabel: 'Quitar', danger: true }))) return;
    try {
      await api.patch(`/api/product-catalog/categories/${category.id}/attributes/${d.id}`, { is_active: false });
      void defs.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo quitar.'), 'error');
    }
  }

  return (
    <Dialog open size="wide" onClose={onClose} title={`Atributos de «${category.name}»`} description="Los datos técnicos que se llenan en la ficha de sus productos. Las subcategorías los heredan." footer={<Button variant="secondary" onClick={onClose}>Cerrar</Button>}>
      <div className={styles.form}>
        {own.length === 0 && inherited.length === 0 ? (
          <p className={styles.hint}>Aún no tiene atributos. Ejemplos: voltaje (número, V), material (lista), garantía (número, meses).</p>
        ) : (
          <table className={styles.attrTable}>
            <thead><tr><th>Atributo</th><th>Tipo</th><th>Obligatorio</th><th /></tr></thead>
            <tbody>
              {own.map((d) => (
                <tr key={d.id}>
                  <td><strong>{d.name}</strong>{d.unit ? ` (${d.unit})` : ''}<span className={styles.muted}>{d.code}{d.options?.length ? ` · ${d.options.join(', ')}` : ''}</span></td>
                  <td>{DATA_TYPE[d.data_type] ?? d.data_type}</td>
                  <td>{d.is_required ? 'Sí' : 'No'}</td>
                  <td className={styles.rowActions}>
                    <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setForm({ id: d.id, name: d.name, code: d.code, data_type: d.data_type, unit: d.unit ?? '', is_required: d.is_required, options: (d.options ?? []).join(', ') })}>Editar</Button>
                    <Button variant="ghost" size="sm" aria-label={`Quitar ${d.name}`} icon={<X size={14} />} onClick={() => void retire(d)} />
                  </td>
                </tr>
              ))}
              {inherited.map((d) => (
                <tr key={d.id}>
                  <td><strong>{d.name}</strong>{d.unit ? ` (${d.unit})` : ''}<span className={styles.muted}>Heredado de la categoría superior</span></td>
                  <td>{DATA_TYPE[d.data_type] ?? d.data_type}</td>
                  <td>{d.is_required ? 'Sí' : 'No'}</td>
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <fieldset className={styles.fieldset}>
          <legend>{form.id ? `Editar «${form.name}»` : 'Agregar atributo'}</legend>
          <div className={styles.grid3}>
            <Field label="Nombre" required><Input value={form.name} placeholder="Voltaje" onChange={(e) => set({ name: e.target.value })} /></Field>
            <Field label="Tipo de dato">
              <Select value={form.data_type} onChange={(e) => set({ data_type: e.target.value })}>
                {Object.entries(DATA_TYPE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </Select>
            </Field>
            <Field label="Unidad" hint="V, kg, cm, meses…"><Input value={form.unit} onChange={(e) => set({ unit: e.target.value })} /></Field>
          </div>
          {needsOptions && (
            <Field label="Opciones" required hint="Separadas por coma: Acero, Aluminio, Plástico">
              <Input value={form.options} onChange={(e) => set({ options: e.target.value })} />
            </Field>
          )}
          <label className={styles.checkInline}>
            <input type="checkbox" checked={form.is_required} onChange={(e) => set({ is_required: e.target.checked })} /> Obligatorio al crear o editar productos
          </label>
          <div className={styles.bulkBar}>
            {form.id && <Button variant="ghost" onClick={() => setForm(empty)}>Cancelar edición</Button>}
            <Button loading={saving} disabled={!form.name.trim() || (needsOptions && !form.options.trim())} onClick={() => void save()}>{form.id ? 'Guardar atributo' : 'Agregar atributo'}</Button>
          </div>
        </fieldset>
      </div>
    </Dialog>
  );
}

function MoveDialog({ type, from, options, onClose, onDone }: { type: CatalogType; from: CatalogRow; options: Array<CatalogRow & { path: string }>; onClose: () => void; onDone: () => void }) {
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
      <Field label={`${LABEL[type].male ? 'Nuevo' : 'Nueva'} ${LABEL[type].one}`}>
        <Select value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Elige…</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.path}</option>)}
        </Select>
      </Field>
    </Dialog>
  );
}
