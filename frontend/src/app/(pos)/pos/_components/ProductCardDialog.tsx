'use client';

import { Tag } from 'lucide-react';
import { Dialog, Button } from '@/components/ui';
import { ProductPhoto } from '@/components/ProductPhoto';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import type { ProductCard } from '../pos-api';
import styles from '../register.module.css';

/** Ficha rápida del producto (F3, D48): fotos, datos, dónde está en la sucursal y cuánto hay en otras. */
export function ProductCardDialog({ productId, onClose }: { productId: string; onClose: () => void }) {
  const q = useApiQuery<ProductCard>(`/api/pos/products/${productId}`, { staleTime: 0 });
  const p = q.data;
  return (
    <Dialog open size="wide" onClose={onClose} title={p ? p.name : 'Producto'} footer={
        <>
          {/* Etiquetas (D56): abre el generador del ERP con este producto (requiere permiso de productos). */}
          <Button variant="ghost" icon={<Tag size={16} />} onClick={() => window.open(`/products/labels?ids=${productId}`, '_blank', 'noopener')}>
            Imprimir etiqueta
          </Button>
          <Button variant="secondary" onClick={onClose}>Cerrar (Esc)</Button>
        </>
      }>
      {!p ? (
        <p className={styles.note}>{q.error ? q.error.message : 'Cargando…'}</p>
      ) : (
        <div className={styles.productCard}>
          <div className={styles.productPhotos}>
            {p.photos.length ? p.photos.slice(0, 4).map((id, i) => <ProductPhoto key={id} photoId={id} alt={i === 0 ? p.name : ''} size={i === 0 ? 180 : 56} rounded={8} />) : <span className={styles.note}>Sin fotos.</span>}
          </div>
          <div className={styles.stack}>
            <dl className={styles.rows}>
              <div className={styles.row}><dt>Precio</dt><dd>{formatMoney(p.sale_price)} + IVA {formatNumber(p.iva_rate)} %</dd></div>
              {p.unit_cost !== undefined && <div className={styles.row}><dt>Costo promedio</dt><dd>{formatMoney(p.unit_cost)}{p.sale_price > 0 && ` · margen ${formatNumber(Math.round(((p.sale_price - p.unit_cost) / p.sale_price) * 1000) / 10)} %`}</dd></div>}
              {p.sku && <div className={styles.row}><dt>SKU</dt><dd>{p.sku}</dd></div>}
              {p.barcode && <div className={styles.row}><dt>Código de barras</dt><dd>{p.barcode}</dd></div>}
              {p.reference && <div className={styles.row}><dt>Referencia</dt><dd>{p.reference}</dd></div>}
              {p.brand && <div className={styles.row}><dt>Marca</dt><dd>{p.brand}</dd></div>}
              {p.category && <div className={styles.row}><dt>Categoría</dt><dd>{p.category}</dd></div>}
              {(p.codes ?? []).filter((c) => c.value !== p.barcode).length > 0 && (
                <div className={styles.row}><dt>Otros códigos</dt><dd>{(p.codes ?? []).filter((c) => c.value !== p.barcode).map((c) => c.value).join(' · ')}</dd></div>
              )}
              {p.is_active === false && <div className={styles.row}><dt>Estado</dt><dd className={styles.bad}>Inactivo (venderlo pide supervisor)</dd></div>}
            </dl>
            {p.description && <p className={styles.note}>{p.description}</p>}
            <span className={styles.panelLabel}>En esta sucursal: {formatNumber(p.available)} disponibles</span>
            {p.locations.length === 0 ? (
              <p className={styles.error}>Agotado en esta sucursal.</p>
            ) : (
              <table className={styles.table}>
                <thead><tr><th>Bodega</th><th>Ubicación</th>{p.has_expiry && <th>Vence</th>}<th className={styles.num}>Cantidad</th></tr></thead>
                <tbody>
                  {p.locations.map((l) => (
                    <tr key={`${l.warehouse}-${l.location}`}>
                      <td>{l.warehouse}</td>
                      <td>{l.location}{l.location_name && l.location_name !== l.location ? ` · ${l.location_name}` : ''}</td>
                      {p.has_expiry && <td>{l.next_expiry ? formatDate(l.next_expiry) : '—'}</td>}
                      <td className={styles.num}>{formatNumber(l.quantity)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {p.other_branches.length > 0 && (
              <p className={styles.note}>En otras sucursales: {p.other_branches.map((b) => `${b.branch} ${formatNumber(b.quantity)}`).join(' · ')}</p>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
