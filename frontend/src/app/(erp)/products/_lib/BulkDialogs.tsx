'use client';

import { useState } from 'react';
import { Button, Dialog, Field, Input, Select, useFeedback } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { productApi, toNum, type IvaTariff } from './products';
import styles from './products.module.css';

const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

/** Cambio masivo de precios: por porcentaje o por margen sobre el costo real de importación. */
export function BulkPriceDialog({ productIds, onClose, onDone }: { productIds: string[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const [mode, setMode] = useState<'percent' | 'margin'>('percent');
  const [value, setValue] = useState('');
  const [rounding, setRounding] = useState('cent');
  const [saving, setSaving] = useState(false);
  const n = toNum(value);

  async function apply() {
    setSaving(true);
    try {
      const result = await productApi.bulkPrice({ product_ids: productIds, mode, rounding, ...(mode === 'percent' ? { percent: n } : { margin_percent: n }) });
      toast(`${result.updated} precios actualizados${result.skipped ? ` · ${result.skipped} sin cambio (${mode === 'margin' ? 'sin costo de importación' : 'sin precio'})` : ''}.`, 'success');
      onDone();
    } catch (error) {
      toast(message(error, 'No se pudieron cambiar los precios.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={`Cambiar precio de ${productIds.length} productos`}
      description="Se cambia el precio sin IVA; el PVP se recalcula con la tarifa de cada producto."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!Number.isFinite(n) || n === 0} onClick={() => void apply()}>Aplicar</Button>
        </>
      }
    >
      <div className={styles.form}>
        <Field label="Cómo">
          <Select value={mode} onChange={(e) => setMode(e.target.value as 'percent' | 'margin')}>
            <option value="percent">Subir o bajar un porcentaje</option>
            <option value="margin">Fijar un margen sobre el costo de importación</option>
          </Select>
        </Field>
        <div className={styles.grid2}>
          <Field label={mode === 'percent' ? 'Porcentaje (negativo para bajar)' : 'Margen sobre el precio (%)'} hint={mode === 'margin' ? 'Precio = costo ÷ (1 − margen). 40 % sobre $12 → $20.' : 'Ej.: 5 sube 5 %, −10 baja 10 %.'}>
            <Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} data-autofocus />
          </Field>
          <Field label="Redondeo">
            <Select value={rounding} onChange={(e) => setRounding(e.target.value)}>
              <option value="cent">Al centavo</option>
              <option value="five_cents">A 5 centavos</option>
              <option value="whole">Al dólar</option>
            </Select>
          </Field>
        </div>
      </div>
    </Dialog>
  );
}

/** Cambio masivo de tarifa IVA (p. ej. corregir los productos que quedaron en 13 %). */
export function BulkIvaDialog({
  productIds,
  fromCode,
  tariffs,
  onClose,
  onDone,
}: {
  productIds: string[] | null;
  fromCode: string | null;
  tariffs: IvaTariff[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { toast } = useFeedback();
  const [to, setTo] = useState('4');
  const [from, setFrom] = useState(fromCode ?? '');
  const [saving, setSaving] = useState(false);
  const inactive = tariffs.filter((t) => !t.is_active);

  async function apply() {
    setSaving(true);
    try {
      const result = await productApi.bulkIva(productIds?.length ? { product_ids: productIds, to_iva_code: to } : { from_iva_code: from, to_iva_code: to });
      toast(`${result.updated} productos con la nueva tarifa de IVA.`, 'success');
      onDone();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar el IVA.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={productIds?.length ? `Cambiar IVA de ${productIds.length} productos` : 'Corregir tarifa de IVA'}
      description="Las ventas ya hechas conservan el IVA con el que se vendieron."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!productIds?.length && !from} onClick={() => void apply()}>Aplicar</Button>
        </>
      }
    >
      <div className={styles.grid2}>
        {!productIds?.length && (
          <Field label="Productos que hoy tienen">
            <Select value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">Elige…</option>
              {inactive.map((t) => (
                <option key={t.code} value={t.code}>{t.name}</option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Nueva tarifa">
          <Select value={to} onChange={(e) => setTo(e.target.value)}>
            {tariffs.filter((t) => t.is_active).map((t) => (
              <option key={t.code} value={t.code}>{t.name}</option>
            ))}
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}
