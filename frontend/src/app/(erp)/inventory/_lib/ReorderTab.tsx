'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Download, Info } from 'lucide-react';
import { Badge, Button, Field, Pagination, Select } from '@/components/ui';
import { api, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney, formatNumber } from '@/lib/format';
import { downloadXlsx, todayEc, type Paged, type ReorderRow } from './inventory';
import styles from './inventory.module.css';

type Reorder = Paged<ReorderRow> & { days: number; cover_days: number };

/**
 * Qué pedir y cuánto: con la venta diaria de los últimos N días, el plazo de entrega del
 * proveedor (o del producto) y el stock mínimo, sugiere la cantidad para cubrir N días más.
 */
export function ReorderTab() {
  const [days, setDays] = useState('30');
  const [cover, setCover] = useState('30');
  const [show, setShow] = useState('need');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [exporting, setExporting] = useState(false);
  const params = { days, cover_days: cover, show: show === 'all' ? 'all' : undefined };
  const data = useApiQuery<Reorder>(`/api/inventory-admin/reorder${toQuery({ ...params, page, pageSize })}`, { staleTime: 0 });
  const rows = data.data?.items ?? [];

  async function exportAll() {
    setExporting(true);
    try {
      const all = await api.get<Reorder>(`/api/inventory-admin/reorder${toQuery({ ...params, all: '1', pageSize: 5000 })}`);
      await downloadXlsx(`reposicion_${todayEc()}.xlsx`, [
        {
          name: 'Por pedir',
          rows: [
            ['SKU', 'Producto', 'Proveedor', 'Disponible', 'En tránsito', `Vendido ${days} d`, 'Venta diaria', 'Cobertura (días)', 'Plazo (días)', 'Stock mínimo', 'Punto de pedido', 'Cantidad sugerida', 'Pedido mínimo', 'Costo cotizado', 'Moneda', 'Costo estimado'],
            ...all.items.map((r) => [r.sku, r.name, r.supplier, r.available, r.in_transit, r.sold, r.daily, r.cover, r.lead_days, r.min_stock, r.reorder_point, r.suggested, r.minimum_order_quantity, r.quoted_unit_cost, r.currency, r.estimated_cost]),
          ],
        },
      ]);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className={styles.tab}>
      <p className={styles.note}>
        <Info size={15} aria-hidden="true" />
        <span>
          Cantidad sugerida = venta diaria × (plazo de entrega + días a cubrir) + stock mínimo − lo que hay − lo que viene en tránsito, redondeada al pedido mínimo del proveedor.
          El plazo sale del proveedor preferido del producto; si no hay, del producto.
        </span>
      </p>
      <div className={styles.filters}>
        <Field label="Venta de los últimos">
          <Select value={days} onChange={(e) => { setDays(e.target.value); setPage(1); }}>
            <option value="30">30 días</option>
            <option value="60">60 días</option>
            <option value="90">90 días</option>
          </Select>
        </Field>
        <Field label="Pedir para cubrir">
          <Select value={cover} onChange={(e) => { setCover(e.target.value); setPage(1); }}>
            <option value="30">30 días</option>
            <option value="60">60 días</option>
            <option value="90">90 días</option>
            <option value="120">120 días</option>
          </Select>
        </Field>
        <Field label="Mostrar">
          <Select value={show} onChange={(e) => { setShow(e.target.value); setPage(1); }}>
            <option value="need">Solo lo que hay que pedir</option>
            <option value="all">Todos (con mínimo o con ventas)</option>
          </Select>
        </Field>
        <Button variant="secondary" icon={<Download size={16} />} loading={exporting} onClick={() => void exportAll()}>Excel</Button>
      </div>

      {data.error && <p className={styles.error}>{data.error.message}</p>}
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Producto</th><th>Proveedor</th><th className={styles.num}>Disponible</th><th className={styles.num}>Venta diaria</th><th className={styles.num}>Cobertura</th>
              <th className={styles.num}>Plazo</th><th className={styles.num}>Punto de pedido</th><th className={styles.num}>Pedir</th><th className={styles.num}>Costo estimado</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td><Link href={`/products/${r.id}`}><strong>{r.name}</strong></Link><span className={styles.muted}>{[r.sku, r.category].filter(Boolean).join(' · ')}</span></td>
                <td>{r.supplier ?? <span className={styles.muted}>Sin proveedor</span>}</td>
                <td className={styles.num}>
                  {r.available <= 0 ? <Badge tone="danger">Agotado</Badge> : formatNumber(r.available)}
                  {r.in_transit > 0 && <span className={styles.muted}>+{formatNumber(r.in_transit)} en tránsito</span>}
                </td>
                <td className={styles.num}>{r.daily ? formatNumber(r.daily) : '—'}<span className={styles.muted}>{formatNumber(r.sold)} en {days} d</span></td>
                <td className={styles.num}>{r.cover === null ? '—' : <span className={r.cover < r.lead_days ? styles.bad : undefined}>{formatNumber(r.cover)} días</span>}</td>
                <td className={styles.num}>{formatNumber(r.lead_days)} días{r.lead_assumed && <span className={styles.muted}>por defecto</span>}</td>
                <td className={styles.num}>{formatNumber(r.reorder_point)}<span className={styles.muted}>mín. {formatNumber(r.min_stock)}</span></td>
                <td className={styles.num}><strong className={styles.suggest}>{formatNumber(r.suggested)}</strong>{r.minimum_order_quantity ? <span className={styles.muted}>múltiplo de {formatNumber(r.minimum_order_quantity)}</span> : null}</td>
                <td className={styles.num}>{r.estimated_cost !== null ? `${formatMoney(r.estimated_cost)}${r.currency && r.currency !== 'USD' ? ` ${r.currency}` : ''}` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.loading && rows.length === 0 && (
          <p className={styles.emptyRow}>{show === 'all' ? 'Ningún producto tiene stock mínimo ni ventas en el período.' : 'Nada por pedir: todo está sobre su punto de pedido.'}</p>
        )}
      </div>
      <Pagination page={page} pageSize={pageSize} total={data.data?.total ?? 0} noun="productos" sizes={[25, 50, 100]} onPage={setPage} onPageSize={setPageSize} />
    </div>
  );
}
