'use client';

import { useRef, useState } from 'react';
import { Ban, HandCoins } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Pagination, Select, useFeedback } from '@/components/ui';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney } from '@/lib/format';
import styles from '../_bodega/bodega.module.css';

/*
 * Por cobrar (D47): deudas de clientes por ventas a crédito del POS, su antigüedad y los cobros.
 * Aquí se registran los cobros que llegan a la oficina (transferencia, cheque, depósito…); el
 * efectivo se cobra en la caja (POS → Cobrar deuda) para que entre al arqueo.
 */

interface ReceivableRow { id: string; sale_id: string; document_number: string; document_date: string; due_date: string; total: number; paid_amount: number; balance: number; status: string; customer_id: string; customer: string; identification_number: string | null; days_overdue: number }
interface ReceivablesList { items: ReceivableRow[]; total: number; aging: { current: number; d30: number; d60: number; d60plus: number; total: number }; by_customer: Array<{ customer: string; customer_id: string; credit_limit: number; balance: number; overdue: number }>; methods: Record<string, string> }
interface ReceivableDetail extends ReceivableRow {
  phone: string | null; email: string | null; sale_total: number; authorized_by_name: string | null; created_by_name: string | null; void_reason: string | null;
  payments: Array<{ id: string; payment_number: string; payment_date: string; amount: number; method: string; method_label: string; method_name: string | null; reference: string | null; notes: string | null; voided_at: string | null; void_reason: string | null; at_register: boolean; created_by: string | null }>;
  methods: Record<string, string>;
}

const STATUS: Record<string, { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }> = {
  open: { label: 'Por cobrar', tone: 'warning' },
  partial: { label: 'Abonada', tone: 'info' },
  paid: { label: 'Cobrada', tone: 'success' },
  void: { label: 'Anulada', tone: 'neutral' },
};
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });

export function ReceivablesTab({ canWrite }: { canWrite: boolean }) {
  const [view, setView] = useState('open');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const data = useApiQuery<ReceivablesList>(`/api/finance/receivables${toQuery({ view, search: query, page, pageSize: 25 })}`, { staleTime: 0 });
  const a = data.data?.aging;
  const rows = data.data?.items ?? [];
  const go = (v: string) => { setView(v); setPage(1); };
  return (
    <div className={styles.tab}>
      <div className={styles.kpis}>
        <button type="button" className={`${styles.kpi} ${styles.tone_neutral}`} onClick={() => go('open')}><span>Por vencer</span><strong>{formatMoney(a?.current ?? 0)}</strong></button>
        <button type="button" className={`${styles.kpi} ${styles.tone_warning}`} onClick={() => go('overdue')}><span>Vencido 1–30 días</span><strong>{formatMoney(a?.d30 ?? 0)}</strong></button>
        <button type="button" className={`${styles.kpi} ${styles.tone_danger}`} onClick={() => go('overdue')}><span>Vencido 31–60</span><strong>{formatMoney(a?.d60 ?? 0)}</strong></button>
        <button type="button" className={`${styles.kpi} ${styles.tone_danger}`} onClick={() => go('overdue')}><span>Vencido más de 60</span><strong>{formatMoney(a?.d60plus ?? 0)}</strong></button>
        <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Total por cobrar</span><strong>{formatMoney(a?.total ?? 0)}</strong></div>
      </div>
      <div className={styles.filters}>
        <Field label="Buscar">
          <Input value={search} placeholder="Cliente, cédula/RUC o n.º de venta" onChange={(e) => { const v = e.target.value; setSearch(v); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => { setQuery(v.trim()); setPage(1); }, 300); }} />
        </Field>
        <Field label="Mostrar">
          <Select value={view} onChange={(e) => go(e.target.value)}>
            <option value="open">Pendientes</option>
            <option value="overdue">Vencidas</option>
            <option value="paid">Cobradas</option>
            <option value="void">Anuladas</option>
            <option value="all">Todas</option>
          </Select>
        </Field>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr><th>Cliente</th><th>Venta</th><th>Vence</th><th>Estado</th><th className={styles.num}>A crédito</th><th className={styles.num}>Saldo</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => {
              const st = STATUS[r.status] ?? STATUS.open;
              const pending = ['open', 'partial'].includes(r.status);
              return (
                <tr key={r.id}>
                  <td><strong>{r.customer}</strong><span className={styles.muted}>{r.identification_number ?? ''}</span></td>
                  <td className={styles.mono}>{r.document_number}<span className={styles.muted}>{formatDate(r.document_date)}</span></td>
                  <td>{formatDate(r.due_date)}{pending && r.days_overdue > 0 && <span className={`${styles.muted} ${styles.bad}`}>vencida hace {r.days_overdue} días</span>}</td>
                  <td><Badge tone={st.tone}>{st.label}</Badge></td>
                  <td className={styles.num}>{formatMoney(r.total)}</td>
                  <td className={styles.num}><strong>{formatMoney(r.balance)}</strong></td>
                  <td className={styles.num}><Button size="sm" variant={pending && canWrite ? 'primary' : 'ghost'} icon={<HandCoins size={14} />} onClick={() => setOpen(r.id)}>{pending && canWrite ? 'Cobrar' : 'Ver'}</Button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!data.loading && !rows.length && <p className={styles.emptyRow}>{data.error ? data.error.message : 'No hay deudas de clientes con estos filtros.'}</p>}
      </div>
      <Pagination page={page} pageSize={25} total={data.data?.total ?? 0} noun="deudas" onPage={setPage} />
      {(data.data?.by_customer ?? []).length > 0 && (
        <section className={styles.card}>
          <h3>Quién debe más</h3>
          <ul className={styles.panelList}>
            {data.data!.by_customer.map((c) => (
              <li key={c.customer_id}>
                <span>{c.customer}<span className={styles.muted}> · cupo {formatMoney(c.credit_limit)}</span>{c.overdue > 0 && <span className={`${styles.muted} ${styles.bad}`}> · {formatMoney(c.overdue)} vencido</span>}</span>
                <strong>{formatMoney(c.balance)}</strong>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className={styles.muted}>El efectivo se cobra en la caja (Punto de venta → Cobrar deuda) para que entre al arqueo. Aquí se registran transferencias, cheques y depósitos.</p>
      {open && <ReceivableDialog id={open} canWrite={canWrite} onClose={() => setOpen(null)} onChanged={() => void data.refresh()} />}
    </div>
  );
}

function ReceivableDialog({ id, canWrite, onClose, onChanged }: { id: string; canWrite: boolean; onClose: () => void; onChanged: () => void }) {
  const { toast } = useFeedback();
  const q = useApiQuery<ReceivableDetail>(`/api/finance/receivables/${id}`, { staleTime: 0 });
  const d = q.data;
  const [form, setForm] = useState({ amount: '', payment_date: todayEc(), method: 'transfer', reference: '', notes: '' });
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  const canCollect = canWrite && d && ['open', 'partial'].includes(d.status);
  const amount = Number(form.amount.replace(',', '.'));
  const needsRef = ['transfer', 'cheque'].includes(form.method);

  async function collect() {
    setSaving(true);
    try {
      await api.post(`/api/finance/receivables/${id}/payments`, { ...form, amount: form.amount.replace(',', '.') });
      toast('Cobro registrado.', 'success');
      setForm((c) => ({ ...c, amount: '', reference: '', notes: '' }));
      void q.refresh();
      onChanged();
    } catch (err) {
      toast(message(err, 'No se pudo registrar el cobro.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function voidCollection() {
    if (!voiding) return;
    setSaving(true);
    try {
      await api.post(`/api/finance/collections/${voiding}/void`, { reason: reason.trim() });
      toast('Cobro anulado: el saldo volvió a la deuda.', 'success');
      setVoiding(null);
      setReason('');
      void q.refresh();
      onChanged();
    } catch (err) {
      toast(message(err, 'No se pudo anular el cobro.'), 'error');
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
      title={d ? `${d.customer} · ${d.document_number}` : 'Deuda del cliente'}
      description={d ? `Venta del ${formatDate(d.document_date)} por ${formatMoney(d.sale_total)} · vence ${formatDate(d.due_date)}${d.phone ? ` · tel. ${d.phone}` : ''}` : undefined}
      footer={<Button variant="secondary" onClick={onClose}>Cerrar</Button>}
    >
      {!d ? <p className={styles.muted}>{q.error ? q.error.message : 'Cargando…'}</p> : (
        <div className={styles.tab}>
          <div className={styles.kpis}>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>A crédito</span><strong>{formatMoney(d.total)}</strong></div>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Cobrado</span><strong>{formatMoney(d.paid_amount)}</strong></div>
            <div className={`${styles.kpi} ${styles.kpiStatic} ${d.balance > 0 ? styles.tone_warning : styles.tone_success}`}><span>Saldo</span><strong>{formatMoney(d.balance)}</strong></div>
          </div>
          {d.authorized_by_name && <p className={styles.muted}>Pasó el cupo o el cliente tenía deudas vencidas: la autorizó {d.authorized_by_name}.</p>}
          {d.status === 'void' && <p className={styles.warnBox}>Anulada: {d.void_reason}</p>}
          {canCollect && (
            <section className={styles.card}>
              <h3>Registrar cobro o abono</h3>
              <div className={styles.grid3}>
                <Field label="Monto" required hint={`Saldo ${formatMoney(d.balance)}`}>
                  <div className={styles.rowActions}>
                    <Input inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: e.target.value })} />
                    <Button size="sm" variant="ghost" onClick={() => set({ amount: d.balance.toFixed(2) })}>Todo</Button>
                  </div>
                </Field>
                <Field label="Fecha"><Input type="date" value={form.payment_date} max={todayEc()} onChange={(e) => set({ payment_date: e.target.value })} /></Field>
                <Field label="Forma de cobro">
                  <Select value={form.method} onChange={(e) => set({ method: e.target.value })}>
                    {Object.entries(d.methods).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </Select>
                </Field>
                <Field label={form.method === 'cheque' ? 'N.º de cheque' : 'Comprobante / referencia'} required={needsRef}>
                  <Input value={form.reference} onChange={(e) => set({ reference: e.target.value })} />
                </Field>
                <Field label="Nota"><Input value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
              </div>
              {form.method === 'cash' && <p className={styles.muted}>El efectivo cobrado aquí no entra a ninguna caja: si lo recibe un cajero, cóbralo en el punto de venta.</p>}
              <div className={styles.rowActions}>
                <Button icon={<HandCoins size={16} />} loading={saving} disabled={!(amount > 0) || amount > d.balance + 0.005 || (needsRef && !form.reference.trim())} onClick={() => void collect()}>Registrar cobro</Button>
              </div>
            </section>
          )}
          <h3>Cobros</h3>
          {!d.payments.length ? <p className={styles.muted}>Todavía no hay cobros.</p> : (
            <table className={styles.table}>
              <thead><tr><th>Cobro</th><th>Forma</th><th>Referencia</th><th className={styles.num}>Monto</th><th /></tr></thead>
              <tbody>
                {d.payments.map((p) => (
                  <tr key={p.id} style={p.voided_at ? { opacity: 0.55 } : undefined}>
                    <td className={styles.mono}>{p.payment_number}<span className={styles.muted}>{formatDate(p.payment_date)}{p.created_by ? ` · ${p.created_by}` : ''}</span></td>
                    <td>{p.method_name && p.method !== 'return' ? p.method_name : p.method_label}{p.at_register && <span className={styles.muted}>en la caja</span>}</td>
                    <td className={styles.mono}>{p.reference ?? '—'}{p.voided_at && <span className={styles.muted}>Anulado: {p.void_reason}</span>}</td>
                    <td className={styles.num}>{p.voided_at ? <s>{formatMoney(p.amount)}</s> : formatMoney(p.amount)}</td>
                    <td className={styles.num}>{canWrite && !p.voided_at && !p.at_register && p.method !== 'return' && <Button size="sm" variant="ghost" icon={<Ban size={14} />} onClick={() => { setVoiding(p.id); setReason(''); }}>Anular</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {voiding && (
            <section className={styles.card}>
              <h3>Anular cobro</h3>
              <Field label="Motivo" required><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Transferencia rebotada, cheque devuelto, registrado dos veces…" /></Field>
              <div className={styles.rowActions}>
                <Button variant="secondary" onClick={() => setVoiding(null)} disabled={saving}>Volver</Button>
                <Button variant="danger" loading={saving} disabled={reason.trim().length < 5} onClick={() => void voidCollection()}>Anular cobro</Button>
              </div>
            </section>
          )}
        </div>
      )}
    </Dialog>
  );
}
