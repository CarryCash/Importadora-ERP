'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Barcode, FileSpreadsheet, FileText, Pencil, Percent, Plus, Receipt, Tags, TicketPercent } from 'lucide-react';
import { Badge, Button, DataTable, Field, Input, PageHeader, Pagination, Select, type Column } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney, formatNumber } from '@/lib/format';
import { ProductPhoto } from '@/components/ProductPhoto';
import type { Category, IvaTariff, ProductList, ProductRow } from './_lib/products';
import { ProductFormDialog } from './_lib/ProductFormDialog';
import { BulkIvaDialog, BulkPriceDialog } from './_lib/BulkDialogs';
import styles from './_lib/products.module.css';

/*
 * Productos de una importadora ecuatoriana: costo real de importación, precio sin IVA,
 * PVP con IVA, margen y stock; ficha rápida; cambios masivos de precio e IVA.
 * La ficha completa de cada producto sigue en /products/[id].
 */


const ALERTS: Array<{ key: keyof ProductList['alerts'] | 'negative_margin'; label: string }> = [
  { key: 'iva_invalid', label: 'IVA no vigente' },
  { key: 'no_price', label: 'Sin precio' },
  { key: 'negative_margin', label: 'Vende bajo el costo' },
  { key: 'no_barcode', label: 'Sin código de barras' },
  { key: 'no_tariff', label: 'Sin subpartida' },
];

export default function ProductsPage() {
  const router = useRouter();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r)));
  const canWrite = isAdmin || Boolean(user?.permissions?.includes('products.write'));

  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [iva, setIva] = useState('');
  const [stock, setStock] = useState('');
  const [status, setStatus] = useState('active');
  const [alert, setAlert] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<ProductRow | 'new' | null>(null);
  const [bulk, setBulk] = useState<'price' | 'iva' | 'fix-iva' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const list = useApiQuery<ProductList>(
    `/api/product-admin/products${toQuery({ search: query, category_id: category, iva_code: iva, stock, status, alert, page, pageSize })}`,
    { staleTime: 0 },
  );
  const tariffs = useApiQuery<IvaTariff[]>('/api/product-admin/iva-tariffs');
  const categories = useApiQuery<Category[]>('/api/product-catalog/categories');
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const alerts = list.data?.alerts;

  const resetPage = () => {
    setPage(1);
    setSelected(new Set());
  };
  const onSearch = (value: string) => {
    setSearch(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setQuery(value.trim());
      resetPage();
    }, 300);
  };
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const refresh = () => {
    setSelected(new Set());
    void list.refresh();
  };

  const columns: Column<ProductRow>[] = [
    ...(canWrite
      ? [
          {
            key: 'select',
            header: '',
            render: (p: ProductRow) => (
              <input type="checkbox" aria-label={`Seleccionar ${p.name}`} checked={selected.has(p.id)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(p.id)} />
            ),
          } as Column<ProductRow>,
        ]
      : []),
    {
      key: 'name',
      header: 'Producto',
      render: (p) => (
        <span className={styles.productCell}>
          <ProductPhoto photoId={p.photo_id} alt={p.name} size={40} />
          <span>
            <strong>{p.name}</strong>
            <span className={styles.muted}>
              {[p.sku, p.barcode, p.category_name].filter(Boolean).join(' · ')}
              {!p.is_active ? ' · inactivo' : ''}
            </span>
          </span>
        </span>
      ),
      sortValue: (p) => p.name,
    },
    {
      key: 'iva',
      header: 'IVA',
      render: (p) => <Badge tone={p.iva_active ? 'neutral' : 'danger'}>{p.iva_name ?? `${formatNumber(p.iva_rate)} %`}{!p.iva_active ? ' · no vigente' : ''}</Badge>,
      sortValue: (p) => p.iva_rate,
    },
    {
      key: 'tariff_code',
      header: 'Subpartida',
      render: (p) => (p.tariff_code ? <><span className={styles.mono}>{p.tariff_code}</span><span className={styles.muted}>Ad valorem {formatNumber(p.ad_valorem_rate)} %</span></> : <span className={styles.muted}>—</span>),
    },
    { key: 'last_cost', header: 'Costo', align: 'right', render: (p) => (p.last_cost !== null ? formatMoney(p.last_cost) : '—'), sortValue: (p) => p.last_cost },
    { key: 'sale_price', header: 'Precio sin IVA', align: 'right', render: (p) => (p.sale_price > 0 ? formatMoney(p.sale_price) : <span className={styles.negative}>$0,00</span>), sortValue: (p) => p.sale_price },
    { key: 'pvp', header: 'PVP', align: 'right', render: (p) => <strong>{formatMoney(p.pvp)}</strong>, sortValue: (p) => p.pvp },
    {
      key: 'margin_percent',
      header: 'Margen',
      align: 'right',
      render: (p) => (p.margin_percent === null ? '—' : <span className={p.margin_percent < 0 ? styles.negative : p.margin_percent < 15 ? styles.warn : undefined}>{formatNumber(p.margin_percent)} %</span>),
      sortValue: (p) => p.margin_percent,
    },
    {
      key: 'available',
      header: 'Stock',
      align: 'right',
      render: (p) => (
        <span className={p.available <= 0 ? styles.negative : p.min_stock && p.available <= p.min_stock ? styles.warn : undefined}>
          {formatNumber(p.available)}
          {p.min_stock ? <span className={styles.muted}>mín. {formatNumber(p.min_stock)}</span> : null}
        </span>
      ),
      sortValue: (p) => p.available,
    },
    ...(canWrite
      ? [
          {
            key: 'actions',
            header: '',
            render: (p: ProductRow) => (
              <span className={styles.rowActions}>
                <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={(e) => { e.stopPropagation(); setEditing(p); }}>
                  Editar
                </Button>
                <Button variant="ghost" size="sm" icon={<FileText size={14} />} onClick={(e) => { e.stopPropagation(); router.push(`/products/${p.id}`); }}>
                  Ficha
                </Button>
              </span>
            ),
          } as Column<ProductRow>,
        ]
      : []),
  ];

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Gestión empresarial"
        title="Productos"
        description="Costo real de importación, precio sin IVA, PVP, margen y stock de cada producto."
        actions={
          <>
            <Button variant="ghost" icon={<Tags size={16} />} onClick={() => router.push('/products/catalogs')}>Categorías y marcas</Button>
            <Button variant="ghost" icon={<Receipt size={16} />} onClick={() => router.push('/products/pricing')}>Listas de precios</Button>
            <Button variant="ghost" icon={<TicketPercent size={16} />} onClick={() => router.push('/products/promotions')}>Cupones y combos</Button>
            {canWrite && <Button variant="secondary" icon={<FileSpreadsheet size={16} />} onClick={() => router.push('/products/import')}>Importar desde Excel</Button>}
            {canWrite && <Button icon={<Plus size={16} />} onClick={() => setEditing('new')}>Nuevo producto</Button>}
          </>
        }
      />

      {alerts && (
        <div className={styles.alerts}>
          <AlertTriangle size={16} aria-hidden="true" />
          {ALERTS.map((a) => {
            const count = a.key === 'negative_margin' ? null : alerts[a.key as keyof ProductList['alerts']];
            if (count === 0) return null;
            return (
              <button
                key={a.key}
                type="button"
                className={[styles.alertChip, alert === a.key && styles.alertChipActive].filter(Boolean).join(' ')}
                onClick={() => { setAlert(alert === a.key ? '' : a.key); resetPage(); }}
              >
                {a.label}{count !== null ? ` (${formatNumber(count)})` : ''}
              </button>
            );
          })}
          {canWrite && alerts.iva_invalid > 0 && (
            <Button size="sm" variant="secondary" onClick={() => setBulk('fix-iva')}>Corregir IVA no vigente</Button>
          )}
        </div>
      )}

      <div className={styles.filters}>
        <Field label="Buscar">
          <Input value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Nombre, SKU, código de barras, subpartida o categoría" />
        </Field>
        <Field label="Categoría">
          <Select value={category} onChange={(e) => { setCategory(e.target.value); resetPage(); }}>
            <option value="">Todas</option>
            {(categories.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </Select>
        </Field>
        <Field label="IVA">
          <Select value={iva} onChange={(e) => { setIva(e.target.value); resetPage(); }}>
            <option value="">Todas</option>
            {(tariffs.data ?? []).map((t) => (
              <option key={t.code} value={t.code}>{t.name}</option>
            ))}
          </Select>
        </Field>
        <Field label="Stock">
          <Select value={stock} onChange={(e) => { setStock(e.target.value); resetPage(); }}>
            <option value="">Todos</option>
            <option value="out">Sin stock</option>
            <option value="low">Bajo el mínimo</option>
          </Select>
        </Field>
        <Field label="Estado">
          <Select value={status} onChange={(e) => { setStatus(e.target.value); resetPage(); }}>
            <option value="active">Activos</option>
            <option value="inactive">Inactivos</option>
            <option value="archived">Archivados</option>
            <option value="all">Todos</option>
          </Select>
        </Field>
      </div>

      {canWrite && (
        <div className={styles.bulkBar}>
          <label className={styles.checkInline}>
            <input
              type="checkbox"
              checked={allOnPage}
              onChange={() => setSelected((current) => (allOnPage ? new Set([...current].filter((id) => !rows.some((r) => r.id === id))) : new Set([...current, ...rows.map((r) => r.id)])))}
            />
            {selected.size ? `${selected.size} seleccionados` : 'Seleccionar la página'}
          </label>
          <Button size="sm" variant="secondary" icon={<Percent size={14} />} disabled={!selected.size} onClick={() => setBulk('price')}>Cambiar precio</Button>
          <Button size="sm" variant="secondary" icon={<Receipt size={14} />} disabled={!selected.size} onClick={() => setBulk('iva')}>Cambiar IVA</Button>
          <Button size="sm" variant="secondary" icon={<Barcode size={14} />} disabled={!selected.size} onClick={() => router.push(`/products/labels?ids=${[...selected].join(',')}`)}>Imprimir etiquetas</Button>
        </div>
      )}

      {list.error && <p className={styles.error}>{list.error.message}</p>}
      <DataTable
        caption="Productos"
        columns={columns}
        rows={rows}
        getRowKey={(p) => p.id}
        loading={list.loading}
        emptyTitle={query || alert ? 'Sin resultados' : 'Aún no hay productos'}
        emptyDescription={query || alert ? 'Prueba con otra búsqueda o quita el filtro.' : 'Crea el primero con «Nuevo producto».'}
        onRowClick={(p) => router.push(`/products/${p.id}`)}
      />

      <Pagination
        page={page}
        pageSize={pageSize}
        total={total}
        noun="productos"
        sizes={[10, 25, 50, 100]}
        onPage={(p) => {
          setPage(p);
          setSelected(new Set());
        }}
        onPageSize={setPageSize}
      />

      {editing && tariffs.data && (
        <ProductFormDialog
          product={editing === 'new' ? null : editing}
          tariffs={tariffs.data}
          categories={categories.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}
      {bulk === 'price' && <BulkPriceDialog productIds={[...selected]} onClose={() => setBulk(null)} onDone={() => { setBulk(null); refresh(); }} />}
      {(bulk === 'iva' || bulk === 'fix-iva') && tariffs.data && (
        <BulkIvaDialog
          productIds={bulk === 'iva' ? [...selected] : null}
          fromCode={bulk === 'fix-iva' ? (tariffs.data.find((t) => !t.is_active && t.code === '10')?.code ?? null) : null}
          tariffs={tariffs.data}
          onClose={() => setBulk(null)}
          onDone={() => { setBulk(null); refresh(); }}
        />
      )}
    </main>
  );
}
