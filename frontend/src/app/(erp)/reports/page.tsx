'use client';

import { Suspense, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { Download } from 'lucide-react';
import { Badge, Button, Field, Input, PageHeader, Select, Tabs } from '@/components/ui';
import { toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import { downloadXlsx } from '../inventory/_lib/inventory';
import styles from '../_bodega/bodega.module.css';
import { useOnChange } from '@/lib/use-on-change';

const PosDashboardReport = dynamic(() => import('./PosDashboardReport'), { ssr: false });

/*
 * Reportes (D46): ventas, tablero POS (D63), inventario, compras y cuentas. Cada sección aparece
 * solo si el usuario tiene el permiso del área; todo se descarga a Excel tal como se ve.
 */

type SectionId = 'sales' | 'pos' | 'inventory' | 'purchases' | 'accounts';
interface Option { id: string; name: string }
interface Access { sections: Record<SectionId, boolean>; filters: { branches: Option[]; warehouses: Option[]; categories: Option[] } }

/** Columna de una tabla de reporte: se usa igual para mostrar y para exportar. */
interface Col<T> { label: string; get: (r: T) => string | number | null; kind?: 'money' | 'number' | 'percent' | 'date'; render?: (r: T) => ReactNode }

const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
const monthStart = () => `${todayEc().slice(0, 8)}01`;
const SECTIONS: Array<{ id: SectionId; label: string }> = [
  { id: 'sales', label: 'Ventas' },
  { id: 'pos', label: 'Tablero POS' },
  { id: 'inventory', label: 'Inventario' },
  { id: 'purchases', label: 'Compras' },
  { id: 'accounts', label: 'Por cobrar y por pagar' },
];

function show<T>(c: Col<T>, r: T): ReactNode {
  if (c.render) return c.render(r);
  const v = c.get(r);
  if (v === null || v === undefined || v === '') return '—';
  if (c.kind === 'money') return formatMoney(Number(v));
  if (c.kind === 'number') return formatNumber(Number(v));
  if (c.kind === 'percent') return `${formatNumber(Number(v))} %`;
  if (c.kind === 'date') return formatDate(String(v));
  return v;
}

function ReportTable<T>({ cols, rows, totals, empty = 'No hay datos en este período.' }: { cols: Array<Col<T>>; rows: T[]; totals?: Array<ReactNode>; empty?: string }) {
  if (!rows.length) return <p className={styles.muted}>{empty}</p>;
  const right = (c: Col<T>) => (c.kind && c.kind !== 'date' ? styles.num : undefined);
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead><tr>{cols.map((c) => <th key={c.label} className={right(c)}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c.label} className={right(c)}>{show(c, r)}</td>)}</tr>)}
          {totals && <tr>{totals.map((t, i) => <td key={i} className={i ? styles.num : undefined}><strong>{t}</strong></td>)}</tr>}
        </tbody>
      </table>
    </div>
  );
}

/** Filas para Excel: encabezados y valores crudos (los montos quedan como números). */
const sheet = <T,>(cols: Array<Col<T>>, rows: T[]) => [cols.map((c) => c.label), ...rows.map((r) => cols.map((c) => c.get(r)))];

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'success' | 'danger' | 'warning' }) {
  return <div className={`${styles.kpi} ${styles.kpiStatic} ${tone ? styles[`tone_${tone}`] : ''}`}><span>{label}</span><strong>{value}</strong>{hint && <small>{hint}</small>}</div>;
}

function Period({ from, to, setFrom, setTo, children }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void; children?: ReactNode }) {
  return (
    <div className={styles.filters}>
      <Field label="Desde"><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
      <Field label="Hasta"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
      <Button size="sm" variant="ghost" onClick={() => { setFrom(monthStart()); setTo(todayEc()); }}>Este mes</Button>
      {children}
    </div>
  );
}

export default function ReportsPage() {
  return (
    <Suspense fallback={null}>
      <ReportsView />
    </Suspense>
  );
}

function ReportsView() {
  const access = useApiQuery<Access>('/api/reports/access');
  const allowed = SECTIONS.filter((s) => access.data?.sections[s.id]);
  // Enlace del buscador (D66): /reports?tab=sales|inventory|purchases|accounts.
  const askedTab = useSearchParams().get('tab') as SectionId | null;
  const [tab, setTab] = useState<SectionId | null>(askedTab);
  useOnChange(askedTab, (t) => {
    if (t) setTab(t);
  });
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayEc());
  const current = tab && allowed.some((s) => s.id === tab) ? tab : allowed[0]?.id;
  const filters = access.data?.filters;

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader eyebrow="Reportes" title="Reportes" description="Cómo se vende, qué hay en bodega, qué se compró y quién debe. Todo se descarga a Excel." />
      {!access.data ? (
        <p className={styles.muted}>{access.error ? access.error.message : 'Cargando…'}</p>
      ) : !current ? (
        <p className={styles.muted}>Tu rol no tiene permiso para ver ninguna sección. Pídelo al administrador en Equipo → Roles y permisos.</p>
      ) : (
        <Tabs value={current} onChange={(t) => setTab(t as SectionId)} label="Reportes" items={allowed}>
          {current === 'sales' && filters && <SalesReport from={from} to={to} setFrom={setFrom} setTo={setTo} branches={filters.branches} />}
          {current === 'pos' && filters && <PosDashboardReport from={from} to={to} setFrom={setFrom} setTo={setTo} branches={filters.branches} />}
          {current === 'inventory' && filters && <InventoryReport warehouses={filters.warehouses} categories={filters.categories} />}
          {current === 'purchases' && <PurchasesReport from={from} to={to} setFrom={setFrom} setTo={setTo} />}
          {current === 'accounts' && <AccountsReport />}
        </Tabs>
      )}
    </main>
  );
}

// ─── Ventas ─────────────────────────────────────────────────────────────────

interface SalesRow { key: string; label: string; code: string | null; sales: number; units: number; gross: number; returns: number; net: number; cost: number; margin: number; margin_percent: number }
interface SalesData {
  group_label: string;
  groups: Array<{ value: string; label: string }>;
  totals: { sales: number; units: number; gross: number; returns: number; net: number; cost: number; margin: number; margin_percent: number; average_ticket: number };
  payments: Array<{ method: string; total: number; sales: number }>;
  rows: SalesRow[];
}

function SalesReport({ from, to, setFrom, setTo, branches }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void; branches: Option[] }) {
  const [group, setGroup] = useState('product');
  const [branch, setBranch] = useState('');
  const q = useApiQuery<SalesData>(`/api/reports/sales${toQuery({ from, to, group, branch_id: branch })}`, { staleTime: 0 });
  const d = q.data;
  const withCode = group === 'product' || group === 'customer';
  const cols: Array<Col<SalesRow>> = [
    { label: d?.group_label ?? 'Grupo', get: (r) => r.label, render: (r) => <>{r.label}{r.code && <span className={styles.muted}>{r.code}</span>}</> },
    ...(withCode ? [{ label: group === 'product' ? 'SKU' : 'Identificación', get: (r: SalesRow) => r.code }] : []),
    ...(group === 'product' ? [] : [{ label: 'Ventas', get: (r: SalesRow) => r.sales, kind: 'number' as const }]),
    { label: 'Unidades', get: (r) => r.units, kind: 'number' },
    { label: 'Vendido sin IVA', get: (r) => r.gross, kind: 'money' },
    { label: 'Devoluciones', get: (r) => r.returns, kind: 'money' },
    { label: 'Venta neta', get: (r) => r.net, kind: 'money' },
    { label: 'Costo', get: (r) => r.cost, kind: 'money' },
    { label: 'Margen', get: (r) => r.margin, kind: 'money' },
    { label: 'Margen %', get: (r) => r.margin_percent, kind: 'percent' },
  ];
  // En pantalla el código va bajo el nombre; en Excel, en su propia columna.
  const screenCols = cols.filter((c) => c.label !== 'SKU' && c.label !== 'Identificación');
  const exportXlsx = () => d && downloadXlsx(`ventas_${d.group_label.toLowerCase()}_${from}_${to}.xlsx`, [
    { name: `Ventas por ${d.group_label.toLowerCase()}`, rows: sheet(cols, d.rows) },
    { name: 'Formas de pago', rows: [['Forma de pago', 'Ventas', 'Cobrado (con IVA)'], ...d.payments.map((p) => [p.method, p.sales, p.total])] },
  ]);
  const t = d?.totals;
  return (
    <div className={styles.tab}>
      <Period from={from} to={to} setFrom={setFrom} setTo={setTo}>
        <Field label="Agrupar por">
          <Select value={group} onChange={(e) => setGroup(e.target.value)}>
            {(d?.groups ?? [{ value: 'product', label: 'Producto' }]).map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
          </Select>
        </Field>
        {branches.length > 1 && (
          <Field label="Local">
            <Select value={branch} onChange={(e) => setBranch(e.target.value)}>
              <option value="">Todos</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        )}
        <Button size="sm" variant="secondary" icon={<Download size={16} />} disabled={!d?.rows.length} onClick={() => void exportXlsx()}>Excel</Button>
      </Period>
      {!d || !t ? <p className={styles.muted}>{q.error ? q.error.message : 'Calculando…'}</p> : (
        <>
          <div className={styles.kpis}>
            <Kpi label="Venta neta sin IVA" value={formatMoney(t.net)} hint={`${formatNumber(t.sales)} ventas · ${formatNumber(t.units)} unidades`} />
            <Kpi label="Margen" value={formatMoney(t.margin)} hint={`${formatNumber(t.margin_percent)} % · al costo de cada lote`} tone={t.margin >= 0 ? 'success' : 'danger'} />
            <Kpi label="Ticket promedio" value={formatMoney(t.average_ticket)} hint="sin IVA" />
            <Kpi label="Devoluciones" value={formatMoney(t.returns)} tone={t.returns > 0 ? 'warning' : undefined} />
          </div>
          <ReportTable cols={screenCols} rows={d.rows}
            totals={['Total', ...(group === 'product' ? [] : [formatNumber(t.sales)]), formatNumber(t.units), formatMoney(t.gross), formatMoney(t.returns), formatMoney(t.net), formatMoney(t.cost), formatMoney(t.margin), `${formatNumber(t.margin_percent)} %`]} />
        </>
      )}
    </div>
  );
}

// ─── Inventario ─────────────────────────────────────────────────────────────

interface InvRow { product_id: string; sku: string | null; product: string; category?: string; units: number; value?: number; unit_cost?: number; last_sale?: string | null; days_since_sale?: number | null; batch_number?: string; expiration_date?: string; warehouse?: string; days_left?: number; min_stock?: number; missing?: number }
interface InvData { view: string; rows: InvRow[]; totals: { products?: number; units?: number; value?: number; expired?: number; missing?: number } }
const VIEWS = [
  { id: 'valued', label: 'Valorizado a costo' },
  { id: 'no_movement', label: 'Sin movimiento' },
  { id: 'expiring', label: 'Por vencer' },
  { id: 'low_stock', label: 'Bajo el mínimo' },
];

function InventoryReport({ warehouses, categories }: { warehouses: Option[]; categories: Option[] }) {
  const [view, setView] = useState('valued');
  const [warehouse, setWarehouse] = useState('');
  const [category, setCategory] = useState('');
  const [days, setDays] = useState('');
  const q = useApiQuery<InvData>(`/api/reports/inventory${toQuery({ view, warehouse_id: warehouse, category_id: category, days })}`, { staleTime: 0 });
  const d = q.data?.view === view ? q.data : undefined;
  const product: Col<InvRow> = { label: 'Producto', get: (r) => r.product, render: (r) => <>{r.product}<span className={styles.muted}>{r.sku}</span></> };
  const sku: Col<InvRow> = { label: 'SKU', get: (r) => r.sku };
  const cols: Array<Col<InvRow>> =
    view === 'expiring' ? [
      product, sku,
      { label: 'Lote', get: (r) => r.batch_number ?? null },
      { label: 'Bodega', get: (r) => r.warehouse ?? null },
      { label: 'Vence', get: (r) => r.expiration_date ?? null, kind: 'date' },
      { label: 'Días', get: (r) => r.days_left ?? null, render: (r) => (r.days_left! < 0 ? <Badge tone="danger">Vencido hace {formatNumber(-r.days_left!)} d</Badge> : `${formatNumber(r.days_left!)} d`) },
      { label: 'Unidades', get: (r) => r.units, kind: 'number' },
      { label: 'Valor a costo', get: (r) => r.value ?? 0, kind: 'money' },
    ] : view === 'low_stock' ? [
      product, sku,
      { label: 'Categoría', get: (r) => r.category ?? null },
      { label: 'Mínimo', get: (r) => r.min_stock ?? 0, kind: 'number' },
      { label: 'Hay', get: (r) => r.units, kind: 'number' },
      { label: 'Faltan', get: (r) => r.missing ?? 0, kind: 'number' },
    ] : [
      product, sku,
      { label: 'Categoría', get: (r) => r.category ?? null },
      { label: 'Unidades', get: (r) => r.units, kind: 'number' },
      { label: 'Costo prom.', get: (r) => r.unit_cost ?? 0, kind: 'money' },
      { label: 'Valor a costo', get: (r) => r.value ?? 0, kind: 'money' },
      { label: 'Última venta', get: (r) => r.last_sale ?? null, kind: 'date', render: (r) => (r.last_sale ? `${formatDate(r.last_sale)} · hace ${formatNumber(r.days_since_sale ?? 0)} d` : 'Nunca') },
    ];
  const label = VIEWS.find((v) => v.id === view)!.label;
  const t = d?.totals;
  return (
    <div className={styles.tab}>
      <div className={styles.filters}>
        <Field label="Reporte">
          <Select value={view} onChange={(e) => { setView(e.target.value); setDays(''); }}>
            {VIEWS.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </Select>
        </Field>
        {(view === 'no_movement' || view === 'expiring') && (
          <Field label={view === 'expiring' ? 'Vence en los próximos (días)' : 'Sin vender hace (días)'}>
            <Input inputMode="numeric" value={days} placeholder={view === 'expiring' ? '60' : '90'} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
          </Field>
        )}
        {warehouses.length > 1 && (
          <Field label="Bodega">
            <Select value={warehouse} onChange={(e) => setWarehouse(e.target.value)}>
              <option value="">Todas</option>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
        )}
        {categories.length > 0 && (
          <Field label="Categoría">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">Todas</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        )}
        <Button size="sm" variant="secondary" icon={<Download size={16} />} disabled={!d?.rows.length} onClick={() => d && void downloadXlsx(`inventario_${view}_${todayEc()}.xlsx`, [{ name: label, rows: sheet(cols, d.rows) }])}>Excel</Button>
      </div>
      {!d || !t ? <p className={styles.muted}>{q.error ? q.error.message : 'Calculando…'}</p> : (
        <>
          <div className={styles.kpis}>
            {view === 'low_stock' ? (
              <><Kpi label="Productos bajo el mínimo" value={formatNumber(t.products ?? 0)} tone={t.products ? 'warning' : undefined} /><Kpi label="Unidades que faltan" value={formatNumber(t.missing ?? 0)} /></>
            ) : view === 'expiring' ? (
              <><Kpi label="Unidades por vencer" value={formatNumber(t.units ?? 0)} tone={t.units ? 'warning' : undefined} /><Kpi label="Valor a costo" value={formatMoney(t.value ?? 0)} /><Kpi label="Lotes ya vencidos" value={formatNumber(t.expired ?? 0)} tone={t.expired ? 'danger' : undefined} /></>
            ) : (
              <><Kpi label="Valor a costo" value={formatMoney(t.value ?? 0)} hint="costo de cada lote" /><Kpi label="Unidades" value={formatNumber(t.units ?? 0)} /><Kpi label="Productos" value={formatNumber(t.products ?? 0)} /></>
            )}
          </div>
          <ReportTable cols={cols.filter((c) => c !== sku)} rows={d.rows} empty={view === 'expiring' ? 'Nada por vencer en ese plazo.' : view === 'low_stock' ? 'Ningún producto está bajo su mínimo.' : 'No hay productos en este reporte.'} />
          {view === 'low_stock' && <p className={styles.muted}>Solo productos con un stock mínimo en su ficha.</p>}
          {view === 'expiring' && <p className={styles.muted}>Solo productos marcados como «vence» en su ficha.</p>}
        </>
      )}
    </div>
  );
}

// ─── Compras ────────────────────────────────────────────────────────────────

interface PurchaseRow { key: string; label: string; code: string | null; national_documents: number; national_units: number; national: number; import_documents: number; import_units: number; import_fob: number; import_landed: number; units: number; total: number; unit_cost: number | null }
interface PurchaseData { totals: { national_documents: number; import_documents: number; national: number; import_fob: number; import_landed: number; total: number }; rows: PurchaseRow[] }
const PURCHASE_GROUPS = [{ id: 'supplier', label: 'Proveedor' }, { id: 'product', label: 'Producto' }, { id: 'month', label: 'Mes' }];

function PurchasesReport({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void }) {
  const [group, setGroup] = useState('supplier');
  const q = useApiQuery<PurchaseData>(`/api/reports/purchases${toQuery({ from, to, group })}`, { staleTime: 0 });
  const d = q.data;
  const label = PURCHASE_GROUPS.find((g) => g.id === group)!.label;
  const cols: Array<Col<PurchaseRow>> = [
    { label, get: (r) => r.label, render: (r) => <>{r.label}{r.code && <span className={styles.muted}>{r.code}</span>}</> },
    ...(group === 'month' ? [] : [{ label: group === 'product' ? 'SKU' : 'RUC', get: (r: PurchaseRow) => r.code }]),
    { label: 'Unidades', get: (r) => r.units, kind: 'number' },
    { label: 'Compras nacionales', get: (r) => r.national, kind: 'money' },
    { label: 'Importaciones FOB', get: (r) => r.import_fob, kind: 'money' },
    { label: 'Importaciones puestas en bodega', get: (r) => r.import_landed, kind: 'money' },
    { label: 'Total sin IVA', get: (r) => r.total, kind: 'money' },
    ...(group === 'product' ? [{ label: 'Costo unit. prom.', get: (r: PurchaseRow) => r.unit_cost, kind: 'money' as const }] : []),
  ];
  const t = d?.totals;
  return (
    <div className={styles.tab}>
      <Period from={from} to={to} setFrom={setFrom} setTo={setTo}>
        <Field label="Agrupar por">
          <Select value={group} onChange={(e) => setGroup(e.target.value)}>
            {PURCHASE_GROUPS.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
          </Select>
        </Field>
        <Button size="sm" variant="secondary" icon={<Download size={16} />} disabled={!d?.rows.length} onClick={() => d && void downloadXlsx(`compras_${group}_${from}_${to}.xlsx`, [{ name: `Compras por ${label.toLowerCase()}`, rows: sheet(cols, d.rows) }])}>Excel</Button>
      </Period>
      {!d || !t ? <p className={styles.muted}>{q.error ? q.error.message : 'Calculando…'}</p> : (
        <>
          <div className={styles.kpis}>
            <Kpi label="Total comprado sin IVA" value={formatMoney(t.total)} />
            <Kpi label="Compras nacionales" value={formatMoney(t.national)} hint={`${formatNumber(t.national_documents)} facturas`} />
            <Kpi label="Importaciones" value={formatMoney(t.import_landed)} hint={`${formatNumber(t.import_documents)} importaciones · FOB ${formatMoney(t.import_fob)}`} />
          </div>
          <ReportTable cols={cols.filter((c) => c.label !== 'SKU' && c.label !== 'RUC')} rows={d.rows} />
          <p className={styles.muted}>Compras nacionales por la fecha de la factura (lo recibido, a su costo). Importaciones por su fecha, sin las anuladas: «puestas en bodega» suma FOB, flete, seguro, aranceles y gastos, sin IVA.</p>
        </>
      )}
    </div>
  );
}

// ─── Por cobrar y por pagar ─────────────────────────────────────────────────

interface AgingRow { key: string; label: string; code: string | null; documents: number; current: number; d1_30: number; d31_60: number; d60_plus: number; total: number }
interface Aging { rows: AgingRow[]; totals: { current: number; d1_30: number; d31_60: number; d60_plus: number; total: number; documents: number } }
interface AccountsData { as_of: string; payables: Aging; receivables: Aging }

function agingCols(who: string, idLabel: string): Array<Col<AgingRow>> {
  return [
    { label: who, get: (r) => r.label, render: (r) => <>{r.label}{r.code && <span className={styles.muted}>{r.code}</span>}</> },
    { label: idLabel, get: (r) => r.code },
    { label: 'Documentos', get: (r) => r.documents, kind: 'number' },
    { label: 'Por vencer', get: (r) => r.current, kind: 'money' },
    { label: 'Vencido 1–30 d', get: (r) => r.d1_30, kind: 'money' },
    { label: 'Vencido 31–60 d', get: (r) => r.d31_60, kind: 'money' },
    { label: 'Vencido +60 d', get: (r) => r.d60_plus, kind: 'money' },
    { label: 'Saldo', get: (r) => r.total, kind: 'money' },
  ];
}

function AgingSection({ title, note, data, cols }: { title: string; note: string; data: Aging; cols: Array<Col<AgingRow>> }) {
  const t = data.totals;
  return (
    <section className={styles.card}>
      <h3>{title}: {formatMoney(t.total)}</h3>
      <p className={styles.muted}>{note}</p>
      <ReportTable cols={cols.filter((_, i) => i !== 1)} rows={data.rows} empty="Nada pendiente."
        totals={['Total', formatNumber(t.documents), formatMoney(t.current), formatMoney(t.d1_30), formatMoney(t.d31_60), formatMoney(t.d60_plus), formatMoney(t.total)]} />
    </section>
  );
}

function AccountsReport() {
  const q = useApiQuery<AccountsData>('/api/reports/accounts', { staleTime: 0 });
  const d = q.data;
  const pay = agingCols('Proveedor', 'RUC');
  const rec = agingCols('Cliente', 'Identificación');
  if (!d) return <p className={styles.muted}>{q.error ? q.error.message : 'Calculando…'}</p>;
  const overdue = (a: Aging) => a.totals.d1_30 + a.totals.d31_60 + a.totals.d60_plus;
  return (
    <div className={styles.tab}>
      <div className={styles.filters}>
        <p className={styles.muted}>Saldos al {formatDate(d.as_of)}.</p>
        <Button size="sm" variant="secondary" icon={<Download size={16} />} onClick={() => void downloadXlsx(`cuentas_${d.as_of}.xlsx`, [{ name: 'Por pagar', rows: sheet(pay, d.payables.rows) }, { name: 'Por cobrar', rows: sheet(rec, d.receivables.rows) }])}>Excel</Button>
      </div>
      <div className={styles.kpis}>
        <Kpi label="Por cobrar" value={formatMoney(d.receivables.totals.total)} hint={overdue(d.receivables) > 0 ? `${formatMoney(overdue(d.receivables))} vencido` : 'nada vencido'} tone={overdue(d.receivables) > 0 ? 'warning' : undefined} />
        <Kpi label="Por pagar" value={formatMoney(d.payables.totals.total)} hint={overdue(d.payables) > 0 ? `${formatMoney(overdue(d.payables))} vencido` : 'nada vencido'} tone={overdue(d.payables) > 0 ? 'danger' : undefined} />
      </div>
      <AgingSection title="Por cobrar a clientes" note="Ventas con saldo pendiente; vencen según los días de plazo del cliente." data={d.receivables} cols={rec} />
      <AgingSection title="Por pagar a proveedores" note="Compras, importaciones y gastos pendientes de pago (se registran en Finanzas)." data={d.payables} cols={pay} />
    </div>
  );
}
