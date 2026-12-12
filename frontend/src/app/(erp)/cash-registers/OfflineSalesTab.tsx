'use client';

import { useState } from 'react';
import { Ban, Check, RotateCcw } from 'lucide-react';
import { Badge, Button, DataTable, Dialog, Field, Input, Select, Skeleton, useFeedback, type Column } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { PAYMENT_LABELS, type PaymentMethod } from '@/app/(pos)/pos/pos-api';
import styles from './cash-registers.module.css';

/*
 * Ventas hechas sin conexión (D61), vista del ERP. Cada caja las envía al volver la conexión:
 *   - Registrada: entró sin observaciones.
 *   - Por revisar: entró, pero la caja no pudo validar algo (precio distinto del actual, descuento sobre
 *     el límite, sin stock, bajo costo…). Se revisa y se marca «Revisada».
 *   - No registrada: no pudo entrar (producto archivado, referencia de pago repetida, caja ajena…).
 *     Se corrige la causa y se registra desde aquí, o se descarta con el motivo. Nada se borra.
 */

type Status = 'synced' | 'review' | 'reviewed' | 'failed' | 'discarded';

interface OfflineRow {
  id: string;
  offline_number: string;
  status: Status;
  sold_at: string;
  received_at: string;
  charged_total: number;
  issues: string[];
  error: string | null;
  resolution_note: string | null;
  resolved_at: string | null;
  resolved_by_name: string | null;
  attempts: number;
  sale_id: string | null;
  sale_number: string | null;
  total_amount: number | null;
  session_status: 'open' | 'closed' | null;
  cashier_name: string | null;
  terminal_code: string | null;
  branch_name: string | null;
}

interface OfflineDetail {
  id: string;
  items: Array<{ name: string; sku: string | null; quantity: number; unit_price: number; discount: number }>;
  payments: Array<{ method: PaymentMethod; amount: number; reference: string | null }>;
}

const STATUS: Record<Status, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' | 'info' }> = {
  synced: { label: 'Registrada', tone: 'success' },
  review: { label: 'Por revisar', tone: 'warning' },
  reviewed: { label: 'Revisada', tone: 'info' },
  failed: { label: 'No registrada', tone: 'danger' },
  discarded: { label: 'Descartada', tone: 'neutral' },
};

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

export function OfflineSalesTab({ canManage }: { canManage: boolean }) {
  const { toast } = useFeedback();
  const [status, setStatus] = useState('pending');
  const data = useApiQuery<{ rows: OfflineRow[]; counts: Partial<Record<Status, number>> }>(`/api/pos/offline/sales?status=${status}`, { staleTime: 0 });
  const [open, setOpen] = useState<OfflineRow | null>(null);
  const counts = data.data?.counts ?? {};

  const columns: Column<OfflineRow>[] = [
    {
      key: 'offline_number',
      header: 'Venta sin conexión',
      sortValue: (r) => r.sold_at,
      render: (r) => (
        <span>
          <strong>{r.offline_number}</strong>
          <span className={styles.muted}>{formatDateTime(r.sold_at)}</span>
        </span>
      ),
    },
    { key: 'cashier', header: 'Caja y cajero', render: (r) => [r.terminal_code, r.cashier_name, r.branch_name].filter(Boolean).join(' · ') || '—' },
    { key: 'charged_total', header: 'Cobrado', align: 'right', sortValue: (r) => r.charged_total, render: (r) => formatMoney(r.charged_total) },
    { key: 'sale', header: 'Venta registrada', render: (r) => (r.sale_number ? `${r.sale_number} · ${formatMoney(r.total_amount ?? 0)}` : '—') },
    {
      key: 'status',
      header: 'Estado',
      render: (r) => (
        <span>
          <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
          {r.status === 'failed' && r.error && <span className={styles.muted}>{r.error}</span>}
          {(r.status === 'review' || r.status === 'reviewed') && r.issues.length > 0 && <span className={styles.muted}>{r.issues.length} observación{r.issues.length === 1 ? '' : 'es'}</span>}
        </span>
      ),
    },
    { key: 'actions', header: '', render: (r) => <Button variant="ghost" size="sm" onClick={() => setOpen(r)}>Ver</Button> },
  ];

  return (
    <div className={styles.stack}>
      <p className={styles.hint}>
        Cuando una caja pierde la conexión sigue vendiendo con el catálogo guardado y envía las ventas al volver. Aquí se revisan las que llegaron con
        observaciones y las que no se pudieron registrar.
      </p>
      <div className={styles.filters}>
        <Field label="Mostrar">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="pending">Pendientes ({(counts.review ?? 0) + (counts.failed ?? 0)})</option>
            <option value="review">Por revisar ({counts.review ?? 0})</option>
            <option value="failed">No registradas ({counts.failed ?? 0})</option>
            <option value="synced">Registradas ({counts.synced ?? 0})</option>
            <option value="reviewed">Revisadas ({counts.reviewed ?? 0})</option>
            <option value="discarded">Descartadas ({counts.discarded ?? 0})</option>
            <option value="all">Todas</option>
          </Select>
        </Field>
      </div>
      {data.error && <p className={styles.error}>{data.error.message}</p>}
      <DataTable
        caption="Ventas sin conexión"
        columns={columns}
        rows={data.data?.rows ?? []}
        getRowKey={(r) => r.id}
        loading={data.loading}
        emptyTitle={status === 'pending' ? 'Nada pendiente' : 'Sin ventas'}
        emptyDescription={status === 'pending' ? 'Todas las ventas sin conexión están registradas y revisadas.' : undefined}
      />
      {open && (
        <OfflineSaleDialog
          row={open}
          canManage={canManage}
          onClose={() => setOpen(null)}
          onChanged={(text) => {
            setOpen(null);
            toast(text, 'success');
            void data.refresh();
          }}
        />
      )}
    </div>
  );
}

function OfflineSaleDialog({ row, canManage, onClose, onChanged }: { row: OfflineRow; canManage: boolean; onClose: () => void; onChanged: (message: string) => void }) {
  const { toast, confirm } = useFeedback();
  const detail = useApiQuery<OfflineDetail>(`/api/pos/offline/sales/${row.id}`);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action: 'retry' | 'discard' | 'review') {
    if (action === 'retry') {
      const ok = await confirm({
        title: `Registrar ${row.offline_number}`,
        message: `Se registra a nombre de ${row.cashier_name ?? 'su cajero'} en su caja${row.session_status === 'closed' ? ' (ya cerrada: la venta explica la diferencia de ese cierre)' : ''}, con el precio y la fecha en que se vendió.`,
        confirmLabel: 'Registrar',
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      if (action === 'retry') {
        const result = await api.post<{ sale_number: string }>(`/api/pos/offline/sales/${row.id}/retry`, {});
        onChanged(`${row.offline_number} registrada como ${result.sale_number}. Queda por revisar.`);
      } else if (action === 'discard') {
        await api.post(`/api/pos/offline/sales/${row.id}/discard`, { reason: note });
        onChanged(`${row.offline_number} descartada.`);
      } else {
        await api.post(`/api/pos/offline/sales/${row.id}/review`, { note });
        onChanged(`${row.offline_number} marcada como revisada.`);
      }
    } catch (error) {
      toast(message(error, 'No se pudo completar.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!busy}
      title={`Venta sin conexión ${row.offline_number}`}
      description={`${STATUS[row.status].label} · vendida ${formatDateTime(row.sold_at)} · recibida ${formatDateTime(row.received_at)}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cerrar</Button>
          {canManage && row.status === 'failed' && (
            <>
              <Button variant="secondary" icon={<Ban size={16} />} disabled={busy || note.trim().length < 5} onClick={() => void run('discard')}>Descartar</Button>
              <Button icon={<RotateCcw size={16} />} loading={busy} onClick={() => void run('retry')}>Registrar ahora</Button>
            </>
          )}
          {canManage && row.status === 'review' && (
            <Button icon={<Check size={16} />} loading={busy} onClick={() => void run('review')}>Marcar revisada</Button>
          )}
        </>
      }
    >
      <div className={styles.stack}>
        <p>
          {[row.terminal_code, row.cashier_name, row.branch_name].filter(Boolean).join(' · ')} · cobrado <strong>{formatMoney(row.charged_total)}</strong>
          {row.sale_number && <> · registrada como <strong>{row.sale_number}</strong> ({formatMoney(row.total_amount ?? 0)})</>}
        </p>
        {row.status === 'failed' && row.error && <p className={styles.error}>No se registró: {row.error}</p>}
        {row.issues.length > 0 && (
          <div>
            <strong>Para revisar</strong>
            <ul>
              {row.issues.map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
            </ul>
          </div>
        )}
        {row.resolution_note && (
          <p className={styles.muted}>
            {row.resolved_by_name ?? 'Resuelta'} · {row.resolved_at ? formatDateTime(row.resolved_at) : ''}: {row.resolution_note}
          </p>
        )}
        {detail.loading && <Skeleton height={120} />}
        {detail.data && (
          <div className={styles.tableWrap}>
            <table className={styles.reportTable}>
              <thead>
                <tr>
                  <th>Producto</th>
                  <th className={styles.num}>Cantidad</th>
                  <th className={styles.num}>Precio</th>
                  <th className={styles.num}>Desc.</th>
                </tr>
              </thead>
              <tbody>
                {detail.data.items.map((item, i) => (
                  <tr key={i}>
                    <td>{item.name}{item.sku ? ` · ${item.sku}` : ''}</td>
                    <td className={styles.num}>{formatNumber(item.quantity)}</td>
                    <td className={styles.num}>{formatMoney(item.unit_price)}</td>
                    <td className={styles.num}>{item.discount ? `${formatNumber(item.discount)} %` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className={styles.muted}>
              Pagos: {detail.data.payments.map((p) => `${PAYMENT_LABELS[p.method] ?? p.method} ${formatMoney(p.amount)}${p.reference ? ` (${p.reference})` : ''}`).join(' · ')}
            </p>
          </div>
        )}
        {canManage && (row.status === 'failed' || row.status === 'review') && (
          <Field
            label={row.status === 'failed' ? 'Motivo para descartar' : 'Nota de la revisión (opcional)'}
            hint={row.status === 'failed' ? 'Solo si no se va a registrar (ej. ya se registró a mano). Mínimo 5 letras.' : undefined}
          >
            <Input value={note} onChange={(e) => setNote(e.target.value.slice(0, 500))} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}
