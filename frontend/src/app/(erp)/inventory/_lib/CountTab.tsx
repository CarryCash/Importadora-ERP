'use client';

import { useMemo, useState } from 'react';
import { CheckCircle2, ClipboardList, Download, Info, Printer } from 'lucide-react';
import { Badge, Button, Field, Input, Pagination, Select, paginate, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import { downloadXlsx, todayEc, type Warehouse } from './inventory';
import styles from './inventory.module.css';

/*
 * Conteo físico por bodega contra el stock real (el mismo que usan el POS y la ficha):
 *   1) elegir la bodega y descargar o imprimir la hoja de conteo,
 *   2) escribir lo contado (lo que se deja en blanco no se toca),
 *   3) revisar las diferencias y aplicarlas como ajustes con la referencia del conteo.
 * Lo escrito se guarda en este navegador mientras se cuenta.
 */

interface SheetLine { inventory_id: string; product_id: string; product: string; sku: string | null; barcode: string | null; category: string | null; batch_number: string; expiration_date: string | null; stock_status: string; system_quantity: number; unit_cost: number; bin_location: string | null }
interface Sheet { warehouse: { id: string; name: string }; lines: SheetLine[] }
interface Summary { counted_lines: number; lines_total: number; differences: number; surplus_units: number; missing_units: number; value: number }

const draftKey = (warehouseId: string) => `erp:count-draft:${warehouseId}`;
const readDraft = (warehouseId: string): Record<string, string> => {
  if (typeof window === 'undefined' || !warehouseId) return {};
  try {
    return JSON.parse(window.localStorage.getItem(draftKey(warehouseId)) ?? '{}');
  } catch {
    return {};
  }
};

export function CountTab({ canAdjust, warehouses, onChanged }: { canAdjust: boolean; warehouses: Warehouse[]; onChanged: () => void }) {
  const { toast, confirm } = useFeedback();
  const [warehouseId, setWarehouseId] = useState('');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<'all' | 'pending' | 'diff'>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [reference, setReference] = useState(`Conteo ${todayEc()}`);
  const [review, setReview] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false);
  const sheet = useApiQuery<Sheet>(warehouseId ? `/api/inventory-admin/count-sheet/${warehouseId}` : null, { staleTime: 0 });
  const lines = useMemo(() => sheet.data?.lines ?? [], [sheet.data]);

  function chooseWarehouse(id: string) {
    setWarehouseId(id);
    setCounts(readDraft(id));
    setReview(null);
    setPage(1);
  }

  function setCount(id: string, value: string) {
    const clean = value.replace(/\D/g, '');
    setCounts((c) => {
      const next = { ...c, [id]: clean };
      if (!clean) delete next[id];
      window.localStorage.setItem(draftKey(warehouseId), JSON.stringify(next));
      return next;
    });
    setReview(null);
  }

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lines.filter((l) => {
      if (q && !`${l.product} ${l.sku ?? ''} ${l.barcode ?? ''} ${l.batch_number}`.toLowerCase().includes(q)) return false;
      if (filter === 'pending') return counts[l.inventory_id] === undefined;
      if (filter === 'diff') return counts[l.inventory_id] !== undefined && Number(counts[l.inventory_id]) !== l.system_quantity;
      return true;
    });
  }, [lines, search, filter, counts]);
  const countedCount = lines.filter((l) => counts[l.inventory_id] !== undefined).length;
  const diffCount = lines.filter((l) => counts[l.inventory_id] !== undefined && Number(counts[l.inventory_id]) !== l.system_quantity).length;

  const payload = () => ({ warehouse_id: warehouseId, reference, lines: Object.entries(counts).map(([inventory_id, counted]) => ({ inventory_id, counted: Number(counted) })) });

  async function doReview() {
    setBusy(true);
    try {
      const res = await api.post<{ summary: Summary }>('/api/inventory-admin/counts', payload());
      setReview(res.summary);
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo revisar el conteo.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!review) return;
    const ok = await confirm({
      title: 'Aplicar el conteo',
      message: `Se registrarán ${review.differences} ajustes (${review.surplus_units} u. sobrantes y ${review.missing_units} u. faltantes, ${formatMoney(review.value)} a costo) en ${sheet.data?.warehouse.name}. Queda en el kardex con la referencia «${reference}».`,
      confirmLabel: 'Aplicar',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.post('/api/inventory-admin/counts', { ...payload(), commit: true });
      toast('Conteo aplicado.', 'success');
      window.localStorage.removeItem(draftKey(warehouseId));
      setCounts({});
      setReview(null);
      void sheet.refresh();
      onChanged();
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo aplicar el conteo.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function downloadSheet() {
    if (!sheet.data) return;
    await downloadXlsx(`hoja_conteo_${sheet.data.warehouse.name.replace(/\W+/g, '_')}_${todayEc()}.xlsx`, [
      {
        name: 'Conteo',
        rows: [
          ['Categoría', 'SKU', 'Producto', 'Código de barras', 'Lote', 'Vence', 'Ubicación', 'Sistema', 'Contado'],
          ...sheet.data.lines.map((l) => [l.category, l.sku, l.product, l.barcode, l.batch_number, l.expiration_date, l.bin_location, l.system_quantity, '']),
        ],
      },
    ]);
  }

  return (
    <div className={styles.tab}>
      <p className={styles.note}>
        <Info size={15} aria-hidden="true" />
        <span>Cuenta una bodega a la vez. Descarga o imprime la hoja, escribe lo contado y aplica las diferencias. Lo que dejes en blanco no se modifica. Lo escrito se guarda en este navegador hasta que apliques el conteo.</span>
      </p>
      <div className={styles.filters}>
        <Field label="Bodega a contar">
          <Select value={warehouseId} onChange={(e) => chooseWarehouse(e.target.value)}>
            <option value="">Elige…</option>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        </Field>
        {warehouseId && (
          <>
            <Field label="Buscar en la hoja">
              <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Producto, SKU, código o lote" />
            </Field>
            <Field label="Mostrar">
              <Select value={filter} onChange={(e) => { setFilter(e.target.value as typeof filter); setPage(1); }}>
                <option value="all">Todo ({lines.length})</option>
                <option value="pending">Sin contar ({lines.length - countedCount})</option>
                <option value="diff">Con diferencia ({diffCount})</option>
              </Select>
            </Field>
            <Button variant="secondary" icon={<Download size={16} />} disabled={!lines.length} onClick={() => void downloadSheet()}>Hoja en Excel</Button>
            <Button variant="ghost" icon={<Printer size={16} />} disabled={!lines.length} onClick={() => window.print()}>Imprimir</Button>
          </>
        )}
      </div>

      {!warehouseId ? (
        <div className={styles.emptyRow}><ClipboardList size={24} aria-hidden="true" /> Elige la bodega que vas a contar.</div>
      ) : sheet.loading ? (
        <p className={styles.muted}>Cargando la hoja de conteo…</p>
      ) : lines.length === 0 ? (
        <p className={styles.emptyRow}>Esta bodega no tiene stock registrado.</p>
      ) : (
        <>
          <div className={`${styles.tableWrap} ${styles.printArea}`}>
            <h3 className={styles.printOnly}>Hoja de conteo · {sheet.data?.warehouse.name} · {reference}</h3>
            <table className={styles.table}>
              <thead><tr><th>Producto</th><th>Lote</th><th>Ubicación</th><th className={styles.num}>Sistema</th><th className={styles.num}>Contado</th><th className={styles.num}>Diferencia</th></tr></thead>
              <tbody>
                {paginate(visible, page, 50).map((l) => {
                  const raw = counts[l.inventory_id];
                  const diff = raw === undefined ? null : Number(raw) - l.system_quantity;
                  return (
                    <tr key={l.inventory_id}>
                      <td><strong>{l.product}</strong><span className={styles.muted}>{[l.sku, l.barcode].filter(Boolean).join(' · ')}</span></td>
                      <td>{l.batch_number}{l.expiration_date && <span className={styles.muted}>vence {formatDate(l.expiration_date)}</span>}{l.stock_status !== 'available' && <Badge tone="warning">{l.stock_status}</Badge>}</td>
                      <td>{l.bin_location ?? '—'}</td>
                      <td className={styles.num}>{formatNumber(l.system_quantity)}</td>
                      <td className={styles.num}>
                        <input className={styles.countInput} inputMode="numeric" aria-label={`Contado de ${l.product} lote ${l.batch_number}`} value={raw ?? ''} disabled={!canAdjust} onChange={(e) => setCount(l.inventory_id, e.target.value)} />
                      </td>
                      <td className={`${styles.num} ${diff === null ? '' : diff < 0 ? styles.bad : diff > 0 ? styles.good : ''}`}>
                        {diff === null ? '—' : diff === 0 ? <CheckCircle2 size={16} aria-label="Coincide" className={styles.good} /> : `${diff > 0 ? '+' : ''}${formatNumber(diff)}`}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination page={page} pageSize={50} total={visible.length} noun="lotes" onPage={setPage} />

          {canAdjust && (
            <section className={styles.card}>
              <h3>Cerrar el conteo</h3>
              <p className={styles.muted}>Contados {formatNumber(countedCount)} de {formatNumber(lines.length)} lotes · {formatNumber(diffCount)} con diferencia.</p>
              <div className={styles.filters}>
                <Field label="Referencia" hint="Aparece en el kardex."><Input value={reference} maxLength={40} onChange={(e) => setReference(e.target.value)} /></Field>
                <Button variant="secondary" loading={busy && !review} disabled={!countedCount} onClick={() => void doReview()}>Revisar diferencias</Button>
              </div>
              {review && (
                <div className={styles.reviewBox}>
                  <span><b>{formatNumber(review.differences)}</b> ajustes</span>
                  <span className={styles.good}><b>+{formatNumber(review.surplus_units)}</b> u. sobrantes</span>
                  <span className={styles.bad}><b>−{formatNumber(review.missing_units)}</b> u. faltantes</span>
                  <span>Efecto a costo <b>{formatMoney(review.value)}</b></span>
                  <Button loading={busy} disabled={!review.differences} onClick={() => void apply()}>{review.differences ? 'Aplicar conteo' : 'No hay diferencias'}</Button>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
