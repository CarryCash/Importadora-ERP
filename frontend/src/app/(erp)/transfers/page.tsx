'use client';

import { useState } from 'react';
import { ArrowRight, FileText, PackageCheck, Plus, Search, Trash2, Truck } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, PageHeader, Pagination, Select, useFeedback } from '@/components/ui';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatNumber } from '@/lib/format';
import { GuideDialog, GuideView, type GuideInput } from '../_bodega/Guide';
import styles from '../_bodega/bodega.module.css';

/*
 * Transferencias entre bodegas (Bodega, 2026-12-01): se piden, salen con guía de remisión
 * (motivo «transferencia entre establecimientos») y se reciben en destino; lo dañado va a cuarentena.
 */

interface Warehouse { id: string; name: string; code: string; operating_type: string | null; address: string | null; branch_address: string | null; is_active: boolean }
interface TransferRow { id: string; transfer_number: string; status: string; reason: string | null; created_at: string; from_warehouse: string; to_warehouse: string; from_address: string | null; to_address: string | null; units: number; in_transit: number; guides: Array<{ id: string; number: string }> | null }
interface StockLine { inventory_id: string; product: string; sku: string | null; batch_number: string; quantity: number; stock_status: string; location: string }
interface TransferDetail { items: Array<{ id: string; product_name: string; sku: string | null; batch_number: string; pending_receive_quantity: number }> }

const STATUS: Record<string, { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }> = {
  requested: { label: 'Solicitada', tone: 'warning' },
  approved: { label: 'Aprobada', tone: 'info' },
  partially_shipped: { label: 'Enviada en parte', tone: 'info' },
  in_transit: { label: 'En camino', tone: 'info' },
  partially_received: { label: 'Recibida en parte', tone: 'warning' },
  received: { label: 'Recibida', tone: 'success' },
  cancelled: { label: 'Anulada', tone: 'danger' },
};
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

export default function TransfersPage() {
  const { toast } = useFeedback();
  const [status, setStatus] = useState('open');
  const [page, setPage] = useState(1);
  const data = useApiQuery<{ items: TransferRow[]; total: number }>(`/api/bodega/transfers${toQuery({ status, page, pageSize: 25 })}`, { staleTime: 0 });
  const warehouses = useApiQuery<Warehouse[]>('/api/bodega/warehouses');
  const active = (warehouses.data ?? []).filter((w) => w.is_active);
  const [creating, setCreating] = useState(false);
  const [shipping, setShipping] = useState<TransferRow | null>(null);
  const [receiving, setReceiving] = useState<TransferRow | null>(null);
  const [guide, setGuide] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const addressOf = (name: string) => {
    const w = active.find((x) => x.name === name);
    return w?.address || w?.branch_address || '';
  };

  async function ship(g: GuideInput) {
    if (!shipping) return;
    setBusy(true);
    try {
      const res = await api.post<{ guide_id: string; guide_number: string }>(`/api/bodega/transfers/${shipping.id}/ship`, { guide: g });
      toast(`Transferencia en camino con la guía ${res.guide_number}.`, 'success');
      setShipping(null);
      setGuide(res.guide_id);
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo despachar.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const rows = data.data?.items ?? [];
  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Bodega"
        title="Transferencias"
        description="Mueve mercadería entre bodegas o locales con su guía de remisión."
        actions={<Button icon={<Plus size={16} />} onClick={() => setCreating(true)}>Nueva transferencia</Button>}
      />
      <div className={styles.filters}>
        <Field label="Mostrar">
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="open">En curso</option>
            <option value="closed">Recibidas o anuladas</option>
            <option value="all">Todas</option>
          </Select>
        </Field>
      </div>
      {rows.length === 0 ? <p className={styles.emptyRow}>{data.loading ? 'Cargando…' : 'Sin transferencias.'}</p> : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Transferencia</th><th>Ruta</th><th className={styles.num}>Unidades</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {rows.map((t) => {
                const st = STATUS[t.status] ?? { label: t.status, tone: 'neutral' as const };
                return (
                  <tr key={t.id}>
                    <td className={styles.mono}>{t.transfer_number}<span className={styles.muted}>{formatDate(t.created_at)}{t.reason ? ` · ${t.reason}` : ''}</span></td>
                    <td>{t.from_warehouse} <ArrowRight size={12} aria-label="a" /> {t.to_warehouse}</td>
                    <td className={styles.num}>{formatNumber(t.units)}{t.in_transit > 0 && <span className={styles.muted}>{formatNumber(t.in_transit)} en camino</span>}</td>
                    <td><Badge tone={st.tone}>{st.label}</Badge></td>
                    <td className={styles.num}>
                      <span className={styles.rowActions}>
                        {['requested', 'approved', 'partially_shipped'].includes(t.status) && <Button size="sm" icon={<Truck size={14} />} onClick={() => setShipping(t)}>Despachar</Button>}
                        {t.in_transit > 0 && <Button size="sm" variant="secondary" icon={<PackageCheck size={14} />} onClick={() => setReceiving(t)}>Recibir</Button>}
                        {(t.guides ?? []).map((g) => <Button key={g.id} size="sm" variant="ghost" icon={<FileText size={14} />} onClick={() => setGuide(g.id)}>{g.number}</Button>)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={25} total={data.data?.total ?? 0} noun="transferencias" onPage={setPage} />

      {creating && <CreateDialog warehouses={active} onClose={() => setCreating(false)} onDone={() => { setCreating(false); void data.refresh(); }} />}
      {shipping && (
        <GuideDialog
          title={`Despachar ${shipping.transfer_number}`}
          fixedReason="transferencia"
          saving={busy}
          defaults={{ origin_address: shipping.from_address || addressOf(shipping.from_warehouse), destination_address: shipping.to_address || addressOf(shipping.to_warehouse), recipient_name: shipping.to_warehouse }}
          onClose={() => setShipping(null)}
          onSubmit={(g) => void ship(g)}
        />
      )}
      {receiving && <ReceiveDialog transfer={receiving} onClose={() => setReceiving(null)} onDone={() => { setReceiving(null); void data.refresh(); }} />}
      {guide && <GuideView id={guide} onClose={() => setGuide(null)} />}
    </main>
  );
}

function CreateDialog({ warehouses, onClose, onDone }: { warehouses: Warehouse[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const [from, setFrom] = useState(warehouses.find((w) => w.operating_type === 'principal')?.id ?? '');
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('Reposición de local');
  const [search, setSearch] = useState('');
  const [lines, setLines] = useState<Array<StockLine & { qty: string }>>([]);
  const [saving, setSaving] = useState(false);
  const stock = useApiQuery<{ items: StockLine[] }>(from && search.trim().length >= 2 ? `/api/bodega/warehouses/${from}/stock${toQuery({ search: search.trim(), pageSize: 20 })}` : null);

  async function save() {
    setSaving(true);
    try {
      const res = await api.post<{ transfer_number: string }>('/api/bodega/transfers', { from_warehouse_id: from, to_warehouse_id: to, reason, items: lines.map((l) => ({ inventory_id: l.inventory_id, quantity: Number(l.qty) })) });
      toast(`Transferencia ${res.transfer_number} creada: la mercadería queda reservada hasta despacharla.`, 'success');
      onDone();
    } catch (error) {
      toast(message(error, 'No se pudo crear la transferencia.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title="Nueva transferencia"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!from || !to || from === to || !lines.length || lines.some((l) => !(Number(l.qty) > 0) || Number(l.qty) > l.quantity)} onClick={() => void save()}>Crear transferencia</Button>
        </>
      }
    >
      <div className={styles.tab}>
        <div className={styles.grid3}>
          <Field label="Desde">
            <Select value={from} onChange={(e) => { setFrom(e.target.value); setLines([]); }}>
              <option value="">Elige…</option>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
          <Field label="Hacia">
            <Select value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">Elige…</option>
              {warehouses.filter((w) => w.id !== from).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
          <Field label="Motivo"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </div>
        {from && (
          <>
            <div className={styles.searchBox}>
              <Search size={16} aria-hidden="true" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Busca el producto en la bodega de origen" />
            </div>
            {search.trim().length >= 2 && (
              <ul className={styles.results}>
                {(stock.data?.items ?? []).filter((s) => s.stock_status === 'available' && !lines.some((l) => l.inventory_id === s.inventory_id)).map((s) => (
                  <li key={s.inventory_id}><button type="button" onClick={() => { setLines((c) => [...c, { ...s, qty: '' }]); setSearch(''); }}>{s.product}<span>{s.sku} · lote {s.batch_number} · {s.location} · {formatNumber(s.quantity)} u.</span></button></li>
                ))}
                {stock.data && !stock.data.items.length && <li className={styles.muted}>Sin stock disponible con ese nombre.</li>}
              </ul>
            )}
          </>
        )}
        {lines.length > 0 && (
          <table className={styles.table}>
            <thead><tr><th>Producto</th><th>Lote / ubicación</th><th className={styles.num}>Disponible</th><th className={styles.num}>Enviar</th><th /></tr></thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.inventory_id}>
                  <td><strong>{l.product}</strong><span className={styles.muted}>{l.sku}</span></td>
                  <td>{l.batch_number}<span className={styles.muted}>{l.location}</span></td>
                  <td className={styles.num}>{formatNumber(l.quantity)}</td>
                  <td className={styles.num}><input className={styles.cellInput} inputMode="numeric" aria-label="Cantidad a enviar" value={l.qty} onChange={(e) => setLines((c) => c.map((x) => (x.inventory_id === l.inventory_id ? { ...x, qty: e.target.value.replace(/\D/g, '') } : x)))} /></td>
                  <td className={styles.num}><Button variant="ghost" size="sm" aria-label="Quitar" icon={<Trash2 size={14} />} onClick={() => setLines((c) => c.filter((x) => x.inventory_id !== l.inventory_id))} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Dialog>
  );
}

function ReceiveDialog({ transfer, onClose, onDone }: { transfer: TransferRow; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const detail = useApiQuery<TransferDetail>(`/api/bodega/transfers/${transfer.id}`, { staleTime: 0 });
  const [values, setValues] = useState<Record<string, { received: string; damaged: string }>>({});
  const [saving, setSaving] = useState(false);
  const items = (detail.data?.items ?? []).filter((i) => Number(i.pending_receive_quantity) > 0);
  const v = (id: string, pending: number) => values[id] ?? { received: String(pending), damaged: '0' };

  async function save() {
    setSaving(true);
    try {
      await api.post(`/api/bodega/transfers/${transfer.id}/receive`, {
        items: items.map((i) => {
          const x = v(i.id, Number(i.pending_receive_quantity));
          const received = Number(x.received) || 0;
          const damaged = Number(x.damaged) || 0;
          return { transfer_item_id: i.id, received_quantity: received, damaged_quantity: damaged, lost_quantity: Math.max(0, Number(i.pending_receive_quantity) - received - damaged) };
        }),
      });
      toast('Transferencia recibida.', 'success');
      onDone();
    } catch (error) {
      toast(message(error, 'No se pudo recibir.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={`Recibir ${transfer.transfer_number} en ${transfer.to_warehouse}`}
      description="Lo que no llegue ni venga dañado se registra como perdido en el traslado."
      footer={<><Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button><Button loading={saving} disabled={!items.length} onClick={() => void save()}>Confirmar recepción</Button></>}
    >
      {!detail.data ? <p className={styles.muted}>Cargando…</p> : (
        <table className={styles.table}>
          <thead><tr><th>Producto</th><th className={styles.num}>En camino</th><th className={styles.num}>Llegó bien</th><th className={styles.num}>Dañado</th><th className={styles.num}>Perdido</th></tr></thead>
          <tbody>
            {items.map((i) => {
              const pending = Number(i.pending_receive_quantity);
              const x = v(i.id, pending);
              const lost = pending - (Number(x.received) || 0) - (Number(x.damaged) || 0);
              return (
                <tr key={i.id}>
                  <td><strong>{i.product_name}</strong><span className={styles.muted}>{i.sku} · lote {i.batch_number}</span></td>
                  <td className={styles.num}>{formatNumber(pending)}</td>
                  <td className={styles.num}><input className={styles.cellInput} inputMode="numeric" aria-label="Llegó bien" value={x.received} onChange={(e) => setValues((c) => ({ ...c, [i.id]: { ...x, received: e.target.value.replace(/\D/g, '') } }))} /></td>
                  <td className={styles.num}><input className={styles.cellInput} inputMode="numeric" aria-label="Dañado" value={x.damaged} onChange={(e) => setValues((c) => ({ ...c, [i.id]: { ...x, damaged: e.target.value.replace(/\D/g, '') } }))} /></td>
                  <td className={`${styles.num} ${lost < 0 ? styles.bad : lost > 0 ? styles.warnText : ''}`}>{lost < 0 ? 'Revisa' : formatNumber(lost)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Dialog>
  );
}
