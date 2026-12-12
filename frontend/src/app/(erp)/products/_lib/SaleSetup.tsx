'use client';

import { Plus, X } from 'lucide-react';
import { Button, Field, Input, Select } from '@/components/ui';
import { formatMoney, formatNumber } from '@/lib/format';
import { toNum } from './products';
import styles from './form.module.css';

/*
 * «Cómo se vende» (D54–D56): unidad de medida, fracciones, balanza, garantía, botón rápido,
 * control por lote o serie, presentaciones (paquete, caja…) y plantillas por tipo de negocio.
 */

export interface SaleForm {
  measure_unit: string;
  allows_decimals: boolean;
  scale_plu: string;
  warranty_months: string;
  pos_quick: boolean;
  tracking_type: string;
}

export interface PresentationDraft {
  id?: string;
  name: string;
  factor: string;
  barcode: string;
  sale_price: string;
  is_active: boolean;
  used?: boolean;
}

export interface ProductTemplate {
  id: string;
  name: string;
  business_type: string | null;
  is_active: boolean;
  defaults: Partial<{
    category_id: string;
    iva_code: string;
    measure_unit: string;
    allows_decimals: boolean;
    tracking_type: string;
    has_expiry: boolean;
    warranty_months: number;
    pos_quick: boolean;
    product_type: string;
    presentations: Array<{ name: string; factor: number }>;
  }>;
}

export const MEASURE_UNITS: Array<[string, string]> = [
  ['u', 'Unidad (u)'],
  ['m', 'Metro (m)'],
  ['cm', 'Centímetro (cm)'],
  ['kg', 'Kilo (kg)'],
  ['g', 'Gramo (g)'],
  ['lb', 'Libra (lb)'],
  ['l', 'Litro (l)'],
  ['ml', 'Mililitro (ml)'],
  ['m2', 'Metro cuadrado (m2)'],
  ['gal', 'Galón (gal)'],
];

export const TRACKING_LABELS: Record<string, string> = {
  none: 'Sin control especial',
  lot: 'Por lote',
  serial: 'Por serie o IMEI (una por unidad)',
  lot_and_serial: 'Por lote y serie',
};

export const presentationBody = (rows: PresentationDraft[]) =>
  rows
    .filter((p) => p.name.trim() || p.factor.trim())
    .map((p) => ({
      ...(p.id ? { id: p.id } : {}),
      name: p.name.trim(),
      factor: toNum(p.factor),
      barcode: p.barcode.trim() || null,
      sale_price: p.sale_price.trim() ? toNum(p.sale_price) : null,
      is_active: p.is_active,
    }));

export function SaleSetup({
  form,
  onChange,
  presentations,
  onPresentations,
  unitPrice,
  templates,
  onTemplate,
}: {
  form: SaleForm;
  onChange: (patch: Partial<SaleForm>) => void;
  presentations: PresentationDraft[];
  onPresentations: (rows: PresentationDraft[]) => void;
  /** Precio de la unidad sin IVA: para mostrar cuánto sale la presentación si no tiene precio propio. */
  unitPrice: number;
  templates: ProductTemplate[];
  onTemplate: (template: ProductTemplate) => void;
}) {
  const unit = form.measure_unit || 'u';
  const update = (i: number, patch: Partial<PresentationDraft>) => onPresentations(presentations.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const known = MEASURE_UNITS.some(([v]) => v === form.measure_unit);

  return (
    <>
      {templates.length > 0 && (
        <fieldset className={styles.fieldset}>
          <legend>Plantilla</legend>
          <Field label="Llenar con una plantilla" hint="Pone la unidad, decimales, control, garantía y presentaciones típicas del tipo de negocio. Luego puedes cambiar lo que quieras.">
            <Select
              value=""
              onChange={(e) => {
                const t = templates.find((x) => x.id === e.target.value);
                if (t) onTemplate(t);
              }}
            >
              <option value="">Elegir plantilla…</option>
              {templates
                .filter((t) => t.is_active)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.business_type ? `${t.business_type} · ` : ''}
                    {t.name}
                  </option>
                ))}
            </Select>
          </Field>
        </fieldset>
      )}

      <fieldset className={styles.fieldset}>
        <legend>Unidad de venta</legend>
        <div className={styles.grid3}>
          <Field label="Unidad de medida" hint="El stock y el precio base van en esta unidad.">
            <Select value={known ? form.measure_unit : '__other'} onChange={(e) => onChange({ measure_unit: e.target.value === '__other' ? '' : e.target.value })}>
              {MEASURE_UNITS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
              <option value="__other">Otra…</option>
            </Select>
          </Field>
          {!known && (
            <Field label="Otra unidad" hint="Hasta 12 letras, p. ej. «rollo», «saco».">
              <Input value={form.measure_unit} maxLength={12} onChange={(e) => onChange({ measure_unit: e.target.value })} />
            </Field>
          )}
          <Field label="¿Se vende en fracciones?" hint="Metros de cable, kilos de queso, litros de pintura: la caja acepta 2,5 o 0,750.">
            <Select value={form.allows_decimals ? 'yes' : 'no'} onChange={(e) => onChange({ allows_decimals: e.target.value === 'yes' })}>
              <option value="no">No, solo unidades enteras</option>
              <option value="yes">Sí, admite decimales</option>
            </Select>
          </Field>
          <Field label="PLU de balanza" hint="Código corto que la balanza imprime en la etiqueta de peso (hasta 5 dígitos).">
            <Input inputMode="numeric" value={form.scale_plu} maxLength={5} onChange={(e) => onChange({ scale_plu: e.target.value.replace(/\D/g, '') })} />
          </Field>
        </div>
      </fieldset>

      <fieldset className={styles.fieldset}>
        <legend>En la caja</legend>
        <div className={styles.grid3}>
          <Field label="Control" hint="Con serie, la caja pide escanear la serie o IMEI de cada unidad.">
            <Select value={form.tracking_type} onChange={(e) => onChange({ tracking_type: e.target.value })}>
              {Object.entries(TRACKING_LABELS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Garantía (meses)" hint="0 = sin garantía. Se imprime en el ticket y se consulta en la caja.">
            <Input inputMode="numeric" value={form.warranty_months} maxLength={3} onChange={(e) => onChange({ warranty_months: e.target.value.replace(/\D/g, '') })} />
          </Field>
          <Field label="Botón rápido en la caja" hint="Aparece como botón grande en el modo táctil.">
            <Select value={form.pos_quick ? 'yes' : 'no'} onChange={(e) => onChange({ pos_quick: e.target.value === 'yes' })}>
              <option value="no">No</option>
              <option value="yes">Sí</option>
            </Select>
          </Field>
        </div>
      </fieldset>

      <fieldset className={styles.fieldset}>
        <legend>Presentaciones</legend>
        <p className={styles.hint}>
          Paquete, caja, funda… Cada una dice cuántas {unit} trae, puede tener su propio código de barras y su precio (sin IVA). Al venderla, el stock se descuenta en
          {' '}{unit}. Sin precio propio se cobra al precio de la unidad × la cantidad.
        </p>
        {presentations.map((p, i) => {
          const factor = toNum(p.factor);
          const byUnits = Number.isFinite(factor) ? unitPrice * factor : NaN;
          return (
            <div key={p.id ?? `new-${i}`} className={styles.presentationRow}>
              <Input aria-label="Nombre de la presentación" placeholder="Caja x 24" value={p.name} maxLength={60} onChange={(e) => update(i, { name: e.target.value })} />
              <Input aria-label={`Cuántas ${unit} trae`} placeholder={`${unit} que trae`} inputMode="decimal" value={p.factor} onChange={(e) => update(i, { factor: e.target.value })} />
              <Input aria-label="Código de barras" placeholder="Código de barras" value={p.barcode} maxLength={40} onChange={(e) => update(i, { barcode: e.target.value })} />
              <Input
                aria-label="Precio sin IVA"
                inputMode="decimal"
                placeholder={Number.isFinite(byUnits) && byUnits > 0 ? formatMoney(byUnits) : 'Precio sin IVA'}
                value={p.sale_price}
                onChange={(e) => update(i, { sale_price: e.target.value })}
              />
              <label className={styles.checkInline}>
                <input type="checkbox" checked={p.is_active} onChange={(e) => update(i, { is_active: e.target.checked })} /> Activa
              </label>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Quitar presentación"
                title={p.used ? 'Ya se vendió: al quitarla queda desactivada' : 'Quitar'}
                icon={<X size={14} />}
                onClick={() => onPresentations(presentations.filter((_, j) => j !== i))}
              />
              {Number.isFinite(factor) && factor > 0 && p.sale_price.trim() && Number.isFinite(toNum(p.sale_price)) && (
                <span className={styles.hint}>
                  {formatMoney(toNum(p.sale_price) / factor)} por {unit}
                  {byUnits > 0 ? ` · ahorro ${formatNumber(Math.round((1 - toNum(p.sale_price) / byUnits) * 1000) / 10)} %` : ''}
                </span>
              )}
            </div>
          );
        })}
        <div>
          <Button
            variant="secondary"
            size="sm"
            icon={<Plus size={14} />}
            onClick={() => onPresentations([...presentations, { name: '', factor: '', barcode: '', sale_price: '', is_active: true }])}
          >
            Agregar presentación
          </Button>
        </div>
      </fieldset>
    </>
  );
}
