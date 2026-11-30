'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Archive, Check, FileText, Plus, Power, RotateCcw, Upload, X } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Pagination, Select, Textarea, paginate, useFeedback } from '@/components/ui';
import { api, apiRequest, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { getSessionToken } from '@/lib/api/session';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import styles from './sheet.module.css';

/*
 * Partes de la ficha que antes vivían en «Avanzado»: estado del producto, unidades y logística,
 * variantes, proveedores editables, clasificación aduanera, documentos e historial de cambios.
 * Usan los endpoints existentes de /api/products/:id/… (con su auditoría).
 */

const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const numOrNull = (v: unknown) => (v === '' || v === undefined || v === null ? null : Number(String(v).replace(',', '.')));

function Card({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className={styles.card}>
      <header className={styles.cardHead}>
        <h3>{title}</h3>
        {aside}
      </header>
      {children}
    </section>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return <div className={styles.formGrid}>{children}</div>;
}

// ─── Motivo (para acciones auditadas) ───────────────────────────────────────

export function ReasonDialog({ title, description, confirmLabel, danger, onClose, onConfirm }: { title: string; description: string; confirmLabel: string; danger?: boolean; onClose: () => void; onConfirm: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            loading={saving}
            disabled={reason.trim().length < 3}
            onClick={async () => {
              setSaving(true);
              try {
                await onConfirm(reason.trim());
              } finally {
                setSaving(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <Field label="Motivo" required hint="Queda en el historial del producto.">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus />
      </Field>
    </Dialog>
  );
}

// ─── Estado: activar, desactivar, archivar, restaurar ──────────────────────

export function StatusActions({ productId, isActive, archived, onChanged }: { productId: string; isActive: boolean; archived: boolean; onChanged: () => void }) {
  const { toast } = useFeedback();
  const [action, setAction] = useState<'toggle' | 'archive' | 'restore' | null>(null);
  const run = async (reason: string) => {
    try {
      if (action === 'toggle') await api.patch(`/api/products/${productId}/status`, { is_active: !isActive, reason });
      if (action === 'archive') await api.post(`/api/products/${productId}/archive`, { reason });
      if (action === 'restore') await api.post(`/api/products/${productId}/restore`, { reason });
      toast(action === 'archive' ? 'Producto archivado.' : action === 'restore' ? 'Producto restaurado (queda inactivo hasta activarlo).' : isActive ? 'Producto desactivado.' : 'Producto activado.', 'success');
      setAction(null);
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar el estado.'), 'error');
    }
  };
  const texts = {
    toggle: isActive
      ? { title: 'Desactivar producto', description: 'Deja de aparecer en el POS y en las ventas nuevas. Su historial se conserva.', label: 'Desactivar' }
      : { title: 'Activar producto', description: 'Vuelve a estar disponible para la venta.', label: 'Activar' },
    archive: { title: 'Archivar producto', description: 'Sale del catálogo y no se puede editar hasta restaurarlo. No se borra nada.', label: 'Archivar' },
    restore: { title: 'Restaurar producto', description: 'Vuelve al catálogo como inactivo.', label: 'Restaurar' },
  };
  return (
    <>
      {archived ? (
        <Button variant="secondary" icon={<RotateCcw size={16} />} onClick={() => setAction('restore')}>Restaurar</Button>
      ) : (
        <>
          <Button variant="secondary" icon={<Power size={16} />} onClick={() => setAction('toggle')}>{isActive ? 'Desactivar' : 'Activar'}</Button>
          <Button variant="ghost" icon={<Archive size={16} />} onClick={() => setAction('archive')} aria-label="Archivar producto" title="Archivar" />
        </>
      )}
      {action && (
        <ReasonDialog
          title={texts[action].title}
          description={texts[action].description}
          confirmLabel={texts[action].label}
          danger={action === 'archive' || (action === 'toggle' && isActive)}
          onClose={() => setAction(null)}
          onConfirm={run}
        />
      )}
    </>
  );
}

// ─── Unidades, conversiones y logística ─────────────────────────────────────

interface Unit { id: string; unit_code: string; name: string; dimension: string; precision_scale: number; is_base: boolean }
interface Conversion { id: string; from_unit_code: string; to_unit_code: string; factor: string; valid_from: string; status: string; reason: string | null }
type Logistics = Record<string, string | number | boolean | null | undefined>;

const DIMENSION: Record<string, string> = { count: 'Conteo', mass: 'Peso', length: 'Longitud', volume: 'Volumen', area: 'Área', time: 'Tiempo' };

export function UnitsLogistics({ productId, canWrite, canApprove }: { productId: string; canWrite: boolean; canApprove: boolean }) {
  const { toast } = useFeedback();
  const units = useApiQuery<{ units: Unit[]; conversions: Conversion[] }>(`/api/products/${productId}/units`, { staleTime: 0 });
  const logistics = useApiQuery<Logistics | null>(`/api/products/${productId}/logistics`, { staleTime: 0 });
  const history = useApiQuery<Array<Logistics & { id: string; created_by_name: string | null }>>(`/api/products/${productId}/logistics/history`, { staleTime: 0 });
  const [unitForm, setUnitForm] = useState({ unit_code: '', name: '', dimension: 'count', precision_scale: '0', is_base: false });
  const [conv, setConv] = useState({ from_unit_id: '', to_unit_id: '', factor: '', valid_from: today(), reason: '' });
  const [log, setLog] = useState<Logistics | null>(null);
  const [busy, setBusy] = useState(false);
  const list = units.data?.units ?? [];
  const current = logistics.data;
  const form: Logistics = log ?? { weight_unit: 'kg', dimension_unit: 'cm', ...(current ?? {}) };
  const setL = (patch: Logistics) => setLog({ ...form, ...patch });

  async function addUnit() {
    setBusy(true);
    try {
      await api.post(`/api/products/${productId}/units`, { ...unitForm, precision_scale: Number(unitForm.precision_scale) });
      setUnitForm({ unit_code: '', name: '', dimension: 'count', precision_scale: '0', is_base: false });
      toast('Unidad agregada.', 'success');
      void units.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo agregar la unidad.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function addConversion() {
    setBusy(true);
    try {
      const saved = await api.post<Conversion>(`/api/products/${productId}/unit-conversions`, conv);
      setConv((c) => ({ ...c, factor: '', reason: '' }));
      toast(saved.status === 'pending' ? 'Conversión enviada a aprobación de Inventario.' : 'Conversión guardada.', 'success');
      void units.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo guardar la conversión.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function approve(id: string) {
    try {
      await api.post(`/api/products/${productId}/unit-conversions/${id}/approval`);
      toast('Conversión aprobada.', 'success');
      void units.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo aprobar.'), 'error');
    }
  }

  async function saveLogistics() {
    setBusy(true);
    try {
      const payload: Logistics = { ...form };
      for (const k of ['net_weight', 'gross_weight', 'length', 'width', 'height', 'volume', 'units_per_box', 'units_per_package', 'units_per_pallet']) payload[k] = numOrNull(payload[k]);
      if (current?.valid_from) {
        // Cada cambio es una versión nueva con vigencia desde hoy (o el día siguiente a la actual).
        const last = String(current.valid_from).slice(0, 10);
        const t = today();
        payload.valid_from = t > last ? t : new Date(Date.parse(`${last}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
      } else payload.valid_from = today();
      delete payload.id;
      await api.post(`/api/products/${productId}/logistics`, payload);
      setLog(null);
      toast('Datos logísticos guardados.', 'success');
      void logistics.refresh();
      void history.refresh();
    } catch (error) {
      toast(message(error, 'No se pudieron guardar los datos logísticos.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const v = (k: string) => (form[k] === null || form[k] === undefined ? '' : String(form[k]));
  const vol = numOrNull(form.length) && numOrNull(form.width) && numOrNull(form.height) ? (Number(form.length) * Number(form.width) * Number(form.height)) : null;

  return (
    <div className={styles.stack}>
      <div className={styles.intro}>
        <p>Peso y medidas sirven para calcular flete y cubicaje de las importaciones. Las unidades permiten comprar por caja y vender por unidad.</p>
      </div>

      <Card title="Peso, medidas y empaque" aside={current?.valid_from ? <span className={styles.muted}>Vigente desde {formatDate(String(current.valid_from))}</span> : undefined}>
        <Grid>
          <Field label={`Peso neto (${v('weight_unit') || 'kg'})`}><Input inputMode="decimal" value={v('net_weight')} disabled={!canWrite} onChange={(e) => setL({ net_weight: e.target.value })} /></Field>
          <Field label={`Peso bruto (${v('weight_unit') || 'kg'})`}><Input inputMode="decimal" value={v('gross_weight')} disabled={!canWrite} onChange={(e) => setL({ gross_weight: e.target.value })} /></Field>
          <Field label="Unidad de peso">
            <Select value={v('weight_unit') || 'kg'} disabled={!canWrite} onChange={(e) => setL({ weight_unit: e.target.value })}>
              {['kg', 'g', 'lb', 'oz'].map((u) => <option key={u} value={u}>{u}</option>)}
            </Select>
          </Field>
          <Field label={`Largo (${v('dimension_unit') || 'cm'})`}><Input inputMode="decimal" value={v('length')} disabled={!canWrite} onChange={(e) => setL({ length: e.target.value })} /></Field>
          <Field label={`Ancho (${v('dimension_unit') || 'cm'})`}><Input inputMode="decimal" value={v('width')} disabled={!canWrite} onChange={(e) => setL({ width: e.target.value })} /></Field>
          <Field label={`Alto (${v('dimension_unit') || 'cm'})`}><Input inputMode="decimal" value={v('height')} disabled={!canWrite} onChange={(e) => setL({ height: e.target.value })} /></Field>
          <Field label="Unidad de medida">
            <Select value={v('dimension_unit') || 'cm'} disabled={!canWrite} onChange={(e) => setL({ dimension_unit: e.target.value })}>
              {['mm', 'cm', 'm', 'in'].map((u) => <option key={u} value={u}>{u}</option>)}
            </Select>
          </Field>
          <Field label="Volumen" hint={vol ? `Calculado: ${formatNumber(vol)} ${v('dimension_unit') || 'cm'}³` : 'Vacío = se calcula'}><Input inputMode="decimal" value={v('volume')} disabled={!canWrite} onChange={(e) => setL({ volume: e.target.value })} /></Field>
          <Field label="Tipo de embalaje"><Input value={v('packaging_type')} disabled={!canWrite} placeholder="Caja de cartón, saco, pallet…" onChange={(e) => setL({ packaging_type: e.target.value })} /></Field>
          <Field label="Unidades por paquete"><Input inputMode="numeric" value={v('units_per_package')} disabled={!canWrite} onChange={(e) => setL({ units_per_package: e.target.value })} /></Field>
          <Field label="Unidades por caja"><Input inputMode="numeric" value={v('units_per_box')} disabled={!canWrite} onChange={(e) => setL({ units_per_box: e.target.value })} /></Field>
          <Field label="Unidades por pallet"><Input inputMode="numeric" value={v('units_per_pallet')} disabled={!canWrite} onChange={(e) => setL({ units_per_pallet: e.target.value })} /></Field>
          <Field label="¿Apilable?">
            <Select value={form.stackable === null || form.stackable === undefined ? '' : String(form.stackable)} disabled={!canWrite} onChange={(e) => setL({ stackable: e.target.value === '' ? null : e.target.value === 'true' })}>
              <option value="">Sin definir</option>
              <option value="true">Sí</option>
              <option value="false">No</option>
            </Select>
          </Field>
          <Field label="Manipulación especial"><Input value={v('handling_requirements')} disabled={!canWrite} placeholder="Frágil, este lado arriba…" onChange={(e) => setL({ handling_requirements: e.target.value })} /></Field>
          <Field label="Almacenamiento"><Input value={v('storage_conditions')} disabled={!canWrite} placeholder="Lugar seco, bajo techo…" onChange={(e) => setL({ storage_conditions: e.target.value })} /></Field>
        </Grid>
        {canWrite && (
          <div className={styles.actionsRow}>
            {log && <Button variant="ghost" onClick={() => setLog(null)}>Descartar cambios</Button>}
            <Button loading={busy} disabled={!log} onClick={() => void saveLogistics()}>Guardar peso y medidas</Button>
          </div>
        )}
        {(history.data?.length ?? 0) > 1 && (
          <details className={styles.details}>
            <summary>Versiones anteriores ({(history.data?.length ?? 1) - 1})</summary>
            <ul>
              {history.data!.slice(1).map((h) => (
                <li key={h.id}>
                  {formatDate(String(h.valid_from))} – {h.valid_until ? formatDate(String(h.valid_until)) : 'actual'} · {String(h.net_weight ?? '—')} {String(h.weight_unit ?? '')} · {String(h.length ?? '—')}×{String(h.width ?? '—')}×{String(h.height ?? '—')} {String(h.dimension_unit ?? '')} · {h.created_by_name ?? 'Usuario'}
                </li>
              ))}
            </ul>
          </details>
        )}
      </Card>

      <div className={styles.twoCols}>
        <Card title="Unidades">
          {list.length === 0 ? <p className={styles.empty}>Sin unidades: se vende y compra por unidad.</p> : (
            <ul className={styles.simpleList}>
              {list.map((u) => (
                <li key={u.id}>
                  <span><strong>{u.name}</strong> <span className={styles.mono}>{u.unit_code}</span></span>
                  <span className={styles.muted}>{DIMENSION[u.dimension] ?? u.dimension} · {u.precision_scale} decimales {u.is_base && <Badge tone="info">Base</Badge>}</span>
                </li>
              ))}
            </ul>
          )}
          {canWrite && (
            <Grid>
              <Field label="Código"><Input value={unitForm.unit_code} placeholder="caja" onChange={(e) => setUnitForm({ ...unitForm, unit_code: e.target.value })} /></Field>
              <Field label="Nombre"><Input value={unitForm.name} placeholder="Caja x 12" onChange={(e) => setUnitForm({ ...unitForm, name: e.target.value })} /></Field>
              <Field label="Magnitud">
                <Select value={unitForm.dimension} onChange={(e) => setUnitForm({ ...unitForm, dimension: e.target.value })}>
                  {Object.entries(DIMENSION).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </Select>
              </Field>
              <Field label="Decimales"><Input inputMode="numeric" value={unitForm.precision_scale} onChange={(e) => setUnitForm({ ...unitForm, precision_scale: e.target.value })} /></Field>
              <label className={styles.check}><input type="checkbox" checked={unitForm.is_base} onChange={(e) => setUnitForm({ ...unitForm, is_base: e.target.checked })} /> Unidad base</label>
              <Button variant="secondary" icon={<Plus size={14} />} loading={busy} disabled={!unitForm.unit_code.trim() || !unitForm.name.trim()} onClick={() => void addUnit()}>Agregar unidad</Button>
            </Grid>
          )}
        </Card>

        <Card title="Conversiones">
          {(units.data?.conversions ?? []).length === 0 ? <p className={styles.empty}>Sin conversiones.</p> : (
            <ul className={styles.simpleList}>
              {units.data!.conversions.map((c) => (
                <li key={c.id}>
                  <span><strong>1 {c.from_unit_code} = {formatNumber(Number(c.factor))} {c.to_unit_code}</strong></span>
                  <span className={styles.muted}>
                    Desde {formatDate(String(c.valid_from).slice(0, 10))} · {c.status === 'pending' ? <Badge tone="warning">Por aprobar</Badge> : c.status === 'approved' || c.status === 'active' ? <Badge tone="success">Vigente</Badge> : c.status}
                    {c.status === 'pending' && canApprove && <Button variant="ghost" size="sm" icon={<Check size={14} />} onClick={() => void approve(c.id)}>Aprobar</Button>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {canWrite && list.length >= 2 && (
            <Grid>
              <Field label="Desde">
                <Select value={conv.from_unit_id} onChange={(e) => setConv({ ...conv, from_unit_id: e.target.value })}>
                  <option value="">Elige…</option>
                  {list.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </Select>
              </Field>
              <Field label="Hacia">
                <Select value={conv.to_unit_id} onChange={(e) => setConv({ ...conv, to_unit_id: e.target.value })}>
                  <option value="">Elige…</option>
                  {list.filter((u) => u.id !== conv.from_unit_id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </Select>
              </Field>
              <Field label="Factor" hint="1 «desde» = factor «hacia»"><Input inputMode="decimal" value={conv.factor} onChange={(e) => setConv({ ...conv, factor: e.target.value })} /></Field>
              <Field label="Vigente desde"><Input type="date" value={conv.valid_from} onChange={(e) => setConv({ ...conv, valid_from: e.target.value })} /></Field>
              <Field label="Motivo" hint="Obligatorio si ya hay movimientos."><Input value={conv.reason} onChange={(e) => setConv({ ...conv, reason: e.target.value })} /></Field>
              <Button variant="secondary" icon={<Plus size={14} />} loading={busy} disabled={!conv.from_unit_id || !conv.to_unit_id || !conv.factor} onClick={() => void addConversion()}>Agregar conversión</Button>
            </Grid>
          )}
          {canWrite && list.length < 2 && <p className={styles.muted}>Agrega al menos dos unidades para convertir entre ellas.</p>}
        </Card>
      </div>
    </div>
  );
}

// ─── Variantes ──────────────────────────────────────────────────────────────

interface Variant { id: string; name: string; sku: string | null; barcode: string | null; sale_price: number | string | null; is_active: boolean; details?: { variant_label?: string } | null }

export function Variants({ productId, canWrite, isVariant }: { productId: string; canWrite: boolean; isVariant: boolean }) {
  const { toast } = useFeedback();
  const variants = useApiQuery<Variant[]>(isVariant ? null : `/api/products/${productId}/variants`, { staleTime: 0 });
  const [form, setForm] = useState({ variant_label: '', name: '', sku: '', barcode: '', sale_price: '' });
  const [busy, setBusy] = useState(false);

  async function create() {
    setBusy(true);
    try {
      const barcode = form.barcode.trim();
      const type = ({ 8: 'ean8', 12: 'upca', 13: 'ean13', 14: 'gtin14' } as Record<number, string>)[barcode.replace(/\D/g, '').length] || 'internal';
      await api.post(`/api/products/${productId}/variants`, {
        ...form,
        name: form.name || form.variant_label,
        commercial_name: form.name || form.variant_label,
        sale_price: form.sale_price === '' ? undefined : Number(form.sale_price.replace(',', '.')),
        identifiers: barcode ? [{ type, value: barcode, is_primary: type !== 'internal' }] : [],
        details: { variant_label: form.variant_label || form.name },
      });
      setForm({ variant_label: '', name: '', sku: '', barcode: '', sale_price: '' });
      toast('Variante creada. Tiene su propio stock y su propia ficha.', 'success');
      void variants.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo crear la variante.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (isVariant) return <p className={styles.empty}>Este producto ya es una variante: las variantes se crean desde el producto principal.</p>;
  const rows = variants.data ?? [];
  return (
    <div className={styles.stack}>
      <div className={styles.intro}>
        <p>Usa variantes cuando un mismo producto se vende en colores, tallas o voltajes distintos. Cada variante tiene su propio SKU, código de barras, stock y precio, y hereda la categoría, la marca y los impuestos.</p>
      </div>
      {rows.length === 0 ? <p className={styles.empty}>Sin variantes.</p> : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Variante</th><th>SKU</th><th>Código de barras</th><th className={styles.num}>Precio sin IVA</th><th>Estado</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/products/${r.id}`}><strong>{r.details?.variant_label || r.name}</strong></Link></td>
                  <td className={styles.mono}>{r.sku ?? '—'}</td>
                  <td className={styles.mono}>{r.barcode ?? '—'}</td>
                  <td className={styles.num}>{r.sale_price !== null ? formatMoney(Number(r.sale_price)) : '—'}</td>
                  <td>{r.is_active ? <Badge tone="success">Activa</Badge> : <Badge tone="neutral">Inactiva</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canWrite && (
        <Card title="Nueva variante">
          <Grid>
            <Field label="Variante" required hint="Ej.: Rojo, Talla M, 110 V"><Input value={form.variant_label} onChange={(e) => setForm({ ...form, variant_label: e.target.value })} /></Field>
            <Field label="Nombre completo" hint="Vacío = se usa la variante."><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="SKU propio" required><Input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value.toUpperCase() })} /></Field>
            <Field label="Código de barras"><Input value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} /></Field>
            <Field label="Precio sin IVA" hint="Vacío = el del producto principal."><Input inputMode="decimal" value={form.sale_price} onChange={(e) => setForm({ ...form, sale_price: e.target.value })} /></Field>
            <Button icon={<Plus size={14} />} loading={busy} disabled={!form.variant_label.trim() || !form.sku.trim()} onClick={() => void create()}>Crear variante</Button>
          </Grid>
        </Card>
      )}
    </div>
  );
}

// ─── Proveedores (editables) ────────────────────────────────────────────────

export interface SupplierLink { id: string; supplier_id: string; supplier: string; supplier_type: string; supplier_product_code: string | null; quoted_unit_cost: number | null; currency: string | null; minimum_order_quantity: number | null; lead_time_days: number | null; origin_country: string | null; is_preferred: boolean }

export function SupplierManager({ productId, links, canWrite, onChanged }: { productId: string; links: SupplierLink[]; canWrite: boolean; onChanged: () => void }) {
  const { toast, confirm } = useFeedback();
  const [editing, setEditing] = useState<Partial<SupplierLink> | null>(null);
  const [page, setPage] = useState(1);
  const size = 8;

  async function end(l: SupplierLink) {
    if (!(await confirm({ title: `Dejar de comprar a ${l.supplier}`, message: 'La condición deja de estar vigente desde hoy. Se conserva en el historial.', confirmLabel: 'Terminar', danger: true }))) return;
    try {
      await api.post(`/api/product-hub/supplier-links/${l.id}/end`);
      toast('Proveedor retirado del producto.', 'success');
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo retirar.'), 'error');
    }
  }

  return (
    <div className={styles.stack}>
      <div className={styles.intro}>
        <p>A quién se le compra este producto, a qué costo cotizado y en cuánto tiempo llega. Al cambiar una condición se guarda una versión nueva y la anterior queda en el historial.</p>
        {canWrite && <Button size="sm" icon={<Plus size={14} />} onClick={() => setEditing({ currency: 'USD' })}>Agregar proveedor</Button>}
      </div>
      {links.length === 0 ? <p className={styles.empty}>Sin proveedores asociados.</p> : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Proveedor</th><th>Código del proveedor</th><th className={styles.num}>Costo cotizado</th><th>Mín. pedido</th><th>Entrega</th><th>Origen</th>{canWrite && <th />}</tr></thead>
            <tbody>
              {paginate(links, page, size).map((x) => (
                <tr key={x.id}>
                  <td><strong>{x.supplier}</strong> {x.is_preferred && <Badge tone="success">Preferido</Badge>}<span className={styles.muted}>{x.supplier_type === 'international' ? 'Del exterior' : 'Nacional'}</span></td>
                  <td className={styles.mono}>{x.supplier_product_code ?? '—'}</td>
                  <td className={styles.num}>{x.quoted_unit_cost !== null ? `${formatNumber(x.quoted_unit_cost)} ${x.currency ?? ''}` : '—'}</td>
                  <td>{x.minimum_order_quantity ?? '—'}</td>
                  <td>{x.lead_time_days ? `${x.lead_time_days} días` : '—'}</td>
                  <td>{x.origin_country ?? '—'}</td>
                  {canWrite && (
                    <td className={styles.num}>
                      <Button variant="ghost" size="sm" onClick={() => setEditing(x)}>Cambiar condición</Button>
                      <Button variant="ghost" size="sm" aria-label={`Retirar ${x.supplier}`} icon={<X size={14} />} onClick={() => void end(x)} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={size} total={links.length} onPage={setPage} noun="proveedores" />
      {editing && (
        <SupplierDialog
          productId={productId}
          link={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function SupplierDialog({ productId, link, onClose, onSaved }: { productId: string; link: Partial<SupplierLink>; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const options = useApiQuery<Array<{ id: string; name: string; country: string | null }>>(`/api/products/${productId}/supplier-options`);
  const editing = Boolean(link.id);
  const [form, setForm] = useState({
    supplier_id: link.supplier_id ?? '',
    supplier_product_code: link.supplier_product_code ?? '',
    supplier_product_name: '',
    quoted_unit_cost: link.quoted_unit_cost != null ? String(link.quoted_unit_cost) : '',
    currency: link.currency ?? 'USD',
    minimum_order_quantity: link.minimum_order_quantity != null ? String(link.minimum_order_quantity) : '',
    lead_time_days: link.lead_time_days != null ? String(link.lead_time_days) : '',
    origin_country: link.origin_country ?? '',
    purchase_unit: '',
    packaging: '',
    is_preferred: Boolean(link.is_preferred),
    notes: '',
    valid_from: today(),
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  async function save() {
    setSaving(true);
    try {
      await api.post(`/api/products/${productId}/suppliers`, {
        ...form,
        quoted_unit_cost: numOrNull(form.quoted_unit_cost),
        minimum_order_quantity: numOrNull(form.minimum_order_quantity),
        lead_time_days: numOrNull(form.lead_time_days),
      });
      toast(editing ? 'Nueva condición guardada.' : 'Proveedor agregado.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={editing ? `Cambiar condición con ${link.supplier}` : 'Agregar proveedor'}
      description={editing ? 'Se guarda como una versión nueva desde la fecha indicada (debe ser posterior a la actual).' : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!form.supplier_id} onClick={() => void save()}>Guardar</Button>
        </>
      }
    >
      <Grid>
        <Field label="Proveedor" required>
          <Select value={form.supplier_id} disabled={editing} onChange={(e) => {
            const s = options.data?.find((o) => o.id === e.target.value);
            set({ supplier_id: e.target.value, origin_country: form.origin_country || s?.country || '' });
          }}>
            <option value="">Elige…</option>
            {(options.data ?? []).map((o) => <option key={o.id} value={o.id}>{o.name}{o.country ? ` (${o.country})` : ''}</option>)}
          </Select>
        </Field>
        <Field label="Código del proveedor"><Input value={form.supplier_product_code} onChange={(e) => set({ supplier_product_code: e.target.value })} /></Field>
        <Field label="Nombre en origen" hint="Como lo llama el proveedor (factura comercial)."><Input value={form.supplier_product_name} onChange={(e) => set({ supplier_product_name: e.target.value })} /></Field>
        <Field label="Costo cotizado (FOB unitario)"><Input inputMode="decimal" value={form.quoted_unit_cost} onChange={(e) => set({ quoted_unit_cost: e.target.value })} /></Field>
        <Field label="Moneda">
          <Select value={form.currency} onChange={(e) => set({ currency: e.target.value })}>
            {['USD', 'EUR', 'CNY', 'GBP', 'COP', 'MXN', 'PEN'].map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </Field>
        <Field label="Pedido mínimo (MOQ)"><Input inputMode="decimal" value={form.minimum_order_quantity} onChange={(e) => set({ minimum_order_quantity: e.target.value })} /></Field>
        <Field label="Plazo de entrega (días)"><Input inputMode="numeric" value={form.lead_time_days} onChange={(e) => set({ lead_time_days: e.target.value })} /></Field>
        <Field label="País de origen"><Input value={form.origin_country} onChange={(e) => set({ origin_country: e.target.value })} /></Field>
        <Field label="Unidad de compra"><Input value={form.purchase_unit} placeholder="Caja x 12" onChange={(e) => set({ purchase_unit: e.target.value })} /></Field>
        <Field label="Empaque"><Input value={form.packaging} onChange={(e) => set({ packaging: e.target.value })} /></Field>
        <Field label="Vigente desde" required><Input type="date" value={form.valid_from} onChange={(e) => set({ valid_from: e.target.value })} /></Field>
        <label className={styles.check}><input type="checkbox" checked={form.is_preferred} onChange={(e) => set({ is_preferred: e.target.checked })} /> Proveedor preferido</label>
      </Grid>
      <Field label="Notas"><Textarea rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
    </Dialog>
  );
}

// ─── Clasificación aduanera ─────────────────────────────────────────────────

interface Classification { id: string; tariff_heading: string; tariff_subheading: string | null; origin_country: string | null; source_name: string; review_status: string; valid_from: string; valid_until: string | null; creator_name: string | null; reviewer_name: string | null; review_reason: string | null; created_by: string; required_permits: string | null; import_restrictions: string | null }

const fmtTariff = (code: string | null) => (code && code.length === 10 ? `${code.slice(0, 4)}.${code.slice(4, 6)}.${code.slice(6, 8)}.${code.slice(8)}` : code ?? '—');

export function Classifications({ productId, canWrite, canReview, onChanged }: { productId: string; canWrite: boolean; canReview: boolean; onChanged: () => void }) {
  const { toast } = useFeedback();
  const rows = useApiQuery<Classification[]>(`/api/products/${productId}/import-classifications`, { staleTime: 0 });
  const [open, setOpen] = useState(false);
  const [rejecting, setRejecting] = useState<string | null>(null);

  async function review(id: string, decision: 'approved' | 'rejected', reason = '') {
    try {
      await api.post(`/api/products/${productId}/import-classifications/${id}/review`, { decision, reason });
      toast(decision === 'approved' ? 'Clasificación aprobada: la subpartida pasó a la ficha.' : 'Clasificación rechazada.', 'success');
      setRejecting(null);
      void rows.refresh();
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo revisar.'), 'error');
    }
  }

  const STATUS: Record<string, [string, 'warning' | 'success' | 'danger' | 'neutral']> = { pending: ['Por revisar', 'warning'], approved: ['Aprobada', 'success'], rejected: ['Rechazada', 'danger'], superseded: ['Reemplazada', 'neutral'] };
  const list = rows.data ?? [];
  return (
    <Card title="Clasificación aduanera" aside={canWrite && <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setOpen(true)}>Proponer clasificación</Button>}>
      <p className={styles.muted}>Una persona propone la partida con su fuente (arancel SENAE, consulta de clasificación) y otra la aprueba. Al aprobarse, la subpartida pasa a la ficha.</p>
      {list.length === 0 ? <p className={styles.empty}>Sin clasificaciones registradas.</p> : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Subpartida</th><th>Origen</th><th>Fuente</th><th>Vigencia</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id}>
                  <td className={styles.mono}>{fmtTariff(c.tariff_subheading || c.tariff_heading)}{c.required_permits && <span className={styles.muted}>Permisos: {c.required_permits}</span>}</td>
                  <td>{c.origin_country ?? '—'}</td>
                  <td>{c.source_name}<span className={styles.muted}>Propuso {c.creator_name ?? '—'}{c.reviewer_name ? ` · revisó ${c.reviewer_name}` : ''}</span></td>
                  <td>{formatDate(String(c.valid_from).slice(0, 10))}{c.valid_until ? ` – ${formatDate(String(c.valid_until).slice(0, 10))}` : ''}</td>
                  <td><Badge tone={STATUS[c.review_status]?.[1] ?? 'neutral'}>{STATUS[c.review_status]?.[0] ?? c.review_status}</Badge>{c.review_reason && <span className={styles.muted}>{c.review_reason}</span>}</td>
                  <td className={styles.num}>
                    {c.review_status === 'pending' && canReview && (
                      <>
                        <Button variant="ghost" size="sm" icon={<Check size={14} />} onClick={() => void review(c.id, 'approved')}>Aprobar</Button>
                        <Button variant="ghost" size="sm" icon={<X size={14} />} onClick={() => setRejecting(c.id)}>Rechazar</Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <ClassificationDialog productId={productId} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); void rows.refresh(); }} />}
      {rejecting && (
        <ReasonDialog title="Rechazar clasificación" description="Quien la propuso verá el motivo." confirmLabel="Rechazar" danger onClose={() => setRejecting(null)} onConfirm={(reason) => review(rejecting, 'rejected', reason)} />
      )}
    </Card>
  );
}

function ClassificationDialog({ productId, onClose, onSaved }: { productId: string; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({ tariff_heading: '', tariff_subheading: '', origin_country: '', manufacturing_country: '', foreign_manufacturer: '', customs_unit: '', customs_weight: '', valid_from: today(), source_name: 'Arancel del Ecuador (SENAE)', source_url: '', import_restrictions: '', required_permits: '', customs_notes: '' });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  async function save() {
    setSaving(true);
    try {
      const sub = form.tariff_subheading.replace(/\D/g, '');
      await api.post(`/api/products/${productId}/import-classifications`, { ...form, tariff_heading: form.tariff_heading.replace(/\D/g, '') || sub.slice(0, 4), tariff_subheading: sub || null, customs_weight: numOrNull(form.customs_weight) });
      toast('Clasificación enviada a revisión.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo enviar.'), 'error');
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title="Proponer clasificación aduanera"
      description="Queda pendiente hasta que otra persona con permiso de importaciones la apruebe."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!form.tariff_subheading.trim() && !form.tariff_heading.trim()} onClick={() => void save()}>Enviar a revisión</Button>
        </>
      }
    >
      <Grid>
        <Field label="Subpartida (10 dígitos)" required hint="Ej.: 8421.23.00.00"><Input value={form.tariff_subheading} onChange={(e) => set({ tariff_subheading: e.target.value })} data-autofocus /></Field>
        <Field label="Partida (4 dígitos)" hint="Vacío = se toma de la subpartida."><Input value={form.tariff_heading} onChange={(e) => set({ tariff_heading: e.target.value })} /></Field>
        <Field label="Vigente desde" required><Input type="date" value={form.valid_from} onChange={(e) => set({ valid_from: e.target.value })} /></Field>
        <Field label="País de origen"><Input value={form.origin_country} onChange={(e) => set({ origin_country: e.target.value })} /></Field>
        <Field label="País de fabricación"><Input value={form.manufacturing_country} onChange={(e) => set({ manufacturing_country: e.target.value })} /></Field>
        <Field label="Fabricante extranjero"><Input value={form.foreign_manufacturer} onChange={(e) => set({ foreign_manufacturer: e.target.value })} /></Field>
        <Field label="Unidad comercial aduanera"><Input value={form.customs_unit} placeholder="u, kg, m²…" onChange={(e) => set({ customs_unit: e.target.value })} /></Field>
        <Field label="Peso para aduana (kg)"><Input inputMode="decimal" value={form.customs_weight} onChange={(e) => set({ customs_weight: e.target.value })} /></Field>
        <Field label="Fuente" required><Input value={form.source_name} onChange={(e) => set({ source_name: e.target.value })} /></Field>
        <Field label="Enlace de la fuente"><Input value={form.source_url} onChange={(e) => set({ source_url: e.target.value })} /></Field>
        <Field label="Permisos o certificados" hint="INEN, ARCSA, Agrocalidad…"><Input value={form.required_permits} onChange={(e) => set({ required_permits: e.target.value })} /></Field>
        <Field label="Restricciones"><Input value={form.import_restrictions} onChange={(e) => set({ import_restrictions: e.target.value })} /></Field>
      </Grid>
      <Field label="Observaciones"><Textarea rows={2} value={form.customs_notes} onChange={(e) => set({ customs_notes: e.target.value })} /></Field>
    </Dialog>
  );
}

// ─── Documentos (fichas técnicas, certificados…) ───────────────────────────

interface Media { id: string; media_type: string; description: string | null; current_version_id: string | null; versions: Array<{ id: string; version_number: number; original_filename: string; file_size: number; created_at: string }> }
const DOC_TYPES: Record<string, string> = { technical_sheet: 'Ficha técnica', manual: 'Manual', certificate: 'Certificado', warranty: 'Garantía', safety_sheet: 'Hoja de seguridad', manufacturer_document: 'Documento del fabricante', other: 'Otro' };

export function Documents({ productId, canWrite }: { productId: string; canWrite: boolean }) {
  const { toast } = useFeedback();
  const media = useApiQuery<Media[]>(`/api/products/${productId}/media`, { staleTime: 0 });
  const docs = (media.data ?? []).filter((m) => m.media_type in DOC_TYPES);
  const [type, setType] = useState('technical_sheet');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState<{ id: string; file: File } | null>(null);
  const [archiving, setArchiving] = useState<string | null>(null);

  async function upload(file: File | undefined, mediaId?: string, reason?: string) {
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) return toast('El archivo supera 15 MB.', 'error');
    setBusy(true);
    const body = new FormData();
    body.append('file', file);
    if (mediaId) body.append('reason', reason ?? '');
    else {
      body.append('media_type', type);
      body.append('description', description);
      body.append('is_primary', 'false');
      body.append('sort_order', '0');
    }
    try {
      await apiRequest(mediaId ? `/api/products/${productId}/media/${mediaId}/versions` : `/api/products/${productId}/media`, { method: 'POST', body });
      toast(mediaId ? 'Nueva versión guardada; la anterior se conserva.' : 'Documento agregado.', 'success');
      setDescription('');
      setReplacing(null);
      void media.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo subir el documento.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function open(mediaId: string, versionId: string) {
    try {
      // Descarga autenticada como blob (igual que las fotos) y se abre en otra pestaña.
      const response = await fetch(`/api/products/${productId}/media/${mediaId}/versions/${versionId}/download`, { headers: { Authorization: `Bearer ${getSessionToken() ?? ''}` } });
      if (!response.ok) throw new Error('No se pudo abrir el documento.');
      window.open(URL.createObjectURL(await response.blob()), '_blank', 'noopener');
    } catch (error) {
      toast(message(error, 'No se pudo abrir el documento.'), 'error');
    }
  }

  async function archive(id: string, reason: string) {
    try {
      await api.post(`/api/products/${productId}/media/${id}/archive`, { reason });
      toast('Documento archivado.', 'success');
      setArchiving(null);
      void media.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo archivar.'), 'error');
    }
  }

  return (
    <Card title="Documentos">
      <p className={styles.muted}>Fichas técnicas, certificados INEN, manuales y garantías. Cada reemplazo guarda una versión nueva sin perder las anteriores.</p>
      {docs.length === 0 ? <p className={styles.empty}>Sin documentos.</p> : (
        <ul className={styles.docList}>
          {docs.map((d) => {
            const v = d.versions?.[0];
            return (
              <li key={d.id}>
                <FileText size={20} aria-hidden="true" />
                <span>
                  <strong>{DOC_TYPES[d.media_type]}{d.description ? ` · ${d.description}` : ''}</strong>
                  <span className={styles.muted}>{v ? `${v.original_filename} · ${formatNumber(Math.round(v.file_size / 1024))} KB · v${v.version_number} · ${formatDateTime(v.created_at)}` : 'Sin archivo'}</span>
                  {d.versions?.length > 1 && (
                    <details className={styles.details}>
                      <summary>Versiones anteriores</summary>
                      {d.versions.slice(1).map((x) => (
                        <button key={x.id} type="button" className={styles.linkButton} onClick={() => void open(d.id, x.id)}>v{x.version_number} · {x.original_filename}</button>
                      ))}
                    </details>
                  )}
                </span>
                <span className={styles.docActions}>
                  {d.current_version_id && <Button variant="ghost" size="sm" onClick={() => void open(d.id, d.current_version_id!)}>Abrir</Button>}
                  {canWrite && (
                    <>
                      <label className={styles.ghostFile}>
                        Reemplazar
                        <input type="file" hidden accept="image/*,.pdf,.docx,.xlsx,.txt" onChange={(e) => { const f = e.target.files?.[0]; if (f) setReplacing({ id: d.id, file: f }); e.target.value = ''; }} />
                      </label>
                      <Button variant="ghost" size="sm" aria-label="Archivar documento" icon={<Archive size={14} />} onClick={() => setArchiving(d.id)} />
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {canWrite && (
        <div className={styles.docUpload}>
          <Field label="Tipo">
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              {Object.entries(DOC_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          <Field label="Descripción (opcional)"><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
          <label className={styles.fileButton}>
            <Upload size={16} aria-hidden="true" />
            {busy ? 'Subiendo…' : 'Subir documento'}
            <input type="file" hidden disabled={busy} accept="image/*,.pdf,.docx,.xlsx,.txt" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        </div>
      )}
      {replacing && (
        <ReasonDialog title="Reemplazar documento" description={`Nueva versión: ${replacing.file.name}`} confirmLabel="Reemplazar" onClose={() => setReplacing(null)} onConfirm={(reason) => upload(replacing.file, replacing.id, reason)} />
      )}
      {archiving && (
        <ReasonDialog title="Archivar documento" description="Deja de mostrarse; sus versiones se conservan." confirmLabel="Archivar" danger onClose={() => setArchiving(null)} onConfirm={(reason) => archive(archiving, reason)} />
      )}
    </Card>
  );
}

// ─── Historial de cambios ───────────────────────────────────────────────────

interface AuditEvent { id: string; action: string; field_name: string | null; before_value: unknown; after_value: unknown; actor_name: string | null; created_at: string; reason: string | null }
const FIELD: Record<string, string> = {
  name: 'Nombre', commercial_name: 'Nombre comercial', sku: 'SKU', barcode: 'Código de barras', sale_price: 'Precio de venta', price: 'Precio', cost_price: 'Costo',
  category_id: 'Categoría', category: 'Categoría', brand_id: 'Marca', brand: 'Marca', manufacturer_id: 'Fabricante', model_id: 'Modelo', family_id: 'Familia', iva_rate: 'IVA',
  iva_code: 'Tarifa IVA', tariff_code: 'Subpartida', ad_valorem_rate: 'Ad valorem', min_stock: 'Stock mínimo', is_active: 'Estado', description: 'Descripción',
  short_description: 'Descripción breve', product_type: 'Tipo', reference: 'Referencia', details: 'Otros datos', media: 'Fotos y documentos', identifiers: 'Códigos', attributes: 'Atributos',
};
const ACTION: Record<string, string> = { created: 'Producto creado', archived: 'Producto archivado', restored: 'Producto restaurado', status_changed: 'Cambio de estado', 'product.quick': 'Producto creado', 'product.edit': 'Edición', photo_uploaded: 'Foto subida', photo_deleted: 'Foto eliminada' };
const show = (v: unknown) => {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Sí' : 'No';
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 80);
  return String(v).slice(0, 80);
};

export function HistoryTab({ productId }: { productId: string }) {
  const events = useApiQuery<AuditEvent[]>(`/api/products/${productId}/history`, { staleTime: 0 });
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(15);
  const rows = events.data ?? [];
  return (
    <div className={styles.stack}>
      <div className={styles.intro}><p>Quién cambió qué y cuándo. Los cambios no se pueden borrar.</p></div>
      {rows.length === 0 ? <p className={styles.empty}>{events.loading ? 'Cargando…' : 'Sin cambios registrados.'}</p> : (
        <>
          <ol className={styles.timeline}>
            {paginate(rows, page, size).map((e) => (
              <li key={e.id}>
                <span className={styles.timelineDot} aria-hidden="true" />
                <div>
                  <strong>{e.field_name ? `${FIELD[e.field_name] ?? e.field_name}` : ACTION[e.action] ?? e.action}</strong>
                  {e.field_name && e.before_value !== null && e.before_value !== undefined && (
                    <span className={styles.change}><s>{show(e.before_value)}</s> → {show(e.after_value)}</span>
                  )}
                  {e.field_name && (e.before_value === null || e.before_value === undefined) && e.after_value !== null && e.after_value !== undefined && typeof e.after_value !== 'object' && (
                    <span className={styles.change}>{show(e.after_value)}</span>
                  )}
                  <span className={styles.muted}>{e.actor_name ?? 'Sistema'} · {formatDateTime(e.created_at)}{e.reason ? ` · ${e.reason}` : ''}</span>
                </div>
              </li>
            ))}
          </ol>
          <Pagination page={page} pageSize={size} total={rows.length} onPage={setPage} onPageSize={setSize} sizes={[15, 30, 60]} noun="cambios" />
        </>
      )}
    </div>
  );
}
