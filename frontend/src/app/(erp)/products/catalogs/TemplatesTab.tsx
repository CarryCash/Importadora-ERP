'use client';

import { useState } from 'react';
import { Pencil, Plus, Power, Trash2, X } from 'lucide-react';
import { Badge, Button, DataTable, Dialog, Field, Input, Select, useFeedback, type Column } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatNumber } from '@/lib/format';
import type { IvaTariff } from '../_lib/products';
import { MEASURE_UNITS, TRACKING_LABELS, type ProductTemplate } from '../_lib/SaleSetup';
import styles from '../_lib/products.module.css';

/*
 * Plantillas de productos por tipo de negocio (D56): valores iniciales de la ficha (unidad, fracciones,
 * control, vencimiento, garantía, IVA, categoría y presentaciones). Se aplican desde «Cómo se vende»
 * al crear o editar un producto. La primera vez se siembran plantillas de ejemplo.
 */

const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const unitName = (code?: string) => MEASURE_UNITS.find(([v]) => v === code)?.[1] ?? code ?? 'u';

function summary(t: ProductTemplate, tariffs: IvaTariff[]) {
  const d = t.defaults;
  return [
    unitName(d.measure_unit),
    d.allows_decimals && 'fracciones',
    d.tracking_type && d.tracking_type !== 'none' && TRACKING_LABELS[d.tracking_type]?.toLowerCase(),
    d.has_expiry && 'vence',
    d.warranty_months ? `garantía ${d.warranty_months} meses` : null,
    d.pos_quick && 'botón rápido',
    d.iva_code && tariffs.find((x) => x.code === d.iva_code)?.name,
    d.presentations?.length ? d.presentations.map((p) => p.name).join(', ') : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function TemplatesTab({ canWrite }: { canWrite: boolean }) {
  const { toast, confirm } = useFeedback();
  const data = useApiQuery<ProductTemplate[]>('/api/product-admin/templates', { staleTime: 0 });
  const tariffs = useApiQuery<IvaTariff[]>('/api/product-admin/iva-tariffs');
  const categories = useApiQuery<Array<{ id: string; name: string; is_active?: boolean }>>('/api/product-catalog/categories');
  const [editing, setEditing] = useState<Partial<ProductTemplate> | null>(null);

  async function toggle(t: ProductTemplate) {
    try {
      await api.patch(`/api/product-admin/templates/${t.id}`, { is_active: !t.is_active });
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar.'), 'error');
    }
  }

  async function remove(t: ProductTemplate) {
    if (!(await confirm({ title: `Eliminar la plantilla «${t.name}»`, message: 'Los productos ya creados no cambian.', confirmLabel: 'Eliminar', danger: true }))) return;
    try {
      await api.delete(`/api/product-admin/templates/${t.id}`);
      toast('Plantilla eliminada.', 'success');
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo eliminar.'), 'error');
    }
  }

  const columns: Column<ProductTemplate>[] = [
    {
      key: 'name',
      header: 'Plantilla',
      render: (t) => (
        <span>
          <strong>{t.name}</strong>
          <span className={styles.muted}>{t.business_type ?? 'Sin tipo de negocio'}</span>
        </span>
      ),
      sortValue: (t) => `${t.business_type ?? ''} ${t.name}`,
    },
    { key: 'defaults', header: 'Valores', render: (t) => <span className={styles.muted} style={{ fontSize: 'var(--text-sm)' }}>{summary(t, tariffs.data ?? []) || '—'}</span> },
    { key: 'is_active', header: 'Estado', render: (t) => <Badge tone={t.is_active ? 'success' : 'neutral'}>{t.is_active ? 'Activa' : 'Inactiva'}</Badge> },
    ...(canWrite
      ? [
          {
            key: 'actions',
            header: '',
            render: (t: ProductTemplate) => (
              <span className={styles.rowActions}>
                <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(t)}>Editar</Button>
                <Button variant="ghost" size="sm" icon={<Power size={14} />} onClick={() => void toggle(t)}>{t.is_active ? 'Desactivar' : 'Activar'}</Button>
                <Button variant="ghost" size="sm" aria-label={`Eliminar ${t.name}`} icon={<Trash2 size={14} />} onClick={() => void remove(t)} />
              </span>
            ),
          } as Column<ProductTemplate>,
        ]
      : []),
  ];

  return (
    <div style={{ display: 'grid', gap: 'var(--space-3)', paddingTop: 'var(--space-4)' }}>
      <p className={styles.hint}>
        Valores iniciales de la ficha según el tipo de negocio: minimarket, ferretería, farmacia, tecnología… Se aplican en el producto, pestaña «Cómo se vende».
      </p>
      {canWrite && (
        <div className={styles.bulkBar}>
          <Button icon={<Plus size={16} />} onClick={() => setEditing({ is_active: true, defaults: { measure_unit: 'u' } })}>Nueva plantilla</Button>
        </div>
      )}
      <DataTable caption="Plantillas de productos" columns={columns} rows={data.data ?? []} getRowKey={(t) => t.id} loading={data.loading} emptyTitle="Sin plantillas" />
      {editing && (
        <TemplateDialog
          row={editing}
          tariffs={(tariffs.data ?? []).filter((t) => t.is_active)}
          categories={(categories.data ?? []).filter((c) => c.is_active !== false)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void data.refresh();
          }}
        />
      )}
    </div>
  );
}

function TemplateDialog({
  row,
  tariffs,
  categories,
  onClose,
  onSaved,
}: {
  row: Partial<ProductTemplate>;
  tariffs: IvaTariff[];
  categories: Array<{ id: string; name: string }>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useFeedback();
  const d = row.defaults ?? {};
  const [form, setForm] = useState({
    name: row.name ?? '',
    business_type: row.business_type ?? '',
    measure_unit: d.measure_unit ?? 'u',
    allows_decimals: Boolean(d.allows_decimals),
    tracking_type: d.tracking_type ?? 'none',
    has_expiry: Boolean(d.has_expiry),
    warranty_months: String(d.warranty_months ?? 0),
    pos_quick: Boolean(d.pos_quick),
    iva_code: d.iva_code ?? '',
    category_id: d.category_id ?? '',
  });
  const [presentations, setPresentations] = useState((d.presentations ?? []).map((p) => ({ name: p.name, factor: String(p.factor) })));
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  async function save() {
    setSaving(true);
    const body = {
      name: form.name,
      business_type: form.business_type,
      defaults: {
        measure_unit: form.measure_unit || 'u',
        allows_decimals: form.allows_decimals,
        tracking_type: form.tracking_type,
        has_expiry: form.has_expiry,
        warranty_months: Number(form.warranty_months || 0),
        pos_quick: form.pos_quick,
        ...(form.iva_code ? { iva_code: form.iva_code } : {}),
        ...(form.category_id ? { category_id: form.category_id } : {}),
        presentations: presentations.filter((p) => p.name.trim()).map((p) => ({ name: p.name.trim(), factor: Number(p.factor.replace(',', '.')) })),
      },
    };
    try {
      if (row.id) await api.patch(`/api/product-admin/templates/${row.id}`, body);
      else await api.post('/api/product-admin/templates', body);
      toast('Plantilla guardada.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar la plantilla.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={row.id ? `Editar ${row.name}` : 'Nueva plantilla'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} onClick={() => void save()}>Guardar</Button>
        </>
      }
    >
      <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
        <div style={{ display: 'grid', gap: 'var(--space-3)', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
          <Field label="Nombre" required>
            <Input value={form.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} data-autofocus />
          </Field>
          <Field label="Tipo de negocio" hint="Minimarket, Ferretería, Farmacia…">
            <Input value={form.business_type} maxLength={40} onChange={(e) => set({ business_type: e.target.value })} />
          </Field>
          <Field label="Unidad de medida">
            <Select value={form.measure_unit} onChange={(e) => set({ measure_unit: e.target.value })}>
              {MEASURE_UNITS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </Field>
          <Field label="¿Fracciones?">
            <Select value={form.allows_decimals ? 'yes' : 'no'} onChange={(e) => set({ allows_decimals: e.target.value === 'yes' })}>
              <option value="no">No</option>
              <option value="yes">Sí, admite decimales</option>
            </Select>
          </Field>
          <Field label="Control">
            <Select value={form.tracking_type} onChange={(e) => set({ tracking_type: e.target.value })}>
              {Object.entries(TRACKING_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </Field>
          <Field label="¿Vence?">
            <Select value={form.has_expiry ? 'yes' : 'no'} onChange={(e) => set({ has_expiry: e.target.value === 'yes' })}>
              <option value="no">No vence</option>
              <option value="yes">Sí, vence</option>
            </Select>
          </Field>
          <Field label="Garantía (meses)">
            <Input inputMode="numeric" value={form.warranty_months} maxLength={3} onChange={(e) => set({ warranty_months: e.target.value.replace(/\D/g, '') })} />
          </Field>
          <Field label="Botón rápido en la caja">
            <Select value={form.pos_quick ? 'yes' : 'no'} onChange={(e) => set({ pos_quick: e.target.value === 'yes' })}>
              <option value="no">No</option>
              <option value="yes">Sí</option>
            </Select>
          </Field>
          <Field label="IVA">
            <Select value={form.iva_code} onChange={(e) => set({ iva_code: e.target.value })}>
              <option value="">El de la categoría</option>
              {tariffs.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
            </Select>
          </Field>
          <Field label="Categoría">
            <Select value={form.category_id} onChange={(e) => set({ category_id: e.target.value })}>
              <option value="">No cambiar</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        </div>
        <div style={{ display: 'grid', gap: 'var(--space-2)' }}>
          <strong>Presentaciones</strong>
          {presentations.map((p, i) => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 140px auto', gap: 'var(--space-2)' }}>
              <Input aria-label="Nombre" placeholder="Caja x 24" value={p.name} onChange={(e) => setPresentations((cur) => cur.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <Input aria-label="Unidades que trae" placeholder="Unidades que trae" inputMode="decimal" value={p.factor} onChange={(e) => setPresentations((cur) => cur.map((x, j) => (j === i ? { ...x, factor: e.target.value } : x)))} />
              <Button variant="ghost" size="sm" aria-label="Quitar" icon={<X size={14} />} onClick={() => setPresentations((cur) => cur.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div>
            <Button variant="secondary" size="sm" icon={<Plus size={14} />} onClick={() => setPresentations((cur) => [...cur, { name: '', factor: '' }])}>
              Agregar presentación
            </Button>
          </div>
          {presentations.length > 0 && (
            <span className={styles.hint}>
              El código de barras y el precio de cada presentación se ponen en el producto. {formatNumber(presentations.length)} presentación(es).
            </span>
          )}
        </div>
      </div>
    </Dialog>
  );
}
