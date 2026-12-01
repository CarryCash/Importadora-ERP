'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Download } from 'lucide-react';
import { Badge, Button, DataTable, Field, Input, Pagination, Select, type Column } from '@/components/ui';
import { ProductPhoto } from '@/components/ProductPhoto';
import { api, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import { WAREHOUSE_TYPE, downloadXlsx, todayEc, type Paged, type StockRow, type Warehouse } from './inventory';
import { useDebounced } from './useDebounced';
import styles from './inventory.module.css';

/** Existencias por producto: disponible, en tránsito, bloqueado, valor a costo y desglose por bodega. */
export function StockTab({ initialState, warehouses }: { initialState: string; warehouses: Warehouse[] }) {
  const router = useRouter();
  const [state, setState] = useState(initialState);
  const [warehouse, setWarehouse] = useState('');
  const [sort, setSort] = useState('name');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [exporting, setExporting] = useState(false);
  const search = useDebounced(() => setPage(1));
  const params = { search: search.query, state, warehouse_id: warehouse, sort };
  const list = useApiQuery<Paged<StockRow>>(`/api/inventory-admin/stock${toQuery({ ...params, page, pageSize })}`, { staleTime: 0 });
  const today = todayEc();

  async function exportAll() {
    setExporting(true);
    try {
      const all = await api.get<Paged<StockRow>>(`/api/inventory-admin/stock${toQuery({ ...params, all: '1', pageSize: 5000 })}`);
      await downloadXlsx(`existencias_${today}.xlsx`, [
        {
          name: 'Existencias',
          rows: [
            ['SKU', 'Producto', 'Categoría', 'Disponible', 'En tránsito', 'Bloqueado', 'Stock mínimo', 'Costo unitario', 'Valor a costo', 'Próximo vencimiento', 'Bodegas'],
            ...all.items.map((r) => [r.sku, r.name, r.category, r.available, r.in_transit, r.blocked, r.min_stock, r.unit_cost, r.value, r.next_expiry, r.by_warehouse.map((w) => `${w.warehouse}: ${w.quantity}`).join(' · ')]),
          ],
        },
      ]);
    } finally {
      setExporting(false);
    }
  }

  const columns: Column<StockRow>[] = [
    {
      key: 'product',
      header: 'Producto',
      render: (r) => (
        <span className={styles.productCell}>
          <ProductPhoto photoId={r.photo_id} alt={r.name} size={36} rounded={8} />
          <span>
            <strong>{r.name}</strong>
            <span className={styles.muted}>{[r.sku, r.category].filter(Boolean).join(' · ')}</span>
          </span>
        </span>
      ),
    },
    {
      key: 'available',
      header: 'Disponible',
      align: 'right',
      render: (r) => {
        const out = r.available <= 0;
        const low = !out && r.min_stock && r.available < r.min_stock;
        return (
          <span className={styles.qty}>
            <strong className={out ? styles.bad : low ? styles.warnText : undefined}>{formatNumber(r.available)}</strong>
            {r.min_stock ? <span className={styles.muted}>mín. {formatNumber(r.min_stock)}</span> : null}
          </span>
        );
      },
    },
    {
      key: 'where',
      header: 'Dónde está',
      render: (r) =>
        r.by_warehouse.length ? (
          <span className={styles.chips}>
            {r.by_warehouse.map((w, i) => (
              <span key={`${w.code}-${w.status}-${i}`} className={`${styles.chip} ${w.type && ['transito', 'cuarentena', 'danada', 'devoluciones'].includes(w.type) ? styles.chipMuted : ''}`} title={WAREHOUSE_TYPE[w.type ?? ''] ?? w.status}>
                {w.warehouse} <b>{formatNumber(w.quantity)}</b>
              </span>
            ))}
          </span>
        ) : (
          <span className={styles.muted}>Sin stock</span>
        ),
    },
    {
      key: 'other',
      header: 'Tránsito / bloqueado',
      align: 'right',
      render: (r) => (r.in_transit || r.blocked ? <>{formatNumber(r.in_transit)} / {formatNumber(r.blocked)}</> : <span className={styles.muted}>—</span>),
    },
    { key: 'value', header: 'Valor a costo', align: 'right', render: (r) => (r.value ? <>{formatMoney(r.value)}{r.unit_cost !== null && <span className={styles.muted}>{formatMoney(r.unit_cost)} c/u</span>}</> : '—') },
    {
      key: 'expiry',
      header: 'Vencimiento',
      render: (r) =>
        r.next_expiry ? (
          r.next_expiry < today ? <Badge tone="danger">Vencido {formatDate(r.next_expiry)}</Badge> : <span>{formatDate(r.next_expiry)}</span>
        ) : (
          <span className={styles.muted}>—</span>
        ),
    },
    {
      key: 'state',
      header: 'Estado',
      render: (r) =>
        r.available <= 0 ? <Badge tone="danger">Agotado</Badge> : r.min_stock && r.available < r.min_stock ? <Badge tone="warning">Bajo el mínimo</Badge> : <Badge tone="success">Con stock</Badge>,
    },
  ];

  return (
    <div className={styles.tab}>
      <div className={styles.filters}>
        <Field label="Buscar">
          <Input value={search.value} onChange={(e) => search.set(e.target.value)} placeholder="Nombre, SKU o código de barras" />
        </Field>
        <Field label="Estado">
          <Select value={state} onChange={(e) => { setState(e.target.value); setPage(1); }}>
            <option value="">Todos los productos</option>
            <option value="with_stock">Con stock</option>
            <option value="out">Agotados</option>
            <option value="low">Bajo el mínimo</option>
            <option value="ok">Sobre el mínimo</option>
            <option value="expiring">Por vencer (60 días)</option>
          </Select>
        </Field>
        <Field label="Bodega">
          <Select value={warehouse} onChange={(e) => { setWarehouse(e.target.value); setPage(1); }}>
            <option value="">Todas</option>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}{w.operating_type && w.operating_type !== 'principal' ? ` (${WAREHOUSE_TYPE[w.operating_type] ?? w.operating_type})` : ''}</option>)}
          </Select>
        </Field>
        <Field label="Ordenar por">
          <Select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="name">Nombre</option>
            <option value="value">Mayor valor</option>
            <option value="available">Menor stock</option>
          </Select>
        </Field>
        <Button variant="secondary" icon={<Download size={16} />} loading={exporting} onClick={() => void exportAll()}>Excel</Button>
      </div>

      {list.error && <p className={styles.error}>{list.error.message}</p>}
      <DataTable
        caption="Existencias"
        columns={columns}
        rows={list.data?.items ?? []}
        getRowKey={(r) => r.id}
        loading={list.loading}
        emptyTitle="Sin productos"
        emptyDescription={search.query || state || warehouse ? 'Prueba con otro filtro.' : 'Aún no hay productos físicos registrados.'}
        onRowClick={(r) => router.push(`/products/${r.id}`)}
      />
      <Pagination page={page} pageSize={pageSize} total={list.data?.total ?? 0} noun="productos" sizes={[25, 50, 100]} onPage={setPage} onPageSize={setPageSize} />
    </div>
  );
}
