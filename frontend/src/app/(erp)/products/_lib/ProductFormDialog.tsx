'use client';

import { useEffect, useMemo, useState } from 'react';
import { Calculator, Eye, ImagePlus, Plus, Wand2, X } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, Tabs, Textarea, useFeedback } from '@/components/ui';
import { ProductPhoto } from '@/components/ProductPhoto';
import { api, apiRequest, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney, formatNumber } from '@/lib/format';
import { priceForMargin, productApi, r2, toNum, type Category, type IvaTariff, type ProductRow } from './products';
import { ProductPreview, type PreviewData } from './ProductPreview';
import styles from './form.module.css';
import { presentationBody, SaleSetup, type PresentationDraft, type ProductTemplate, type SaleForm } from './SaleSetup';

/*
 * Formulario único del producto (crear y editar). Reúne lo que antes estaba repartido entre la
 * ficha rápida y la pantalla «Avanzado»: datos generales, clasificación, impuestos SRI y aduana,
 * precio con calculadora de margen, códigos adicionales, atributos de la categoría y foto.
 * «Vista previa» muestra cómo quedará antes de guardar.
 */

interface CatalogItem { id: string; name: string; is_active?: boolean; parent_id?: string | null; brand_id?: string | null; target_margin_percent?: number | string | null }
interface Definition { id: string; code: string; name: string; data_type: string; unit?: string | null; is_required: boolean; options: string[]; is_active?: boolean }
interface FullProduct {
  commercial_name: string | null; short_description: string | null; description: string | null; product_type: string | null; reference: string | null;
  brand_id: string | null; manufacturer_id: string | null; model_id: string | null; family_id: string | null; primary_photo_id?: string | null;
  has_expiry?: boolean;
}
type Code = { type: string; value: string };

const CODE_TYPES: Array<[string, string]> = [
  ['internal', 'Código interno'],
  ['manufacturer_reference', 'Referencia del fabricante'],
  ['supplier_reference', 'Referencia del proveedor'],
  ['previous_code', 'Código anterior'],
  ['ean13', 'EAN-13 adicional'],
  ['upca', 'UPC-A adicional'],
  ['gtin14', 'GTIN-14 (caja)'],
  ['other', 'Otro'],
];
const CODE_LABEL = Object.fromEntries(CODE_TYPES);
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const active = (rows: CatalogItem[] | undefined, keep?: string | null) => (rows ?? []).filter((r) => r.is_active !== false || r.id === keep);

type TabId = 'general' | 'sale' | 'price' | 'codes' | 'photo';

export function ProductFormDialog({
  product,
  tariffs,
  onClose,
  onSaved,
  photoId,
}: {
  product: ProductRow | null;
  tariffs: IvaTariff[];
  /** Ya no se usa: las categorías se cargan con su jerarquía. Se mantiene por compatibilidad. */
  categories?: Category[];
  onClose: () => void;
  onSaved: (id: string) => void;
  photoId?: string | null;
}) {
  const { toast } = useFeedback();
  const editing = Boolean(product);
  const categories = useApiQuery<CatalogItem[]>('/api/product-catalog/categories');
  const brands = useApiQuery<CatalogItem[]>('/api/product-catalog/brands');
  const manufacturers = useApiQuery<CatalogItem[]>('/api/product-catalog/manufacturers');
  const models = useApiQuery<CatalogItem[]>('/api/product-catalog/models');
  const families = useApiQuery<CatalogItem[]>('/api/product-catalog/families');
  const full = useApiQuery<FullProduct>(product ? `/api/products/${product.id}` : null, { staleTime: 0 });
  const savedCodes = useApiQuery<Array<{ identifier_type: string; value: string; is_primary: boolean }>>(product ? `/api/products/${product.id}/identifiers` : null, { staleTime: 0 });
  const savedAttrs = useApiQuery<Array<{ definition_id: string; value: unknown }>>(product ? `/api/products/${product.id}/attributes` : null, { staleTime: 0 });

  const [tab, setTab] = useState<TabId>('general');
  const [form, setForm] = useState({
    name: product?.name ?? '',
    commercial_name: product?.commercial_name ?? '',
    sku: product?.sku ?? '',
    barcode: product?.barcode ?? '',
    product_type: 'physical',
    has_expiry: Boolean(product?.has_expiry),
    category_id: product?.category_id ?? '',
    brand_id: '',
    model_id: '',
    manufacturer_id: '',
    family_id: '',
    reference: '',
    short_description: '',
    description: '',
    iva_code: product?.iva_code && tariffs.find((t) => t.code === product.iva_code)?.is_active ? product.iva_code : '4',
    tariff_code: product?.tariff_code ?? '',
    ice_code: product?.ice_code ?? '',
    ad_valorem_rate: product ? String(product.ad_valorem_rate) : '0',
    price: product ? String(product.sale_price) : '',
    priceMode: 'net' as 'net' | 'gross',
    cost_price: product?.cost_price != null ? String(product.cost_price) : '',
    min_stock: product?.min_stock != null ? String(product.min_stock) : '',
    margin: '35',
  });
  // Cómo se vende (D54–D56): unidad, fracciones, balanza, garantía, botón rápido, control y presentaciones.
  const [sale, setSale] = useState<SaleForm>({
    measure_unit: product?.measure_unit ?? 'u',
    allows_decimals: Boolean(product?.allows_decimals),
    scale_plu: product?.scale_plu ?? '',
    warranty_months: String(product?.warranty_months ?? 0),
    pos_quick: Boolean(product?.pos_quick),
    tracking_type: product?.tracking_type ?? 'none',
  });
  const savedPresentations = useApiQuery<{ presentations: Array<{ id: string; name: string; factor: number; barcode: string | null; sale_price: number | null; is_active: boolean; used: boolean }> }>(
    product ? `/api/product-admin/products/${product.id}/presentations` : null,
    { staleTime: 0 },
  );
  const templates = useApiQuery<ProductTemplate[]>('/api/product-admin/templates');
  const [presentations, setPresentations] = useState<PresentationDraft[] | null>(product ? null : []);
  const [initialPresentations, setInitialPresentations] = useState('[]');
  if (presentations === null && savedPresentations.data) {
    const rows = savedPresentations.data.presentations.map((p) => ({
      id: p.id,
      name: p.name,
      factor: String(p.factor),
      barcode: p.barcode ?? '',
      sale_price: p.sale_price !== null ? String(p.sale_price) : '',
      is_active: p.is_active,
      used: p.used,
    }));
    setPresentations(rows);
    setInitialPresentations(JSON.stringify(presentationBody(rows)));
  }
  const [codes, setCodes] = useState<Code[]>([]);
  const [attrs, setAttrs] = useState<Record<string, unknown>>({});
  const [loadedExtras, setLoadedExtras] = useState(!product);
  const [initial, setInitial] = useState<{ codes: string; attrs: string }>({ codes: '[]', attrs: '{}' });
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [preview, setPreview] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  // Al editar, completa el formulario con los datos de la ficha completa (una sola vez).
  if (product && !loadedExtras && full.data && savedCodes.data && savedAttrs.data) {
    const f = full.data;
    const extraCodes = savedCodes.data.filter((c) => !(c.is_primary && c.value === product.barcode)).map((c) => ({ type: c.identifier_type, value: c.value }));
    const attrValues = Object.fromEntries(savedAttrs.data.map((a) => [a.definition_id, a.value]));
    setInitial({ codes: JSON.stringify(extraCodes), attrs: JSON.stringify(attrValues) });
    setLoadedExtras(true);
    setCodes(extraCodes);
    setAttrs(attrValues);
    set({
      commercial_name: f.commercial_name && f.commercial_name !== product.name ? f.commercial_name : '',
      product_type: f.product_type || 'physical',
      has_expiry: Boolean(f.has_expiry),
      brand_id: f.brand_id ?? '',
      model_id: f.model_id ?? '',
      manufacturer_id: f.manufacturer_id ?? '',
      family_id: f.family_id ?? '',
      reference: f.reference ?? '',
      short_description: f.short_description ?? '',
      description: f.description ?? '',
    });
  }

  const definitions = useApiQuery<Definition[]>(form.category_id ? `/api/product-catalog/categories/${form.category_id}/attributes` : null);
  const defs = (definitions.data ?? []).filter((d) => d.is_active !== false);

  // Categorías con sangría según su jerarquía.
  const categoryOptions = useMemo(() => {
    const rows = active(categories.data, form.category_id);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const depth = (r: CatalogItem) => {
      let d = 0;
      let parent = r.parent_id;
      while (parent && d < 8) {
        d++;
        parent = byId.get(parent)?.parent_id ?? null;
      }
      return d;
    };
    const path = (r: CatalogItem): string => (r.parent_id && byId.get(r.parent_id) ? `${path(byId.get(r.parent_id)!)} › ${r.name}` : r.name);
    return rows.map((r) => ({ ...r, depth: depth(r), path: path(r) })).sort((a, b) => a.path.localeCompare(b.path, 'es'));
  }, [categories.data, form.category_id]);
  const category = categoryOptions.find((c) => c.id === form.category_id);
  const targetMargin = Number(category?.target_margin_percent) || null;

  useEffect(() => () => {
    if (photo) URL.revokeObjectURL(photo.url);
  }, [photo]);

  const tariff = tariffs.find((t) => t.code === form.iva_code);
  const rate = tariff?.rate ?? 0;
  const priceInput = toNum(form.price);
  const net = Number.isFinite(priceInput) ? (form.priceMode === 'net' ? r2(priceInput) : r2(priceInput / (1 + rate / 100))) : NaN;
  const gross = Number.isFinite(net) ? r2(net * (1 + rate / 100)) : NaN;
  const cost = product?.last_cost ?? (Number.isFinite(toNum(form.cost_price)) ? toNum(form.cost_price) : null);
  const margin = cost && Number.isFinite(net) && net > 0 ? r2(((net - cost) / net) * 100) : null;
  const modelsForBrand = active(models.data, form.model_id).filter((m) => !m.brand_id || !form.brand_id || m.brand_id === form.brand_id);

  function chooseCategory(id: string) {
    const target = Number(categoryOptions.find((c) => c.id === id)?.target_margin_percent);
    if (form.category_id && id !== form.category_id && Object.keys(attrs).length) setAttrs({});
    set({ category_id: id, ...(target ? { margin: String(target) } : {}) });
  }

  /** EAN-13 interno único (prefijo 20) que reserva el sistema. */
  async function generateBarcode() {
    setGenerating(true);
    try {
      const res = await api.post<{ barcode: string }>('/api/product-admin/barcodes/generate');
      set({ barcode: res.barcode });
    } catch (error) {
      toast(message(error, 'No se pudo generar el código.'), 'error');
    } finally {
      setGenerating(false);
    }
  }

  function generateSku() {
    const base = (form.commercial_name || form.name || 'PROD')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 30) || 'PROD';
    set({ sku: `${base}-${Math.random().toString(36).slice(2, 6).toUpperCase()}` });
  }

  function applyMargin() {
    const m = toNum(form.margin);
    if (!cost || !Number.isFinite(m) || m <= 0 || m >= 100) return toast('Indica un costo y un margen entre 0 y 100 %.', 'error');
    const suggested = priceForMargin(cost, m);
    set({ price: String(form.priceMode === 'net' ? suggested : r2(suggested * (1 + rate / 100))) });
  }

  function pickPhoto(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) return toast('Elige una imagen (JPG, PNG o WEBP).', 'error');
    if (file.size > 5 * 1024 * 1024) return toast('La foto supera 5 MB.', 'error');
    setPhoto({ file, url: URL.createObjectURL(file) });
  }

  function attrText(d: Definition, v: unknown) {
    if (v === undefined || v === null || v === '') return null;
    if (d.data_type === 'boolean') return v ? 'Sí' : 'No';
    if (Array.isArray(v)) return v.join(', ');
    return `${String(v)}${d.unit ? ` ${d.unit}` : ''}`;
  }

  /** Valida en el navegador lo mínimo y lleva a la pestaña con el problema. */
  function check(): boolean {
    if (form.name.trim().length < 2) { setTab('general'); toast('Escribe el nombre del producto.', 'error'); return false; }
    if (!form.sku.trim()) { setTab('general'); toast('Escribe o genera el código (SKU).', 'error'); return false; }
    if (!Number.isFinite(net) || net <= 0) { setTab('price'); toast('Escribe el precio de venta.', 'error'); return false; }
    const missing = defs.find((d) => d.is_required && attrText(d, attrs[d.id]) === null);
    if (missing) { setTab('codes'); toast(`Completa el atributo obligatorio «${missing.name}».`, 'error'); return false; }
    return true;
  }

  async function save() {
    if (!check()) return;
    setSaving(true);
    const body = {
      name: form.name,
      commercial_name: form.commercial_name || form.name,
      sku: form.sku,
      barcode: form.barcode || null,
      product_type: form.product_type,
      has_expiry: form.has_expiry,
      category_id: form.category_id || null,
      brand_id: form.brand_id || null,
      model_id: form.model_id || null,
      manufacturer_id: form.manufacturer_id || null,
      family_id: form.family_id || null,
      reference: form.reference,
      short_description: form.short_description,
      description: form.description,
      iva_code: form.iva_code,
      tariff_code: form.tariff_code || null,
      ice_code: form.ice_code || null,
      ad_valorem_rate: Number.isFinite(toNum(form.ad_valorem_rate)) ? toNum(form.ad_valorem_rate) : 0,
      sale_price: net,
      cost_price: Number.isFinite(toNum(form.cost_price)) ? toNum(form.cost_price) : null,
      min_stock: Number.isFinite(toNum(form.min_stock)) ? toNum(form.min_stock) : null,
      measure_unit: sale.measure_unit.trim() || 'u',
      allows_decimals: sale.allows_decimals,
      scale_plu: sale.scale_plu.trim() || null,
      warranty_months: Number(sale.warranty_months || 0),
      pos_quick: sale.pos_quick,
      tracking_type: sale.tracking_type,
    };
    const presentationRows = presentationBody(presentations ?? []);
    const presentationsChanged = presentations !== null && JSON.stringify(presentationRows) !== initialPresentations;
    const cleanCodes = codes.filter((c) => c.value.trim()).map((c) => ({ type: c.type, value: c.value.trim(), is_primary: false }));
    const attributeValues = defs
      .filter((d) => attrText(d, attrs[d.id]) !== null)
      .map((d) => ({ definition_id: d.id, value: ['number', 'decimal'].includes(d.data_type) ? Number(String(attrs[d.id]).replace(',', '.')) : attrs[d.id] }));
    const codesChanged = JSON.stringify(cleanCodes.map(({ type, value }) => ({ type, value }))) !== initial.codes;
    const attrsChanged = JSON.stringify(Object.fromEntries(attributeValues.map((a) => [a.definition_id, a.value]))) !== initial.attrs;
    let id = product?.id ?? null;
    try {
      if (!id) id = (await productApi.create(body)).id;
      if (codesChanged || attrsChanged) {
        // Códigos adicionales y atributos se guardan con su historial de cambios.
        await api.patch(`/api/products/${id}`, {
          ...(codesChanged ? { identifiers: cleanCodes } : {}),
          ...(attrsChanged || codesChanged ? { attribute_values: attributeValues } : {}),
          change_reason: editing ? 'Edición desde la ficha del producto' : 'Alta del producto',
        });
      }
      // Los datos principales van al final: así el código de barras queda tal como se escribió.
      if (editing || codesChanged || attrsChanged) await productApi.update(id, body);
      if (presentationsChanged) {
        await api
          .put(`/api/product-admin/products/${id}/presentations`, { presentations: presentationRows })
          .catch((e) => toast(message(e, 'El producto se guardó, pero las presentaciones no.'), 'error'));
      }
      if (photo) {
        const data = new FormData();
        data.append('file', photo.file);
        data.append('primary', 'true');
        await apiRequest(`/api/product-hub/products/${id}/photos`, { method: 'POST', body: data }).catch((e) => toast(message(e, 'El producto se guardó, pero la foto no se pudo subir.'), 'error'));
      }
      toast(editing ? 'Producto actualizado.' : 'Producto creado.', 'success');
      onSaved(id);
    } catch (error) {
      toast(message(error, 'No se pudo guardar el producto.'), 'error');
      setSaving(false);
      if (!product && id) onSaved(id); // se creó, pero falló un paso posterior: se abre su ficha para completarlo
    }
  }

  const name = (rows: CatalogItem[] | undefined, id: string) => rows?.find((r) => r.id === id)?.name ?? null;
  const previewData: PreviewData = {
    name: form.name,
    commercial_name: form.commercial_name,
    sku: form.sku,
    barcode: form.barcode,
    product_type: form.product_type,
    category: category?.path ?? null,
    brand: name(brands.data, form.brand_id),
    model: name(models.data, form.model_id),
    manufacturer: name(manufacturers.data, form.manufacturer_id),
    iva_name: tariff?.name ?? '',
    iva_code: form.iva_code,
    iva_rate: rate,
    net: Number.isFinite(net) ? net : 0,
    gross: Number.isFinite(gross) ? gross : 0,
    cost,
    margin,
    target_margin: targetMargin,
    tariff_code: form.tariff_code,
    ad_valorem_rate: Number.isFinite(toNum(form.ad_valorem_rate)) ? toNum(form.ad_valorem_rate) : 0,
    min_stock: form.min_stock,
    short_description: form.short_description,
    description: form.description,
    identifiers: codes.filter((c) => c.value.trim()).map((c) => ({ label: CODE_LABEL[c.type] ?? c.type, value: c.value })),
    attributes: defs.map((d) => ({ label: d.name, value: attrText(d, attrs[d.id]) })).filter((a): a is { label: string; value: string } => a.value !== null),
    local_photo: photo?.url ?? null,
    photo_id: photoId ?? product?.photo_id ?? full.data?.primary_photo_id ?? null,
  };

  const loading = Boolean(product) && !loadedExtras;

  return (
    <>
      <Dialog
        open
        size="wide"
        onClose={onClose}
        dismissible={!saving}
        title={product ? `Editar ${product.name}` : 'Nuevo producto'}
        description="Todo lo del producto en un solo lugar. Revisa cómo queda con «Vista previa» antes de guardar."
        footer={
          <>
            <Button variant="ghost" icon={<Eye size={16} />} onClick={() => setPreview(true)} disabled={loading} className={styles.previewButton}>
              Vista previa
            </Button>
            <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
            <Button loading={saving} disabled={loading} onClick={() => void save()}>
              {product ? 'Guardar cambios' : 'Crear producto'}
            </Button>
          </>
        }
      >
        <Tabs
          value={tab}
          onChange={(t) => setTab(t as TabId)}
          label="Secciones del formulario"
          items={[
            { id: 'general', label: 'Datos generales' },
            { id: 'sale', label: `Cómo se vende${presentations?.length ? ` (${presentations.length})` : ''}` },
            { id: 'price', label: 'Impuestos y precio' },
            { id: 'codes', label: `Códigos y atributos${defs.length ? ` (${defs.length})` : ''}` },
            { id: 'photo', label: 'Foto' },
          ]}
        >
          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {loading && <p className={styles.hint}>Cargando los datos del producto…</p>}

            {tab === 'general' && (
              <>
                <fieldset className={styles.fieldset}>
                  <legend>Identificación</legend>
                  <div className={styles.grid2}>
                    <Field label="Nombre" required hint="Con este nombre se busca en el ERP y en el POS.">
                      <Input value={form.name} maxLength={100} onChange={(e) => set({ name: e.target.value })} data-autofocus />
                    </Field>
                    <Field label="Nombre comercial" hint="Opcional: el que verá el cliente si es distinto.">
                      <Input value={form.commercial_name} maxLength={160} onChange={(e) => set({ commercial_name: e.target.value })} />
                    </Field>
                  </div>
                  <div className={styles.grid3}>
                    <Field label="Código (SKU)" required>
                      <div className={styles.inline}>
                        <Input value={form.sku} maxLength={50} onChange={(e) => set({ sku: e.target.value.toUpperCase() })} />
                        <Button variant="secondary" size="sm" icon={<Wand2 size={14} />} onClick={generateSku} aria-label="Generar SKU" title="Generar a partir del nombre" />
                      </div>
                    </Field>
                    <Field label="Código de barras" hint={form.barcode ? 'Lo lee el escáner del POS.' : 'Si no trae uno de fábrica, genera uno interno.'}>
                      <div className={styles.inline}>
                        <Input value={form.barcode} onChange={(e) => set({ barcode: e.target.value })} />
                        <Button variant="secondary" size="sm" loading={generating} disabled={Boolean(form.barcode)} onClick={() => void generateBarcode()} title="Generar un EAN-13 interno único">
                          Generar
                        </Button>
                      </div>
                    </Field>
                    <Field label="Tipo de artículo">
                      <Select value={form.product_type} onChange={(e) => set({ product_type: e.target.value })}>
                        <option value="physical">Producto físico</option>
                        <option value="service">Servicio</option>
                        <option value="combo">Combo / kit</option>
                        <option value="sample">Muestra</option>
                      </Select>
                    </Field>
                    <Field label="¿Tiene fecha de vencimiento?" hint="Alimentos, medicinas, cosméticos, químicos… Si vence, al recibirlo se pide el lote y su fecha; si no, el lote se arma solo.">
                      <Select value={form.has_expiry ? 'yes' : 'no'} onChange={(e) => set({ has_expiry: e.target.value === 'yes' })}>
                        <option value="no">No vence</option>
                        <option value="yes">Sí, vence</option>
                      </Select>
                    </Field>
                  </div>
                </fieldset>

                <fieldset className={styles.fieldset}>
                  <legend>Clasificación</legend>
                  <div className={styles.grid3}>
                    <Field label="Categoría" hint={targetMargin ? `Margen objetivo ${formatNumber(targetMargin)} %` : undefined}>
                      <Select value={form.category_id} onChange={(e) => chooseCategory(e.target.value)}>
                        <option value="">Sin categoría</option>
                        {categoryOptions.map((c) => (
                          <option key={c.id} value={c.id}>{' '.repeat(c.depth)}{c.name}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Familia">
                      <Select value={form.family_id} onChange={(e) => set({ family_id: e.target.value })}>
                        <option value="">Sin familia</option>
                        {active(families.data, form.family_id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </Select>
                    </Field>
                    <Field label="Referencia" hint="Código del catálogo del fabricante.">
                      <Input value={form.reference} maxLength={120} onChange={(e) => set({ reference: e.target.value })} />
                    </Field>
                    <Field label="Marca">
                      <Select value={form.brand_id} onChange={(e) => set({ brand_id: e.target.value, model_id: '' })}>
                        <option value="">Sin marca</option>
                        {active(brands.data, form.brand_id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </Select>
                    </Field>
                    <Field label="Modelo">
                      <Select value={form.model_id} onChange={(e) => set({ model_id: e.target.value })}>
                        <option value="">Sin modelo</option>
                        {modelsForBrand.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </Select>
                    </Field>
                    <Field label="Fabricante">
                      <Select value={form.manufacturer_id} onChange={(e) => set({ manufacturer_id: e.target.value })}>
                        <option value="">Sin fabricante</option>
                        {active(manufacturers.data, form.manufacturer_id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </Select>
                    </Field>
                  </div>
                </fieldset>

                <fieldset className={styles.fieldset}>
                  <legend>Descripción</legend>
                  <Field label="Descripción breve" hint="Una línea: aparece bajo el nombre.">
                    <Input value={form.short_description} maxLength={500} onChange={(e) => set({ short_description: e.target.value })} />
                  </Field>
                  <Field label="Descripción completa">
                    <Textarea rows={4} value={form.description} onChange={(e) => set({ description: e.target.value })} />
                  </Field>
                </fieldset>
              </>
            )}

            {tab === 'price' && (
              <>
                <fieldset className={styles.fieldset}>
                  <legend>Impuestos y aduana (Ecuador)</legend>
                  <div className={styles.grid3}>
                    <Field label="Tarifa de IVA (SRI)">
                      <Select value={form.iva_code} onChange={(e) => set({ iva_code: e.target.value })}>
                        {tariffs.filter((t) => t.is_active || t.code === form.iva_code).map((t) => (
                          <option key={t.code} value={t.code} disabled={!t.is_active}>{t.name}{!t.is_active ? ' — no vigente' : ''}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Código ICE (opcional)" hint="4 dígitos; la tarifa se configura en Impuestos → ICE.">
                      <Input inputMode="numeric" maxLength={4} value={form.ice_code} onChange={(e) => set({ ice_code: e.target.value.replace(/\D/g, '') })} />
                    </Field>
                    <Field label="Subpartida arancelaria" hint="10 dígitos, p. ej. 8421.23.00.00">
                      <Input value={form.tariff_code} onChange={(e) => set({ tariff_code: e.target.value })} />
                    </Field>
                    <Field label="Ad valorem (%)" hint="Se propone al importar este producto.">
                      <Input inputMode="decimal" value={form.ad_valorem_rate} onChange={(e) => set({ ad_valorem_rate: e.target.value })} />
                    </Field>
                  </div>
                </fieldset>

                <fieldset className={styles.fieldset}>
                  <legend>Precio</legend>
                  <div className={styles.grid3}>
                    <Field label={form.priceMode === 'net' ? 'Precio de venta sin IVA' : 'PVP con IVA'} required>
                      <Input inputMode="decimal" value={form.price} onChange={(e) => set({ price: e.target.value })} />
                    </Field>
                    <Field label="Escribo el precio…">
                      <Select
                        value={form.priceMode}
                        onChange={(e) => {
                          const mode = e.target.value as 'net' | 'gross';
                          set({ priceMode: mode, price: Number.isFinite(net) ? String(mode === 'net' ? net : gross) : form.price });
                        }}
                      >
                        <option value="net">Sin IVA</option>
                        <option value="gross">Con IVA (PVP)</option>
                      </Select>
                    </Field>
                    <Field label="Costo manual" hint={product?.last_cost != null ? 'Se usa el costo real de la importación.' : 'Solo si aún no hay importación.'}>
                      <Input inputMode="decimal" value={form.cost_price} onChange={(e) => set({ cost_price: e.target.value })} disabled={product?.last_cost != null} />
                    </Field>
                    <Field label="Stock mínimo" hint="Avisa en el Inicio cuando baje de aquí.">
                      <Input inputMode="numeric" value={form.min_stock} onChange={(e) => set({ min_stock: e.target.value })} />
                    </Field>
                  </div>
                  <div className={styles.priceSummary}>
                    <span>Sin IVA <strong>{Number.isFinite(net) ? formatMoney(net) : '—'}</strong></span>
                    <span>IVA {formatNumber(rate)} % <strong>{Number.isFinite(net) ? formatMoney(gross - net) : '—'}</strong></span>
                    <span>PVP <strong>{Number.isFinite(gross) ? formatMoney(gross) : '—'}</strong></span>
                    <span>Costo <strong>{cost ? formatMoney(cost) : '—'}</strong></span>
                    <span className={margin !== null && margin < 0 ? styles.negative : undefined}>Margen <strong>{margin !== null ? `${formatNumber(margin)} %` : '—'}</strong></span>
                  </div>
                  {cost ? (
                    <div className={styles.calculator}>
                      <Calculator size={16} aria-hidden="true" />
                      <span>Precio para un margen de</span>
                      <Input aria-label="Margen deseado (%)" inputMode="decimal" value={form.margin} onChange={(e) => set({ margin: e.target.value })} className={styles.marginInput} />
                      <span>%:</span>
                      <strong>{Number.isFinite(toNum(form.margin)) && toNum(form.margin) > 0 && toNum(form.margin) < 100 ? formatMoney(priceForMargin(cost, toNum(form.margin))) : '—'}</strong>
                      <Button variant="secondary" size="sm" onClick={applyMargin}>Usar este precio</Button>
                    </div>
                  ) : (
                    <p className={styles.hint}>Cuando el producto entre por una importación, su costo real (flete, aranceles, FODINFA, ISD y gastos) aparecerá aquí y la calculadora propondrá el precio.</p>
                  )}
                </fieldset>
              </>
            )}

            {tab === 'codes' && (
              <>
                <fieldset className={styles.fieldset}>
                  <legend>Códigos adicionales</legend>
                  <p className={styles.hint}>Además del SKU y el código de barras: referencias del fabricante o del proveedor, códigos anteriores o el GTIN de la caja.</p>
                  {codes.map((c, i) => (
                    <div key={i} className={styles.codeRow}>
                      <Select aria-label="Tipo de código" value={c.type} onChange={(e) => setCodes((cur) => cur.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)))}>
                        {CODE_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </Select>
                      <Input aria-label="Código" value={c.value} onChange={(e) => setCodes((cur) => cur.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
                      <Button variant="ghost" size="sm" aria-label="Quitar código" icon={<X size={14} />} onClick={() => setCodes((cur) => cur.filter((_, j) => j !== i))} />
                    </div>
                  ))}
                  <div>
                    <Button variant="secondary" size="sm" icon={<Plus size={14} />} onClick={() => setCodes((cur) => [...cur, { type: 'supplier_reference', value: '' }])}>Agregar código</Button>
                  </div>
                </fieldset>

                <fieldset className={styles.fieldset}>
                  <legend>Atributos de la categoría</legend>
                  {!form.category_id ? (
                    <p className={styles.hint}>Elige una categoría en «Datos generales» para ver sus atributos (voltaje, material, talla…).</p>
                  ) : defs.length === 0 ? (
                    <p className={styles.hint}>La categoría «{category?.name}» no tiene atributos. Se definen en Productos → Categorías y marcas.</p>
                  ) : (
                    <div className={styles.grid3}>
                      {defs.map((d) => (
                        <Field key={d.id} label={`${d.name}${d.unit ? ` (${d.unit})` : ''}`} required={d.is_required}>
                          <AttributeInput def={d} value={attrs[d.id]} onChange={(v) => setAttrs((cur) => ({ ...cur, [d.id]: v }))} />
                        </Field>
                      ))}
                    </div>
                  )}
                </fieldset>
              </>
            )}

            {tab === 'sale' && (
              <SaleSetup
                form={sale}
                onChange={(patch) => setSale((s) => ({ ...s, ...patch }))}
                presentations={presentations ?? []}
                onPresentations={setPresentations}
                unitPrice={Number.isFinite(net) ? net : 0}
                templates={templates.data ?? []}
                onTemplate={(t) => {
                  const d = t.defaults;
                  setSale((s) => ({
                    ...s,
                    ...(d.measure_unit !== undefined ? { measure_unit: d.measure_unit } : {}),
                    ...(d.allows_decimals !== undefined ? { allows_decimals: d.allows_decimals } : {}),
                    ...(d.warranty_months !== undefined ? { warranty_months: String(d.warranty_months) } : {}),
                    ...(d.pos_quick !== undefined ? { pos_quick: d.pos_quick } : {}),
                    ...(d.tracking_type !== undefined ? { tracking_type: d.tracking_type } : {}),
                  }));
                  set({
                    ...(d.has_expiry !== undefined ? { has_expiry: d.has_expiry } : {}),
                    ...(d.product_type ? { product_type: d.product_type } : {}),
                    ...(d.category_id && !form.category_id ? { category_id: d.category_id } : {}),
                    ...(d.iva_code && tariffs.some((x) => x.code === d.iva_code && x.is_active) ? { iva_code: d.iva_code } : {}),
                  });
                  // Agrega las presentaciones de la plantilla que el producto aún no tiene.
                  if (d.presentations?.length) {
                    setPresentations((cur) => {
                      const list = cur ?? [];
                      const names = new Set(list.map((p) => p.name.trim().toLowerCase()));
                      return [
                        ...list,
                        ...d.presentations!.filter((p) => !names.has(p.name.toLowerCase())).map((p) => ({ name: p.name, factor: String(p.factor), barcode: '', sale_price: '', is_active: true })),
                      ];
                    });
                  }
                  toast(`Plantilla «${t.name}» aplicada: revisa y guarda.`, 'success');
                }}
              />
            )}

            {tab === 'photo' && (
              <fieldset className={styles.fieldset}>
                <legend>Foto principal</legend>
                <div className={styles.photoPick}>
                  {photo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={photo.url} alt="Foto elegida" className={styles.photoPickImg} />
                  ) : previewData.photo_id ? (
                    <ProductPhoto photoId={previewData.photo_id} alt={form.name} size={160} rounded={12} />
                  ) : (
                    <span className={styles.noPhoto} style={{ width: 160, height: 160 }}>Sin foto</span>
                  )}
                  <div className={styles.photoPickText}>
                    <p className={styles.hint}>
                      {photo ? 'Esta foto se guardará como principal al guardar el producto.' : 'La foto principal se ve en la lista de productos y en el POS. Se guarda en la base de datos del ERP.'}
                    </p>
                    <label className={styles.fileButton}>
                      <ImagePlus size={16} aria-hidden="true" />
                      {photo || previewData.photo_id ? 'Cambiar foto' : 'Elegir foto'}
                      <input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" hidden onChange={(e) => pickPhoto(e.target.files?.[0])} />
                    </label>
                    {photo && <Button variant="ghost" size="sm" onClick={() => setPhoto(null)}>Quitar la foto elegida</Button>}
                    <small className={styles.hint}>JPG, PNG o WEBP de hasta 5 MB. Más fotos, en la pestaña Fotos de la ficha.</small>
                  </div>
                </div>
              </fieldset>
            )}
            <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
          </form>
        </Tabs>
      </Dialog>
      {preview && (
        <ProductPreview
          data={previewData}
          saving={saving}
          onClose={() => setPreview(false)}
          onSave={() => {
            setPreview(false);
            void save();
          }}
        />
      )}
    </>
  );
}

function AttributeInput({ def, value, onChange }: { def: Definition; value: unknown; onChange: (v: unknown) => void }) {
  const options = Array.isArray(def.options) ? def.options.map(String) : [];
  switch (def.data_type) {
    case 'boolean':
      return (
        <Select value={value === true ? 'true' : value === false ? 'false' : ''} onChange={(e) => onChange(e.target.value === '' ? '' : e.target.value === 'true')}>
          <option value="">—</option>
          <option value="true">Sí</option>
          <option value="false">No</option>
        </Select>
      );
    case 'select':
      return (
        <Select value={String(value ?? '')} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {options.map((o) => <option key={o} value={o}>{o}</option>)}
        </Select>
      );
    case 'multiselect': {
      const current = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div className={styles.multi}>
          {options.map((o) => (
            <label key={o}>
              <input type="checkbox" checked={current.includes(o)} onChange={(e) => onChange(e.target.checked ? [...current, o] : current.filter((x) => x !== o))} />
              {o}
            </label>
          ))}
        </div>
      );
    }
    case 'number':
    case 'decimal':
      return <Input inputMode="decimal" value={value === undefined || value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value)} />;
    case 'date':
      return <Input type="date" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />;
    default:
      return <Input value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />;
  }
}
