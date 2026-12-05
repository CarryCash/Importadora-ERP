'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Badge, Button, Field, Input, PageHeader, Pagination, Select } from '@/components/ui';
import { toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import type { SupplierList } from '../suppliers/_lib/suppliers';
import { IMPORT_STATUS, MODE, isLate, type ImportRow } from './_lib/imports';
import styles from '../_bodega/bodega.module.css';

/*
 * Importaciones (D40): lista con indicadores (por recibir, en tránsito, en aduana, atrasadas) y
 * filtros. Cada importación se abre en su ficha: datos del embarque, estado, productos y costeo,
 * seguimiento (contenedor, puertos, eventos, documentos) y recepciones en bodega.
 */

interface ImportList {
  items: ImportRow[];
  total: number;
  kpis: { pending: number; in_transit: number; customs: number; to_receive: number; late: number; fob_open: number };
}

const VIEWS: Array<[string, string]> = [
  ['open', 'En curso'],
  ['late', 'Atrasadas'],
  ['PENDING', 'Pedidas'],
  ['IN_TRANSIT', 'En tránsito'],
  ['CUSTOMS', 'En aduana'],
  ['PARTIAL', 'Recibidas en parte'],
  ['WAREHOUSE', 'En bodega'],
  ['CANCELED', 'Anuladas'],
  ['all', 'Todas'],
];

export default function ImportsPage() {
  const router = useRouter();
  const [view, setView] = useState('open');
  const [supplier, setSupplier] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppliers = useApiQuery<SupplierList>('/api/supplier-admin/suppliers?type=international&status=current&pageSize=100');
  const data = useApiQuery<ImportList>(`/api/import-admin/imports${toQuery({ view, supplier_id: supplier, from, to, search: query, page, pageSize: 25 })}`, { staleTime: 0 });
  const k = data.data?.kpis;
  const rows = data.data?.items ?? [];
  const pick = (v: string) => { setView(v); setPage(1); };

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Importaciones"
        title="Pedidos y costeo"
        description="Cada importación desde el pedido al proveedor hasta que entra a bodega: embarque, aduana, liquidación y costo por producto."
        actions={<Button icon={<Plus size={16} />} onClick={() => router.push('/imports/new')}>Nueva importación</Button>}
      />
      <div className={styles.kpis}>
        <button type="button" className={`${styles.kpi} ${styles.tone_neutral}`} onClick={() => pick('open')}><span>Por recibir</span><strong>{formatNumber(k?.to_receive ?? 0)}</strong><small>FOB {formatMoney(k?.fob_open ?? 0)}</small></button>
        <button type="button" className={`${styles.kpi} ${styles.tone_warning}`} onClick={() => pick('PENDING')}><span>Pedidas</span><strong>{formatNumber(k?.pending ?? 0)}</strong></button>
        <button type="button" className={`${styles.kpi} ${styles.tone_neutral}`} onClick={() => pick('IN_TRANSIT')}><span>En tránsito</span><strong>{formatNumber(k?.in_transit ?? 0)}</strong></button>
        <button type="button" className={`${styles.kpi} ${styles.tone_warning}`} onClick={() => pick('CUSTOMS')}><span>En aduana</span><strong>{formatNumber(k?.customs ?? 0)}</strong></button>
        <button type="button" className={`${styles.kpi} ${styles.tone_danger}`} onClick={() => pick('late')}><span>Atrasadas</span><strong>{formatNumber(k?.late ?? 0)}</strong><small>pasó la llegada estimada</small></button>
      </div>
      <div className={styles.filters}>
        <Field label="Buscar">
          <Input
            value={search}
            placeholder="BL, contenedor, factura, DAI o proveedor"
            onChange={(e) => {
              const v = e.target.value;
              setSearch(v);
              if (timer.current) clearTimeout(timer.current);
              timer.current = setTimeout(() => { setQuery(v.trim()); setPage(1); }, 300);
            }}
          />
        </Field>
        <Field label="Mostrar">
          <Select value={view} onChange={(e) => pick(e.target.value)}>
            {VIEWS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </Select>
        </Field>
        <Field label="Proveedor">
          <Select value={supplier} onChange={(e) => { setSupplier(e.target.value); setPage(1); }}>
            <option value="">Todos</option>
            {(suppliers.data?.items ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Pedido desde"><Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} /></Field>
        <Field label="hasta"><Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} /></Field>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr><th>Importación</th><th>Proveedor</th><th>Embarque</th><th>Llegada</th><th>Estado</th><th className={styles.num}>Recibido</th><th className={styles.num}>FOB / costo</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const st = IMPORT_STATUS[r.status] ?? IMPORT_STATUS.PENDING;
              const late = isLate(r);
              return (
                <tr key={r.id} onClick={() => router.push(`/imports/${r.id}`)} style={{ cursor: 'pointer' }}>
                  <td><Link href={`/imports/${r.id}`} onClick={(e) => e.stopPropagation()}><strong>{r.bl_number ? `BL ${r.bl_number}` : 'Sin BL'}</strong></Link><span className={styles.muted}>Pedido {formatDate(r.import_date)}{r.incoterm ? ` · ${r.incoterm}` : ''}</span></td>
                  <td>{r.supplier}<span className={styles.muted}>{r.country ?? ''}</span></td>
                  <td>{[r.mode ? MODE[r.mode] : null, r.container_number].filter(Boolean).join(' · ') || <span className={styles.muted}>Sin seguimiento</span>}<span className={styles.muted}>{r.tracking_number ? `Tracking ${r.tracking_number}` : ''}</span></td>
                  <td>
                    {r.actual_arrival ? <>Llegó {formatDate(r.actual_arrival)}</> : r.estimated_arrival ? <>{formatDate(r.estimated_arrival)}{late && <> <Badge tone="danger">Atrasada</Badge></>}</> : <span className={styles.muted}>Sin fecha</span>}
                  </td>
                  <td><Badge tone={st.tone}>{st.label}</Badge></td>
                  <td className={styles.num}>{formatNumber(r.received)} / {formatNumber(r.units)}</td>
                  <td className={styles.num}>{formatMoney(r.fob_value)}<span className={styles.muted}>{r.liquidated_at && r.total_cost !== null ? `Costo ${formatMoney(r.total_cost)}` : 'Sin liquidar'}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!data.loading && !rows.length && <p className={styles.emptyRow}>{data.error ? data.error.message : 'No hay importaciones con estos filtros.'}</p>}
      </div>
      <Pagination page={page} pageSize={25} total={data.data?.total ?? 0} noun="importaciones" onPage={setPage} />
    </main>
  );
}
