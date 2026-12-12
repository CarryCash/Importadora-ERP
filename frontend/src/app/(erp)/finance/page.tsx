'use client';

import { Suspense, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Ban, Banknote, Plus, Save } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, PageHeader, Pagination, Select, Tabs, useFeedback } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import type { SupplierList } from '../suppliers/_lib/suppliers';
import styles from '../_bodega/bodega.module.css';
import { CashflowTab, DepositsTab, ReconciliationTab } from './TreasuryTabs';
import { ReceivablesTab } from './ReceivablesTab';
import { useOnChange } from '@/lib/use-on-change';

/*
 * Finanzas, etapa 1 (D44): Resumen del período, Por pagar (deudas con proveedores que se crean solas
 * desde compras, importaciones y gastos) y Gastos del negocio. Etapa 2 (D47): Por cobrar, solo si
 * la empresa vende a crédito (Configuración → «Vendo a crédito»).
 */

interface Summary {
  period: { from: string; to: string };
  sales: { count: number; gross: number; returns: number; net: number; total_with_tax: number };
  cost_of_sales: number;
  gross_margin: number;
  margin_percent: number;
  expenses: number;
  expenses_by_category: Array<{ category: string; label: string; total: number }>;
  net_profit: number;
  iva: { sales: number; purchases: number; balance: number; detail: { purchases: number; imports: number; import_costs: number; expenses: number } };
  payables: { open: number; overdue: number; next_7_days: number; documents: number };
  paid_in_period: number;
  receivables: { open: number; overdue: number; documents: number };
  collected_in_period: number;
  credit_sales: boolean;
}
interface PayableRow { id: string; source_type: string; source_label: string; document_number: string | null; document_date: string; due_date: string; description: string | null; total: number; paid_amount: number; balance: number; status: string; supplier: string | null; days_overdue: number }
interface PayablesList { items: PayableRow[]; total: number; aging: { current: number; d30: number; d60: number; d60plus: number; total: number }; by_supplier: Array<{ supplier: string; supplier_id: string | null; balance: number; overdue: number }>; methods: Record<string, string> }
interface PayableDetail extends PayableRow { subtotal: number; tax: number; reference: string | null; import_id: string | null; source_id: string; void_reason: string | null; payments: Array<{ id: string; payment_date: string; amount: number; method: string; reference: string | null; notes: string | null; voided_at: string | null; void_reason: string | null; created_by: string | null }>; methods: Record<string, string> }
interface ExpenseRow { id: string; date: string; category: string; category_label: string; description: string; amount: number; iva_amount: number; invoice_number: string | null; supplier: string | null; cost_center: string | null; voided_at: string | null; void_reason: string | null; payable_id: string | null; payable_status: string | null; balance: number | null }
interface ExpensesList { items: ExpenseRow[]; totals: { amount: number; iva: number }; categories: Record<string, string>; methods: Record<string, string> }
interface CostCenter { id: string; code: string; name: string; description: string | null; budget_amount: number; is_active: boolean; month_spent: number }

const STATUS: Record<string, { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }> = {
  open: { label: 'Por pagar', tone: 'warning' },
  partial: { label: 'Abonada', tone: 'info' },
  paid: { label: 'Pagada', tone: 'success' },
  void: { label: 'Anulada', tone: 'neutral' },
};
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
const monthStart = () => `${todayEc().slice(0, 8)}01`;
type TabId = 'summary' | 'payables' | 'receivables' | 'expenses' | 'reconcile' | 'deposits' | 'cashflow';
const TAB_IDS: TabId[] = ['summary', 'payables', 'receivables', 'expenses', 'reconcile', 'deposits', 'cashflow'];

export default function FinancePage() {
  return (
    <Suspense fallback={null}>
      <FinanceView />
    </Suspense>
  );
}

function FinanceView() {
  const { user } = useAuth();
  const canWrite = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) || Boolean(user?.permissions?.includes('finance.write'));
  // Enlaces del buscador (D66): ?tab=payables&open=<id> abre la cuenta; ?tab=expenses&day=AAAA-MM-DD muestra ese día.
  const params = useSearchParams();
  const askedTab = params.get('tab');
  const askedOpen = params.get('open');
  const askedDay = params.get('day');
  const validDay = askedDay && /^\d{4}-\d{2}-\d{2}$/.test(askedDay) ? askedDay : null;
  const [tab, setTab] = useState<TabId>((TAB_IDS.includes(askedTab as TabId) ? askedTab : 'summary') as TabId);
  const has = (p: string) => user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) || Boolean(user?.permissions?.includes(p));
  const canTreasury = has('treasury.read');
  const canTreasuryManage = has('treasury.manage');
  const [from, setFrom] = useState(validDay ?? monthStart());
  const [to, setTo] = useState(validDay ?? todayEc());
  useOnChange(`${askedTab}|${validDay}`, () => {
    if (TAB_IDS.includes(askedTab as TabId)) setTab(askedTab as TabId);
    if (validDay) {
      setFrom(validDay);
      setTo(validDay);
    }
  });
  // Por cobrar solo aparece si la empresa vende a crédito (o si quedaron deudas de antes).
  const summary = useApiQuery<Summary>(`/api/finance/summary${toQuery({ from, to })}`, { staleTime: 0 });
  const credit = Boolean(summary.data?.credit_sales || (summary.data?.receivables.open ?? 0) > 0 || tab === 'receivables');
  const items = [{ id: 'summary', label: 'Resumen' }, { id: 'payables', label: 'Por pagar' }, ...(credit ? [{ id: 'receivables', label: 'Por cobrar' }] : []), { id: 'expenses', label: 'Gastos' }, ...(canTreasury ? [{ id: 'reconcile', label: 'Conciliación bancaria' }, { id: 'deposits', label: 'Depósitos' }, { id: 'cashflow', label: 'Flujo de caja' }] : [])];
  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader eyebrow="Finanzas" title="Finanzas" description="Cómo va el negocio en el período, lo que debes a proveedores, los gastos, la conciliación bancaria y el flujo de caja." />
      <Tabs value={tab} onChange={(t) => setTab(t as TabId)} label="Finanzas" items={items}>
        <div className={styles.tab}>
          {(tab === 'summary' || tab === 'expenses') && (
            <div className={styles.filters}>
              <Field label="Desde"><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
              <Field label="Hasta"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
              <Button size="sm" variant="ghost" onClick={() => { setFrom(monthStart()); setTo(todayEc()); }}>Este mes</Button>
            </div>
          )}
          {tab === 'summary' && <SummaryTab from={from} to={to} goPayables={() => setTab('payables')} goReceivables={() => setTab('receivables')} />}
          {tab === 'payables' && <PayablesTab canWrite={canWrite} openId={askedOpen && /^[0-9a-f-]{36}$/i.test(askedOpen) ? askedOpen : null} />}
          {tab === 'receivables' && <ReceivablesTab canWrite={canWrite} />}
          {tab === 'expenses' && <ExpensesTab from={from} to={to} canWrite={canWrite} />}
          {tab === 'reconcile' && canTreasury && <ReconciliationTab canManage={canTreasuryManage} />}
          {tab === 'deposits' && canTreasury && <DepositsTab canManage={canTreasuryManage} />}
          {tab === 'cashflow' && canTreasury && <CashflowTab canManage={canTreasuryManage} />}
        </div>
      </Tabs>
    </main>
  );
}

// ─── Resumen ────────────────────────────────────────────────────────────────

function SummaryTab({ from, to, goPayables, goReceivables }: { from: string; to: string; goPayables: () => void; goReceivables: () => void }) {
  const q = useApiQuery<Summary>(`/api/finance/summary${toQuery({ from, to })}`, { staleTime: 0 });
  const d = q.data;
  if (!d) return <p className={styles.muted}>{q.error ? q.error.message : 'Calculando…'}</p>;
  const row = (label: string, value: number, opts: { strong?: boolean; minus?: boolean; hint?: string } = {}) => (
    <div className={opts.strong ? styles.invoiceTotal : undefined}><dt>{label}{opts.hint && <small className={styles.muted}> · {opts.hint}</small>}</dt><dd>{opts.minus && value ? '−' : ''}{formatMoney(Math.abs(value))}</dd></div>
  );
  return (
    <div className={styles.tab}>
      <div className={styles.kpis}>
        <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Ventas sin IVA</span><strong>{formatMoney(d.sales.net)}</strong><small>{formatNumber(d.sales.count)} ventas</small></div>
        <div className={`${styles.kpi} ${styles.kpiStatic} ${d.gross_margin >= 0 ? styles.tone_success : styles.tone_danger}`}><span>Margen</span><strong>{formatMoney(d.gross_margin)}</strong><small>{formatNumber(d.margin_percent)} % de las ventas</small></div>
        <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Gastos</span><strong>{formatMoney(d.expenses)}</strong></div>
        <div className={`${styles.kpi} ${styles.kpiStatic} ${d.net_profit >= 0 ? styles.tone_success : styles.tone_danger}`}><span>Utilidad</span><strong>{formatMoney(d.net_profit)}</strong><small>margen − gastos</small></div>
        <button type="button" className={`${styles.kpi} ${d.payables.overdue > 0 ? styles.tone_danger : styles.tone_neutral}`} onClick={goPayables}><span>Por pagar</span><strong>{formatMoney(d.payables.open)}</strong><small>{d.payables.overdue > 0 ? `${formatMoney(d.payables.overdue)} vencido` : `${formatMoney(d.payables.next_7_days)} vence en 7 días`}</small></button>
        {(d.credit_sales || d.receivables.open > 0) && (
          <button type="button" className={`${styles.kpi} ${d.receivables.overdue > 0 ? styles.tone_warning : styles.tone_neutral}`} onClick={goReceivables}><span>Por cobrar</span><strong>{formatMoney(d.receivables.open)}</strong><small>{d.receivables.overdue > 0 ? `${formatMoney(d.receivables.overdue)} vencido` : `${formatNumber(d.receivables.documents)} ventas a crédito`}</small></button>
        )}
      </div>
      <div className={styles.columns2}>
        <section className={styles.card}>
          <h3>Resultado del período</h3>
          <p className={styles.muted}>{formatDate(d.period.from)} al {formatDate(d.period.to)}</p>
          <dl className={styles.noteTotals} style={{ width: '100%' }}>
            {row('Ventas sin IVA', d.sales.gross)}
            {d.sales.returns > 0 && row('Devoluciones', d.sales.returns, { minus: true })}
            {row('Ventas netas', d.sales.net, { strong: true })}
            {row('Costo de lo vendido', d.cost_of_sales, { minus: true, hint: 'al costo de cada lote' })}
            {row('Margen bruto', d.gross_margin, { strong: true })}
            {row('Gastos del negocio', d.expenses, { minus: true })}
            {row('Utilidad', d.net_profit, { strong: true })}
          </dl>
          {d.expenses_by_category.length > 0 && (
            <ul className={styles.panelList}>
              {d.expenses_by_category.map((c) => <li key={c.category}><span>{c.label}</span><strong>{formatMoney(c.total)}</strong></li>)}
            </ul>
          )}
        </section>
        <section className={styles.card}>
          <h3>IVA del período</h3>
          <dl className={styles.noteTotals} style={{ width: '100%' }}>
            {row('IVA cobrado en ventas', d.iva.sales)}
            {row('IVA pagado en compras nacionales', d.iva.detail.purchases, { minus: true })}
            {row('IVA pagado en importaciones', d.iva.detail.imports, { minus: true, hint: 'en la aduana' })}
            {row('IVA de gastos de importación', d.iva.detail.import_costs, { minus: true })}
            {row('IVA de gastos del negocio', d.iva.detail.expenses, { minus: true })}
            {row(d.iva.balance >= 0 ? 'IVA por pagar (estimado)' : 'Crédito tributario a favor', d.iva.balance, { strong: true })}
          </dl>
          <p className={styles.muted}>Referencial para la declaración mensual: no reemplaza la revisión de tu contador (retenciones, crédito de meses anteriores, proporcionalidad).</p>
          <h3>Pagos del período</h3>
          <p>{formatMoney(d.paid_in_period)} pagados a proveedores y gastos.</p>
          {(d.credit_sales || d.collected_in_period > 0) && <p>{formatMoney(d.collected_in_period)} cobrados a clientes por ventas a crédito.</p>}
        </section>
      </div>
    </div>
  );
}

// ─── Por pagar ──────────────────────────────────────────────────────────────

function PayablesTab({ canWrite, openId }: { canWrite: boolean; openId: string | null }) {
  const [view, setView] = useState('open');
  const [source, setSource] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(openId);
  useOnChange(openId, (id) => {
    if (id) setOpen(id);
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const data = useApiQuery<PayablesList>(`/api/finance/payables${toQuery({ view, source, search: query, page, pageSize: 25 })}`, { staleTime: 0 });
  const a = data.data?.aging;
  const rows = data.data?.items ?? [];
  return (
    <div className={styles.tab}>
      <div className={styles.kpis}>
        <button type="button" className={`${styles.kpi} ${styles.tone_neutral}`} onClick={() => { setView('open'); setPage(1); }}><span>Por vencer</span><strong>{formatMoney(a?.current ?? 0)}</strong></button>
        <button type="button" className={`${styles.kpi} ${styles.tone_warning}`} onClick={() => { setView('overdue'); setPage(1); }}><span>Vencido 1–30 días</span><strong>{formatMoney(a?.d30 ?? 0)}</strong></button>
        <button type="button" className={`${styles.kpi} ${styles.tone_danger}`} onClick={() => { setView('overdue'); setPage(1); }}><span>Vencido 31–60</span><strong>{formatMoney(a?.d60 ?? 0)}</strong></button>
        <button type="button" className={`${styles.kpi} ${styles.tone_danger}`} onClick={() => { setView('overdue'); setPage(1); }}><span>Vencido más de 60</span><strong>{formatMoney(a?.d60plus ?? 0)}</strong></button>
        <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Total por pagar</span><strong>{formatMoney(a?.total ?? 0)}</strong></div>
      </div>
      <div className={styles.filters}>
        <Field label="Buscar">
          <Input value={search} placeholder="Proveedor, factura o detalle" onChange={(e) => { const v = e.target.value; setSearch(v); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => { setQuery(v.trim()); setPage(1); }, 300); }} />
        </Field>
        <Field label="Mostrar">
          <Select value={view} onChange={(e) => { setView(e.target.value); setPage(1); }}>
            <option value="open">Pendientes</option>
            <option value="overdue">Vencidas</option>
            <option value="paid">Pagadas</option>
            <option value="void">Anuladas</option>
            <option value="all">Todas</option>
          </Select>
        </Field>
        <Field label="Origen">
          <Select value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }}>
            <option value="">Todos</option>
            <option value="purchase">Compras nacionales</option>
            <option value="import">Importaciones</option>
            <option value="import_cost">Gastos de importación</option>
            <option value="import_customs">Liquidación aduanera</option>
            <option value="expense">Gastos del negocio</option>
          </Select>
        </Field>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr><th>Proveedor</th><th>Documento</th><th>Vence</th><th>Estado</th><th className={styles.num}>Total</th><th className={styles.num}>Saldo</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => {
              const st = STATUS[r.status] ?? STATUS.open;
              const overdue = ['open', 'partial'].includes(r.status) && r.days_overdue > 0;
              return (
                <tr key={r.id}>
                  <td><strong>{r.supplier ?? 'Sin proveedor'}</strong><span className={styles.muted}>{r.source_label}{r.description ? ` · ${r.description}` : ''}</span></td>
                  <td className={styles.mono}>{r.document_number ?? '—'}<span className={styles.muted}>{formatDate(r.document_date)}</span></td>
                  <td>{formatDate(r.due_date)}{overdue && <span className={`${styles.muted} ${styles.bad}`}>vencida hace {r.days_overdue} días</span>}</td>
                  <td><Badge tone={st.tone}>{st.label}</Badge></td>
                  <td className={styles.num}>{formatMoney(r.total)}</td>
                  <td className={styles.num}><strong>{formatMoney(r.balance)}</strong></td>
                  <td className={styles.num}><Button size="sm" variant={['open', 'partial'].includes(r.status) && canWrite ? 'primary' : 'ghost'} icon={<Banknote size={14} />} onClick={() => setOpen(r.id)}>{['open', 'partial'].includes(r.status) && canWrite ? 'Pagar' : 'Ver'}</Button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!data.loading && !rows.length && <p className={styles.emptyRow}>{data.error ? data.error.message : 'No hay deudas con estos filtros.'}</p>}
      </div>
      <Pagination page={page} pageSize={25} total={data.data?.total ?? 0} noun="deudas" onPage={setPage} />
      {(data.data?.by_supplier ?? []).length > 0 && (
        <section className={styles.card}>
          <h3>A quién se le debe más</h3>
          <ul className={styles.panelList}>
            {data.data!.by_supplier.map((s) => (
              <li key={`${s.supplier_id}-${s.supplier}`}><span>{s.supplier}{s.overdue > 0 && <span className={`${styles.muted} ${styles.bad}`}> · {formatMoney(s.overdue)} vencido</span>}</span><strong>{formatMoney(s.balance)}</strong></li>
            ))}
          </ul>
        </section>
      )}
      {open && <PayableDialog id={open} canWrite={canWrite} onClose={() => setOpen(null)} onChanged={() => void data.refresh()} />}
    </div>
  );
}

function PayableDialog({ id, canWrite, onClose, onChanged }: { id: string; canWrite: boolean; onClose: () => void; onChanged: () => void }) {
  const { toast } = useFeedback();
  const q = useApiQuery<PayableDetail>(`/api/finance/payables/${id}`, { staleTime: 0 });
  const d = q.data;
  const [form, setForm] = useState({ amount: '', payment_date: todayEc(), method: 'transfer', reference: '', notes: '', payment_method_id: '' });
  // D77: forma de pago configurada (su cuenta contable define de qué banco o caja sale el dinero).
  const configured = (useApiQuery<{ methods: Array<{ id: string; name: string; kind: string }> }>('/api/company/payment-methods', { staleTime: 60_000 }).data?.methods ?? []).filter((m) => m.kind === form.method);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const canPay = canWrite && d && ['open', 'partial'].includes(d.status);
  const amount = Number(form.amount.replace(',', '.'));

  async function pay() {
    setSaving(true);
    try {
      await api.post(`/api/finance/payables/${id}/payments`, { ...form, amount: form.amount.replace(',', '.'), payment_method_id: form.payment_method_id || null });
      toast('Pago registrado.', 'success');
      setForm((c) => ({ ...c, amount: '', reference: '', notes: '' }));
      void q.refresh();
      onChanged();
    } catch (err) {
      toast(message(err, 'No se pudo registrar el pago.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function voidPayment() {
    if (!voiding) return;
    setSaving(true);
    try {
      await api.post(`/api/finance/payments/${voiding}/void`, { reason: reason.trim() });
      toast('Pago anulado: el saldo volvió a la deuda.', 'success');
      setVoiding(null);
      setReason('');
      void q.refresh();
      onChanged();
    } catch (err) {
      toast(message(err, 'No se pudo anular el pago.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={d ? `${d.supplier ?? 'Deuda'} · ${d.document_number ?? d.source_label}` : 'Deuda'}
      description={d ? `${d.source_label}${d.reference ? ` · ${d.reference}` : ''} · emitida ${formatDate(d.document_date)} · vence ${formatDate(d.due_date)}` : undefined}
      footer={<Button variant="secondary" onClick={onClose}>Cerrar</Button>}
    >
      {!d ? <p className={styles.muted}>{q.error ? q.error.message : 'Cargando…'}</p> : (
        <div className={styles.tab}>
          <div className={styles.kpis}>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Total</span><strong>{formatMoney(d.total)}</strong><small>{d.tax > 0 ? `incluye IVA ${formatMoney(d.tax)}` : 'sin IVA'}</small></div>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Pagado</span><strong>{formatMoney(d.paid_amount)}</strong></div>
            <div className={`${styles.kpi} ${styles.kpiStatic} ${d.balance > 0 ? styles.tone_warning : styles.tone_success}`}><span>Saldo</span><strong>{formatMoney(d.balance)}</strong></div>
          </div>
          {d.description && <p className={styles.muted}>{d.description}{d.import_id && <> · <Link href={`/imports/${d.import_id}`}>Ver importación</Link></>}</p>}
          {d.status === 'void' && <p className={styles.warnBox}>Anulada: {d.void_reason}</p>}
          {canPay && (
            <section className={styles.card}>
              <h3>Registrar pago o abono</h3>
              <div className={styles.grid3}>
                <Field label="Monto" required hint={`Saldo ${formatMoney(d.balance)}`}>
                  <div className={styles.rowActions}>
                    <Input inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: e.target.value })} />
                    <Button size="sm" variant="ghost" onClick={() => set({ amount: d.balance.toFixed(2) })}>Todo</Button>
                  </div>
                </Field>
                <Field label="Fecha"><Input type="date" value={form.payment_date} max={todayEc()} onChange={(e) => set({ payment_date: e.target.value })} /></Field>
                <Field label="Forma de pago">
                  <Select value={form.method} onChange={(e) => set({ method: e.target.value, payment_method_id: '' })}>
                    {Object.entries(d.methods).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </Select>
                </Field>
                {configured.length > 0 && (
                  <Field label="Pagado desde" hint="Define la cuenta contable (banco o caja) de la que sale el dinero.">
                    <Select value={form.payment_method_id} onChange={(e) => set({ payment_method_id: e.target.value })}>
                      <option value="">Cuenta por defecto</option>
                      {configured.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </Select>
                  </Field>
                )}
                <Field label={form.method === 'cheque' ? 'N.º de cheque' : 'Comprobante / referencia'} required={['transfer', 'cheque'].includes(form.method)}>
                  <Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} />
                </Field>
                <Field label="Nota"><Input value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
              </div>
              <div className={styles.rowActions}>
                <Button icon={<Banknote size={16} />} loading={saving} disabled={!(amount > 0) || amount > d.balance + 0.005 || (['transfer', 'cheque'].includes(form.method) && !form.reference.trim())} onClick={() => void pay()}>Registrar pago</Button>
              </div>
            </section>
          )}
          <h3>Pagos</h3>
          {!d.payments.length ? <p className={styles.muted}>Todavía no hay pagos.</p> : (
            <table className={styles.table}>
              <thead><tr><th>Fecha</th><th>Forma</th><th>Referencia</th><th className={styles.num}>Monto</th><th /></tr></thead>
              <tbody>
                {d.payments.map((p) => (
                  <tr key={p.id} style={p.voided_at ? { opacity: 0.55 } : undefined}>
                    <td>{formatDate(p.payment_date)}<span className={styles.muted}>{p.created_by ?? ''}</span></td>
                    <td>{d.methods[p.method] ?? p.method}</td>
                    <td className={styles.mono}>{p.reference ?? '—'}{p.voided_at && <span className={styles.muted}>Anulado: {p.void_reason}</span>}</td>
                    <td className={styles.num}>{p.voided_at ? <s>{formatMoney(p.amount)}</s> : formatMoney(p.amount)}</td>
                    <td className={styles.num}>{canWrite && !p.voided_at && <Button size="sm" variant="ghost" icon={<Ban size={14} />} onClick={() => { setVoiding(p.id); setReason(''); }}>Anular</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {voiding && (
            <section className={styles.card}>
              <h3>Anular pago</h3>
              <Field label="Motivo" required><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Registrado dos veces, monto equivocado…" /></Field>
              <div className={styles.rowActions}>
                <Button variant="secondary" onClick={() => setVoiding(null)} disabled={saving}>Volver</Button>
                <Button variant="danger" loading={saving} disabled={reason.trim().length < 5} onClick={() => void voidPayment()}>Anular pago</Button>
              </div>
            </section>
          )}
        </div>
      )}
    </Dialog>
  );
}

// ─── Gastos ─────────────────────────────────────────────────────────────────

function ExpensesTab({ from, to, canWrite }: { from: string; to: string; canWrite: boolean }) {
  const { toast } = useFeedback();
  const [category, setCategory] = useState('');
  const [creating, setCreating] = useState(false);
  const [voiding, setVoiding] = useState<ExpenseRow | null>(null);
  const [reason, setReason] = useState('');
  const [costCenters, setCostCenters] = useState(false);
  const data = useApiQuery<ExpensesList>(`/api/finance/expenses${toQuery({ from, to, category })}`, { staleTime: 0 });
  const rows = data.data?.items ?? [];

  async function voidExpense() {
    if (!voiding) return;
    try {
      await api.post(`/api/finance/expenses/${voiding.id}/void`, { reason: reason.trim() });
      toast('Gasto anulado.', 'success');
      setVoiding(null);
      void data.refresh();
    } catch (err) {
      toast(message(err, 'No se pudo anular el gasto.'), 'error');
    }
  }

  return (
    <div className={styles.tab}>
      <div className={styles.filters}>
        <Field label="Categoría">
          <Select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Todas</option>
            {Object.entries(data.data?.categories ?? {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <span className={styles.muted}>Total {formatMoney(data.data?.totals.amount ?? 0)} + IVA {formatMoney(data.data?.totals.iva ?? 0)}</span>
        <Button variant="ghost" onClick={() => setCostCenters(true)}>Centros de costo</Button>
        {canWrite && <Button icon={<Plus size={16} />} onClick={() => setCreating(true)}>Registrar gasto</Button>}
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr><th>Fecha</th><th>Gasto</th><th>Proveedor / factura</th><th>Pago</th><th className={styles.num}>Sin IVA</th><th className={styles.num}>IVA</th><th /></tr></thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.id} style={e.voided_at ? { opacity: 0.55 } : undefined}>
                <td>{formatDate(e.date)}</td>
                <td><strong>{e.description}</strong><span className={styles.muted}>{e.category_label}{e.cost_center ? ` · ${e.cost_center}` : ''}</span></td>
                <td>{e.supplier ?? '—'}<span className={styles.muted}>{e.invoice_number ?? ''}</span></td>
                <td>
                  {e.voided_at ? <Badge tone="neutral">Anulado</Badge> : e.payable_status === 'paid' ? <Badge tone="success">Pagado</Badge> : <Badge tone="warning">Debe {formatMoney(e.balance ?? 0)}</Badge>}
                </td>
                <td className={styles.num}>{formatMoney(e.amount)}</td>
                <td className={styles.num}>{formatMoney(e.iva_amount)}</td>
                <td className={styles.num}>{canWrite && !e.voided_at && <Button size="sm" variant="ghost" icon={<Ban size={14} />} onClick={() => { setVoiding(e); setReason(''); }}>Anular</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data.loading && !rows.length && <p className={styles.emptyRow}>{data.error ? data.error.message : 'No hay gastos en este período.'}</p>}
      </div>
      {creating && <ExpenseDialog categories={data.data?.categories ?? {}} methods={data.data?.methods ?? {}} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); void data.refresh(); }} />}
      {costCenters && <CostCentersDialog canWrite={canWrite} onClose={() => setCostCenters(false)} />}
      {voiding && (
        <Dialog
          open
          onClose={() => setVoiding(null)}
          title={`Anular gasto: ${voiding.description}`}
          description="Si ya tiene pagos, primero anula los pagos en Por pagar."
          footer={<><Button variant="secondary" onClick={() => setVoiding(null)}>Volver</Button><Button variant="danger" disabled={reason.trim().length < 5} onClick={() => void voidExpense()}>Anular</Button></>}
        >
          <Field label="Motivo" required><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </Dialog>
      )}
    </div>
  );
}

function ExpenseDialog({ categories, methods, onClose, onSaved }: { categories: Record<string, string>; methods: Record<string, string>; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const suppliers = useApiQuery<SupplierList>('/api/supplier-admin/suppliers?type=national&status=current&pageSize=100');
  const centers = useApiQuery<CostCenter[]>('/api/finance/cost-centers');
  const [form, setForm] = useState({
    date: todayEc(), category: 'rent', description: '', supplier_id: '', supplier_name: '', invoice_number: '', amount: '', iva_rate: '15',
    cost_center_id: '', paid_now: true, payment_method: 'transfer', payment_reference: '', due_date: '',
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const base = Number(form.amount.replace(',', '.')) || 0;
  const iva = Math.round(base * Number(form.iva_rate)) / 100;
  const formatInvoice = (v: string) => {
    const digits = v.replace(/\D/g, '').slice(0, 15);
    return [digits.slice(0, 3), digits.slice(3, 6), digits.slice(6)].filter(Boolean).join('-');
  };
  const valid = form.description.trim().length >= 3 && base > 0 && (!form.paid_now || !['transfer', 'cheque'].includes(form.payment_method) || form.payment_reference.trim());

  async function save() {
    setSaving(true);
    try {
      await api.post('/api/finance/expenses', {
        ...form,
        amount: form.amount.replace(',', '.'),
        iva_rate: Number(form.iva_rate),
        supplier_id: form.supplier_id || null,
        supplier_name: form.supplier_id ? null : form.supplier_name,
        cost_center_id: form.cost_center_id || null,
        due_date: form.paid_now ? null : form.due_date || null,
      });
      toast(form.paid_now ? 'Gasto registrado y pagado.' : 'Gasto registrado: queda en Por pagar.', 'success');
      onSaved();
    } catch (err) {
      toast(message(err, 'No se pudo registrar el gasto.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title="Registrar gasto"
      description="Gastos del negocio (no mercadería): arriendo, servicios, sueldos, honorarios… El IVA de la factura es crédito tributario."
      footer={<><Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button><Button icon={<Save size={16} />} loading={saving} disabled={!valid} onClick={() => void save()}>Registrar ({formatMoney(base + iva)})</Button></>}
    >
      <div className={styles.grid3}>
        <Field label="Fecha"><Input type="date" value={form.date} max={todayEc()} onChange={(e) => set({ date: e.target.value })} /></Field>
        <Field label="Categoría">
          <Select value={form.category} onChange={(e) => set({ category: e.target.value })}>
            {Object.entries(categories).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Detalle" required><Input value={form.description} onChange={(e) => set({ description: e.target.value })} placeholder="Arriendo de diciembre" /></Field>
        <Field label="Proveedor" hint="Si no está registrado, escribe el nombre.">
          <Select value={form.supplier_id} onChange={(e) => set({ supplier_id: e.target.value })}>
            <option value="">— Otro —</option>
            {(suppliers.data?.items ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        {!form.supplier_id && <Field label="Nombre del proveedor"><Input value={form.supplier_name} onChange={(e) => set({ supplier_name: e.target.value })} /></Field>}
        <Field label="N.º de factura"><Input value={form.invoice_number} placeholder="001-001-000000123" onChange={(e) => set({ invoice_number: formatInvoice(e.target.value) })} /></Field>
        <Field label="Monto sin IVA" required><Input inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: e.target.value })} /></Field>
        <Field label="IVA">
          <Select value={form.iva_rate} onChange={(e) => set({ iva_rate: e.target.value })}>
            <option value="15">15 %</option><option value="5">5 %</option><option value="0">0 % / no objeto</option>
          </Select>
        </Field>
        <Field label="Centro de costo">
          <Select value={form.cost_center_id} onChange={(e) => set({ cost_center_id: e.target.value })}>
            <option value="">—</option>
            {(centers.data ?? []).filter((c) => c.is_active).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
          </Select>
        </Field>
      </div>
      <label className={styles.checkItem}>
        <input type="checkbox" checked={form.paid_now} onChange={(e) => set({ paid_now: e.target.checked })} />
        <span><strong>Se pagó en el momento</strong><small>Si no, queda en Por pagar hasta su vencimiento.</small></span>
      </label>
      <div className={styles.grid3}>
        {form.paid_now ? (
          <>
            <Field label="Forma de pago">
              <Select value={form.payment_method} onChange={(e) => set({ payment_method: e.target.value })}>
                {Object.entries(methods).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
            <Field label={form.payment_method === 'cheque' ? 'N.º de cheque' : 'Comprobante / referencia'} required={['transfer', 'cheque'].includes(form.payment_method)}>
              <Input value={form.payment_reference} onChange={(e) => set({ payment_reference: e.target.value })} />
            </Field>
          </>
        ) : (
          <Field label="Vence el" hint="Vacío: según los días de crédito del proveedor."><Input type="date" value={form.due_date} min={form.date} onChange={(e) => set({ due_date: e.target.value })} /></Field>
        )}
      </div>
    </Dialog>
  );
}

function CostCentersDialog({ canWrite, onClose }: { canWrite: boolean; onClose: () => void }) {
  const { toast } = useFeedback();
  const q = useApiQuery<CostCenter[]>('/api/finance/cost-centers', { staleTime: 0 });
  const [form, setForm] = useState({ code: '', name: '', budget_amount: '' });
  async function add() {
    try {
      await api.post('/api/finance/cost-centers', { ...form, budget_amount: Number(form.budget_amount.replace(',', '.')) || 0 });
      toast('Centro de costo creado.', 'success');
      setForm({ code: '', name: '', budget_amount: '' });
      void q.refresh();
    } catch (err) {
      toast(message(err, 'No se pudo crear.'), 'error');
    }
  }
  async function toggle(c: CostCenter) {
    try {
      await api.patch(`/api/finance/cost-centers/${c.id}`, { name: c.name, description: c.description, budget_amount: c.budget_amount, is_active: !c.is_active });
      void q.refresh();
    } catch (err) {
      toast(message(err, 'No se pudo cambiar.'), 'error');
    }
  }
  return (
    <Dialog open size="wide" onClose={onClose} title="Centros de costo" description="Para saber en qué área se gasta. El presupuesto es mensual." footer={<Button variant="secondary" onClick={onClose}>Cerrar</Button>}>
      <table className={styles.table}>
        <thead><tr><th>Código</th><th>Nombre</th><th className={styles.num}>Gastado este mes</th><th className={styles.num}>Presupuesto</th><th /></tr></thead>
        <tbody>
          {(q.data ?? []).map((c) => (
            <tr key={c.id} style={c.is_active ? undefined : { opacity: 0.55 }}>
              <td className={styles.mono}>{c.code}</td>
              <td>{c.name}</td>
              <td className={styles.num}>{formatMoney(c.month_spent)}{c.budget_amount > 0 && c.month_spent > c.budget_amount && <span className={`${styles.muted} ${styles.bad}`}>sobre el presupuesto</span>}</td>
              <td className={styles.num}>{c.budget_amount ? formatMoney(c.budget_amount) : '—'}</td>
              <td className={styles.num}>{canWrite && <Button size="sm" variant="ghost" onClick={() => void toggle(c)}>{c.is_active ? 'Desactivar' : 'Activar'}</Button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {canWrite && (
        <div className={styles.filters}>
          <Field label="Código"><Input value={form.code} placeholder="CC-VEN" onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} /></Field>
          <Field label="Nombre"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Presupuesto mensual"><Input inputMode="decimal" value={form.budget_amount} onChange={(e) => setForm({ ...form, budget_amount: e.target.value })} /></Field>
          <Button icon={<Plus size={16} />} disabled={form.code.trim().length < 2 || form.name.trim().length < 3} onClick={() => void add()}>Agregar</Button>
        </div>
      )}
    </Dialog>
  );
}
