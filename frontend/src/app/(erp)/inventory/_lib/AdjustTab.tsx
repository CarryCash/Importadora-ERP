'use client';

import { useState } from 'react';
import { Info, Search } from 'lucide-react';
import { Badge, Button, Field, Input, Pagination, Select, Textarea, useFeedback } from '@/components/ui';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import type { ProductList } from '../../products/_lib/products';
import { WAREHOUSE_TYPE, movementLabel, type KardexRow, type Lot, type Paged } from './inventory';
import styles from './inventory.module.css';

/*
 * Ajustes con motivo sobre un lote en una bodega:
 *   - Corrección (sobrante o faltante) por diferencias de conteo o errores de registro.
 *   - Baja por daño o pérdida: exige el número de acta de baja (respaldo para el contador y el SRI).
 *   - Muestra comercial entregada a un cliente.
 */

const TYPES = {
  adjustment: { label: 'Corrección (sobrante o faltante)', help: 'Diferencias de conteo o errores de registro. Usa + para sumar y − para restar.' },
  write_off: { label: 'Baja por daño o pérdida', help: 'Mercadería dañada, vencida, robada o perdida. Necesita el número del acta de baja firmada.' },
  sample: { label: 'Muestra comercial', help: 'Unidades entregadas como muestra a un cliente o prospecto.' },
} as const;
type AdjustType = keyof typeof TYPES;

export function AdjustTab({ canAdjust, onChanged }: { canAdjust: boolean; onChanged: () => void }) {
  const { toast } = useFeedback();
  const [search, setSearch] = useState('');
  const [product, setProduct] = useState<{ id: string; name: string; sku: string | null } | null>(null);
  const [lotId, setLotId] = useState('');
  const [form, setForm] = useState({ type: 'adjustment' as AdjustType, direction: '-', quantity: '', reason: '', document: '' });
  const [saving, setSaving] = useState(false);
  const [page, setPage] = useState(1);
  const results = useApiQuery<ProductList>(search.trim().length >= 2 && !product ? `/api/product-admin/products${toQuery({ search: search.trim(), pageSize: 8 })}` : null);
  const lots = useApiQuery<Lot[]>(product ? `/api/inventory-admin/stock/${product.id}/lots` : null, { staleTime: 0 });
  const recent = useApiQuery<Paged<KardexRow>>(`/api/inventory-admin/kardex${toQuery({ kind: 'adjustments', page, pageSize: 10 })}`, { staleTime: 0 });
  const lot = (lots.data ?? []).find((l) => l.inventory_id === lotId);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const qty = Number(form.quantity);
  const signed = form.type === 'adjustment' && form.direction === '+' ? qty : -qty;
  const valid = lot && Number.isInteger(qty) && qty > 0 && form.reason.trim().length >= 5 && (form.type !== 'write_off' || form.document.trim()) && (signed > 0 || qty <= lot.quantity);

  async function save() {
    if (!lot) return;
    setSaving(true);
    try {
      const res = await api.post<{ quantity: number; value: number }>('/api/inventory-admin/adjustments', {
        inventory_id: lot.inventory_id,
        type: form.type,
        quantity_change: signed,
        reason: form.reason,
        document: form.document,
      });
      toast(`Ajuste registrado: quedan ${formatNumber(res.quantity)} unidades en el lote (${formatMoney(res.value)}).`, 'success');
      setForm({ type: form.type, direction: '-', quantity: '', reason: '', document: '' });
      void lots.refresh();
      void recent.refresh();
      onChanged();
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo registrar el ajuste.', 'error');
    } finally {
      setSaving(false);
    }
  }

  const recentRows = recent.data?.items ?? [];

  return (
    <div className={styles.tab}>
      {canAdjust ? (
        <div className={styles.adjustGrid}>
          <section className={styles.card}>
            <h3>1. Producto y lote</h3>
            {product ? (
              <div className={styles.picked}>
                <span><strong>{product.name}</strong><span className={styles.muted}>{product.sku}</span></span>
                <Button variant="ghost" size="sm" onClick={() => { setProduct(null); setLotId(''); setSearch(''); }}>Cambiar</Button>
              </div>
            ) : (
              <>
                <Field label="Buscar producto">
                  <div className={styles.searchBox}>
                    <Search size={16} aria-hidden="true" />
                    <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nombre, SKU o código de barras" data-autofocus />
                  </div>
                </Field>
                <ul className={styles.results}>
                  {(results.data?.items ?? []).map((r) => (
                    <li key={r.id}><button type="button" onClick={() => setProduct({ id: r.id, name: r.name, sku: r.sku })}>{r.name}<span>{r.sku} · {formatNumber(r.available)} u.</span></button></li>
                  ))}
                </ul>
              </>
            )}
            {product && (
              (lots.data ?? []).length === 0 ? (
                <p className={styles.muted}>{lots.loading ? 'Cargando lotes…' : 'Este producto no tiene stock. Para registrar unidades usa «Cargar saldo inicial» o la recepción de la importación.'}</p>
              ) : (
                <div className={styles.lotList} role="radiogroup" aria-label="Lote">
                  {(lots.data ?? []).map((l) => (
                    <label key={l.inventory_id} className={lotId === l.inventory_id ? styles.lotActive : undefined}>
                      <input type="radio" name="lot" checked={lotId === l.inventory_id} onChange={() => setLotId(l.inventory_id)} />
                      <span>
                        <strong>{l.warehouse}</strong> · lote {l.batch_number}
                        <span className={styles.muted}>
                          {formatNumber(l.quantity)} u. · {l.unit_cost !== null ? `${formatMoney(l.unit_cost)} c/u` : 'sin costo'}
                          {l.expiration_date ? ` · vence ${formatDate(l.expiration_date)}` : ''}
                          {l.operating_type && l.operating_type !== 'principal' ? ` · ${WAREHOUSE_TYPE[l.operating_type] ?? l.operating_type}` : ''}
                          {l.stock_status !== 'available' ? ` · ${l.stock_status}` : ''}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              )
            )}
          </section>

          <section className={styles.card}>
            <h3>2. Ajuste</h3>
            <Field label="Tipo">
              <Select value={form.type} onChange={(e) => set({ type: e.target.value as AdjustType, direction: '-' })}>
                {Object.entries(TYPES).map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}
              </Select>
            </Field>
            <p className={styles.note}><Info size={15} aria-hidden="true" /><span>{TYPES[form.type].help}</span></p>
            <div className={styles.grid2}>
              {form.type === 'adjustment' && (
                <Field label="Sentido">
                  <Select value={form.direction} onChange={(e) => set({ direction: e.target.value })}>
                    <option value="-">− Faltante (restar)</option>
                    <option value="+">+ Sobrante (sumar)</option>
                  </Select>
                </Field>
              )}
              <Field label="Unidades" hint={lot ? `En el lote: ${formatNumber(lot.quantity)}` : undefined}>
                <Input inputMode="numeric" value={form.quantity} onChange={(e) => set({ quantity: e.target.value.replace(/\D/g, '') })} />
              </Field>
              {form.type === 'write_off' && (
                <Field label="N.º de acta de baja" required>
                  <Input value={form.document} placeholder="001-2026" onChange={(e) => set({ document: e.target.value })} />
                </Field>
              )}
            </div>
            <Field label="Motivo" required hint="Queda en el kardex y en la auditoría.">
              <Textarea rows={2} value={form.reason} onChange={(e) => set({ reason: e.target.value })} placeholder={form.type === 'write_off' ? 'Cajas mojadas por filtración en la bodega' : 'Diferencia encontrada en el conteo'} />
            </Field>
            {lot && qty > 0 && (
              <p className={styles.preview}>
                {signed > 0 ? 'Suma' : 'Resta'} <strong>{formatNumber(Math.abs(signed))}</strong> u. al lote {lot.batch_number} de {lot.warehouse}: queda en{' '}
                <strong>{formatNumber(lot.quantity + signed)}</strong>{lot.unit_cost !== null ? ` · ${formatMoney(signed * lot.unit_cost)} a costo` : ''}
                {signed < 0 && qty > lot.quantity && <span className={styles.bad}> · no hay tantas unidades</span>}
              </p>
            )}
            <div className={styles.actions}>
              <Button loading={saving} disabled={!valid} onClick={() => void save()}>Registrar ajuste</Button>
            </div>
          </section>
        </div>
      ) : (
        <p className={styles.note}><Info size={15} aria-hidden="true" /><span>Tu usuario puede ver el inventario, pero no registrar ajustes.</span></p>
      )}

      <section className={styles.card}>
        <h3>Ajustes, bajas y muestras recientes</h3>
        {recentRows.length === 0 ? (
          <p className={styles.muted}>Aún no hay ajustes.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Fecha</th><th>Tipo</th><th>Producto</th><th>Bodega / lote</th><th className={styles.num}>Unidades</th><th className={styles.num}>Valor</th><th>Detalle</th><th>Usuario</th></tr></thead>
              <tbody>
                {recentRows.map((r) => (
                  <tr key={r.id}>
                    <td className={styles.nowrap}>{formatDateTime(r.at)}</td>
                    <td><Badge tone={r.movement_type === 'write_off' ? 'danger' : r.movement_type === 'sample' ? 'info' : 'neutral'}>{movementLabel(r.movement_type, r.notes)}</Badge></td>
                    <td>{r.product}<span className={styles.muted}>{r.sku}</span></td>
                    <td>{r.warehouse ?? '—'}<span className={styles.muted}>{r.batch_number}</span></td>
                    <td className={`${styles.num} ${r.quantity_change < 0 ? styles.bad : styles.good}`}>{r.quantity_change > 0 ? '+' : ''}{formatNumber(r.quantity_change)}</td>
                    <td className={styles.num}>{formatMoney(r.value)}</td>
                    <td className={styles.notes}>{r.notes}</td>
                    <td>{r.actor ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination page={page} pageSize={10} total={recent.data?.total ?? 0} noun="ajustes" onPage={setPage} />
      </section>
    </div>
  );
}
