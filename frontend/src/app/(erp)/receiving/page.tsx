'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Info, PackageCheck, Plus, Search, Trash2, X } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, PageHeader, Pagination, Select, Tabs, useFeedback } from '@/components/ui';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import type { ProductList } from '../products/_lib/products';
import type { SupplierList } from '../suppliers/_lib/suppliers';
import { todayEc } from '../inventory/_lib/inventory';
import styles from '../_bodega/bodega.module.css';

/*
 * Recepción (Bodega, 2026-12-01): mercadería que entra.
 *   - Importaciones: al costo liquidado vigente (FOB + flete + seguro + aranceles + FODINFA + ISD + gastos).
 *   - Compras nacionales: con la factura del proveedor (001-001-000000123) y el costo sin IVA.
 * Las unidades dañadas van a la bodega de cuarentena; el resto entra disponible para vender.
 * Las transferencias entre bodegas se reciben en Transferencias.
 */

interface Warehouse { id: string; name: string; code: string; operating_type: string | null; is_active: boolean }
interface PendingImport { id: string; import_date: string | null; bl_number: string | null; status: string; incoterm: string | null; liquidated_at: string | null; supplier: string | null; country: string | null; lines: number; pending_units: number; pending_value: number; has_open_receipt: boolean }
interface OpenReceipt { id: string; receipt_number: string; source_type: string; status: string; created_at: string; warehouse: string | null; supplier: string | null }
interface ImportDetail { id: string; bl_number: string | null; supplier: string | null; lines: Array<{ id: string; product: string; sku: string | null; pending: number; unit_cost: number | null; batch_number: string | null; expiration_date: string | null }> }
interface HistoryRow { id: string; receipt_number: string; source_type: string; closed_at: string | null; supplier_invoice_number: string | null; supplier: string | null; warehouse: string | null; closed_by: string | null; units: number; damaged: number; value: number; bl_number: string | null }

const SOURCE: Record<string, string> = { import: 'Importación', purchase_order: 'Compra nacional', transfer: 'Transferencia', manual: 'Manual' };
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
type TabId = 'pending' | 'national' | 'history';

export default function ReceivingPage() {
  const [tab, setTab] = useState<TabId>('pending');
  const warehouses = useApiQuery<Warehouse[]>('/api/bodega/warehouses');
  const active = (warehouses.data ?? []).filter((w) => w.is_active && !['transito', 'cuarentena', 'danada', 'devoluciones'].includes(w.operating_type ?? ''));
  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Bodega"
        title="Recepción"
        description="Registra la mercadería que llega: importaciones al costo liquidado y compras nacionales con la factura del proveedor."
      />
      <Tabs value={tab} onChange={(t) => setTab(t as TabId)} label="Recepción" items={[{ id: 'pending', label: 'Importaciones por recibir' }, { id: 'national', label: 'Compra nacional' }, { id: 'history', label: 'Historial' }]}>
        {tab === 'pending' && <PendingTab warehouses={active} onDone={() => setTab('history')} />}
        {tab === 'national' && <NationalTab warehouses={active} onDone={() => setTab('history')} />}
        {tab === 'history' && <HistoryTab />}
      </Tabs>
    </main>
  );
}

// ─── Importaciones por recibir ──────────────────────────────────────────────

function PendingTab({ warehouses, onDone }: { warehouses: Warehouse[]; onDone: () => void }) {
  const { toast } = useFeedback();
  const data = useApiQuery<{ imports: PendingImport[]; open_receipts: OpenReceipt[] }>('/api/bodega/receiving/pending', { staleTime: 0 });
  const [receiving, setReceiving] = useState<string | null>(null);
  const [cancel, setCancel] = useState<OpenReceipt | null>(null);
  const imports = data.data?.imports ?? [];
  const open = data.data?.open_receipts ?? [];

  return (
    <div className={styles.tab}>
      <p className={styles.note}><Info size={15} aria-hidden="true" /><span>Cada importación se recibe al <b>costo liquidado</b> que tenga al confirmar. Si cambian los gastos o el flete, reliquida la importación <b>antes</b> de recibir.</span></p>
      {imports.length === 0 ? (
        <p className={styles.emptyRow}>{data.loading ? 'Cargando…' : 'No hay importaciones pendientes de recibir.'}</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Importación</th><th>Proveedor</th><th>Estado</th><th className={styles.num}>Unidades por recibir</th><th className={styles.num}>Costo liquidado</th><th /></tr></thead>
            <tbody>
              {imports.map((i) => (
                <tr key={i.id}>
                  <td><Link href={`/imports/${i.id}`}><strong>{i.bl_number ? `BL ${i.bl_number}` : 'Sin BL'}</strong></Link><span className={styles.muted}>{i.import_date ? formatDate(i.import_date) : ''}{i.incoterm ? ` · ${i.incoterm}` : ''}</span></td>
                  <td>{i.supplier ?? '—'}<span className={styles.muted}>{i.country}</span></td>
                  <td>{i.has_open_receipt ? <Badge tone="warning">Recepción en curso</Badge> : <Badge tone="info">{i.status}</Badge>}</td>
                  <td className={styles.num}>{formatNumber(i.pending_units)}<span className={styles.muted}>{i.lines} productos</span></td>
                  <td className={styles.num}>{formatMoney(i.pending_value)}</td>
                  <td className={styles.num}><Button size="sm" icon={<PackageCheck size={14} />} onClick={() => setReceiving(i.id)}>Recibir</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open.length > 0 && (
        <section className={styles.card}>
          <h3>Recepciones abiertas</h3>
          <p className={styles.muted}>Quedaron sin cerrar (por ejemplo, desde la pantalla anterior). Termínalas con «Recibir» o anúlalas si no corresponden.</p>
          <table className={styles.table}>
            <thead><tr><th>Recepción</th><th>Origen</th><th>Bodega</th><th>Creada</th><th /></tr></thead>
            <tbody>
              {open.map((r) => (
                <tr key={r.id}>
                  <td className={styles.mono}>{r.receipt_number}</td>
                  <td>{SOURCE[r.source_type] ?? r.source_type}{r.supplier ? ` · ${r.supplier}` : ''}</td>
                  <td>{r.warehouse ?? '—'}</td>
                  <td>{formatDateTime(r.created_at)}</td>
                  <td className={styles.num}><Button variant="ghost" size="sm" icon={<X size={14} />} onClick={() => setCancel(r)}>Anular</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <p className={styles.muted}>Las transferencias entre bodegas se reciben en <Link href="/transfers">Transferencias</Link>.</p>

      {receiving && (
        <ReceiveImportDialog
          importId={receiving}
          warehouses={warehouses}
          onClose={() => setReceiving(null)}
          onDone={(number) => {
            setReceiving(null);
            toast(`Recepción ${number} registrada: el stock ya está disponible.`, 'success');
            void data.refresh();
            onDone();
          }}
        />
      )}
      {cancel && (
        <CancelDialog
          receipt={cancel}
          onClose={() => setCancel(null)}
          onDone={() => {
            setCancel(null);
            void data.refresh();
          }}
        />
      )}
    </div>
  );
}

function ReceiveImportDialog({ importId, warehouses, onClose, onDone }: { importId: string; warehouses: Warehouse[]; onClose: () => void; onDone: (number: string) => void }) {
  const { toast } = useFeedback();
  const detail = useApiQuery<ImportDetail>(`/api/bodega/receiving/imports/${importId}`);
  const [warehouse, setWarehouse] = useState(warehouses.find((w) => w.operating_type === 'principal')?.id ?? warehouses[0]?.id ?? '');
  const [lines, setLines] = useState<Record<string, { received: string; damaged: string; batch_number: string; expiration_date: string }>>({});
  const [saving, setSaving] = useState(false);
  const d = detail.data;
  const line = (id: string, pending: number) => lines[id] ?? { received: String(pending), damaged: '0', batch_number: '', expiration_date: '' };
  const set = (id: string, pending: number, patch: Partial<{ received: string; damaged: string; batch_number: string; expiration_date: string }>) =>
    setLines((c) => ({ ...c, [id]: { ...line(id, pending), ...patch } }));
  const totals = (d?.lines ?? []).reduce(
    (t, l) => {
      const v = line(l.id, l.pending);
      const r = Number(v.received) || 0;
      return { units: t.units + r, damaged: t.damaged + (Number(v.damaged) || 0), value: t.value + r * (l.unit_cost ?? 0) };
    },
    { units: 0, damaged: 0, value: 0 },
  );

  async function save() {
    if (!d) return;
    setSaving(true);
    try {
      const res = await api.post<{ receipt_number: string }>('/api/bodega/receiving/import', {
        import_id: importId,
        warehouse_id: warehouse,
        lines: d.lines.map((l) => {
          const v = line(l.id, l.pending);
          return { import_item_id: l.id, received: Number(v.received) || 0, damaged: Number(v.damaged) || 0, batch_number: v.batch_number || undefined, expiration_date: v.expiration_date || undefined };
        }),
      });
      onDone(res.receipt_number);
    } catch (error) {
      toast(message(error, 'No se pudo registrar la recepción.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={d ? `Recibir importación ${d.bl_number ? `BL ${d.bl_number}` : ''}` : 'Recibir importación'}
      description={d?.supplier ? `Proveedor: ${d.supplier}. Escribe lo que llegó realmente; las unidades dañadas van a cuarentena.` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!d || totals.units === 0 || !warehouse} onClick={() => void save()}>Confirmar recepción ({formatNumber(totals.units)} u. · {formatMoney(totals.value)})</Button>
        </>
      }
    >
      {!d ? <p className={styles.muted}>Cargando…</p> : (
        <div className={styles.tab}>
          <Field label="Bodega de destino">
            <Select value={warehouse} onChange={(e) => setWarehouse(e.target.value)}>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Producto</th><th className={styles.num}>Esperado</th><th className={styles.num}>Llegó</th><th className={styles.num}>Dañado</th><th>Lote</th><th>Vence</th><th className={styles.num}>Costo unit.</th></tr></thead>
              <tbody>
                {d.lines.map((l) => {
                  const v = line(l.id, l.pending);
                  const diff = (Number(v.received) || 0) - l.pending;
                  return (
                    <tr key={l.id}>
                      <td><strong>{l.product}</strong><span className={styles.muted}>{l.sku}</span></td>
                      <td className={styles.num}>{formatNumber(l.pending)}</td>
                      <td className={styles.num}>
                        <input className={styles.cellInput} inputMode="numeric" aria-label={`Llegó de ${l.product}`} value={v.received} onChange={(e) => set(l.id, l.pending, { received: e.target.value.replace(/\D/g, '') })} />
                        {diff !== 0 && <span className={`${styles.muted} ${diff < 0 ? styles.bad : styles.good}`}>{diff > 0 ? `+${diff} sobrante` : `${diff} faltante`}</span>}
                      </td>
                      <td className={styles.num}><input className={styles.cellInput} inputMode="numeric" aria-label={`Dañado de ${l.product}`} value={v.damaged} onChange={(e) => set(l.id, l.pending, { damaged: e.target.value.replace(/\D/g, '') })} /></td>
                      <td><input className={`${styles.cellInput} ${styles.wide}`} aria-label="Lote" placeholder={l.batch_number ?? 'Automático'} value={v.batch_number} onChange={(e) => set(l.id, l.pending, { batch_number: e.target.value })} /></td>
                      <td><input className={`${styles.cellInput} ${styles.wide}`} type="date" aria-label="Vencimiento" value={v.expiration_date || l.expiration_date || ''} onChange={(e) => set(l.id, l.pending, { expiration_date: e.target.value })} /></td>
                      <td className={styles.num}>{l.unit_cost !== null ? formatMoney(l.unit_cost) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {totals.damaged > 0 && <p className={styles.warnBox}>{formatNumber(totals.damaged)} u. dañadas irán a la bodega de cuarentena (no se venden). Para darlas de baja usa Inventario → Ajustes.</p>}
        </div>
      )}
    </Dialog>
  );
}

function CancelDialog({ receipt, onClose, onDone }: { receipt: OpenReceipt; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Anular ${receipt.receipt_number}`}
      description="No mueve stock: la importación u orden queda libre para recibirse de nuevo."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Volver</Button>
          <Button
            variant="danger"
            loading={saving}
            disabled={reason.trim().length < 5}
            onClick={async () => {
              setSaving(true);
              try {
                await api.post(`/api/bodega/receiving/${receipt.id}/cancel`, { reason });
                toast('Recepción anulada.', 'success');
                onDone();
              } catch (error) {
                toast(message(error, 'No se pudo anular.'), 'error');
                setSaving(false);
              }
            }}
          >
            Anular
          </Button>
        </>
      }
    >
      <Field label="Motivo" required><Input value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus /></Field>
    </Dialog>
  );
}

// ─── Compra nacional ────────────────────────────────────────────────────────

interface NatLine { key: string; product_id: string; name: string; sku: string | null; quantity: string; unit_cost: string; damaged: string }
let lineSeq = 0;

function NationalTab({ warehouses, onDone }: { warehouses: Warehouse[]; onDone: () => void }) {
  const { toast } = useFeedback();
  const suppliers = useApiQuery<SupplierList>('/api/supplier-admin/suppliers?type=national&status=active&pageSize=100');
  const [form, setForm] = useState({ supplier_id: '', invoice_number: '', invoice_date: todayEc(), authorization: '', warehouse_id: '' });
  const [lines, setLines] = useState<NatLine[]>([]);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const results = useApiQuery<ProductList>(search.trim().length >= 2 ? `/api/product-admin/products${toQuery({ search: search.trim(), pageSize: 8 })}` : null);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const wh = form.warehouse_id || warehouses.find((w) => w.operating_type === 'principal')?.id || warehouses[0]?.id || '';
  const subtotal = lines.reduce((t, l) => t + (Number(l.quantity) || 0) * (Number(l.unit_cost.replace(',', '.')) || 0), 0);
  const invoiceOk = /^\d{3}-\d{3}-\d{9}$/.test(form.invoice_number);

  function formatInvoice(v: string) {
    const d = v.replace(/\D/g, '').slice(0, 15);
    return [d.slice(0, 3), d.slice(3, 6), d.slice(6)].filter(Boolean).join('-');
  }

  async function save() {
    setSaving(true);
    try {
      const res = await api.post<{ receipt_number: string; purchase_order: string }>('/api/bodega/receiving/national', {
        ...form,
        warehouse_id: wh,
        lines: lines.map((l) => ({ product_id: l.product_id, quantity: Number(l.quantity), unit_cost: l.unit_cost, damaged: Number(l.damaged) || 0 })),
      });
      toast(`Compra registrada (${res.receipt_number}). El stock ya está disponible.`, 'success');
      setLines([]);
      setForm({ supplier_id: form.supplier_id, invoice_number: '', invoice_date: todayEc(), authorization: '', warehouse_id: form.warehouse_id });
      onDone();
    } catch (error) {
      toast(message(error, 'No se pudo registrar la compra.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.tab}>
      <section className={styles.card}>
        <h3>Factura del proveedor</h3>
        <div className={styles.grid3}>
          <Field label="Proveedor" required hint={suppliers.data && !suppliers.data.items.length ? 'Registra proveedores nacionales en Proveedores.' : undefined}>
            <Select value={form.supplier_id} onChange={(e) => set({ supplier_id: e.target.value })}>
              <option value="">Elige…</option>
              {(suppliers.data?.items ?? []).map((s) => <option key={s.id} value={s.id}>{s.name} · {s.tax_id}</option>)}
            </Select>
          </Field>
          <Field label="N.º de factura" required hint="001-001-000000123">
            <Input value={form.invoice_number} inputMode="numeric" placeholder="001-001-000000123" onChange={(e) => set({ invoice_number: formatInvoice(e.target.value) })} />
          </Field>
          <Field label="Fecha de emisión" required><Input type="date" value={form.invoice_date} max={todayEc()} onChange={(e) => set({ invoice_date: e.target.value })} /></Field>
          <Field label="Autorización SRI" hint="49 dígitos (electrónica) o 10 (física). Opcional."><Input value={form.authorization} inputMode="numeric" onChange={(e) => set({ authorization: e.target.value.replace(/\D/g, '').slice(0, 49) })} /></Field>
          <Field label="Bodega de destino">
            <Select value={wh} onChange={(e) => set({ warehouse_id: e.target.value })}>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
        </div>
      </section>

      <section className={styles.card}>
        <h3>Productos de la factura</h3>
        <div className={styles.searchBox}>
          <Search size={16} aria-hidden="true" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Busca por nombre, SKU o código de barras para agregar" />
        </div>
        {search.trim().length >= 2 && (
          <ul className={styles.results}>
            {(results.data?.items ?? []).map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => {
                    if (lines.some((l) => l.product_id === p.id)) return toast('Ese producto ya está en la factura.', 'error');
                    setLines((c) => [...c, { key: `n${++lineSeq}`, product_id: p.id, name: p.name, sku: p.sku, quantity: '', unit_cost: p.cost_price ? String(p.cost_price) : '', damaged: '0' }]);
                    setSearch('');
                  }}
                >
                  {p.name}<span>{p.sku}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {lines.length > 0 && (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Producto</th><th className={styles.num}>Cantidad</th><th className={styles.num}>Costo unit. sin IVA</th><th className={styles.num}>Dañadas</th><th className={styles.num}>Subtotal</th><th /></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.key}>
                    <td><strong>{l.name}</strong><span className={styles.muted}>{l.sku}</span></td>
                    <td className={styles.num}><input className={styles.cellInput} inputMode="numeric" aria-label="Cantidad" value={l.quantity} onChange={(e) => setLines((c) => c.map((x) => (x.key === l.key ? { ...x, quantity: e.target.value.replace(/\D/g, '') } : x)))} /></td>
                    <td className={styles.num}><input className={styles.cellInput} inputMode="decimal" aria-label="Costo unitario" value={l.unit_cost} onChange={(e) => setLines((c) => c.map((x) => (x.key === l.key ? { ...x, unit_cost: e.target.value } : x)))} /></td>
                    <td className={styles.num}><input className={styles.cellInput} inputMode="numeric" aria-label="Dañadas" value={l.damaged} onChange={(e) => setLines((c) => c.map((x) => (x.key === l.key ? { ...x, damaged: e.target.value.replace(/\D/g, '') } : x)))} /></td>
                    <td className={styles.num}>{formatMoney((Number(l.quantity) || 0) * (Number(l.unit_cost.replace(',', '.')) || 0))}</td>
                    <td className={styles.num}><Button variant="ghost" size="sm" aria-label="Quitar" icon={<Trash2 size={14} />} onClick={() => setLines((c) => c.filter((x) => x.key !== l.key))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className={styles.reviewBox}>
          <span>Subtotal sin IVA <b>{formatMoney(subtotal)}</b></span>
          <span className={styles.muted}>El IVA de la factura es crédito tributario: no forma parte del costo del inventario.</span>
          <Button icon={<Plus size={16} />} loading={saving} disabled={!form.supplier_id || !invoiceOk || !lines.length || lines.some((l) => !Number(l.quantity) || !(Number(l.unit_cost.replace(',', '.')) > 0))} onClick={() => void save()}>
            Registrar compra
          </Button>
        </div>
      </section>
    </div>
  );
}

// ─── Historial ──────────────────────────────────────────────────────────────

function HistoryTab() {
  const [source, setSource] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const data = useApiQuery<{ items: HistoryRow[]; total: number }>(`/api/bodega/receiving/history${toQuery({ source, search: search.trim(), page, pageSize: 25 })}`, { staleTime: 0 });
  return (
    <div className={styles.tab}>
      <div className={styles.filters}>
        <Field label="Buscar"><Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Recepción, proveedor o factura" /></Field>
        <Field label="Origen">
          <Select value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }}>
            <option value="">Todos</option>
            <option value="import">Importaciones</option>
            <option value="purchase_order">Compras nacionales</option>
          </Select>
        </Field>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr><th>Recepción</th><th>Origen</th><th>Proveedor / documento</th><th>Bodega</th><th className={styles.num}>Unidades</th><th className={styles.num}>Valor a costo</th><th>Cerrada</th></tr></thead>
          <tbody>
            {(data.data?.items ?? []).map((r) => (
              <tr key={r.id}>
                <td className={styles.mono}>{r.receipt_number}</td>
                <td>{SOURCE[r.source_type] ?? r.source_type}</td>
                <td>{r.supplier ?? '—'}<span className={styles.muted}>{r.supplier_invoice_number ? `Factura ${r.supplier_invoice_number}` : r.bl_number ? `BL ${r.bl_number}` : ''}</span></td>
                <td>{r.warehouse ?? '—'}</td>
                <td className={styles.num}>{formatNumber(r.units)}{r.damaged > 0 && <span className={`${styles.muted} ${styles.bad}`}>{r.damaged} dañadas</span>}</td>
                <td className={styles.num}>{formatMoney(r.value)}</td>
                <td>{r.closed_at ? formatDateTime(r.closed_at) : '—'}<span className={styles.muted}>{r.closed_by}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.loading && !(data.data?.items ?? []).length && <p className={styles.emptyRow}>Sin recepciones.</p>}
      </div>
      <Pagination page={page} pageSize={25} total={data.data?.total ?? 0} noun="recepciones" onPage={setPage} />
    </div>
  );
}
