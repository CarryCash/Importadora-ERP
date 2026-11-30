'use client';

import { AlertTriangle, CheckCircle2, ImageOff, Monitor, Package, Receipt } from 'lucide-react';
import { Badge, Button, Dialog } from '@/components/ui';
import { ProductPhoto } from '@/components/ProductPhoto';
import { formatMoney, formatNumber } from '@/lib/format';
import styles from './form.module.css';

/** Lo que se está escribiendo en el formulario, ya resuelto a textos. */
export interface PreviewData {
  name: string;
  commercial_name: string;
  sku: string;
  barcode: string;
  product_type: string;
  category: string | null;
  brand: string | null;
  model: string | null;
  manufacturer: string | null;
  iva_name: string;
  iva_code: string;
  iva_rate: number;
  net: number;
  gross: number;
  cost: number | null;
  margin: number | null;
  target_margin: number | null;
  tariff_code: string;
  ad_valorem_rate: number;
  min_stock: string;
  short_description: string;
  description: string;
  identifiers: Array<{ label: string; value: string }>;
  attributes: Array<{ label: string; value: string }>;
  /** Foto recién elegida (aún no subida) o la principal guardada. */
  local_photo: string | null;
  photo_id: string | null;
}

const TYPE: Record<string, string> = { physical: 'Producto físico', service: 'Servicio', combo: 'Combo / kit', sample: 'Muestra' };

function Photo({ data, size }: { data: PreviewData; size: number | string }) {
  if (data.local_photo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={data.local_photo} alt={data.name} className={styles.previewImg} style={{ width: size, height: size }} />;
  }
  if (data.photo_id) return <ProductPhoto photoId={data.photo_id} alt={data.name} size={size} rounded={12} />;
  return (
    <span className={styles.noPhoto} style={{ width: size, height: size }}>
      <ImageOff size={22} aria-hidden="true" />
      Sin foto
    </span>
  );
}

/**
 * Vista previa de lo ingresado antes de guardar: cómo se verá en la ficha, en la pantalla
 * del cajero y en el comprobante, más los avisos de lo que falta para vender e importar.
 */
export function ProductPreview({ data, onClose, onSave, saving }: { data: PreviewData; onClose: () => void; onSave?: () => void; saving?: boolean }) {
  const display = data.commercial_name.trim() || data.name.trim() || 'Producto sin nombre';
  const iva = Math.max(0, data.gross - data.net);
  const warnings: string[] = [];
  if (!data.name.trim()) warnings.push('Falta el nombre.');
  if (!data.sku.trim()) warnings.push('Falta el código (SKU).');
  if (!(data.net > 0)) warnings.push('Sin precio de venta: el POS no podrá cobrarlo.');
  if (!data.barcode.trim()) warnings.push('Sin código de barras: en el POS habrá que buscarlo por nombre.');
  if (!data.tariff_code.trim() && data.product_type === 'physical') warnings.push('Sin subpartida arancelaria: la liquidación de importación no podrá proponer el ad valorem.');
  if (data.margin !== null && data.margin < 0) warnings.push('El precio está por debajo del costo: se perdería dinero en cada venta.');
  else if (data.margin !== null && data.target_margin && data.margin < data.target_margin) warnings.push(`El margen (${formatNumber(data.margin)} %) está bajo el objetivo de la categoría (${formatNumber(data.target_margin)} %).`);
  if (!data.local_photo && !data.photo_id) warnings.push('Sin foto: se mostrará un recuadro vacío en la lista y en el POS.');

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title="Vista previa del producto"
      description="Así se verá con los datos que ingresaste. Aún no se ha guardado nada."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Seguir editando</Button>
          {onSave && <Button loading={saving} onClick={onSave}>Guardar</Button>}
        </>
      }
    >
      <div className={styles.preview}>
        {/* Ficha */}
        <section className={styles.previewCard}>
          <h3 className={styles.previewTitle}><Package size={16} aria-hidden="true" /> En la ficha del producto</h3>
          <div className={styles.previewHero}>
            <Photo data={data} size={112} />
            <div className={styles.previewHeroText}>
              <div className={styles.previewBadges}>
                {data.category && <Badge tone="neutral">{data.category}</Badge>}
                <Badge tone="info">{data.iva_name || `IVA ${formatNumber(data.iva_rate)} %`}</Badge>
                <Badge tone="neutral">{TYPE[data.product_type] ?? data.product_type}</Badge>
              </div>
              <strong className={styles.previewName}>{display}</strong>
              {data.commercial_name.trim() && data.name.trim() && data.commercial_name.trim() !== data.name.trim() && <span className={styles.previewMuted}>Nombre interno: {data.name}</span>}
              <span className={styles.previewMuted}>
                {[data.sku && `SKU ${data.sku}`, data.barcode && `Código de barras ${data.barcode}`, [data.brand, data.model].filter(Boolean).join(' '), data.tariff_code && `Subpartida ${data.tariff_code}`].filter(Boolean).join(' · ') || 'Sin códigos'}
              </span>
              {data.short_description.trim() && <p className={styles.previewText}>{data.short_description}</p>}
            </div>
            <div className={styles.previewPrice}>
              <span>PVP</span>
              <strong>{formatMoney(data.gross)}</strong>
              <small>{formatMoney(data.net)} + IVA</small>
            </div>
          </div>
          {(data.attributes.length > 0 || data.identifiers.length > 0 || data.manufacturer) && (
            <dl className={styles.previewFacts}>
              {data.manufacturer && <div><dt>Fabricante</dt><dd>{data.manufacturer}</dd></div>}
              {data.attributes.map((a) => <div key={a.label}><dt>{a.label}</dt><dd>{a.value}</dd></div>)}
              {data.identifiers.map((i) => <div key={`${i.label}-${i.value}`}><dt>{i.label}</dt><dd className={styles.mono}>{i.value}</dd></div>)}
            </dl>
          )}
          {data.description.trim() && <p className={styles.previewText}>{data.description}</p>}
        </section>

        <div className={styles.previewSide}>
          {/* POS */}
          <section className={styles.previewCard}>
            <h3 className={styles.previewTitle}><Monitor size={16} aria-hidden="true" /> En la pantalla del cajero (POS)</h3>
            <div className={styles.posTile}>
              <Photo data={data} size="100%" />
              <strong>{display}</strong>
              <span className={styles.previewMuted}>{data.sku || '—'}{data.category ? ` · ${data.category}` : ''}</span>
              <span className={styles.posPrice}>{formatMoney(data.gross)}</span>
            </div>
          </section>

          {/* Comprobante */}
          <section className={styles.previewCard}>
            <h3 className={styles.previewTitle}><Receipt size={16} aria-hidden="true" /> En el comprobante (1 unidad)</h3>
            <div className={styles.ticket}>
              <div className={styles.ticketRow}><span className={styles.mono}>{data.sku || 'SKU'}</span><span>{display}</span></div>
              <div className={styles.ticketRow}><span>1 × {formatMoney(data.net)}</span><span>{formatMoney(data.net)}</span></div>
              <hr />
              <div className={styles.ticketRow}><span>Subtotal {data.iva_rate > 0 ? `${formatNumber(data.iva_rate)} %` : data.iva_code === '6' ? 'no objeto de IVA' : data.iva_code === '7' ? 'exento de IVA' : '0 %'}</span><span>{formatMoney(data.net)}</span></div>
              <div className={styles.ticketRow}><span>IVA {formatNumber(data.iva_rate)} %</span><span>{formatMoney(iva)}</span></div>
              <div className={`${styles.ticketRow} ${styles.ticketTotal}`}><span>Total</span><span>{formatMoney(data.gross)}</span></div>
            </div>
            {data.cost !== null && (
              <p className={styles.previewMuted}>
                Costo {formatMoney(data.cost)} · ganancia {formatMoney(data.net - data.cost)} por unidad
                {data.margin !== null ? ` (${formatNumber(data.margin)} %)` : ''}
              </p>
            )}
          </section>
        </div>

        <section className={`${styles.previewCard} ${styles.previewChecks}`}>
          {warnings.length === 0 ? (
            <p className={styles.previewOk}><CheckCircle2 size={18} aria-hidden="true" /> Todo listo para vender e importar.</p>
          ) : (
            <>
              <h3 className={styles.previewTitle}><AlertTriangle size={16} aria-hidden="true" /> Antes de guardar, revisa</h3>
              <ul className={styles.previewWarnings}>
                {warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            </>
          )}
        </section>
      </div>
    </Dialog>
  );
}
