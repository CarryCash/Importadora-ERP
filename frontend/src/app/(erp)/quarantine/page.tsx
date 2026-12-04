'use client';

import { useState } from 'react';
import { CheckCircle2, Info, Trash2, Undo2 } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, PageHeader, Pagination, Select, Textarea, useFeedback } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import type { SupplierList } from '../suppliers/_lib/suppliers';
import styles from '../_bodega/bodega.module.css';

/*
 * Cuarentena (Bodega, D36): lo que llegó dañado o quedó retenido al recibir una compra, una
 * importación o una transferencia. Cada lote se revisa y se decide:
 *   - Liberar: estaba bien; pasa disponible a una bodega de venta.
 *   - Devolver al proveedor: sale con la nota de crédito o el acta de devolución.
 *   - Dar de baja: pérdida con número de acta.
 */

interface HeldLot {
  inventory_id: string;
  quantity: number;
  stock_status: string;
  last_updated: string | null;
  warehouse_id: string;
  warehouse: string;
  product_id: string;
  product: string;
  sku: string | null;
  batch_number: string | null;
  expiration_date: string | null;
  unit_cost: number | null;
  value: number;
  origin: { receipt_number: string; supplier_id: string | null; supplier: string | null; invoice: string | null } | null;
  import_supplier_id: string | null;
}
interface HistoryRow { id: string; action: Action; quantity: number; document: string | null; reason: string; created_at: string; product: string; sku: string | null; target_warehouse: string | null; supplier: string | null; created_by: string | null; value: number }
interface QuarantineData { items: HeldLot[]; total: number; totals: { units: number; value: number }; history: HistoryRow[] }
interface Warehouse { id: string; name: string; operating_type: string | null; is_active: boolean }
type Action = 'release' | 'return' | 'write_off';

const ACTION: Record<Action, { label: string; tone: 'success' | 'warning' | 'danger' }> = {
  release: { label: 'Liberado', tone: 'success' },
  return: { label: 'Devuelto al proveedor', tone: 'warning' },
  write_off: { label: 'Dado de baja', tone: 'danger' },
};
const STATUS: Record<string, string> = { damaged: 'Dañado', quarantine: 'Retenido', available: 'En bodega de cuarentena' };
const NOT_SELLABLE = ['transito', 'cuarentena', 'danada', 'devoluciones'];
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

export default function QuarantinePage() {
  const { user } = useAuth();
  const canResolve = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) || Boolean(user?.permissions?.includes('inventory.adjust'));
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [acting, setActing] = useState<{ lot: HeldLot; action: Action } | null>(null);
  const data = useApiQuery<QuarantineData>(`/api/bodega/quarantine${toQuery({ search: search.trim(), page, pageSize: 25 })}`, { staleTime: 0 });
  const rows = data.data?.items ?? [];

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Bodega"
        title="Cuarentena"
        description="Lo que llegó dañado o quedó retenido. Revisa cada lote y decide: liberarlo, devolverlo al proveedor o darlo de baja."
      />
      <div className={styles.kpis}>
        <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Lotes retenidos</span><strong>{formatNumber(data.data?.total ?? 0)}</strong></div>
        <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Unidades</span><strong>{formatNumber(data.data?.totals.units ?? 0)}</strong></div>
        <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Valor a costo</span><strong>{formatMoney(data.data?.totals.value ?? 0)}</strong></div>
      </div>
      <p className={styles.note}><Info size={15} aria-hidden="true" /><span>Nada de lo que está aquí se vende en el POS ni cuenta como disponible. Cada decisión queda en el kardex y en el historial de abajo.</span></p>
      <div className={styles.filters}>
        <Field label="Buscar"><Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Producto, SKU o lote" /></Field>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr><th>Producto</th><th>Lote</th><th>Dónde está</th><th>Origen</th><th className={styles.num}>Unidades</th><th className={styles.num}>Valor</th><th /></tr></thead>
          <tbody>
            {rows.map((l) => (
              <tr key={l.inventory_id}>
                <td><strong>{l.product}</strong><span className={styles.muted}>{l.sku}</span></td>
                <td className={styles.mono}>{l.batch_number ?? '—'}<span className={styles.muted}>{l.expiration_date ? `Vence ${formatDate(l.expiration_date)}` : ''}</span></td>
                <td>{l.warehouse}<span className={styles.muted}>{STATUS[l.stock_status] ?? l.stock_status}{l.last_updated ? ` · ${formatDate(l.last_updated)}` : ''}</span></td>
                <td>{l.origin?.receipt_number ?? '—'}<span className={styles.muted}>{[l.origin?.supplier, l.origin?.invoice && `Factura ${l.origin.invoice}`].filter(Boolean).join(' · ')}</span></td>
                <td className={styles.num}>{formatNumber(l.quantity)}</td>
                <td className={styles.num}>{formatMoney(l.value)}</td>
                <td>
                  {canResolve && (
                    <div className={styles.actionsCell}>
                      <Button variant="secondary" size="sm" icon={<CheckCircle2 size={14} />} onClick={() => setActing({ lot: l, action: 'release' })}>Liberar</Button>
                      <Button variant="secondary" size="sm" icon={<Undo2 size={14} />} onClick={() => setActing({ lot: l, action: 'return' })}>Devolver</Button>
                      <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} onClick={() => setActing({ lot: l, action: 'write_off' })}>Dar de baja</Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.loading && !rows.length && <p className={styles.emptyRow}>{data.error ? data.error.message : 'No hay nada en cuarentena.'}</p>}
      </div>
      <Pagination page={page} pageSize={25} total={data.data?.total ?? 0} noun="lotes" onPage={setPage} />

      {(data.data?.history ?? []).length > 0 && (
        <section className={styles.card}>
          <h3>Últimas decisiones</h3>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Fecha</th><th>Producto</th><th>Decisión</th><th>Documento / destino</th><th className={styles.num}>Unidades</th><th className={styles.num}>Valor</th></tr></thead>
              <tbody>
                {(data.data?.history ?? []).map((h) => (
                  <tr key={h.id}>
                    <td>{formatDateTime(h.created_at)}<span className={styles.muted}>{h.created_by}</span></td>
                    <td>{h.product}<span className={styles.muted}>{h.reason}</span></td>
                    <td><Badge tone={ACTION[h.action].tone}>{ACTION[h.action].label}</Badge></td>
                    <td>{h.action === 'release' ? h.target_warehouse : [h.supplier, h.document].filter(Boolean).join(' · ') || '—'}</td>
                    <td className={styles.num}>{formatNumber(h.quantity)}</td>
                    <td className={styles.num}>{formatMoney(h.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {acting && (
        <ResolveDialog
          lot={acting.lot}
          action={acting.action}
          onClose={() => setActing(null)}
          onDone={() => { setActing(null); void data.refresh(); }}
        />
      )}
    </main>
  );
}

function ResolveDialog({ lot, action, onClose, onDone }: { lot: HeldLot; action: Action; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const warehouses = useApiQuery<Warehouse[]>(action === 'release' ? '/api/bodega/warehouses' : null);
  const suppliers = useApiQuery<SupplierList>(action === 'return' ? '/api/supplier-admin/suppliers?status=current&pageSize=100' : null);
  const sellable = (warehouses.data ?? []).filter((w) => w.is_active && !NOT_SELLABLE.includes(w.operating_type ?? ''));
  const [quantity, setQuantity] = useState(String(lot.quantity));
  const [target, setTarget] = useState('');
  const [supplier, setSupplier] = useState(lot.origin?.supplier_id ?? lot.import_supplier_id ?? '');
  const [document, setDocument] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const targetId = target || sellable.find((w) => w.operating_type === 'principal')?.id || sellable[0]?.id || '';
  const qty = Number(quantity);
  const valid =
    Number.isInteger(qty) && qty > 0 && qty <= lot.quantity && reason.trim().length >= 5 &&
    (action !== 'release' || Boolean(targetId)) &&
    (action !== 'return' || (Boolean(supplier) && Boolean(document.trim()))) &&
    (action !== 'write_off' || Boolean(document.trim()));
  const titles: Record<Action, string> = { release: 'Liberar a la venta', return: 'Devolver al proveedor', write_off: 'Dar de baja' };

  async function save() {
    setSaving(true);
    try {
      const res = await api.post<{ value: number }>('/api/bodega/quarantine/resolve', {
        action,
        inventory_id: lot.inventory_id,
        quantity: qty,
        reason: reason.trim(),
        document: document.trim() || null,
        target_warehouse_id: action === 'release' ? targetId : null,
        supplier_id: action === 'return' ? supplier : null,
      });
      toast(
        action === 'release' ? `${formatNumber(qty)} u. liberadas: ya están disponibles.` : action === 'return' ? `Devolución registrada (${formatMoney(res.value)} a costo).` : `Baja registrada (${formatMoney(res.value)} a costo).`,
        'success',
      );
      onDone();
    } catch (error) {
      toast(message(error, 'No se pudo registrar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`${titles[action]} · ${lot.product}`}
      description={`Lote ${lot.batch_number ?? '—'} en ${lot.warehouse}: ${formatNumber(lot.quantity)} u. retenidas.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancelar</Button>
          <Button variant={action === 'write_off' ? 'danger' : 'primary'} loading={saving} disabled={!valid} onClick={() => void save()}>{titles[action]}</Button>
        </>
      }
    >
      <div className={styles.grid3}>
        <Field label="Unidades" required hint={`Máximo ${formatNumber(lot.quantity)}`}>
          <Input inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ''))} />
        </Field>
        {action === 'release' && (
          <Field label="Bodega de destino" required>
            <Select value={targetId} onChange={(e) => setTarget(e.target.value)}>
              {sellable.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
        )}
        {action === 'return' && (
          <Field label="Proveedor" required>
            <Select value={supplier} onChange={(e) => setSupplier(e.target.value)}>
              <option value="">Elige…</option>
              {(suppliers.data?.items ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        )}
        {action !== 'release' && (
          <Field label={action === 'return' ? 'Nota de crédito o acta de devolución' : 'N.º de acta de baja'} required>
            <Input value={document} onChange={(e) => setDocument(e.target.value.slice(0, 60))} />
          </Field>
        )}
      </div>
      <Field label="Motivo" required hint="Mínimo 5 caracteres. Queda en el kardex.">
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder={action === 'release' ? 'Revisado: empaque bien, producto en buen estado' : action === 'return' ? 'Llegó roto; el proveedor emite nota de crédito' : 'Producto roto sin reparación'} />
      </Field>
      {lot.unit_cost !== null && Number(quantity) > 0 && (
        <p className={styles.muted}>Valor a costo: {formatMoney(Number(quantity) * lot.unit_cost)}{action === 'write_off' ? ' (pérdida)' : ''}.</p>
      )}
    </Dialog>
  );
}
