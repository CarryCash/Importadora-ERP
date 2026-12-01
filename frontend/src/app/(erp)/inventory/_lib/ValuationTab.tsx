'use client';

import { useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Download, Info } from 'lucide-react';
import { Button, Pagination } from '@/components/ui';
import { api, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney, formatNumber } from '@/lib/format';
import { WAREHOUSE_TYPE, downloadXlsx, todayEc } from './inventory';
import styles from './inventory.module.css';

interface Group { id?: string; name: string; operating_type?: string | null; units: number; value: number; products: number }
interface ProductValue { id: string; name: string; sku: string | null; category: string; units: number; value: number; lots: number; without_cost: number; unit_cost: number }
interface Valuation { totals: { units: number; value: number; lots_without_cost: number }; by_warehouse: Group[]; by_category: Group[]; products: ProductValue[]; total: number; page: number; pageSize: number }

/**
 * Inventario valorizado a costo: cada lote con su costo real (el de su importación o su saldo
 * inicial), lo que equivale a valorar por lotes en orden de llegada (FIFO). Exportable para el contador.
 */
export function ValuationTab() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [exporting, setExporting] = useState(false);
  const data = useApiQuery<Valuation>(`/api/inventory-admin/valuation${toQuery({ page, pageSize })}`, { staleTime: 0 });
  const v = data.data;
  const pct = (value: number) => (v?.totals.value ? `${formatNumber(Math.round((value / v.totals.value) * 1000) / 10)} %` : '—');

  async function exportAll() {
    setExporting(true);
    try {
      const all = await api.get<Valuation>(`/api/inventory-admin/valuation${toQuery({ all: '1', pageSize: 5000 })}`);
      await downloadXlsx(`inventario_valorizado_${todayEc()}.xlsx`, [
        { name: 'Por producto', rows: [['SKU', 'Producto', 'Categoría', 'Unidades', 'Costo promedio', 'Valor', 'Lotes'], ...all.products.map((r) => [r.sku, r.name, r.category, r.units, r.unit_cost, r.value, r.lots])] },
        { name: 'Por bodega', rows: [['Bodega', 'Tipo', 'Productos', 'Unidades', 'Valor'], ...all.by_warehouse.map((r) => [r.name, WAREHOUSE_TYPE[r.operating_type ?? ''] ?? r.operating_type ?? '', r.products, r.units, r.value])] },
        { name: 'Por categoría', rows: [['Categoría', 'Productos', 'Unidades', 'Valor'], ...all.by_category.map((r) => [r.name, r.products, r.units, r.value])] },
        { name: 'Total', rows: [['Fecha de corte', 'Unidades', 'Valor total (USD)'], [todayEc(), all.totals.units, all.totals.value]] },
      ]);
    } finally {
      setExporting(false);
    }
  }

  const groupTable = (title: string, rows: Group[], withType?: boolean) => (
    <section className={styles.card}>
      <h3>{title}</h3>
      {rows.length === 0 ? <p className={styles.muted}>Sin stock.</p> : (
        <table className={styles.table}>
          <thead><tr><th>{withType ? 'Bodega' : 'Categoría'}</th><th className={styles.num}>Unidades</th><th className={styles.num}>Valor</th><th className={styles.num}>%</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id ?? r.name}>
                <td>{r.name}{withType && r.operating_type && r.operating_type !== 'principal' && <span className={styles.muted}>{WAREHOUSE_TYPE[r.operating_type] ?? r.operating_type}</span>}</td>
                <td className={styles.num}>{formatNumber(r.units)}</td>
                <td className={styles.num}>{formatMoney(r.value)}</td>
                <td className={styles.num}><span className={styles.bar}><i style={{ width: pct(r.value) }} />{pct(r.value)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );

  return (
    <div className={styles.tab}>
      <div className={styles.valuationHead}>
        <div>
          <span className={styles.muted}>Inventario valorizado al {todayEc().split('-').reverse().join('/')}</span>
          <strong className={styles.bigValue}>{v ? formatMoney(v.totals.value) : '—'}</strong>
          <span className={styles.muted}>{v ? `${formatNumber(v.totals.units)} unidades · ${formatNumber(v.total)} productos` : ''}</span>
        </div>
        <Button variant="secondary" icon={<Download size={16} />} loading={exporting} onClick={() => void exportAll()}>Excel para el contador</Button>
      </div>
      <p className={styles.note}>
        <Info size={15} aria-hidden="true" />
        <span>Valor a costo, sin IVA: cada lote vale lo que costó (FOB + flete + seguro + aranceles + FODINFA + ISD + gastos de la importación, o el costo del saldo inicial). Es la base del inventario en el balance según NIIF.</span>
      </p>
      {v && v.totals.lots_without_cost > 0 && (
        <p className={styles.warnBox}><AlertTriangle size={15} aria-hidden="true" /> {formatNumber(v.totals.lots_without_cost)} lotes no tienen costo y suman $0: revisa la liquidación de su importación o el costo con que se cargó el saldo inicial.</p>
      )}
      <div className={styles.twoCols}>
        {groupTable('Por bodega', v?.by_warehouse ?? [], true)}
        {groupTable('Por categoría', v?.by_category ?? [])}
      </div>
      <section className={styles.card}>
        <h3>Por producto</h3>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Producto</th><th>Categoría</th><th className={styles.num}>Unidades</th><th className={styles.num}>Costo promedio</th><th className={styles.num}>Valor</th><th className={styles.num}>Lotes</th></tr></thead>
            <tbody>
              {(v?.products ?? []).map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/products/${r.id}`}>{r.name}</Link><span className={styles.muted}>{r.sku}</span></td>
                  <td>{r.category}</td>
                  <td className={styles.num}>{formatNumber(r.units)}</td>
                  <td className={styles.num}>{formatMoney(r.unit_cost)}</td>
                  <td className={styles.num}><strong>{formatMoney(r.value)}</strong></td>
                  <td className={styles.num}>{formatNumber(r.lots)}{r.without_cost > 0 && <span className={styles.warnText}> · {r.without_cost} sin costo</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.loading && (v?.products ?? []).length === 0 && <p className={styles.emptyRow}>Sin stock valorizado.</p>}
        </div>
        <Pagination page={page} pageSize={pageSize} total={v?.total ?? 0} noun="productos" sizes={[25, 50, 100]} onPage={setPage} onPageSize={setPageSize} />
      </section>
    </div>
  );
}
