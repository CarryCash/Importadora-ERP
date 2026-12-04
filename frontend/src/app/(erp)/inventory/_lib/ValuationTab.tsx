'use client';

import { useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Download, Info } from 'lucide-react';
import { Button, Field, Input, Pagination, Select } from '@/components/ui';
import { api, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney, formatNumber } from '@/lib/format';
import { WAREHOUSE_TYPE, downloadXlsx, todayEc } from './inventory';
import styles from './inventory.module.css';

interface Group { id?: string; name: string; operating_type?: string | null; units: number; value: number; products: number }
interface ProductValue { id: string; name: string; sku: string | null; category: string; units: number; value: number; lots: number; without_cost: number; unit_cost: number }
interface Valuation { date: string; is_today: boolean; totals: { units: number; value: number; lots_without_cost: number }; by_warehouse: Group[]; by_category: Group[]; products: ProductValue[]; total: number; page: number; pageSize: number }

type View = 'product' | 'category' | 'warehouse';
const dmy = (iso: string) => iso.split('-').reverse().join('/');

/**
 * Inventario valorizado a costo, hoy o al cierre de una fecha pasada: cada lote vale lo que costó
 * (equivale a valorar por lotes en orden de llegada, FIFO). Exportable para el contador.
 */
export function ValuationTab() {
  const today = todayEc();
  const [date, setDate] = useState(today);
  const [view, setView] = useState<View>('product');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [exporting, setExporting] = useState(false);
  const cutoff = date && date < today ? date : '';
  const shownView: View = cutoff && view === 'warehouse' ? 'product' : view;
  const data = useApiQuery<Valuation>(`/api/inventory-admin/valuation${toQuery({ page, pageSize, date: cutoff || undefined })}`, { staleTime: 0 });
  const v = data.data;
  const pct = (value: number) => (v?.totals.value ? Math.round((value / v.totals.value) * 1000) / 10 : 0);

  async function exportAll() {
    setExporting(true);
    try {
      const all = await api.get<Valuation>(`/api/inventory-admin/valuation${toQuery({ all: '1', pageSize: 5000, date: cutoff || undefined })}`);
      await downloadXlsx(`inventario_valorizado_${all.date}.xlsx`, [
        { name: 'Por producto', rows: [['SKU', 'Producto', 'Categoría', 'Unidades', 'Costo promedio', 'Valor', 'Lotes'], ...all.products.map((r) => [r.sku, r.name, r.category, r.units, r.unit_cost, r.value, r.lots])] },
        { name: 'Por categoría', rows: [['Categoría', 'Productos', 'Unidades', 'Valor'], ...all.by_category.map((r) => [r.name, r.products, r.units, r.value])] },
        ...(all.is_today
          ? [{ name: 'Por bodega', rows: [['Bodega', 'Tipo', 'Productos', 'Unidades', 'Valor'], ...all.by_warehouse.map((r) => [r.name, WAREHOUSE_TYPE[r.operating_type ?? ''] ?? r.operating_type ?? '', r.products, r.units, r.value])] }]
          : []),
        {
          name: 'Total',
          rows: [
            ['Fecha de corte', 'Unidades', 'Valor total (USD)'],
            [dmy(all.date), all.totals.units, all.totals.value],
            ...(all.is_today ? [] : [[], ['Stock reconstruido al cierre del día con el kardex.']]),
          ],
        },
      ]);
    } finally {
      setExporting(false);
    }
  }

  const share = (value: number) => (
    <span className={styles.share}>
      <span className={styles.shareTrack}><i style={{ width: `${Math.min(100, pct(value))}%` }} /></span>
      {formatNumber(pct(value))} %
    </span>
  );

  const groups = shownView === 'category' ? v?.by_category ?? [] : v?.by_warehouse ?? [];

  return (
    <div className={styles.tab}>
      <p className={styles.note}>
        <Info size={15} aria-hidden="true" />
        <span>
          Valor a costo, sin IVA: cada lote vale lo que costó (FOB + flete + seguro + aranceles + FODINFA + ISD + gastos de la importación, o el costo del saldo inicial).
          {cutoff
            ? ' A una fecha pasada, el stock se reconstruye con el kardex: lo de hoy menos lo que entró y salió después.'
            : ' Es la base del inventario en el balance según NIIF.'}
        </span>
      </p>

      <div className={styles.filters}>
        <Field label="Fecha de corte">
          <Input type="date" value={date} max={today} onChange={(e) => { setDate(e.target.value || today); setPage(1); }} />
        </Field>
        <Field label="Ver por">
          <Select value={shownView} onChange={(e) => setView(e.target.value as View)}>
            <option value="product">Producto</option>
            <option value="category">Categoría</option>
            <option value="warehouse" disabled={Boolean(cutoff)}>Bodega{cutoff ? ' (solo hoy)' : ''}</option>
          </Select>
        </Field>
        <Button variant="secondary" icon={<Download size={16} />} loading={exporting} onClick={() => void exportAll()}>Excel para el contador</Button>
      </div>

      <dl className={styles.summary}>
        <div><dt>Valor al {dmy(v?.date ?? (cutoff || today))}</dt><dd className={styles.summaryMain}>{v ? formatMoney(v.totals.value) : '—'}</dd></div>
        <div><dt>Unidades</dt><dd>{v ? formatNumber(v.totals.units) : '—'}</dd></div>
        <div><dt>Productos</dt><dd>{v ? formatNumber(v.total) : '—'}</dd></div>
        <div><dt>Costo promedio</dt><dd>{v?.totals.units ? formatMoney(v.totals.value / v.totals.units) : '—'}</dd></div>
      </dl>

      {v && v.totals.lots_without_cost > 0 && (
        <p className={styles.warnBox}>
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{formatNumber(v.totals.lots_without_cost)} lotes no tienen costo y suman $0: revisa la liquidación de su importación o el costo con que se cargó el saldo inicial.</span>
        </p>
      )}
      {data.error && <p className={styles.error}>{data.error.message}</p>}

      {shownView === 'product' ? (
        <>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr><th>Producto</th><th>Categoría</th><th className={styles.num}>Unidades</th><th className={styles.num}>Costo promedio</th><th className={styles.num}>Valor</th><th className={styles.num}>Lotes</th></tr>
              </thead>
              <tbody>
                {(v?.products ?? []).map((r) => (
                  <tr key={r.id}>
                    <td><Link href={`/products/${r.id}`}><strong>{r.name}</strong></Link><span className={styles.muted}>{r.sku}</span></td>
                    <td>{r.category}</td>
                    <td className={styles.num}>{formatNumber(r.units)}</td>
                    <td className={styles.num}>{formatMoney(r.unit_cost)}</td>
                    <td className={styles.num}><strong>{formatMoney(r.value)}</strong></td>
                    <td className={styles.num}>{formatNumber(r.lots)}{r.without_cost > 0 && <span className={`${styles.muted} ${styles.warnText}`}>{r.without_cost} sin costo</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data.loading && (v?.products ?? []).length === 0 && <p className={styles.emptyRow}>{cutoff ? 'No había stock a esa fecha.' : 'Sin stock valorizado.'}</p>}
          </div>
          <Pagination page={page} pageSize={pageSize} total={v?.total ?? 0} noun="productos" sizes={[25, 50, 100]} onPage={setPage} onPageSize={setPageSize} />
        </>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr><th>{shownView === 'category' ? 'Categoría' : 'Bodega'}</th><th className={styles.num}>Productos</th><th className={styles.num}>Unidades</th><th className={styles.num}>Valor</th><th>Participación</th></tr>
            </thead>
            <tbody>
              {groups.map((r) => (
                <tr key={r.id ?? r.name}>
                  <td>
                    <strong>{r.name}</strong>
                    {shownView === 'warehouse' && r.operating_type && r.operating_type !== 'principal' && <span className={styles.muted}>{WAREHOUSE_TYPE[r.operating_type] ?? r.operating_type}</span>}
                  </td>
                  <td className={styles.num}>{formatNumber(r.products)}</td>
                  <td className={styles.num}>{formatNumber(r.units)}</td>
                  <td className={styles.num}><strong>{formatMoney(r.value)}</strong></td>
                  <td>{share(r.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.loading && groups.length === 0 && <p className={styles.emptyRow}>{cutoff ? 'No había stock a esa fecha.' : 'Sin stock valorizado.'}</p>}
        </div>
      )}
    </div>
  );
}
