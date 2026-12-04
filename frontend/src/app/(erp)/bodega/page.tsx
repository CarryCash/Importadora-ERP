'use client';

import Link from 'next/link';
import { ArrowRight, PackageCheck, RefreshCw, ShieldAlert, Ship, Truck } from 'lucide-react';
import { Badge, Button, PageHeader } from '@/components/ui';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import styles from '../_bodega/bodega.module.css';

/*
 * Panel de Bodega (D39): lo pendiente del día en un vistazo, con acceso directo a cada pantalla.
 * Por recibir (importaciones), por despachar (ventas para entregar y pedidos), transferencias en
 * camino, cuarentena y locales que necesitan reposición.
 */

interface Panel {
  counts: { imports_pending: number; receipts_open: number; sales_to_dispatch: number; orders_open: number; transfers_open: number; warehouses: number; receipts_today: number; units_received_today: number };
  quarantine: { lots: number; units: number; value: number };
  imports: Array<{ id: string; bl_number: string | null; estimated_arrival: string | null; status: string; supplier: string | null; pending_units: number }>;
  orders: Array<{ id: string; fulfillment_number: string; status: string; recipient_name: string; shipping_city: string | null; created_at: string }>;
  transfers: Array<{ id: string; transfer_number: string; status: string; from_warehouse: string; to_warehouse: string; created_at: string }>;
  restock: Array<{ warehouse_id: string; warehouse: string; from_warehouse_id: string; from_warehouse: string; products: number }>;
}

const ORDER: Record<string, string> = { ready: 'Por preparar', picking: 'Preparando', picked: 'Recogido', packed: 'Listo para salir', partially_dispatched: 'Despachado en parte' };
const TRANSFER: Record<string, string> = { requested: 'Solicitada', approved: 'Aprobada', partially_shipped: 'Enviada en parte', in_transit: 'En camino', partially_received: 'Recibida en parte' };

export default function BodegaPanelPage() {
  const q = useApiQuery<Panel>('/api/bodega/panel', { staleTime: 0 });
  const d = q.data;
  const today = new Date().toISOString().slice(0, 10);

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Bodega"
        title="Panel de bodega"
        description="Lo pendiente de hoy: qué llega, qué sale, qué está en camino y qué hay que revisar."
        actions={<Button variant="secondary" icon={<RefreshCw size={16} />} loading={q.loading} onClick={() => void q.refresh()}>Actualizar</Button>}
      />
      {q.error && <p className={styles.warnBox}>{q.error.message}</p>}
      <div className={styles.kpis}>
        <Link href="/receiving" className={styles.kpi}><span>Importaciones por recibir</span><strong>{formatNumber(d?.counts.imports_pending ?? 0)}</strong></Link>
        <Link href="/receiving?tab=history" className={styles.kpi}><span>Recibido hoy</span><strong>{formatNumber(d?.counts.units_received_today ?? 0)} u.</strong><small>{formatNumber(d?.counts.receipts_today ?? 0)} recepciones</small></Link>
        <Link href="/dispatch" className={styles.kpi}><span>Por despachar</span><strong>{formatNumber((d?.counts.sales_to_dispatch ?? 0) + (d?.counts.orders_open ?? 0))}</strong><small>{formatNumber(d?.counts.sales_to_dispatch ?? 0)} ventas sin pedido · {formatNumber(d?.counts.orders_open ?? 0)} pedidos</small></Link>
        <Link href="/transfers" className={styles.kpi}><span>Transferencias en curso</span><strong>{formatNumber(d?.counts.transfers_open ?? 0)}</strong></Link>
        <Link href="/quarantine" className={styles.kpi}><span>En cuarentena</span><strong>{formatNumber(d?.quarantine.units ?? 0)} u.</strong><small>{formatMoney(d?.quarantine.value ?? 0)} a costo</small></Link>
      </div>

      {(d?.restock ?? []).length > 0 && (
        <section className={styles.card}>
          <h3><RefreshCw size={16} aria-hidden="true" /> Locales por reponer</h3>
          <ul className={styles.panelList}>
            {d!.restock.map((r) => (
              <li key={r.warehouse_id}>
                <span><strong>{r.warehouse}</strong> · {formatNumber(r.products)} productos bajo lo sugerido (desde {r.from_warehouse})</span>
                <Link href={`/transfers?restock=${r.warehouse_id}&from=${r.from_warehouse_id}`}>Reponer <ArrowRight size={13} aria-hidden="true" /></Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className={styles.columns2}>
        <section className={styles.card}>
          <h3><Ship size={16} aria-hidden="true" /> Por recibir</h3>
          {!d?.imports.length ? <p className={styles.muted}>No hay importaciones pendientes.</p> : (
            <ul className={styles.panelList}>
              {d.imports.map((i) => (
                <li key={i.id}>
                  <span><strong>{i.bl_number ? `BL ${i.bl_number}` : 'Importación'}</strong> · {i.supplier ?? '—'} · {formatNumber(i.pending_units)} u.</span>
                  {i.estimated_arrival ? (
                    <Badge tone={i.estimated_arrival.slice(0, 10) < today ? 'danger' : 'info'}>{i.estimated_arrival.slice(0, 10) < today ? 'Atrasada' : 'Llega'} {formatDate(i.estimated_arrival)}</Badge>
                  ) : <span className={styles.muted}>Sin fecha</span>}
                </li>
              ))}
            </ul>
          )}
          <Link href="/receiving" className={styles.panelMore}><PackageCheck size={14} aria-hidden="true" /> Ir a Recepción</Link>
        </section>

        <section className={styles.card}>
          <h3><Truck size={16} aria-hidden="true" /> Pedidos por despachar</h3>
          {!d?.orders.length ? <p className={styles.muted}>{d?.counts.sales_to_dispatch ? `${d.counts.sales_to_dispatch} ventas esperan que se cree su pedido.` : 'No hay pedidos en curso.'}</p> : (
            <ul className={styles.panelList}>
              {d.orders.map((o) => (
                <li key={o.id}>
                  <span><strong className={styles.mono}>{o.fulfillment_number}</strong> · {o.recipient_name}{o.shipping_city ? ` · ${o.shipping_city}` : ''}</span>
                  <Badge tone={o.status === 'packed' ? 'success' : 'warning'}>{ORDER[o.status] ?? o.status}</Badge>
                </li>
              ))}
            </ul>
          )}
          <Link href="/dispatch" className={styles.panelMore}><Truck size={14} aria-hidden="true" /> Ir a Despacho</Link>
        </section>

        <section className={styles.card}>
          <h3><ArrowRight size={16} aria-hidden="true" /> Transferencias en curso</h3>
          {!d?.transfers.length ? <p className={styles.muted}>No hay transferencias en curso.</p> : (
            <ul className={styles.panelList}>
              {d.transfers.map((t) => (
                <li key={t.id}>
                  <span><strong className={styles.mono}>{t.transfer_number}</strong> · {t.from_warehouse} → {t.to_warehouse}</span>
                  <Badge tone="info">{TRANSFER[t.status] ?? t.status}</Badge>
                </li>
              ))}
            </ul>
          )}
          <Link href="/transfers" className={styles.panelMore}><ArrowRight size={14} aria-hidden="true" /> Ir a Transferencias</Link>
        </section>

        <section className={styles.card}>
          <h3><ShieldAlert size={16} aria-hidden="true" /> Cuarentena</h3>
          <p className={styles.muted}>
            {d?.quarantine.lots
              ? `${formatNumber(d.quarantine.lots)} lotes retenidos (${formatNumber(d.quarantine.units)} u., ${formatMoney(d.quarantine.value)} a costo) esperan revisión: liberar, devolver al proveedor o dar de baja.`
              : 'No hay nada retenido.'}
          </p>
          <Link href="/quarantine" className={styles.panelMore}><ShieldAlert size={14} aria-hidden="true" /> Ir a Cuarentena</Link>
        </section>
      </div>
    </main>
  );
}
