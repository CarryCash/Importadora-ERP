'use client';

import { useState } from 'react';
import { Ban, Check, Plus, Save } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, Skeleton, Tabs, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { CONDITION_LABELS, type PosReason, type ServerHeldSale } from '@/app/(pos)/pos/pos-api';
import styles from './cash-registers.module.css';

/*
 * Ventas en espera, devoluciones y anulaciones del POS (D53), vista del ERP:
 *   - Anulaciones: bandeja de solicitudes de los cajeros; un supervisor aprueba (anula la venta) o rechaza.
 *   - Devoluciones e historial de ventas en espera por fechas.
 * Nada se borra: todo queda con quién lo pidió, quién lo aprobó y por qué.
 */

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

const localDay = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

interface VoidRequest {
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  reason: string;
  card_reversal_reference: string | null;
  requested_at: string;
  decided_at: string | null;
  decision_notes: string | null;
  sale_id: string;
  sale_number: string;
  total: number;
  customer_name: string | null;
  requested_by_name: string | null;
  decided_by_name: string | null;
  terminal_code: string | null;
  session_status: string | null;
  has_card: boolean;
}

interface ReturnRow {
  id: string;
  return_number: string;
  created_at: string;
  refund_amount: number;
  refund_method: string;
  refund_reference: string | null;
  reason: string;
  requires_electronic_credit_note: boolean;
  sale_number: string;
  customer_name: string | null;
  created_by_name: string | null;
  authorized_by_name: string | null;
  conditions: string | null;
}

const REQUEST_STATUS: Record<VoidRequest['status'], { label: string; tone: 'warning' | 'success' | 'neutral' | 'danger' }> = {
  pending: { label: 'Pendiente', tone: 'warning' },
  approved: { label: 'Aprobada', tone: 'success' },
  rejected: { label: 'Rechazada', tone: 'danger' },
  cancelled: { label: 'Reemplazada', tone: 'neutral' },
};

const HELD_STATUS: Record<ServerHeldSale['status'], { label: string; tone: 'warning' | 'success' | 'neutral' | 'danger' | 'info' }> = {
  held: { label: 'En espera', tone: 'info' },
  resumed: { label: 'En atención', tone: 'warning' },
  sold: { label: 'Cobrada', tone: 'success' },
  discarded: { label: 'Descartada', tone: 'neutral' },
  expired: { label: 'Vencida', tone: 'danger' },
};

const REFUND_LABELS: Record<string, string> = { cash: 'Efectivo', credit_note: 'Nota de crédito', receivable: 'Baja de deuda', card: 'Reverso tarjeta', transfer: 'Transferencia' };

export function HoldsVoidsTab({ canVoid }: { canVoid: boolean }) {
  const [view, setView] = useState('voids');
  const views = [
    { id: 'voids', label: 'Anulaciones' },
    { id: 'returns', label: 'Devoluciones' },
    { id: 'held', label: 'Ventas en espera' },
    { id: 'shortages', label: 'Ventas sin stock' },
  ];
  return (
    <Tabs items={views} value={view} onChange={setView} label="Esperas, devoluciones y anulaciones">
      {view === 'voids' && <VoidsView canVoid={canVoid} />}
      {view === 'returns' && <ReturnsView />}
      {view === 'held' && <HeldView />}
      {view === 'shortages' && <ShortagesView />}
    </Tabs>
  );
}

function DateFilters({ from, to, onFrom, onTo }: { from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void }) {
  return (
    <div className={styles.filters}>
      <Field label="Desde"><Input type="date" value={from} onChange={(e) => onFrom(e.target.value)} /></Field>
      <Field label="Hasta"><Input type="date" value={to} onChange={(e) => onTo(e.target.value)} /></Field>
    </div>
  );
}

function VoidsView({ canVoid }: { canVoid: boolean }) {
  const { toast } = useFeedback();
  const [status, setStatus] = useState('pending');
  const list = useApiQuery<VoidRequest[]>(canVoid ? `/api/pos/void-requests?status=${status}` : null, { staleTime: 0 });
  const [deciding, setDeciding] = useState<{ row: VoidRequest; approve: boolean } | null>(null);
  const [notes, setNotes] = useState('');
  const [reversal, setReversal] = useState('');
  const [saving, setSaving] = useState(false);

  if (!canVoid) return <p className={styles.muted}>Solo quien tiene el permiso «Anular ventas» ve y resuelve las solicitudes de anulación.</p>;

  function open(row: VoidRequest, approve: boolean) {
    setDeciding({ row, approve });
    setNotes('');
    setReversal(row.card_reversal_reference ?? '');
  }

  async function decide() {
    if (!deciding) return;
    setSaving(true);
    try {
      if (deciding.approve) {
        await api.post(`/api/pos/void-requests/${deciding.row.id}/approve`, { notes: notes.trim() || undefined, card_reversal_reference: reversal.trim() || undefined });
        toast(`Venta ${deciding.row.sale_number} anulada.`, 'success');
      } else {
        await api.post(`/api/pos/void-requests/${deciding.row.id}/reject`, { notes: notes.trim() });
        toast('Solicitud rechazada.', 'success');
      }
      setDeciding(null);
      await list.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo resolver la solicitud.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  const rows = list.data ?? [];
  const approve = deciding?.approve;
  const needsReversal = Boolean(approve && deciding?.row.has_card);
  const valid = approve ? !needsReversal || reversal.trim().length > 0 : notes.trim().length >= 3;

  return (
    <div className={styles.stack}>
      <div className={styles.filters}>
        <Field label="Estado">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="pending">Pendientes</option>
            <option value="approved">Aprobadas</option>
            <option value="rejected">Rechazadas</option>
            <option value="all">Todas</option>
          </Select>
        </Field>
      </div>
      {list.loading && <Skeleton height={160} />}
      {list.error && <p className={styles.error}>{list.error.message}</p>}
      {list.data && rows.length === 0 && <p className={styles.muted}>No hay solicitudes {status === 'pending' ? 'pendientes' : 'en este estado'}.</p>}
      {rows.length > 0 && (
        <div className={styles.tableWrap}>
          <table className={styles.reportTable}>
            <thead>
              <tr><th>Venta</th><th>Cliente</th><th className={styles.num}>Total</th><th>Motivo</th><th>Pidió</th><th>Estado</th><th>Resolvió</th><th aria-label="Acciones" /></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.sale_number}<br /><small>{r.terminal_code ?? ''}{r.has_card ? ' · tarjeta' : ''}</small></td>
                  <td>{r.customer_name ?? 'Consumidor final'}</td>
                  <td className={styles.num}>{formatMoney(r.total)}</td>
                  <td>{r.reason}{r.card_reversal_reference ? <><br /><small>Reverso: {r.card_reversal_reference}</small></> : null}</td>
                  <td>{r.requested_by_name ?? '—'}<br /><small>{formatDateTime(r.requested_at)}</small></td>
                  <td><Badge tone={REQUEST_STATUS[r.status].tone}>{REQUEST_STATUS[r.status].label}</Badge></td>
                  <td>
                    {r.decided_by_name ?? '—'}
                    {r.decided_at && <><br /><small>{formatDateTime(r.decided_at)}</small></>}
                    {r.decision_notes && <><br /><small>{r.decision_notes}</small></>}
                  </td>
                  <td>
                    {r.status === 'pending' && (
                      <div className={styles.cardActions}>
                        <Button size="sm" variant="danger" icon={<Ban size={14} />} disabled={r.session_status !== 'open'} onClick={() => open(r, true)}>
                          Aprobar y anular
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => open(r, false)}>Rechazar</Button>
                        {r.session_status !== 'open' && <small className={styles.muted}>La caja ya cerró: corresponde una devolución.</small>}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {deciding && (
        <Dialog
          open
          onClose={() => setDeciding(null)}
          dismissible={!saving}
          title={approve ? `Anular ${deciding.row.sale_number}` : `Rechazar la anulación de ${deciding.row.sale_number}`}
          description={approve ? 'La venta queda «Anulada» (no se borra): vuelve el stock y sale del efectivo esperado de su caja.' : 'El cajero verá el motivo del rechazo en su caja.'}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeciding(null)} disabled={saving}>Volver</Button>
              <Button variant={approve ? 'danger' : 'primary'} icon={approve ? <Ban size={16} /> : <Check size={16} />} loading={saving} disabled={!valid} onClick={() => void decide()}>
                {approve ? 'Anular venta' : 'Rechazar'}
              </Button>
            </>
          }
        >
          <div className={styles.stack}>
            <p className={styles.muted}>Motivo del cajero: {deciding.row.reason}</p>
            {needsReversal && (
              <Field label="Referencia del reverso en el datáfono" required>
                <Input value={reversal} onChange={(e) => setReversal(e.target.value.slice(0, 100))} />
              </Field>
            )}
            <Field label={approve ? 'Nota (opcional)' : 'Motivo del rechazo'} required={!approve}>
              <Input value={notes} onChange={(e) => setNotes(e.target.value.slice(0, 300))} data-autofocus />
            </Field>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function ReturnsView() {
  const [from, setFrom] = useState(localDay());
  const [to, setTo] = useState(localDay());
  const list = useApiQuery<ReturnRow[]>(`/api/pos/returns/history?from=${from}&to=${to}`, { staleTime: 0 });
  const rows = list.data ?? [];
  return (
    <div className={styles.stack}>
      <DateFilters from={from} to={to} onFrom={setFrom} onTo={setTo} />
      {list.loading && <Skeleton height={160} />}
      {list.error && <p className={styles.error}>{list.error.message}</p>}
      {list.data && rows.length === 0 && <p className={styles.muted}>Sin devoluciones en estas fechas.</p>}
      {rows.length > 0 && (
        <div className={styles.tableWrap}>
          <table className={styles.reportTable}>
            <thead>
              <tr><th>Devolución</th><th>Venta</th><th>Cliente</th><th>Motivo</th><th>Estado del producto</th><th>Reembolso</th><th className={styles.num}>Monto</th><th>Registró / autorizó</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.return_number}<br /><small>{formatDateTime(r.created_at)}</small></td>
                  <td>{r.sale_number}</td>
                  <td>{r.customer_name ?? 'Consumidor final'}</td>
                  <td>{r.reason}</td>
                  <td>{(r.conditions ?? '').split(',').filter(Boolean).map((c) => (CONDITION_LABELS[c] ?? c).replace(/ \(.*\)$/, '')).join(', ') || '—'}</td>
                  <td>
                    {REFUND_LABELS[r.refund_method] ?? r.refund_method}
                    {r.refund_reference && <><br /><small>{r.refund_reference}</small></>}
                    {r.requires_electronic_credit_note && <><br /><Badge tone="warning">Requiere NC electrónica</Badge></>}
                  </td>
                  <td className={styles.num}>{formatMoney(r.refund_amount)}</td>
                  <td>{r.created_by_name ?? '—'}{r.authorized_by_name ? ` / ${r.authorized_by_name}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function HeldView() {
  const [from, setFrom] = useState(localDay());
  const [to, setTo] = useState(localDay());
  const list = useApiQuery<ServerHeldSale[]>(`/api/pos/held-sales/history?from=${from}&to=${to}`, { staleTime: 0 });
  const rows = list.data ?? [];
  return (
    <div className={styles.stack}>
      <DateFilters from={from} to={to} onFrom={setFrom} onTo={setTo} />
      {list.loading && <Skeleton height={160} />}
      {list.error && <p className={styles.error}>{list.error.message}</p>}
      {list.data && rows.length === 0 && <p className={styles.muted}>Sin ventas en espera en estas fechas.</p>}
      {rows.length > 0 && (
        <div className={styles.tableWrap}>
          <table className={styles.reportTable}>
            <thead>
              <tr><th>Número</th><th>Cliente</th><th className={styles.num}>Total estimado</th><th>Suspendió</th><th>Vence</th><th>Estado</th><th>Cierre</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.hold_number}{r.terminal_code ? <><br /><small>{r.terminal_code}</small></> : null}{r.notes ? <><br /><small>{r.notes}</small></> : null}</td>
                  <td>{r.customer_name ?? 'Consumidor final'}</td>
                  <td className={styles.num}>{formatMoney(r.estimated_total)}</td>
                  <td>{r.held_by_name ?? '—'}<br /><small>{formatDateTime(r.held_at)}</small></td>
                  <td>{formatDateTime(r.expires_at)}</td>
                  <td>
                    <Badge tone={HELD_STATUS[r.status].tone}>{HELD_STATUS[r.status].label}</Badge>
                    {r.status === 'resumed' && r.resumed_by_name && <><br /><small>{r.resumed_by_name}</small></>}
                  </td>
                  <td>
                    {r.sale_number ? `Venta ${r.sale_number}` : r.close_reason ?? '—'}
                    {r.closed_by_name && <><br /><small>{r.closed_by_name}</small></>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ─── Ventas sin stock (D54) ─────────────────────────────────────────────── */

interface Shortage {
  id: string;
  status: 'pending' | 'regularized' | 'cancelled';
  quantity: number;
  created_at: string;
  regularized_at: string | null;
  notes: string | null;
  sale_number: string;
  product_id: string;
  product: string;
  sku: string | null;
  measure_unit: string | null;
  branch: string;
  created_by_name: string | null;
  regularized_by_name: string | null;
  available: number;
}

const SHORTAGE_STATUS: Record<Shortage['status'], { label: string; tone: 'warning' | 'success' | 'neutral' }> = {
  pending: { label: 'Pendiente', tone: 'warning' },
  regularized: { label: 'Regularizada', tone: 'success' },
  cancelled: { label: 'Anulada', tone: 'neutral' },
};

/**
 * Lo que la caja vendió sin stock (si la empresa lo permite): cuando llega la mercadería, bodega la
 * regulariza y el sistema la descuenta del stock (lotes por vencimiento). Anular o devolver la venta
 * cancela o reduce lo pendiente.
 */
function ShortagesView() {
  const { toast, confirm } = useFeedback();
  const [status, setStatus] = useState('pending');
  const list = useApiQuery<Shortage[]>(`/api/pos/stock-shortages?status=${status}`, { staleTime: 0 });
  const [busy, setBusy] = useState<string | null>(null);
  const rows = list.data ?? [];

  async function regularize(row: Shortage) {
    const unit = row.measure_unit && row.measure_unit !== 'u' ? row.measure_unit : 'u.';
    if (!(await confirm({ title: 'Regularizar', message: `Se descuentan ${formatNumber(row.quantity)} ${unit} de ${row.product} del stock de ${row.branch} (venta ${row.sale_number}).`, confirmLabel: 'Descontar del stock' }))) return;
    setBusy(row.id);
    try {
      await api.post(`/api/pos/stock-shortages/${row.id}/regularize`, {});
      toast('Regularizada: el stock ya se descontó.', 'success');
      void list.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo regularizar.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={styles.stack}>
      <p className={styles.muted}>
        Lo que la caja vendió sin stock (Parámetros → «Vender sin stock»). Cuando llegue la mercadería, regularízalo para descontarlo del stock.
      </p>
      <Field label="Estado">
        <Select value={status} onChange={(e) => setStatus(e.target.value)} style={{ maxWidth: 240 }}>
          <option value="pending">Pendientes</option>
          <option value="regularized">Regularizadas</option>
          <option value="cancelled">Anuladas</option>
          <option value="all">Todas</option>
        </Select>
      </Field>
      {list.loading && <Skeleton height={160} />}
      {list.error && <p className={styles.error}>{list.error.message}</p>}
      {list.data && rows.length === 0 && <p className={styles.muted}>No hay ventas sin stock {status === 'pending' ? 'pendientes' : 'en este estado'}.</p>}
      {rows.length > 0 && (
        <div className={styles.tableWrap}>
          <table className={styles.reportTable}>
            <thead>
              <tr><th>Producto</th><th>Venta</th><th className={styles.num}>Faltó</th><th className={styles.num}>Hay hoy</th><th>Estado</th><th aria-label="Acciones" /></tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const unit = r.measure_unit && r.measure_unit !== 'u' ? ` ${r.measure_unit}` : '';
                return (
                  <tr key={r.id}>
                    <td>{r.product}{r.sku ? <><br /><small>{r.sku}</small></> : null}</td>
                    <td>{r.sale_number}<br /><small>{r.branch} · {formatDateTime(r.created_at)}{r.created_by_name ? ` · ${r.created_by_name}` : ''}</small></td>
                    <td className={styles.num}>{formatNumber(r.quantity)}{unit}</td>
                    <td className={styles.num}>{formatNumber(r.available)}{unit}</td>
                    <td>
                      <Badge tone={SHORTAGE_STATUS[r.status].tone}>{SHORTAGE_STATUS[r.status].label}</Badge>
                      {r.regularized_by_name && <><br /><small>{r.regularized_by_name} · {r.regularized_at ? formatDateTime(r.regularized_at) : ''}</small></>}
                      {r.notes && <><br /><small>{r.notes}</small></>}
                    </td>
                    <td>
                      {r.status === 'pending' && (
                        <Button size="sm" variant="secondary" icon={<Check size={14} />} loading={busy === r.id} disabled={r.available < r.quantity} title={r.available < r.quantity ? 'Aún no llega suficiente mercadería' : undefined} onClick={() => void regularize(r)}>
                          Regularizar
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ─── Catálogo de motivos (Parámetros) ───────────────────────────────────── */

export function ReasonsEditor() {
  const { toast } = useFeedback();
  const [kind, setKind] = useState<'return' | 'void'>('return');
  const list = useApiQuery<PosReason[]>(`/api/pos/reasons?kind=${kind}&all=true`, { staleTime: 0 });
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);

  async function add() {
    if (label.trim().length < 3) return;
    setSaving(true);
    try {
      await api.post('/api/pos/reasons', { kind, label: label.trim() });
      setLabel('');
      await list.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo guardar el motivo.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function patch(reason: PosReason, body: Partial<PosReason>) {
    try {
      await api.patch(`/api/pos/reasons/${reason.id}`, body);
      await list.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo actualizar el motivo.'), 'error');
    }
  }

  return (
    <div className={styles.stack}>
      <div>
        <h3>Motivos de devolución y anulación</h3>
        <p className={styles.muted}>Aparecen en la caja para elegir; el cajero puede agregar detalle. Los desactivados no se muestran pero se conservan en el historial.</p>
      </div>
      <div className={styles.filters}>
        <Field label="Tipo">
          <Select value={kind} onChange={(e) => setKind(e.target.value as 'return' | 'void')}>
            <option value="return">Devoluciones</option>
            <option value="void">Anulaciones</option>
          </Select>
        </Field>
        <Field label="Nuevo motivo">
          <Input value={label} onChange={(e) => setLabel(e.target.value.slice(0, 120))} onKeyDown={(e) => e.key === 'Enter' && void add()} />
        </Field>
        <Button variant="secondary" icon={<Plus size={16} />} loading={saving} disabled={label.trim().length < 3} onClick={() => void add()}>Agregar</Button>
      </div>
      {list.loading && <Skeleton height={120} />}
      {list.error && <p className={styles.error}>{list.error.message}</p>}
      {list.data && (
        <div className={styles.tableWrap}>
          <table className={styles.reportTable}>
            <thead><tr><th>Motivo</th><th>Estado</th><th aria-label="Acciones" /></tr></thead>
            <tbody>
              {list.data.map((r) => (
                <ReasonRow key={r.id} reason={r} onSave={(body) => void patch(r, body)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ReasonRow({ reason, onSave }: { reason: PosReason; onSave: (body: Partial<PosReason>) => void }) {
  const [label, setLabel] = useState(reason.label);
  const changed = label.trim() !== reason.label && label.trim().length >= 3;
  return (
    <tr>
      <td><Input aria-label="Motivo" value={label} onChange={(e) => setLabel(e.target.value.slice(0, 120))} /></td>
      <td><Badge tone={reason.is_active ? 'success' : 'neutral'}>{reason.is_active ? 'Activo' : 'Inactivo'}</Badge></td>
      <td>
        <div className={styles.cardActions}>
          {changed && <Button size="sm" variant="secondary" icon={<Save size={14} />} onClick={() => onSave({ label: label.trim() })}>Guardar</Button>}
          <Button size="sm" variant="ghost" onClick={() => onSave({ is_active: !reason.is_active })}>{reason.is_active ? 'Desactivar' : 'Activar'}</Button>
        </div>
      </td>
    </tr>
  );
}
