'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FileText, Info, PackageCheck, Plus, ScanBarcode, Search, Trash2, X } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, PageHeader, Pagination, Select, Tabs, useFeedback } from '@/components/ui';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import type { ProductList } from '../products/_lib/products';
import type { SupplierList } from '../suppliers/_lib/suppliers';
import { todayEc } from '../inventory/_lib/inventory';
import { ReceiptNoteView } from '../_bodega/ReceiptNote';
import styles from '../_bodega/bodega.module.css';
import { useOnChange } from '@/lib/use-on-change';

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
interface ImportDetail { id: string; bl_number: string | null; supplier: string | null; lines: Array<{ id: string; product: string; sku: string | null; barcode: string | null; pending: number; unit_cost: number | null; batch_number: string | null; expiration_date: string | null; has_expiry?: boolean }> }
interface HistoryRow { id: string; receipt_number: string; source_type: string; closed_at: string | null; supplier_invoice_number: string | null; supplier: string | null; warehouse: string | null; closed_by: string | null; units: number; damaged: number; value: number; bl_number: string | null }

const SOURCE: Record<string, string> = { import: 'Importación', purchase_order: 'Compra nacional', transfer: 'Transferencia', manual: 'Manual' };
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
/** Lo leído por el lector coincide con el código de barras o el SKU (sin distinguir mayúsculas). */
const sameCode = (a: string | null | undefined, b: string) => Boolean(a) && a!.trim().toUpperCase() === b.trim().toUpperCase();
type TabId = 'pending' | 'national' | 'history';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function ReceivingPage() {
  return (
    <Suspense fallback={null}>
      <ReceivingView />
    </Suspense>
  );
}

/** /receiving?tab=national&product=<id>&supplier=<id>: viene de «Registrar entrada» en la ficha del producto. */
function ReceivingView() {
  const router = useRouter();
  const params = useSearchParams();
  const asked = params.get('tab');
  const product = params.get('product');
  const supplier = params.get('supplier');
  const preset = { productId: product && UUID_RE.test(product) ? product : null, supplierId: supplier && UUID_RE.test(supplier) ? supplier : null };
  const [tab, setTab] = useState<TabId>(asked === 'national' || asked === 'history' ? asked : 'pending');
  // Enlace del buscador (D66): ?tab=history&note=<id> abre la nota de ingreso.
  const noteParam = params.get('note');
  const noteId = noteParam && UUID_RE.test(noteParam) ? noteParam : null;
  useOnChange(asked, (t) => {
    if (t === 'history' || t === 'national' || t === 'pending') setTab(t);
  });
  const importParam = params.get('import');
  const openImport = importParam && UUID_RE.test(importParam) ? importParam : null;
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
        {tab === 'pending' && <PendingTab warehouses={active} openImport={openImport} onDone={() => setTab('history')} />}
        {tab === 'national' && <NationalTab warehouses={active} preset={preset} onDone={() => { setTab('history'); if (preset.productId) router.replace('/receiving', { scroll: false }); }} />}
        {tab === 'history' && <HistoryTab noteId={noteId} />}
      </Tabs>
    </main>
  );
}

// ─── Importaciones por recibir ──────────────────────────────────────────────

function PendingTab({ warehouses, openImport, onDone }: { warehouses: Warehouse[]; openImport?: string | null; onDone: () => void }) {
  const { toast } = useFeedback();
  const data = useApiQuery<{ imports: PendingImport[]; open_receipts: OpenReceipt[] }>('/api/bodega/receiving/pending', { staleTime: 0 });
  // Desde la ficha de la importación («Recibir en bodega») se abre directo.
  const [receiving, setReceiving] = useState<string | null>(openImport ?? null);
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
  // Conteo con lector (D39): todo empieza en 0 y cada lectura suma 1 al producto leído.
  const [scanMode, setScanMode] = useState(false);
  const [scan, setScan] = useState('');
  const [lastScan, setLastScan] = useState<{ ok: boolean; text: string } | null>(null);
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

  function startScan() {
    if (!d) return;
    setLines((c) => Object.fromEntries(d.lines.map((l) => [l.id, { ...(c[l.id] ?? { damaged: '0', batch_number: '', expiration_date: '' }), received: '0' }])));
    setScanMode(true);
    setLastScan(null);
  }

  function onScan(code: string) {
    if (!d || !code.trim()) return;
    const hit = d.lines.find((l) => sameCode(l.barcode, code) || sameCode(l.sku, code));
    if (!hit) {
      setLastScan({ ok: false, text: `«${code.trim()}» no está en esta importación.` });
    } else {
      const next = (Number(line(hit.id, hit.pending).received) || 0) + 1;
      set(hit.id, hit.pending, { received: String(next) });
      setLastScan({ ok: true, text: `+1 ${hit.product}: ${next} de ${hit.pending}${next > hit.pending ? ' (sobrante)' : ''}` });
    }
    setScan('');
  }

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
          <div className={styles.scanRow}>
            <Field label="Bodega de destino">
              <Select value={warehouse} onChange={(e) => setWarehouse(e.target.value)}>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            </Field>
            {scanMode ? (
              <Field label="Lector de código de barras" hint={lastScan?.text ?? 'Lee cada unidad: suma 1 al producto.'}>
                <Input
                  autoFocus
                  value={scan}
                  placeholder="Escanea aquí"
                  className={lastScan && !lastScan.ok ? styles.scanError : undefined}
                  onChange={(e) => setScan(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onScan(scan); } }}
                />
              </Field>
            ) : (
              <Button variant="secondary" icon={<ScanBarcode size={16} />} onClick={startScan}>Contar con lector</Button>
            )}
          </div>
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
                      {l.has_expiry ? (<>
                        <td><input className={`${styles.cellInput} ${styles.wide}`} aria-label="Lote" placeholder={l.batch_number ?? 'Opcional'} value={v.batch_number} onChange={(e) => set(l.id, l.pending, { batch_number: e.target.value })} /></td>
                        <td><input className={`${styles.cellInput} ${styles.wide}`} type="date" aria-label="Vencimiento" required value={v.expiration_date || l.expiration_date || ''} onChange={(e) => set(l.id, l.pending, { expiration_date: e.target.value })} /></td>
                      </>) : (
                        <td colSpan={2}><span className={styles.muted}>No vence · lote automático</span></td>
                      )}
                      <td className={styles.num}>{l.unit_cost !== null ? formatMoney(l.unit_cost) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {totals.damaged > 0 && <p className={styles.warnBox}>{formatNumber(totals.damaged)} u. dañadas irán a la bodega de cuarentena (no se venden). Desde Bodega → Cuarentena decides si se liberan, se devuelven al proveedor o se dan de baja.</p>}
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

interface NatLine { key: string; product_id: string; name: string; sku: string | null; iva_rate: number; quantity: string; unit_cost: string; damaged: string; batch_number: string; expiration_date: string; has_expiry: boolean }
const newLine = (p: { id: string; name: string; sku: string | null; iva_rate?: number | null; cost_price?: number | null; has_expiry?: boolean }): NatLine => ({
  key: `n${++lineSeq}`, product_id: p.id, name: p.name, sku: p.sku, iva_rate: Number(p.iva_rate ?? 0), quantity: '', unit_cost: p.cost_price ? String(p.cost_price) : '', damaged: '0', batch_number: '', expiration_date: '', has_expiry: Boolean(p.has_expiry),
});
const money = (v: string) => Number(v.replace(/[$\s]/g, '').replace(',', '.'));
let lineSeq = 0;

function NationalTab({ warehouses, preset, onDone }: { warehouses: Warehouse[]; preset?: { productId: string | null; supplierId: string | null }; onDone: () => void }) {
  const { toast, confirm } = useFeedback();
  const suppliers = useApiQuery<SupplierList>('/api/supplier-admin/suppliers?type=national&status=active&pageSize=100');
  const [form, setForm] = useState({ supplier_id: preset?.supplierId ?? '', invoice_number: '', invoice_date: todayEc(), authorization: '', warehouse_id: '', declared_total: '' });
  const [lines, setLines] = useState<NatLine[]>([]);
  // Un proveedor que llegó por la URL pero ya no está activo no queda elegido.
  const supplierId = suppliers.data && !suppliers.data.items.some((s) => s.id === form.supplier_id) ? '' : form.supplier_id;
  const presetProduct = preset?.productId ?? null;

  // Producto que viene de la ficha: se agrega como primera línea, listo para poner la cantidad.
  useEffect(() => {
    if (!presetProduct) return;
    let cancelled = false;
    api
      .get<ProductList>(`/api/product-admin/products${toQuery({ id: presetProduct, status: 'active', pageSize: 10 })}`)
      .then((res) => {
        const p = res.items[0];
        if (cancelled || !p) return;
        setLines((c) => (c.some((l) => l.product_id === p.id) ? c : [newLine(p), ...c]));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [presetProduct]);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const results = useApiQuery<ProductList>(search.trim().length >= 2 ? `/api/product-admin/products${toQuery({ search: search.trim(), pageSize: 8 })}` : null);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const wh = form.warehouse_id || warehouses.find((w) => w.operating_type === 'principal')?.id || warehouses[0]?.id || '';
  // Totales como en la factura: subtotal por tarifa de IVA de cada producto, IVA y total (el backend los vuelve a calcular).
  const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const byRate = new Map<number, number>();
  for (const l of lines) byRate.set(l.iva_rate, (byRate.get(l.iva_rate) ?? 0) + (Number(l.quantity) || 0) * (money(l.unit_cost) || 0));
  const subtotalTaxed = r2([...byRate].filter(([rate]) => rate > 0).reduce((t, [, v]) => t + v, 0));
  const subtotalZero = r2(byRate.get(0) ?? 0);
  const tax = r2([...byRate].reduce((t, [rate, v]) => t + r2((v * rate) / 100), 0));
  const total = r2(subtotalTaxed + subtotalZero + tax);
  const taxedRates = [...byRate.keys()].filter((r) => r > 0);
  const declared = form.declared_total.trim() ? money(form.declared_total) : null;
  const difference = declared !== null && Number.isFinite(declared) ? r2(declared - total) : null;
  const lineError = lines.find((l) => (Number(l.damaged) || 0) > (Number(l.quantity) || 0) || (l.has_expiry && (!l.expiration_date || l.expiration_date <= todayEc())));
  const invoiceOk = /^\d{3}-\d{3}-\d{9}$/.test(form.invoice_number);

  // Lector de código de barras (D39): una lectura exacta agrega el producto o le suma 1.
  async function scanProduct(code: string) {
    const text = code.trim();
    if (text.length < 2) return;
    try {
      const res = await api.get<ProductList>(`/api/product-admin/products${toQuery({ search: text, pageSize: 10 })}`);
      const p = res.items.find((x) => sameCode(x.barcode, text) || sameCode(x.sku, text));
      if (!p) {
        toast(res.items.length ? 'Elige el producto en la lista: el código no coincide exacto.' : `No hay un producto con el código «${text}».`, 'error');
        return;
      }
      setLines((c) => (c.some((l) => l.product_id === p.id) ? c.map((l) => (l.product_id === p.id ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l)) : [...c, { ...newLine(p), quantity: '1' }]));
      setSearch('');
    } catch (error) {
      toast(message(error, 'No se pudo buscar el código.'), 'error');
    }
  }

  function formatInvoice(v: string) {
    const d = v.replace(/\D/g, '').slice(0, 15);
    return [d.slice(0, 3), d.slice(3, 6), d.slice(6)].filter(Boolean).join('-');
  }

  async function save() {
    let acceptDifference = false;
    if (difference !== null && Math.abs(difference) > 0.05) {
      const ok = await confirm({
        title: 'El total no cuadra con la factura',
        message: `La factura dice ${formatMoney(declared ?? 0)} y los productos suman ${formatMoney(total)} con IVA (diferencia ${formatMoney(difference)}). Revisa cantidades, costos y la tarifa de IVA de cada producto. ¿Registrar igual?`,
        confirmLabel: 'Registrar igual',
        danger: true,
      });
      if (!ok) return;
      acceptDifference = true;
    }
    setSaving(true);
    try {
      const res = await api.post<{ receipt_number: string; purchase_order: string }>('/api/bodega/receiving/national', {
        ...form,
        supplier_id: supplierId,
        warehouse_id: wh,
        declared_total: form.declared_total.trim() || null,
        accept_difference: acceptDifference,
        lines: lines.map((l) => ({ product_id: l.product_id, quantity: Number(l.quantity), unit_cost: l.unit_cost, damaged: Number(l.damaged) || 0, batch_number: l.batch_number.trim() || null, expiration_date: l.expiration_date || null })),
      });
      toast(`Compra registrada (${res.receipt_number}). El stock ya está disponible.`, 'success');
      setLines([]);
      setForm({ supplier_id: form.supplier_id, invoice_number: '', invoice_date: todayEc(), authorization: '', warehouse_id: form.warehouse_id, declared_total: '' });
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
            <Select value={supplierId} onChange={(e) => set({ supplier_id: e.target.value })}>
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
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void scanProduct(search); } }}
            placeholder="Busca por nombre, SKU o código de barras; con el lector, cada lectura suma 1"
          />
        </div>
        {search.trim().length >= 2 && (
          <ul className={styles.results}>
            {(results.data?.items ?? []).map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => {
                    if (lines.some((l) => l.product_id === p.id)) return toast('Ese producto ya está en la factura.', 'error');
                    setLines((c) => [...c, newLine(p)]);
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
              <thead><tr><th>Producto</th><th className={styles.num}>Cantidad</th><th className={styles.num}>Costo unit. sin IVA</th><th className={styles.num}>Dañadas</th><th>Lote</th><th>Vence</th><th className={styles.num}>Subtotal</th><th /></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.key}>
                    <td><strong>{l.name}</strong><span className={styles.muted}>{l.sku} · IVA {formatNumber(l.iva_rate)} %</span></td>
                    <td className={styles.num}><input className={styles.cellInput} inputMode="numeric" aria-label="Cantidad" value={l.quantity} onChange={(e) => setLines((c) => c.map((x) => (x.key === l.key ? { ...x, quantity: e.target.value.replace(/\D/g, '') } : x)))} /></td>
                    <td className={styles.num}><input className={styles.cellInput} inputMode="decimal" aria-label="Costo unitario" value={l.unit_cost} onChange={(e) => setLines((c) => c.map((x) => (x.key === l.key ? { ...x, unit_cost: e.target.value } : x)))} /></td>
                    <td className={styles.num}><input className={styles.cellInput} inputMode="numeric" aria-label="Dañadas" value={l.damaged} onChange={(e) => setLines((c) => c.map((x) => (x.key === l.key ? { ...x, damaged: e.target.value.replace(/\D/g, '') } : x)))} /></td>
                    {l.has_expiry ? (<>
                    <td><input className={styles.cellInput} aria-label={`Lote de ${l.name}`} placeholder="Opcional" value={l.batch_number} onChange={(e) => setLines((c) => c.map((x) => (x.key === l.key ? { ...x, batch_number: e.target.value.slice(0, 60) } : x)))} /></td>
                    <td><input className={styles.cellInput} type="date" aria-label={`Vencimiento de ${l.name}`} min={todayEc()} value={l.expiration_date} onChange={(e) => setLines((c) => c.map((x) => (x.key === l.key ? { ...x, expiration_date: e.target.value } : x)))} /></td>
                    </>) : (
                    <td colSpan={2}><span className={styles.muted}>No vence · lote automático</span></td>
                    )}
                    <td className={styles.num}>{formatMoney((Number(l.quantity) || 0) * (money(l.unit_cost) || 0))}</td>
                    <td className={styles.num}><Button variant="ghost" size="sm" aria-label="Quitar" icon={<Trash2 size={14} />} onClick={() => setLines((c) => c.filter((x) => x.key !== l.key))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {lineError && <p className={styles.warnBox}>Revisa {lineError.name}: las dañadas no pueden superar la cantidad; si el producto vence, escribe su fecha (posterior a hoy).</p>}
        <div className={styles.invoiceTotals}>
          <dl>
            {taxedRates.length > 0 && <div><dt>Subtotal IVA {taxedRates.map((r) => `${formatNumber(r)} %`).join(' / ')}</dt><dd>{formatMoney(subtotalTaxed)}</dd></div>}
            <div><dt>Subtotal IVA 0 %</dt><dd>{formatMoney(subtotalZero)}</dd></div>
            <div><dt>IVA</dt><dd>{formatMoney(tax)}</dd></div>
            <div className={styles.invoiceTotal}><dt>Total</dt><dd>{formatMoney(total)}</dd></div>
          </dl>
          <Field label="Total impreso en la factura" hint={difference === null ? 'Opcional: para comprobar que cuadra.' : Math.abs(difference) <= 0.05 ? 'Cuadra con la factura.' : `No cuadra: diferencia ${formatMoney(difference)}.`}>
            <Input inputMode="decimal" placeholder="0,00" value={form.declared_total} onChange={(e) => set({ declared_total: e.target.value })} />
          </Field>
        </div>
        <div className={styles.reviewBox}>
          <span>Al inventario entra <b>{formatMoney(subtotalTaxed + subtotalZero)}</b> a costo</span>
          <span className={styles.muted}>El IVA de la factura es crédito tributario: no forma parte del costo del inventario.</span>
          <Button icon={<Plus size={16} />} loading={saving} disabled={!supplierId || !invoiceOk || !lines.length || Boolean(lineError) || lines.some((l) => !Number(l.quantity) || !(money(l.unit_cost) > 0))} onClick={() => void save()}>
            Registrar compra
          </Button>
        </div>
      </section>
    </div>
  );
}

// ─── Historial ──────────────────────────────────────────────────────────────

function HistoryTab({ noteId }: { noteId: string | null }) {
  const [source, setSource] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [note, setNote] = useState<string | null>(noteId);
  useOnChange(noteId, (id) => {
    if (id) setNote(id);
  });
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
          <thead><tr><th>Recepción</th><th>Origen</th><th>Proveedor / documento</th><th>Bodega</th><th className={styles.num}>Unidades</th><th className={styles.num}>Valor a costo</th><th>Cerrada</th><th /></tr></thead>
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
                <td className={styles.num}><Button variant="ghost" size="sm" icon={<FileText size={14} />} onClick={() => setNote(r.id)}>Nota de ingreso</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.loading && !(data.data?.items ?? []).length && <p className={styles.emptyRow}>Sin recepciones.</p>}
      </div>
      <Pagination page={page} pageSize={25} total={data.data?.total ?? 0} noun="recepciones" onPage={setPage} />
      {note && <ReceiptNoteView id={note} onClose={() => setNote(null)} />}
    </div>
  );
}
