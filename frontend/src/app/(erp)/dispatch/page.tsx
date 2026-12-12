'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Ban, FileText, Info, PackageCheck, Plus, Truck } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, PageHeader, Pagination, Tabs, Textarea, useFeedback } from '@/components/ui';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { GuideDialog, GuideView, type GuideInput } from '../_bodega/Guide';
import styles from '../_bodega/bodega.module.css';
import { useOnChange } from '@/lib/use-on-change';

/*
 * Despacho (Bodega, 2026-12-01): ventas con entrega a domicilio o a otra ciudad.
 * Venta → pedido → «Preparar» (recoge por vencimiento más próximo y empaca) → «Despachar»
 * con la guía de remisión del SRI. Del POS llegan las ventas que el cajero marcó «para entregar» (D37),
 * con la dirección que anotó; las demás se entregan en el mostrador y no pasan por aquí.
 */

interface SaleRow { sale_id: string; sale_number: string; sale_date: string; total_amount: number; customer: string; identification_number: string | null; address: string | null; city: string | null; phone: string | null; delivery_required: boolean; delivery_notes: string | null; terminal_code: string | null; lines: number; units: number }
interface OrderRow { id: string; fulfillment_number: string; status: string; priority: string; recipient_name: string; shipping_address: string | null; shipping_city: string | null; created_at: string; completed_at: string | null; sale_number: string; total_amount: number; identification_number: string | null; units: number; ready_units: number; guides: Array<{ id: string; number: string }> | null }

const STATUS: Record<string, { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }> = {
  ready: { label: 'Por preparar', tone: 'warning' },
  picking: { label: 'Preparando', tone: 'info' },
  picked: { label: 'Recogido', tone: 'info' },
  packed: { label: 'Listo para salir', tone: 'success' },
  partially_dispatched: { label: 'Despachado en parte', tone: 'info' },
  dispatched: { label: 'Despachado', tone: 'neutral' },
  cancelled: { label: 'Anulado', tone: 'danger' },
};
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
type TabId = 'sales' | 'orders' | 'done';

const UUID = /^[0-9a-f-]{36}$/i;

export default function DispatchPage() {
  return (
    <Suspense fallback={null}>
      <DispatchView />
    </Suspense>
  );
}

function DispatchView() {
  // Enlaces del buscador (D66): ?tab=orders|done&open=<pedido> muestra solo ese pedido; ?guide=<id> abre la guía.
  const params = useSearchParams();
  const router = useRouter();
  const askedTab = params.get('tab');
  const openParam = params.get('open');
  const guideParam = params.get('guide');
  const onlyId = openParam && UUID.test(openParam) ? openParam : null;
  const guideId = guideParam && UUID.test(guideParam) ? guideParam : null;
  const [tab, setTab] = useState<TabId>(askedTab === 'done' || askedTab === 'sales' ? askedTab : 'orders');
  useOnChange(askedTab, (t) => {
    if (t === 'done' || t === 'orders' || t === 'sales') setTab(t);
  });
  const clear = () => router.replace('/dispatch', { scroll: false });
  const sales = useApiQuery<SaleRow[]>('/api/bodega/dispatch/sales', { staleTime: 0 });
  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader eyebrow="Bodega" title="Despacho" description="Prepara y despacha las ventas que se entregan fuera del local, con su guía de remisión." />
      <Tabs
        value={tab}
        onChange={(t) => setTab(t as TabId)}
        label="Despacho"
        items={[
          { id: 'orders', label: 'Pedidos en curso' },
          { id: 'sales', label: `Ventas por despachar${sales.data?.length ? ` (${sales.data.length})` : ''}` },
          { id: 'done', label: 'Despachados' },
        ]}
      >
        {tab === 'sales' && <SalesTab sales={sales.data ?? []} loading={sales.loading} onCreated={() => { void sales.refresh(); setTab('orders'); }} />}
        {tab === 'orders' && <OrdersTab status="open" onlyId={onlyId} guideId={guideId} onClear={clear} />}
        {tab === 'done' && <OrdersTab status="dispatched" onlyId={onlyId} guideId={guideId} onClear={clear} />}
      </Tabs>
    </main>
  );
}

function SalesTab({ sales, loading, onCreated }: { sales: SaleRow[]; loading: boolean; onCreated: () => void }) {
  const { toast } = useFeedback();
  const [creating, setCreating] = useState<SaleRow | null>(null);
  const [address, setAddress] = useState({ shipping_address: '', shipping_city: '' });
  const [saving, setSaving] = useState(false);
  return (
    <div className={styles.tab}>
      <p className={styles.note}><Info size={15} aria-hidden="true" /><span>Ventas que el cajero marcó «para entregar» en el POS, con la dirección que anotó. Crea el pedido para prepararlas y despacharlas con guía de remisión.</span></p>
      {sales.length === 0 ? <p className={styles.emptyRow}>{loading ? 'Cargando…' : 'No hay ventas pendientes de despacho.'}</p> : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Venta</th><th>Cliente</th><th>Dirección</th><th className={styles.num}>Unidades</th><th className={styles.num}>Total</th><th /></tr></thead>
            <tbody>
              {sales.map((s) => (
                <tr key={s.sale_id}>
                  <td className={styles.mono}>{s.sale_number}<span className={styles.muted}>{formatDate(s.sale_date)}{s.terminal_code ? ` · POS ${s.terminal_code}` : ''}</span></td>
                  <td>{s.customer}<span className={styles.muted}>{s.identification_number}</span></td>
                  <td>{[s.address, s.city].filter(Boolean).join(', ') || <span className={styles.muted}>Sin dirección</span>}<span className={styles.muted}>{[s.phone, s.delivery_notes].filter(Boolean).join(' · ')}</span></td>
                  <td className={styles.num}>{formatNumber(s.units)}</td>
                  <td className={styles.num}>{formatMoney(s.total_amount)}</td>
                  <td className={styles.num}><Button size="sm" icon={<Plus size={14} />} onClick={() => { setCreating(s); setAddress({ shipping_address: s.address ?? '', shipping_city: s.city ?? '' }); }}>Crear pedido</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && (
        <Dialog
          open
          onClose={() => setCreating(null)}
          dismissible={!saving}
          title={`Pedido de despacho · ${creating.sale_number}`}
          description={`Se reservan ${creating.units} unidades en bodega para ${creating.customer}.`}
          footer={
            <>
              <Button variant="secondary" onClick={() => setCreating(null)} disabled={saving}>Cancelar</Button>
              <Button
                loading={saving}
                onClick={async () => {
                  setSaving(true);
                  try {
                    const res = await api.post<{ fulfillment_number: string }>('/api/bodega/dispatch/orders', { sale_id: creating.sale_id, ...address });
                    toast(`Pedido ${res.fulfillment_number} creado.`, 'success');
                    setCreating(null);
                    onCreated();
                  } catch (error) {
                    toast(message(error, 'No se pudo crear el pedido.'), 'error');
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                Crear pedido
              </Button>
            </>
          }
        >
          <div className={styles.grid2}>
            <Field label="Dirección de entrega"><Input value={address.shipping_address} onChange={(e) => setAddress({ ...address, shipping_address: e.target.value })} /></Field>
            <Field label="Ciudad"><Input value={address.shipping_city} onChange={(e) => setAddress({ ...address, shipping_city: e.target.value })} /></Field>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function OrdersTab({ status, onlyId, guideId, onClear }: { status: 'open' | 'dispatched'; onlyId: string | null; guideId: string | null; onClear: () => void }) {
  const { toast } = useFeedback();
  const [page, setPage] = useState(1);
  const data = useApiQuery<{ items: OrderRow[]; total: number }>(`/api/bodega/dispatch/orders${toQuery({ status, page, pageSize: 25, id: onlyId })}`, { staleTime: 0 });
  const [busy, setBusy] = useState<string | null>(null);
  const [shipping, setShipping] = useState<OrderRow | null>(null);
  const [guide, setGuide] = useState<string | null>(guideId);
  useOnChange(guideId, (id) => {
    if (id) setGuide(id);
  });
  const [cancelling, setCancelling] = useState<OrderRow | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const warehouses = useApiQuery<Array<{ id: string; operating_type: string | null; address: string | null; branch_address: string | null }>>('/api/bodega/warehouses');
  const origin = (() => {
    const w = (warehouses.data ?? []).find((x) => x.operating_type === 'principal') ?? warehouses.data?.[0];
    return w?.address || w?.branch_address || '';
  })();

  async function prepare(o: OrderRow) {
    setBusy(o.id);
    try {
      await api.post(`/api/bodega/dispatch/orders/${o.id}/prepare`, {});
      toast(`${o.fulfillment_number} preparado y empacado.`, 'success');
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo preparar el pedido.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function ship(guideInput: GuideInput) {
    if (!shipping) return;
    setBusy(shipping.id);
    try {
      const res = await api.post<{ guide_id: string; guide_number: string }>(`/api/bodega/dispatch/orders/${shipping.id}/ship`, { guide: guideInput });
      toast(`Despachado con la guía ${res.guide_number}.`, 'success');
      setShipping(null);
      setGuide(res.guide_id);
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo despachar.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  // Anular un pedido que todavía no salió (D38): libera la reserva y la venta vuelve a «Ventas por despachar».
  async function cancel() {
    if (!cancelling) return;
    setBusy(cancelling.id);
    try {
      await api.post(`/api/bodega/dispatch/orders/${cancelling.id}/cancel`, { reason: cancelReason.trim() });
      toast(`${cancelling.fulfillment_number} anulado. La venta volvió a «Ventas por despachar».`, 'success');
      setCancelling(null);
      setCancelReason('');
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo anular el pedido.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  const rows = data.data?.items ?? [];
  return (
    <div className={styles.tab}>
      {onlyId && (
        <p className={styles.notice}>
          Mostrando solo el pedido buscado. <Button size="sm" variant="ghost" onClick={onClear}>Ver todos</Button>
        </p>
      )}
      {rows.length === 0 ? <p className={styles.emptyRow}>{data.loading ? 'Cargando…' : status === 'open' ? 'No hay pedidos en curso.' : 'Aún no hay despachos.'}</p> : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Pedido</th><th>Destinatario</th><th>Entrega</th><th className={styles.num}>Unidades</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {rows.map((o) => {
                const st = STATUS[o.status] ?? { label: o.status, tone: 'neutral' as const };
                return (
                  <tr key={o.id}>
                    <td className={styles.mono}>{o.fulfillment_number}<span className={styles.muted}>Venta {o.sale_number} · {formatDate(o.created_at)}</span></td>
                    <td>{o.recipient_name}<span className={styles.muted}>{o.identification_number}</span></td>
                    <td>{[o.shipping_address, o.shipping_city].filter(Boolean).join(', ') || '—'}</td>
                    <td className={styles.num}>{formatNumber(o.units)}</td>
                    <td><Badge tone={st.tone}>{st.label}</Badge>{o.completed_at && <span className={styles.muted}>{formatDateTime(o.completed_at)}</span>}</td>
                    <td className={styles.num}>
                      <span className={styles.rowActions}>
                        {['ready', 'picking', 'picked'].includes(o.status) && <Button size="sm" variant="secondary" icon={<PackageCheck size={14} />} loading={busy === o.id} onClick={() => void prepare(o)}>Preparar</Button>}
                        {o.ready_units > 0 && <Button size="sm" icon={<Truck size={14} />} onClick={() => setShipping(o)}>Despachar</Button>}
                        {['ready', 'picking', 'picked', 'packed'].includes(o.status) && (
                          <Button size="sm" variant="ghost" icon={<Ban size={14} />} onClick={() => { setCancelling(o); setCancelReason(''); }}>Anular</Button>
                        )}
                        {(o.guides ?? []).map((g) => <Button key={g.id} size="sm" variant="ghost" icon={<FileText size={14} />} onClick={() => setGuide(g.id)}>{g.number}</Button>)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={25} total={data.data?.total ?? 0} noun="pedidos" onPage={setPage} />
      {shipping && (
        <GuideDialog
          title={`Despachar ${shipping.fulfillment_number}`}
          saving={busy === shipping.id}
          defaults={{
            reason: 'venta',
            origin_address: origin,
            destination_address: [shipping.shipping_address, shipping.shipping_city].filter(Boolean).join(', '),
            recipient_name: shipping.recipient_name,
            recipient_id: shipping.identification_number ?? '',
          }}
          onClose={() => setShipping(null)}
          onSubmit={(g) => void ship(g)}
        />
      )}
      {guide && <GuideView id={guide} onClose={() => setGuide(null)} />}
      {cancelling && (
        <Dialog
          open
          onClose={() => setCancelling(null)}
          dismissible={busy !== cancelling.id}
          title={`Anular ${cancelling.fulfillment_number}`}
          description="La mercadería reservada o recogida se libera. La venta vuelve a «Ventas por despachar»; si el cliente ya no la quiere, se anula en la caja o se registra una devolución."
          footer={
            <>
              <Button variant="secondary" onClick={() => setCancelling(null)} disabled={busy === cancelling.id}>Volver</Button>
              <Button variant="danger" loading={busy === cancelling.id} disabled={cancelReason.trim().length < 5} onClick={() => void cancel()}>Anular pedido</Button>
            </>
          }
        >
          <Field label="Motivo" required hint="Mínimo 5 caracteres.">
            <Textarea rows={2} value={cancelReason} onChange={(e) => setCancelReason(e.target.value.slice(0, 300))} placeholder="El cliente lo retira en el local, dirección equivocada…" />
          </Field>
        </Dialog>
      )}
    </div>
  );
}
