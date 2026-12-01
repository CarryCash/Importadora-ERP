'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Download } from 'lucide-react';
import { Badge, Button, Field, Input, Pagination, Select } from '@/components/ui';
import { api, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { MOVEMENT, downloadXlsx, movementLabel, todayEc, type KardexRow, type Paged, type Warehouse } from './inventory';
import { useDebounced } from './useDebounced';
import styles from './inventory.module.css';

type Kardex = Paged<KardexRow> & { units_in: number; units_out: number };

/** Kardex de todo el inventario: cada entrada y salida con su costo, filtrable y exportable. */
export function KardexTab({ warehouses }: { warehouses: Warehouse[] }) {
  const first = todayEc().slice(0, 8) + '01';
  const [filters, setFilters] = useState({ warehouse_id: '', type: '', direction: '', from: first, to: todayEc() });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [exporting, setExporting] = useState(false);
  const search = useDebounced(() => setPage(1));
  const params = { ...filters, search: search.query };
  const data = useApiQuery<Kardex>(`/api/inventory-admin/kardex${toQuery({ ...params, page, pageSize })}`, { staleTime: 0 });
  const set = (patch: Partial<typeof filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };
  const rows = data.data?.items ?? [];

  async function exportAll() {
    setExporting(true);
    try {
      const all = await api.get<Kardex>(`/api/inventory-admin/kardex${toQuery({ ...params, all: '1', pageSize: 5000 })}`);
      await downloadXlsx(`kardex_${filters.from}_${filters.to}.xlsx`, [
        {
          name: 'Kardex',
          rows: [
            ['Fecha', 'Movimiento', 'SKU', 'Producto', 'Bodega', 'Lote', 'Entrada', 'Salida', 'Costo unitario', 'Valor', 'Detalle', 'Usuario'],
            ...all.items.map((r) => [
              new Date(r.at).toLocaleString('es-EC'), movementLabel(r.movement_type, r.notes), r.sku, r.product, r.warehouse, r.batch_number,
              r.quantity_change > 0 ? r.quantity_change : null, r.quantity_change < 0 ? -r.quantity_change : null, r.unit_cost, r.value, r.notes, r.actor,
            ]),
          ],
        },
      ]);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className={styles.tab}>
      <div className={styles.filters}>
        <Field label="Buscar"><Input value={search.value} onChange={(e) => search.set(e.target.value)} placeholder="Producto, SKU o detalle" /></Field>
        <Field label="Desde"><Input type="date" value={filters.from} max={filters.to} onChange={(e) => set({ from: e.target.value })} /></Field>
        <Field label="Hasta"><Input type="date" value={filters.to} min={filters.from} onChange={(e) => set({ to: e.target.value })} /></Field>
        <Field label="Bodega">
          <Select value={filters.warehouse_id} onChange={(e) => set({ warehouse_id: e.target.value })}>
            <option value="">Todas</option>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        </Field>
        <Field label="Movimiento">
          <Select value={filters.type} onChange={(e) => set({ type: e.target.value })}>
            <option value="">Todos</option>
            {Object.entries(MOVEMENT).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
        </Field>
        <Field label="Sentido">
          <Select value={filters.direction} onChange={(e) => set({ direction: e.target.value })}>
            <option value="">Entradas y salidas</option>
            <option value="in">Solo entradas</option>
            <option value="out">Solo salidas</option>
          </Select>
        </Field>
        <Button variant="secondary" icon={<Download size={16} />} loading={exporting} onClick={() => void exportAll()}>Excel</Button>
      </div>

      {data.data && (
        <div className={styles.reviewBox}>
          <span><b>{formatNumber(data.data.total)}</b> movimientos</span>
          <span className={styles.good}>Entradas <b>+{formatNumber(data.data.units_in)}</b> u.</span>
          <span className={styles.bad}>Salidas <b>−{formatNumber(data.data.units_out)}</b> u.</span>
        </div>
      )}
      {data.error && <p className={styles.error}>{data.error.message}</p>}

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr><th>Fecha</th><th>Movimiento</th><th>Producto</th><th>Bodega / lote</th><th className={styles.num}>Cantidad</th><th className={styles.num}>Costo unit.</th><th className={styles.num}>Valor</th><th>Detalle</th><th>Usuario</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className={styles.nowrap}>{formatDateTime(r.at)}</td>
                <td><Badge tone={r.quantity_change > 0 ? 'success' : r.movement_type === 'write_off' ? 'danger' : 'neutral'}>{movementLabel(r.movement_type, r.notes)}</Badge></td>
                <td><Link href={`/products/${r.product_id}`}>{r.product}</Link><span className={styles.muted}>{r.sku}</span></td>
                <td>{r.warehouse ?? '—'}<span className={styles.muted}>{r.batch_number}</span></td>
                <td className={`${styles.num} ${r.quantity_change < 0 ? styles.bad : styles.good}`}>{r.quantity_change > 0 ? '+' : ''}{formatNumber(r.quantity_change)}</td>
                <td className={styles.num}>{formatMoney(r.unit_cost)}</td>
                <td className={styles.num}>{formatMoney(r.value)}</td>
                <td className={styles.notes}>{r.notes ?? '—'}</td>
                <td>{r.actor ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.loading && rows.length === 0 && <p className={styles.emptyRow}>Sin movimientos con estos filtros.</p>}
      </div>
      <Pagination page={page} pageSize={pageSize} total={data.data?.total ?? 0} noun="movimientos" sizes={[25, 50, 100]} onPage={setPage} onPageSize={setPageSize} />
    </div>
  );
}
