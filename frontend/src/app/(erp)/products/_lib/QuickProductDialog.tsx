'use client';

import { useState } from 'react';
import { Calculator } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, useFeedback } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { formatMoney, formatNumber } from '@/lib/format';
import { priceForMargin, productApi, r2, toNum, type Category, type IvaTariff, type ProductRow } from './products';
import styles from './products.module.css';

/**
 * Ficha rápida: lo que hace falta para vender e importar en Ecuador. El precio se puede
 * escribir sin IVA o como PVP (con IVA); la calculadora lo propone desde el costo real de
 * importación y el margen deseado.
 */
export function QuickProductDialog({
  product,
  tariffs,
  categories,
  onClose,
  onSaved,
}: {
  product: ProductRow | null;
  tariffs: IvaTariff[];
  categories: Category[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { toast } = useFeedback();
  const activeTariffs = tariffs.filter((t) => t.is_active || t.code === product?.iva_code);
  const [form, setForm] = useState({
    name: product?.name ?? '',
    sku: product?.sku ?? '',
    barcode: product?.barcode ?? '',
    category_id: product?.category_id ?? '',
    iva_code: product?.iva_code && tariffs.find((t) => t.code === product.iva_code)?.is_active ? product.iva_code : '4',
    tariff_code: product?.tariff_code ?? '',
    ad_valorem_rate: product ? String(product.ad_valorem_rate) : '0',
    price: product ? String(product.sale_price) : '',
    priceMode: 'net' as 'net' | 'gross',
    cost_price: product?.cost_price != null ? String(product.cost_price) : '',
    min_stock: product?.min_stock != null ? String(product.min_stock) : '',
    margin: String(Number(categories.find((c) => c.id === product?.category_id)?.target_margin_percent) || 35),
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  const rate = tariffs.find((t) => t.code === form.iva_code)?.rate ?? 0;
  const priceInput = toNum(form.price);
  const net = Number.isFinite(priceInput) ? (form.priceMode === 'net' ? r2(priceInput) : r2(priceInput / (1 + rate / 100))) : NaN;
  const gross = Number.isFinite(net) ? r2(net * (1 + rate / 100)) : NaN;
  const cost = product?.last_cost ?? (Number.isFinite(toNum(form.cost_price)) ? toNum(form.cost_price) : null);
  const margin = cost && Number.isFinite(net) && net > 0 ? r2(((net - cost) / net) * 100) : null;

  function applyMargin() {
    const m = toNum(form.margin);
    if (!cost || !Number.isFinite(m) || m <= 0 || m >= 100) return toast('Indica un costo y un margen entre 0 y 100 %.', 'error');
    const suggested = priceForMargin(cost, m);
    set({ price: String(form.priceMode === 'net' ? suggested : r2(suggested * (1 + rate / 100))) });
  }

  async function save() {
    if (!Number.isFinite(net) || net <= 0) return toast('Escribe el precio de venta.', 'error');
    setSaving(true);
    const body = {
      name: form.name,
      sku: form.sku,
      barcode: form.barcode || null,
      category_id: form.category_id || null,
      iva_code: form.iva_code,
      tariff_code: form.tariff_code || null,
      ad_valorem_rate: Number.isFinite(toNum(form.ad_valorem_rate)) ? toNum(form.ad_valorem_rate) : 0,
      sale_price: net,
      cost_price: Number.isFinite(toNum(form.cost_price)) ? toNum(form.cost_price) : null,
      min_stock: Number.isFinite(toNum(form.min_stock)) ? toNum(form.min_stock) : null,
    };
    try {
      const saved = product ? await productApi.update(product.id, body) : await productApi.create(body);
      toast(product ? 'Producto actualizado.' : 'Producto creado.', 'success');
      onSaved(saved.id);
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo guardar el producto.', 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={product ? `Editar ${product.name}` : 'Nuevo producto'}
      description="Ficha rápida. Variantes, unidades, atributos e imágenes están en la ficha completa."
      footer={
        <>
          {product && (
            <a className={styles.linkButton} href={`/products/${product.id}`}>
              Abrir ficha completa
            </a>
          )}
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!form.name.trim() || !form.sku.trim()} onClick={() => void save()}>
            {product ? 'Guardar cambios' : 'Crear producto'}
          </Button>
        </>
      }
    >
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset className={styles.fieldset}>
          <legend>Identificación</legend>
          <div className={styles.grid3}>
            <Field label="Nombre" required>
              <Input value={form.name} onChange={(e) => set({ name: e.target.value })} data-autofocus />
            </Field>
            <Field label="Código (SKU)" required>
              <Input value={form.sku} onChange={(e) => set({ sku: e.target.value.toUpperCase() })} />
            </Field>
            <Field label="Código de barras" hint="Lo lee el escáner del POS.">
              <Input value={form.barcode} onChange={(e) => set({ barcode: e.target.value })} />
            </Field>
            <Field label="Categoría">
              <Select
                value={form.category_id}
                onChange={(e) => {
                  // El margen objetivo de la categoría se propone en la calculadora.
                  const target = Number(categories.find((c) => c.id === e.target.value)?.target_margin_percent);
                  set({ category_id: e.target.value, ...(target ? { margin: String(target) } : {}) });
                }}
              >
                <option value="">Sin categoría</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Stock mínimo" hint="Avisa en el Inicio cuando baje de aquí.">
              <Input inputMode="numeric" value={form.min_stock} onChange={(e) => set({ min_stock: e.target.value })} />
            </Field>
          </div>
        </fieldset>

        <fieldset className={styles.fieldset}>
          <legend>Impuestos y aduana (Ecuador)</legend>
          <div className={styles.grid3}>
            <Field label="Tarifa de IVA (SRI)">
              <Select value={form.iva_code} onChange={(e) => set({ iva_code: e.target.value })}>
                {activeTariffs.map((t) => (
                  <option key={t.code} value={t.code} disabled={!t.is_active}>
                    {t.name}{!t.is_active ? ' — no vigente' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Subpartida arancelaria" hint="10 dígitos del arancel, p. ej. 8421.23.00.00">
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
            <Field label={form.priceMode === 'net' ? 'Precio de venta sin IVA' : 'PVP con IVA'}>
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
            <Field label="Costo manual (si no hay importación)">
              <Input inputMode="decimal" value={form.cost_price} onChange={(e) => set({ cost_price: e.target.value })} disabled={product?.last_cost != null} />
            </Field>
          </div>
          <div className={styles.priceSummary}>
            <span>Sin IVA <strong>{Number.isFinite(net) ? formatMoney(net) : '—'}</strong></span>
            <span>IVA {formatNumber(rate)} % <strong>{Number.isFinite(net) ? formatMoney(gross - net) : '—'}</strong></span>
            <span>PVP <strong>{Number.isFinite(gross) ? formatMoney(gross) : '—'}</strong></span>
            <span>
              Costo {product?.last_cost != null ? 'de importación' : ''} <strong>{cost ? formatMoney(cost) : '—'}</strong>
            </span>
            <span className={margin !== null && margin < 0 ? styles.negative : undefined}>
              Margen <strong>{margin !== null ? `${formatNumber(margin)} %` : '—'}</strong>
            </span>
          </div>
          {cost ? (
            <div className={styles.calculator}>
              <Calculator size={16} aria-hidden="true" />
              <span>Precio para un margen de</span>
              <Input aria-label="Margen deseado (%)" inputMode="decimal" value={form.margin} onChange={(e) => set({ margin: e.target.value })} className={styles.marginInput} />
              <span>% sobre el precio:</span>
              <strong>{Number.isFinite(toNum(form.margin)) && toNum(form.margin) > 0 && toNum(form.margin) < 100 ? formatMoney(priceForMargin(cost, toNum(form.margin))) : '—'}</strong>
              <Button variant="secondary" size="sm" onClick={applyMargin}>Usar este precio</Button>
            </div>
          ) : (
            <p className={styles.hint}>Cuando el producto entre por una importación, su costo real (con flete, aranceles, FODINFA, ISD y gastos) aparecerá aquí.</p>
          )}
        </fieldset>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}
