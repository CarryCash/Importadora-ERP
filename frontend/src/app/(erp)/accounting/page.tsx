'use client';

import { Suspense, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Download, History, Pencil, Plus, RotateCcw } from 'lucide-react';
import {
  Badge,
  Button,
  Dialog,
  Field,
  Input,
  PageHeader,
  Select,
  Tabs,
  useFeedback,
} from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney } from '@/lib/format';
import { useOnChange } from '@/lib/use-on-change';
import { downloadXlsx } from '../inventory/_lib/inventory';
import styles from '../_bodega/bodega.module.css';
import { PaymentAccountsTab, PeriodsTab, StatementsTab, TransitTab } from './AccountingExtraTabs';

type TabId = 'journal' | 'ledger' | 'balance' | 'statements' | 'periods' | 'payments' | 'transit' | 'accounts';
const TAB_IDS: TabId[] = ['journal', 'ledger', 'balance', 'statements', 'periods', 'payments', 'transit', 'accounts'];
type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'cost' | 'expense';

interface AccountRow {
  id: string;
  code: string;
  name: string;
  account_type: AccountType;
  normal_side: 'debit' | 'credit';
  parent_code: string | null;
  is_group: boolean;
  system_key: string | null;
  is_active: boolean;
  total_debit: number;
  total_credit: number;
  balance: number;
}

interface AccountsData {
  accounts: AccountRow[];
  system_keys: Record<string, string>;
}

interface JournalLine {
  account_id: string;
  account_code: string;
  account_name: string;
  description: string | null;
  debit: number;
  credit: number;
  cost_center_code?: string | null;
}

interface JournalEntry {
  id: string;
  entry_number: string;
  entry_date: string;
  source_type: string;
  description: string;
  status: 'posted' | 'reversed';
  total_debit: number;
  total_credit: number;
  created_by_name: string | null;
  original_date?: string | null;
  lines: JournalLine[];
}

interface LedgerData {
  account: AccountRow;
  period: { from: string; to: string };
  opening_balance: number;
  closing_balance: number;
  items: Array<{
    entry_id: string;
    entry_number: string;
    entry_date: string;
    entry_description: string;
    description: string | null;
    debit: number;
    credit: number;
    balance: number;
  }>;
}

interface TrialBalanceData {
  period: { from: string; to: string };
  rows: Array<{
    id: string;
    code: string;
    name: string;
    account_type: AccountType;
    normal_side: 'debit' | 'credit';
    period_debit: number;
    period_credit: number;
    cum_debit: number;
    cum_credit: number;
    balance: number;
    period_net: number;
  }>;
  totals: { period_debit: number; period_credit: number; cum_debit: number; cum_credit: number };
  summary: {
    assets: number;
    liabilities: number;
    equity: number;
    income: number;
    costs_and_expenses: number;
    net_profit: number;
  };
}

const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
const monthStart = () => `${todayEc().slice(0, 8)}01`;
const errMsg = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

const TYPE_LABELS: Record<AccountType, string> = {
  asset: 'Activo',
  liability: 'Pasivo',
  equity: 'Patrimonio',
  income: 'Ingreso',
  cost: 'Costo',
  expense: 'Gasto',
};

const SOURCE_LABELS: Record<string, string> = {
  sale: 'Venta / POS',
  sale_void: 'Anulación venta',
  return: 'Devolución',
  expense: 'Gasto',
  expense_void: 'Anulación gasto',
  payable_payment: 'Pago a proveedor',
  payable_payment_void: 'Anulación pago',
  receivable_payment: 'Cobro a cliente',
  receivable_payment_void: 'Anulación cobro',
  payable_sync: 'Compra / importación',
  goods_receipt: 'Recepción a bodega',
  stock_movement: 'Ajuste de inventario',
  quarantine_resolution: 'Cuarentena',
  manual: 'Manual',
  manual_void: 'Reverso manual',
  year_close: 'Cierre de año',
  year_close_void: 'Reverso cierre de año',
  transit_adjustment: 'Cierre de tránsito',
  debit_note: 'Nota de débito',
};

export default function AccountingPage() {
  return (
    <Suspense fallback={null}>
      <AccountingView />
    </Suspense>
  );
}

function AccountingView() {
  const { user } = useAuth();
  const canWrite =
    user?.role === 'admin' ||
    Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) ||
    Boolean(user?.permissions?.includes('accounting.write'));

  const asked = useSearchParams().get('tab') as TabId | null;
  const [tab, setTab] = useState<TabId>(
    TAB_IDS.includes(asked as TabId) ? (asked as TabId) : 'journal',
  );
  useOnChange(asked, (next) => {
    if (next && TAB_IDS.includes(next)) setTab(next);
  });
  const canClose =
    user?.role === 'admin' ||
    Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) ||
    Boolean(user?.permissions?.includes('accounting.close'));

  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayEc());
  const accountsQuery = useApiQuery<AccountsData>('/api/accounting/accounts', { staleTime: 0 });
  const accounts = accountsQuery.data?.accounts ?? [];
  const systemKeys = accountsQuery.data?.system_keys ?? {};

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Contabilidad"
        title="Contabilidad y asientos automáticos"
        description="Asientos automáticos por ventas, devoluciones, gastos, cobros y pagos en partida doble, libro diario, mayor y balance."
      />
      <Tabs
        value={tab}
        onChange={(t) => setTab(t as TabId)}
        label="Secciones de contabilidad"
        items={[
          { id: 'journal', label: 'Libro diario' },
          { id: 'ledger', label: 'Libro mayor' },
          { id: 'balance', label: 'Balance de comprobación' },
          { id: 'statements', label: 'Estados financieros' },
          { id: 'periods', label: 'Períodos y cierres' },
          { id: 'payments', label: 'Cuentas por forma de pago' },
          { id: 'transit', label: 'Mercadería en tránsito' },
          { id: 'accounts', label: 'Plan de cuentas' },
        ]}
      >
        <div className={styles.tab}>
          {tab === 'journal' && (
            <JournalTab
              from={from}
              to={to}
              setFrom={setFrom}
              setTo={setTo}
              accounts={accounts}
              canWrite={canWrite}
              onChanged={() => void accountsQuery.refresh()}
            />
          )}
          {tab === 'ledger' && (
            <LedgerTab from={from} to={to} setFrom={setFrom} setTo={setTo} accounts={accounts} />
          )}
          {tab === 'balance' && <BalanceTab from={from} to={to} setFrom={setFrom} setTo={setTo} />}
          {tab === 'statements' && <StatementsTab />}
          {tab === 'periods' && <PeriodsTab canClose={canClose} />}
          {tab === 'payments' && <PaymentAccountsTab canWrite={canWrite} />}
          {tab === 'transit' && <TransitTab canWrite={canWrite} accounts={accounts} />}
          {tab === 'accounts' && (
            <AccountsTab
              accounts={accounts}
              systemKeys={systemKeys}
              loading={accountsQuery.loading}
              error={accountsQuery.error?.message}
              canWrite={canWrite}
              onRefresh={() => void accountsQuery.refresh()}
            />
          )}
        </div>
      </Tabs>
    </main>
  );
}

// ─── Libro Diario ───────────────────────────────────────────────────────────

function JournalTab({
  from,
  to,
  setFrom,
  setTo,
  accounts,
  canWrite,
  onChanged,
}: {
  from: string;
  to: string;
  setFrom: (v: string) => void;
  setTo: (v: string) => void;
  accounts: AccountRow[];
  canWrite: boolean;
  onChanged: () => void;
}) {
  const { toast } = useFeedback();
  const [source, setSource] = useState('');
  const [creating, setCreating] = useState(false);
  const [reversing, setReversing] = useState<JournalEntry | null>(null);
  const [revReason, setRevReason] = useState('');
  const [busy, setBusy] = useState(false);

  const q = useApiQuery<{ entries: JournalEntry[] }>(
    `/api/accounting/journal${toQuery({ from, to, source_type: source })}`,
    { staleTime: 0 },
  );
  const entries = q.data?.entries ?? [];

  async function runBackfill() {
    setBusy(true);
    try {
      const r = await api.post<{ created: number }>('/api/accounting/backfill', {});
      toast(
        r.created > 0
          ? `Se contabilizaron ${r.created} movimientos históricos.`
          : 'Todos los movimientos existentes ya tenían asiento.',
        'success',
      );
      void q.refresh();
      onChanged();
    } catch (e) {
      toast(errMsg(e, 'No se pudo contabilizar el historial.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function confirmReverse() {
    if (!reversing) return;
    setBusy(true);
    try {
      await api.post(`/api/accounting/journal/${reversing.id}/reverse`, { reason: revReason.trim() });
      toast('Asiento reversado.', 'success');
      setReversing(null);
      setRevReason('');
      void q.refresh();
      onChanged();
    } catch (e) {
      toast(errMsg(e, 'No se pudo reversar el asiento.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className={styles.filters}>
        <Field label="Desde">
          <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Hasta">
          <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label="Origen">
          <Select value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">Todos</option>
            {Object.entries(SOURCE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field>
        {canWrite && (
          <>
            <Button size="sm" variant="ghost" icon={<History size={15} />} loading={busy} onClick={() => void runBackfill()}>
              Contabilizar historial
            </Button>
            <Button size="sm" icon={<Plus size={15} />} onClick={() => setCreating(true)}>
              Asiento manual
            </Button>
          </>
        )}
      </div>

      {q.loading ? (
        <p className={styles.muted}>Cargando asientos…</p>
      ) : q.error ? (
        <p className={styles.error}>{q.error.message}</p>
      ) : !entries.length ? (
        <p className={styles.emptyRow}>
          No hay asientos en este período. Las ventas, gastos, cobros y pagos nuevos se contabilizan solos; también puedes pulsar «Contabilizar historial».
        </p>
      ) : (
        <div className={styles.tab}>
          {entries.map((entry) => (
            <section key={entry.id} className={styles.card}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <strong>{entry.entry_number}</strong> · {formatDate(entry.entry_date)} ·{' '}
                  <Badge tone={entry.status === 'reversed' ? 'warning' : 'info'}>
                    {SOURCE_LABELS[entry.source_type] ?? entry.source_type}
                  </Badge>{' '}
                  {entry.status === 'reversed' && <Badge tone="danger">Reversado</Badge>}
                  <div className={styles.muted}>{entry.description}</div>
                  {entry.original_date && (
                    <div className={styles.muted}>Fecha original {formatDate(entry.original_date)}: su mes estaba cerrado.</div>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <strong>{formatMoney(entry.total_debit)}</strong>
                  {canWrite && entry.status === 'posted' && entry.source_type === 'manual' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<RotateCcw size={14} />}
                      onClick={() => {
                        setReversing(entry);
                        setRevReason('');
                      }}
                    >
                      Reversar
                    </Button>
                  )}
                </div>
              </div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Código</th>
                      <th>Cuenta</th>
                      <th>Detalle</th>
                      <th>C. costo</th>
                      <th className={styles.num}>Debe</th>
                      <th className={styles.num}>Haber</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entry.lines.map((l, idx) => (
                      <tr key={idx}>
                        <td className={styles.mono}>{l.account_code}</td>
                        <td>{l.account_name}</td>
                        <td className={styles.muted}>{l.description ?? '—'}</td>
                        <td className={styles.mono}>{l.cost_center_code ?? ''}</td>
                        <td className={styles.num}>{l.debit > 0 ? formatMoney(l.debit) : '—'}</td>
                        <td className={styles.num}>{l.credit > 0 ? formatMoney(l.credit) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}

      {creating && (
        <ManualEntryDialog
          accounts={accounts.filter((a) => !a.is_group && a.is_active)}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            void q.refresh();
            onChanged();
          }}
        />
      )}

      {reversing && (
        <Dialog
          open
          onClose={() => setReversing(null)}
          title={`Reversar ${reversing.entry_number}`}
          footer={
            <>
              <Button variant="secondary" onClick={() => setReversing(null)} disabled={busy}>
                Cancelar
              </Button>
              <Button variant="danger" loading={busy} disabled={revReason.trim().length < 3} onClick={() => void confirmReverse()}>
                Reversar asiento
              </Button>
            </>
          }
        >
          <Field label="Motivo del reverso" required>
            <Input value={revReason} onChange={(e) => setRevReason(e.target.value)} placeholder="Ej.: Error en cuenta o monto" />
          </Field>
        </Dialog>
      )}
    </>
  );
}

function ManualEntryDialog({
  accounts,
  onClose,
  onSaved,
}: {
  accounts: AccountRow[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useFeedback();
  const [date, setDate] = useState(todayEc());
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState([
    { account_id: accounts[0]?.id ?? '', description: '', debit: '', credit: '', cost_center_id: '' },
    { account_id: accounts[1]?.id ?? accounts[0]?.id ?? '', description: '', debit: '', credit: '', cost_center_id: '' },
  ]);
  const centers = useApiQuery<Array<{ id: string; code: string; name: string }>>('/api/accounting/cost-centers', { staleTime: 60_000 }).data ?? [];
  const [saving, setSaving] = useState(false);

  const sumDebit = Math.round(lines.reduce((s, l) => s + (Number(l.debit) || 0), 0) * 100) / 100;
  const sumCredit = Math.round(lines.reduce((s, l) => s + (Number(l.credit) || 0), 0) * 100) / 100;
  const balanced = sumDebit > 0 && Math.abs(sumDebit - sumCredit) < 0.01;

  async function save() {
    setSaving(true);
    try {
      await api.post('/api/accounting/journal', {
        entry_date: date,
        description: description.trim(),
        lines: lines.map((l) => ({
          account_id: l.account_id,
          description: l.description.trim() || null,
          debit: Number(l.debit) || 0,
          credit: Number(l.credit) || 0,
          cost_center_id: l.cost_center_id || null,
        })),
      });
      toast('Asiento registrado.', 'success');
      onSaved();
    } catch (e) {
      toast(errMsg(e, 'No se pudo registrar el asiento.'), 'error');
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
      title="Nuevo asiento contable manual"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button loading={saving} disabled={!balanced || description.trim().length < 3} onClick={() => void save()}>
            Registrar asiento
          </Button>
        </>
      }
    >
      <div className={styles.tab}>
        <div className={styles.filters}>
          <Field label="Fecha">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Descripción / glosa" required>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ej.: Ajuste de apertura o depósito bancario" />
          </Field>
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Cuenta</th>
                <th>Detalle</th>
                <th>Centro de costo</th>
                <th className={styles.num}>Debe</th>
                <th className={styles.num}>Haber</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td>
                    <Select
                      value={l.account_id}
                      onChange={(e) =>
                        setLines((cur) => cur.map((x, idx) => (idx === i ? { ...x, account_id: e.target.value } : x)))
                      }
                    >
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} · {a.name}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td>
                    <Input
                      value={l.description}
                      onChange={(e) =>
                        setLines((cur) => cur.map((x, idx) => (idx === i ? { ...x, description: e.target.value } : x)))
                      }
                      placeholder="Opcional"
                    />
                  </td>
                  <td>
                    <Select
                      value={l.cost_center_id}
                      onChange={(e) =>
                        setLines((cur) => cur.map((x, idx) => (idx === i ? { ...x, cost_center_id: e.target.value } : x)))
                      }
                    >
                      <option value="">—</option>
                      {centers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td>
                    <Input
                      inputMode="decimal"
                      value={l.debit}
                      onChange={(e) =>
                        setLines((cur) =>
                          cur.map((x, idx) => (idx === i ? { ...x, debit: e.target.value, credit: e.target.value ? '' : x.credit } : x)),
                        )
                      }
                    />
                  </td>
                  <td>
                    <Input
                      inputMode="decimal"
                      value={l.credit}
                      onChange={(e) =>
                        setLines((cur) =>
                          cur.map((x, idx) => (idx === i ? { ...x, credit: e.target.value, debit: e.target.value ? '' : x.debit } : x)),
                        )
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <Button
            size="sm"
            variant="ghost"
            icon={<Plus size={14} />}
            onClick={() => setLines((c) => [...c, { account_id: accounts[0]?.id ?? '', description: '', debit: '', credit: '', cost_center_id: '' }])}
          >
            Agregar línea
          </Button>
          <span>
            Debe: <strong>{formatMoney(sumDebit)}</strong> · Haber: <strong>{formatMoney(sumCredit)}</strong>{' '}
            {balanced ? <Badge tone="success">Cuadrado</Badge> : <Badge tone="warning">Debe = Haber requerido</Badge>}
          </span>
        </div>
      </div>
    </Dialog>
  );
}

// ─── Libro Mayor ────────────────────────────────────────────────────────────

function LedgerTab({
  from,
  to,
  setFrom,
  setTo,
  accounts,
}: {
  from: string;
  to: string;
  setFrom: (v: string) => void;
  setTo: (v: string) => void;
  accounts: AccountRow[];
}) {
  const detailAccounts = useMemo(() => accounts.filter((a) => !a.is_group), [accounts]);
  const [accountId, setAccountId] = useState('');
  const activeId = accountId || detailAccounts[0]?.id || '';
  const q = useApiQuery<LedgerData>(
    activeId ? `/api/accounting/ledger${toQuery({ account_id: activeId, from, to })}` : null,
    { staleTime: 0 },
  );
  const d = q.data;

  return (
    <>
      <div className={styles.filters}>
        <Field label="Cuenta contable">
          <Select value={activeId} onChange={(e) => setAccountId(e.target.value)}>
            {detailAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Desde">
          <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Hasta">
          <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </Field>
      </div>

      {!d ? (
        <p className={styles.muted}>{q.error ? q.error.message : 'Cargando libro mayor…'}</p>
      ) : (
        <>
          <div className={styles.kpis}>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}>
              <span>Saldo inicial</span>
              <strong>{formatMoney(d.opening_balance)}</strong>
            </div>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}>
              <span>Movimientos en período</span>
              <strong>{d.items.length}</strong>
            </div>
            <div className={`${styles.kpi} ${styles.kpiStatic} ${styles.tone_success}`}>
              <span>Saldo final</span>
              <strong>{formatMoney(d.closing_balance)}</strong>
            </div>
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Asiento</th>
                  <th>Descripción</th>
                  <th className={styles.num}>Debe</th>
                  <th className={styles.num}>Haber</th>
                  <th className={styles.num}>Saldo</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((item, idx) => (
                  <tr key={idx}>
                    <td>{formatDate(item.entry_date)}</td>
                    <td className={styles.mono}>{item.entry_number}</td>
                    <td>
                      {item.entry_description}
                      {item.description && <span className={styles.muted}>{item.description}</span>}
                    </td>
                    <td className={styles.num}>{item.debit > 0 ? formatMoney(item.debit) : '—'}</td>
                    <td className={styles.num}>{item.credit > 0 ? formatMoney(item.credit) : '—'}</td>
                    <td className={styles.num}>
                      <strong>{formatMoney(item.balance)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!d.items.length && <p className={styles.emptyRow}>Sin movimientos en el período.</p>}
          </div>
        </>
      )}
    </>
  );
}

// ─── Balance y Resultados ───────────────────────────────────────────────────

function BalanceTab({
  from,
  to,
  setFrom,
  setTo,
}: {
  from: string;
  to: string;
  setFrom: (v: string) => void;
  setTo: (v: string) => void;
}) {
  const q = useApiQuery<TrialBalanceData>(`/api/accounting/trial-balance${toQuery({ from, to })}`, {
    staleTime: 0,
  });
  const d = q.data;

  const exportXlsx = () => {
    if (!d) return;
    void downloadXlsx(`balance_comprobacion_${from}_${to}.xlsx`, [
      {
        name: 'Balance de comprobación',
        rows: [
          ['Código', 'Cuenta', 'Tipo', 'Debe período', 'Haber período', 'Debe acumulado', 'Haber acumulado', 'Saldo'],
          ...d.rows.map((r) => [
            r.code,
            r.name,
            TYPE_LABELS[r.account_type],
            r.period_debit,
            r.period_credit,
            r.cum_debit,
            r.cum_credit,
            r.balance,
          ]),
        ],
      },
    ]);
  };

  return (
    <>
      <div className={styles.filters}>
        <Field label="Desde">
          <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Hasta">
          <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Button size="sm" variant="secondary" icon={<Download size={16} />} disabled={!d?.rows.length} onClick={exportXlsx}>
          Excel
        </Button>
      </div>

      {!d ? (
        <p className={styles.muted}>{q.error ? q.error.message : 'Calculando balance…'}</p>
      ) : (
        <>
          <div className={styles.kpis}>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}>
              <span>Activos</span>
              <strong>{formatMoney(d.summary.assets)}</strong>
            </div>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}>
              <span>Pasivos</span>
              <strong>{formatMoney(d.summary.liabilities)}</strong>
            </div>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}>
              <span>Ingresos del período</span>
              <strong>{formatMoney(d.summary.income)}</strong>
            </div>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}>
              <span>Costos y gastos</span>
              <strong>{formatMoney(d.summary.costs_and_expenses)}</strong>
            </div>
            <div className={`${styles.kpi} ${styles.kpiStatic} ${d.summary.net_profit >= 0 ? styles.tone_success : styles.tone_danger}`}>
              <span>Resultado contable</span>
              <strong>{formatMoney(d.summary.net_profit)}</strong>
            </div>
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Código</th>
                  <th>Cuenta</th>
                  <th>Tipo</th>
                  <th className={styles.num}>Debe período</th>
                  <th className={styles.num}>Haber período</th>
                  <th className={styles.num}>Saldo acumulado</th>
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.id}>
                    <td className={styles.mono}>{r.code}</td>
                    <td>{r.name}</td>
                    <td>{TYPE_LABELS[r.account_type]}</td>
                    <td className={styles.num}>{formatMoney(r.period_debit)}</td>
                    <td className={styles.num}>{formatMoney(r.period_credit)}</td>
                    <td className={styles.num}>
                      <strong>{formatMoney(r.balance)}</strong>
                    </td>
                  </tr>
                ))}
                {d.rows.length > 0 && (
                  <tr>
                    <td colSpan={3}>
                      <strong>Totales</strong>
                    </td>
                    <td className={styles.num}>
                      <strong>{formatMoney(d.totals.period_debit)}</strong>
                    </td>
                    <td className={styles.num}>
                      <strong>{formatMoney(d.totals.period_credit)}</strong>
                    </td>
                    <td />
                  </tr>
                )}
              </tbody>
            </table>
            {!d.rows.length && <p className={styles.emptyRow}>Todavía no hay movimientos contabilizados.</p>}
          </div>
        </>
      )}
    </>
  );
}

// ─── Plan de Cuentas ────────────────────────────────────────────────────────

function AccountsTab({
  accounts,
  systemKeys,
  loading,
  error,
  canWrite,
  onRefresh,
}: {
  accounts: AccountRow[];
  systemKeys: Record<string, string>;
  loading: boolean;
  error?: string;
  canWrite: boolean;
  onRefresh: () => void;
}) {
  const [editing, setEditing] = useState<AccountRow | 'new' | null>(null);

  return (
    <>
      {canWrite && (
        <div className={styles.filters}>
          <span className={styles.muted}>
            Las cuentas marcadas con «Auto» reciben automáticamente los asientos de ventas, IVA, inventario, cobros, gastos y pagos.
          </span>
          <Button size="sm" icon={<Plus size={15} />} onClick={() => setEditing('new')}>
            Nueva cuenta
          </Button>
        </div>
      )}
      {loading ? (
        <p className={styles.muted}>Cargando plan de cuentas…</p>
      ) : error ? (
        <p className={styles.error}>{error}</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Código</th>
                <th>Nombre</th>
                <th>Tipo</th>
                <th>Automatización</th>
                <th className={styles.num}>Saldo</th>
                {canWrite && <th />}
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id} style={a.is_group ? { background: 'var(--surface-sunken)', fontWeight: 600 } : undefined}>
                  <td className={styles.mono}>{a.code}</td>
                  <td>{a.name}</td>
                  <td>{TYPE_LABELS[a.account_type]}</td>
                  <td>
                    {a.system_key ? (
                      <Badge tone="info">Auto: {systemKeys[a.system_key] ?? a.system_key}</Badge>
                    ) : a.is_group ? (
                      <span className={styles.muted}>Agrupación</span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className={styles.num}>{a.is_group ? '' : formatMoney(a.balance)}</td>
                  {canWrite && (
                    <td className={styles.num}>
                      <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => setEditing(a)}>
                        Editar
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <AccountDialog
          account={editing === 'new' ? null : editing}
          systemKeys={systemKeys}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onRefresh();
          }}
        />
      )}
    </>
  );
}

function AccountDialog({
  account,
  systemKeys,
  onClose,
  onSaved,
}: {
  account: AccountRow | null;
  systemKeys: Record<string, string>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({
    code: account?.code ?? '',
    name: account?.name ?? '',
    account_type: account?.account_type ?? ('asset' as AccountType),
    normal_side: account?.normal_side ?? ('debit' as 'debit' | 'credit'),
    parent_code: account?.parent_code ?? '',
    is_group: account?.is_group ?? false,
    system_key: account?.system_key ?? '',
    is_active: account?.is_active ?? true,
  });
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const payload = { ...form, system_key: form.system_key || null, parent_code: form.parent_code || null };
      if (account) await api.patch(`/api/accounting/accounts/${account.id}`, payload);
      else await api.post('/api/accounting/accounts', payload);
      toast('Cuenta guardada.', 'success');
      onSaved();
    } catch (e) {
      toast(errMsg(e, 'No se pudo guardar la cuenta.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={account ? `Editar cuenta ${account.code}` : 'Nueva cuenta contable'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button loading={saving} onClick={() => void save()}>
            Guardar
          </Button>
        </>
      }
    >
      <div className={styles.tab}>
        <Field label="Código" required>
          <Input value={form.code} onChange={(e) => setForm((c) => ({ ...c, code: e.target.value }))} placeholder="Ej.: 1.1.01.03" />
        </Field>
        <Field label="Nombre" required>
          <Input value={form.name} onChange={(e) => setForm((c) => ({ ...c, name: e.target.value }))} placeholder="Ej.: Banco Pichincha Cta. Cte." />
        </Field>
        <Field label="Tipo">
          <Select
            value={form.account_type}
            onChange={(e) => {
              const t = e.target.value as AccountType;
              const side = ['asset', 'cost', 'expense'].includes(t) ? 'debit' : 'credit';
              setForm((c) => ({ ...c, account_type: t, normal_side: side }));
            }}
          >
            {Object.entries(TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Naturaleza">
          <Select value={form.normal_side} onChange={(e) => setForm((c) => ({ ...c, normal_side: e.target.value as 'debit' | 'credit' }))}>
            <option value="debit">Deudora</option>
            <option value="credit">Acreedora</option>
          </Select>
        </Field>
        <Field label="Cuenta padre (código)">
          <Input value={form.parent_code} onChange={(e) => setForm((c) => ({ ...c, parent_code: e.target.value }))} placeholder="Ej.: 1.1.01" />
        </Field>
        {!form.is_group && (
          <Field label="Evento automático asignado">
            <Select value={form.system_key} onChange={(e) => setForm((c) => ({ ...c, system_key: e.target.value }))}>
              <option value="">Ninguno</option>
              {Object.entries(systemKeys).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Dialog>
  );
}
