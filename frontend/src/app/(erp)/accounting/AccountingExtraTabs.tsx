'use client';

/*
 * Contabilidad D77: estados financieros, períodos y cierres, cuenta contable por forma de pago y
 * revisión de mercadería en tránsito.
 */
import { useState } from 'react';
import { Download, Lock, Printer, Unlock } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, useFeedback } from '@/components/ui';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney } from '@/lib/format';
import { downloadXlsx } from '../inventory/_lib/inventory';
import styles from '../_bodega/bodega.module.css';

const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
const errMsg = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

interface StatementRow {
  id: string;
  code: string;
  name: string;
  account_type: string;
  amount: number;
  previous: number;
}

interface IncomeData {
  period: { from: string; to: string };
  previous_period: { from: string; to: string };
  cost_centers: Array<{ id: string; code: string; name: string }>;
  sections: { income: StatementRow[]; costs: StatementRow[]; expenses: StatementRow[] };
  totals: Totals;
  previous_totals: Totals;
}
interface Totals {
  income: number;
  costs: number;
  gross_profit: number;
  expenses: number;
  net_result: number;
}
interface BalanceData {
  date: string;
  previous_date: string;
  sections: { assets: StatementRow[]; liabilities: StatementRow[]; equity: StatementRow[] };
  totals: BTotals;
  previous_totals: BTotals;
}
interface BTotals {
  assets: number;
  liabilities: number;
  equity: number;
  open_result: number;
  liabilities_and_equity: number;
  difference: number;
}

const diff = (a: number, b: number) => {
  const d = Math.round((a - b) * 100) / 100;
  const pct = b !== 0 ? (d / Math.abs(b)) * 100 : null;
  return { d, pct };
};

function Rows({ rows }: { rows: StatementRow[] }) {
  return (
    <>
      {rows.map((r) => {
        const v = diff(r.amount, r.previous);
        return (
          <tr key={r.id}>
            <td className={styles.mono}>{r.code}</td>
            <td>{r.name}</td>
            <td className={styles.num}>{formatMoney(r.amount)}</td>
            <td className={styles.num}>{formatMoney(r.previous)}</td>
            <td className={styles.num}>
              {formatMoney(v.d)}
              {v.pct !== null && <span className={styles.muted}> ({v.pct.toFixed(1)} %)</span>}
            </td>
          </tr>
        );
      })}
    </>
  );
}

function TotalRow({ label, a, b, strong }: { label: string; a: number; b: number; strong?: boolean }) {
  const v = diff(a, b);
  const W = strong ? 'strong' : 'span';
  return (
    <tr style={{ background: 'var(--surface-2, #f3f4f6)' }}>
      <td />
      <td>
        <W>{label}</W>
      </td>
      <td className={styles.num}>
        <W>{formatMoney(a)}</W>
      </td>
      <td className={styles.num}>
        <W>{formatMoney(b)}</W>
      </td>
      <td className={styles.num}>{formatMoney(v.d)}</td>
    </tr>
  );
}

function StatementHead({ current, previous }: { current: string; previous: string }) {
  return (
    <thead>
      <tr>
        <th>Código</th>
        <th>Cuenta</th>
        <th className={styles.num}>{current}</th>
        <th className={styles.num}>{previous}</th>
        <th className={styles.num}>Variación</th>
      </tr>
    </thead>
  );
}

// ═══ Estados financieros ═════════════════════════════════════════════════════

export function StatementsTab() {
  const [kind, setKind] = useState<'income' | 'balance'>('income');
  const [from, setFrom] = useState(`${todayEc().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(todayEc());
  const [cc, setCc] = useState('');
  const income = useApiQuery<IncomeData>(kind === 'income' ? `/api/accounting/income-statement${toQuery({ from, to, cost_center_id: cc || undefined })}` : null, { staleTime: 0 });
  const balance = useApiQuery<BalanceData>(kind === 'balance' ? `/api/accounting/balance-sheet${toQuery({ to })}` : null, { staleTime: 0 });

  const exportXlsx = () => {
    const line = (r: StatementRow) => [r.code, r.name, r.amount, r.previous, Math.round((r.amount - r.previous) * 100) / 100];
    if (kind === 'income' && income.data) {
      const d = income.data;
      void downloadXlsx(`estado_resultados_${from}_${to}.xlsx`, [
        {
          name: 'Estado de resultados',
          rows: [
            ['Código', 'Cuenta', `${d.period.from} a ${d.period.to}`, `${d.previous_period.from} a ${d.previous_period.to}`, 'Variación'],
            ['', 'INGRESOS', null, null, null],
            ...d.sections.income.map(line),
            ['', 'Total ingresos', d.totals.income, d.previous_totals.income, null],
            ['', 'COSTOS', null, null, null],
            ...d.sections.costs.map(line),
            ['', 'Utilidad bruta', d.totals.gross_profit, d.previous_totals.gross_profit, null],
            ['', 'GASTOS', null, null, null],
            ...d.sections.expenses.map(line),
            ['', 'Resultado del período', d.totals.net_result, d.previous_totals.net_result, null],
          ],
        },
      ]);
    }
    if (kind === 'balance' && balance.data) {
      const d = balance.data;
      void downloadXlsx(`balance_general_${to}.xlsx`, [
        {
          name: 'Balance general',
          rows: [
            ['Código', 'Cuenta', d.date, d.previous_date, 'Variación'],
            ['', 'ACTIVO', null, null, null],
            ...d.sections.assets.map(line),
            ['', 'Total activo', d.totals.assets, d.previous_totals.assets, null],
            ['', 'PASIVO', null, null, null],
            ...d.sections.liabilities.map(line),
            ['', 'Total pasivo', d.totals.liabilities, d.previous_totals.liabilities, null],
            ['', 'PATRIMONIO', null, null, null],
            ...d.sections.equity.map(line),
            ['', 'Resultado del ejercicio no cerrado', d.totals.open_result, d.previous_totals.open_result, null],
            ['', 'Total pasivo + patrimonio', d.totals.liabilities_and_equity, d.previous_totals.liabilities_and_equity, null],
          ],
        },
      ]);
    }
  };

  const loading = kind === 'income' ? !income.data : !balance.data;
  const error = kind === 'income' ? income.error : balance.error;

  return (
    <>
      <div className={styles.filters}>
        <Field label="Estado">
          <Select value={kind} onChange={(e) => setKind(e.target.value as 'income' | 'balance')}>
            <option value="income">Estado de resultados</option>
            <option value="balance">Balance general</option>
          </Select>
        </Field>
        {kind === 'income' && (
          <Field label="Desde">
            <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </Field>
        )}
        <Field label={kind === 'income' ? 'Hasta' : 'Al'}>
          <Input type="date" value={to} min={kind === 'income' ? from : undefined} onChange={(e) => setTo(e.target.value)} />
        </Field>
        {kind === 'income' && (
          <Field label="Centro de costo">
            <Select value={cc} onChange={(e) => setCc(e.target.value)}>
              <option value="">Todos</option>
              {(income.data?.cost_centers ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} · {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Button size="sm" variant="secondary" icon={<Download size={16} />} disabled={loading} onClick={exportXlsx}>
          Excel
        </Button>
        <Button size="sm" variant="secondary" icon={<Printer size={16} />} disabled={loading} onClick={() => window.print()}>
          Imprimir
        </Button>
      </div>

      {loading ? (
        <p className={styles.muted}>{error ? error.message : 'Calculando…'}</p>
      ) : kind === 'income' && income.data ? (
        <section className={styles.card}>
          <h3 style={{ margin: '0 0 8px' }}>
            Estado de resultados del {formatDate(income.data.period.from)} al {formatDate(income.data.period.to)}
          </h3>
          <p className={styles.muted} style={{ marginTop: 0 }}>
            Comparado con el mismo período del año anterior. No incluye el asiento de cierre de año.
          </p>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <StatementHead current="Período" previous="Año anterior" />
              <tbody>
                <tr>
                  <td colSpan={5}>
                    <strong>INGRESOS</strong>
                  </td>
                </tr>
                <Rows rows={income.data.sections.income} />
                <TotalRow label="Total ingresos" a={income.data.totals.income} b={income.data.previous_totals.income} />
                <tr>
                  <td colSpan={5}>
                    <strong>COSTO DE VENTAS</strong>
                  </td>
                </tr>
                <Rows rows={income.data.sections.costs} />
                <TotalRow label="Utilidad bruta" a={income.data.totals.gross_profit} b={income.data.previous_totals.gross_profit} strong />
                <tr>
                  <td colSpan={5}>
                    <strong>GASTOS</strong>
                  </td>
                </tr>
                <Rows rows={income.data.sections.expenses} />
                <TotalRow label="Total gastos" a={income.data.totals.expenses} b={income.data.previous_totals.expenses} />
                <TotalRow
                  label={income.data.totals.net_result >= 0 ? 'UTILIDAD DEL PERÍODO' : 'PÉRDIDA DEL PERÍODO'}
                  a={income.data.totals.net_result}
                  b={income.data.previous_totals.net_result}
                  strong
                />
              </tbody>
            </table>
          </div>
        </section>
      ) : balance.data ? (
        <section className={styles.card}>
          <h3 style={{ margin: '0 0 8px' }}>Balance general al {formatDate(balance.data.date)}</h3>
          <p className={styles.muted} style={{ marginTop: 0 }}>
            Comparado con el {formatDate(balance.data.previous_date)}.{' '}
            {Math.abs(balance.data.totals.difference) < 0.01 ? (
              <Badge tone="success">Activo = Pasivo + Patrimonio</Badge>
            ) : (
              <Badge tone="danger">Descuadre {formatMoney(balance.data.totals.difference)}</Badge>
            )}
          </p>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <StatementHead current={formatDate(balance.data.date)} previous={formatDate(balance.data.previous_date)} />
              <tbody>
                <tr>
                  <td colSpan={5}>
                    <strong>ACTIVO</strong>
                  </td>
                </tr>
                <Rows rows={balance.data.sections.assets} />
                <TotalRow label="TOTAL ACTIVO" a={balance.data.totals.assets} b={balance.data.previous_totals.assets} strong />
                <tr>
                  <td colSpan={5}>
                    <strong>PASIVO</strong>
                  </td>
                </tr>
                <Rows rows={balance.data.sections.liabilities} />
                <TotalRow label="Total pasivo" a={balance.data.totals.liabilities} b={balance.data.previous_totals.liabilities} />
                <tr>
                  <td colSpan={5}>
                    <strong>PATRIMONIO</strong>
                  </td>
                </tr>
                <Rows rows={balance.data.sections.equity} />
                <TotalRow label="Resultado del ejercicio aún no cerrado" a={balance.data.totals.open_result} b={balance.data.previous_totals.open_result} />
                <TotalRow
                  label="TOTAL PASIVO + PATRIMONIO"
                  a={balance.data.totals.liabilities_and_equity}
                  b={balance.data.previous_totals.liabilities_and_equity}
                  strong
                />
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}

// ═══ Períodos y cierres ══════════════════════════════════════════════════════

interface PeriodsData {
  year: number;
  policy: 'next_open' | 'reject';
  months: Array<{ period: string; status: 'open' | 'closed'; entries: number; total: number; closed_at?: string; closed_by_name?: string; reopen_reason?: string; reopened_by_name?: string }>;
  year_closing: { net_result: number; closed_at: string; closed_by_name: string; entry_number: string } | null;
}

export function PeriodsTab({ canClose }: { canClose: boolean }) {
  const { toast, confirm, prompt } = useFeedback();
  const [year, setYear] = useState(Number(todayEc().slice(0, 4)));
  const q = useApiQuery<PeriodsData>(`/api/accounting/periods${toQuery({ year })}`, { staleTime: 0 });
  const [busy, setBusy] = useState('');
  const d = q.data;

  async function run(key: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(key);
    try {
      await fn();
      toast(ok, 'success');
      await q.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo completar.'), 'error');
    } finally {
      setBusy('');
    }
  }

  async function closeMonth(period: string) {
    if (!(await confirm({ title: `Cerrar ${period}`, message: 'Después del cierre nadie podrá registrar ventas, pagos ni asientos con fecha de este mes. Se puede reabrir con un motivo.', confirmLabel: 'Cerrar mes' }))) return;
    await run(period, () => api.post(`/api/accounting/periods/${period}/close`, {}), `Mes ${period} cerrado.`);
  }
  async function reopenMonth(period: string) {
    const reason = await prompt({ title: `Reabrir ${period}`, label: 'Motivo (queda registrado)', minLength: 5, confirmLabel: 'Reabrir', danger: true });
    if (!reason) return;
    await run(period, () => api.post(`/api/accounting/periods/${period}/reopen`, { reason }), `Mes ${period} reabierto.`);
  }
  async function closeYear() {
    if (!(await confirm({ title: `Cerrar el año ${year}`, message: 'Se registra un asiento al 31 de diciembre que deja en cero ingresos, costos y gastos y pasa el resultado a «Utilidad o pérdida del ejercicio».', confirmLabel: 'Cerrar año' }))) return;
    await run('year', () => api.post(`/api/accounting/years/${year}/close`, {}), `Año ${year} cerrado.`);
  }
  async function revertYear() {
    const reason = await prompt({ title: `Revertir el cierre de ${year}`, label: 'Motivo (queda registrado)', minLength: 5, confirmLabel: 'Revertir', danger: true });
    if (!reason) return;
    await run('year', () => api.post(`/api/accounting/years/${year}/revert`, { reason }), 'Cierre de año revertido.');
  }
  async function setPolicy(policy: string) {
    await run('policy', () => api.patch('/api/accounting/periods/policy', { closed_period_policy: policy }), 'Configuración guardada.');
  }

  const allClosed = d?.months.every((m) => m.status === 'closed');

  return (
    <>
      <div className={styles.filters}>
        <Field label="Año">
          <Input type="number" value={year} min={2000} max={2100} onChange={(e) => setYear(Number(e.target.value) || year)} />
        </Field>
        <Field label="Movimientos automáticos con fecha de un mes cerrado" hint="Los asientos manuales en un mes cerrado siempre se rechazan.">
          <Select value={d?.policy ?? 'next_open'} disabled={!canClose || busy === 'policy'} onChange={(e) => void setPolicy(e.target.value)}>
            <option value="next_open">Registrar el primer día del siguiente mes abierto</option>
            <option value="reject">Rechazar la operación</option>
          </Select>
        </Field>
      </div>

      {!d ? (
        <p className={styles.muted}>{q.error ? q.error.message : 'Cargando…'}</p>
      ) : (
        <>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Mes</th>
                  <th>Estado</th>
                  <th className={styles.num}>Asientos</th>
                  <th className={styles.num}>Movimiento</th>
                  <th>Detalle</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {d.months.map((m, i) => (
                  <tr key={m.period}>
                    <td>
                      <strong>{MONTHS[i]}</strong> <span className={styles.muted}>{m.period}</span>
                    </td>
                    <td>{m.status === 'closed' ? <Badge tone="neutral">Cerrado</Badge> : <Badge tone="success">Abierto</Badge>}</td>
                    <td className={styles.num}>{m.entries}</td>
                    <td className={styles.num}>{formatMoney(m.total)}</td>
                    <td className={styles.muted}>
                      {m.status === 'closed' && m.closed_at ? `Cerrado ${formatDate(m.closed_at)}${m.closed_by_name ? ` por ${m.closed_by_name}` : ''}` : ''}
                      {m.status === 'open' && m.reopen_reason ? `Reabierto por ${m.reopened_by_name ?? '—'}: ${m.reopen_reason}` : ''}
                    </td>
                    <td className={styles.actions}>
                      {canClose &&
                        (m.status === 'open' ? (
                          <Button size="sm" variant="secondary" icon={<Lock size={14} />} loading={busy === m.period} disabled={`${m.period}-01` > todayEc() || Boolean(d.year_closing)} onClick={() => void closeMonth(m.period)}>
                            Cerrar
                          </Button>
                        ) : (
                          <Button size="sm" variant="ghost" icon={<Unlock size={14} />} loading={busy === m.period} disabled={Boolean(d.year_closing)} onClick={() => void reopenMonth(m.period)}>
                            Reabrir
                          </Button>
                        ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <section className={styles.card}>
            <h3 style={{ margin: '0 0 6px' }}>Cierre del año {year}</h3>
            {d.year_closing ? (
              <p>
                <Badge tone="neutral">Año cerrado</Badge> Asiento {d.year_closing.entry_number} · resultado{' '}
                <strong>{formatMoney(d.year_closing.net_result)}</strong> · {formatDate(d.year_closing.closed_at)} por {d.year_closing.closed_by_name ?? '—'}
              </p>
            ) : (
              <p className={styles.muted}>
                Requiere los 12 meses cerrados. Lleva ingresos, costos y gastos a «Utilidad o pérdida del ejercicio» (patrimonio). Después, el contador
                puede trasladar ese saldo a resultados acumulados con un asiento manual.
              </p>
            )}
            {canClose &&
              (d.year_closing ? (
                <Button size="sm" variant="ghost" loading={busy === 'year'} onClick={() => void revertYear()}>
                  Revertir cierre de año
                </Button>
              ) : (
                <Button size="sm" icon={<Lock size={14} />} loading={busy === 'year'} disabled={!allClosed} onClick={() => void closeYear()}>
                  Cerrar año {year}
                </Button>
              ))}
          </section>
        </>
      )}
    </>
  );
}

// ═══ Cuenta contable por forma de pago ═══════════════════════════════════════

interface MethodAccounts {
  money_accounts: Array<{ id: string; name: string; kind: string; bank_name: string | null; account_number: string | null; is_active: boolean; ledger_account_id: string | null }>;
  methods: Array<{ id: string; name: string; kind: string; is_active: boolean; money_account_id: string | null }>;
  accounts: Array<{ id: string; code: string; name: string }>;
}
const MONEY_KIND: Record<string, string> = { bank: 'Banco', processor: 'Procesadora de tarjetas', wallet: 'Billetera', vault: 'Bóveda', other: 'Otra' };

export function PaymentAccountsTab({ canWrite }: { canWrite: boolean }) {
  const { toast } = useFeedback();
  const q = useApiQuery<MethodAccounts>('/api/accounting/payment-method-accounts', { staleTime: 0 });
  const [saving, setSaving] = useState('');

  async function save(id: string, accountId: string) {
    setSaving(id);
    try {
      await api.patch(`/api/accounting/money-accounts/${id}/ledger`, { ledger_account_id: accountId || null });
      toast('Cuenta contable asignada.', 'success');
      await q.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving('');
    }
  }

  const d = q.data;
  const orphan = d?.methods.filter((m) => m.is_active && m.kind !== 'cash' && !m.money_account_id) ?? [];

  return (
    <>
      <p className={styles.muted}>
        Cada forma de pago deposita en un banco, procesadora o billetera (se asigna en Empresa → Formas de pago). Aquí cada uno de ellos recibe su cuenta
        contable, y ventas, cobros y pagos se registran en esa cuenta. Sin cuenta asignada, el efectivo va a «Caja» y lo demás a «Bancos y tarjetas por
        acreditar». Para un banco nuevo, crea antes su cuenta en el Plan de cuentas (ej. 1.1.01.03 Banco Pichincha cta. cte.).
      </p>
      {!d ? (
        <p className={styles.muted}>{q.error ? q.error.message : 'Cargando…'}</p>
      ) : (
        <>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Banco / procesadora</th>
                  <th>Formas de pago que depositan aquí</th>
                  <th>Cuenta contable</th>
                </tr>
              </thead>
              <tbody>
                {d.money_accounts.map((m) => {
                  const feeds = d.methods.filter((x) => x.money_account_id === m.id);
                  return (
                    <tr key={m.id}>
                      <td>
                        <strong>{m.name}</strong> {!m.is_active && <Badge tone="neutral">Inactiva</Badge>}
                        <span className={styles.muted}>
                          {' '}
                          {MONEY_KIND[m.kind] ?? m.kind}
                          {m.account_number ? ` · ${m.account_number}` : ''}
                        </span>
                      </td>
                      <td>{feeds.length ? feeds.map((f) => f.name).join(', ') : <span className={styles.muted}>Ninguna</span>}</td>
                      <td>
                        <Select value={m.ledger_account_id ?? ''} disabled={!canWrite || saving === m.id} onChange={(e) => void save(m.id, e.target.value)}>
                          <option value="">Por defecto: Bancos y tarjetas por acreditar</option>
                          {d.accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.code} · {a.name}
                            </option>
                          ))}
                        </Select>
                      </td>
                    </tr>
                  );
                })}
                {!d.money_accounts.length && (
                  <tr>
                    <td colSpan={3} className={styles.emptyRow}>
                      No hay bancos ni procesadoras. Créalos en Empresa → Cuentas de dinero.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {orphan.length > 0 && (
            <p className={styles.muted}>
              Sin banco asignado (van a la cuenta por defecto): {orphan.map((m) => m.name).join(', ')}.
            </p>
          )}
        </>
      )}
    </>
  );
}

// ═══ Mercadería en tránsito ══════════════════════════════════════════════════

interface TransitItem {
  import_id: string | null;
  reference: string;
  status: string | null;
  balance: number;
  received_units: number;
  on_hand_units: number;
  can_close: boolean;
  proposal: Array<{ account_id: string; description: string; debit: number; credit: number }>;
}
interface TransitData {
  items: TransitItem[];
}

export function TransitTab({ canWrite, accounts }: { canWrite: boolean; accounts: Array<{ id: string; code: string; name: string; is_group: boolean; is_active: boolean }> }) {
  const q = useApiQuery<TransitData>('/api/accounting/transit-review', { staleTime: 0 });
  const [editing, setEditing] = useState<TransitItem | null>(null);
  const total = (q.data?.items ?? []).reduce((s, i) => s + i.balance, 0);

  return (
    <>
      <p className={styles.muted}>
        Saldo de «Mercadería en tránsito» por importación. Si la mercadería ya llegó y queda saldo, es la diferencia de tributos o gastos que no pasó a
        inventario (importaciones anteriores a D73). El sistema propone el asiento: a inventario lo que sigue en bodega y a costo de ventas lo ya vendido. Tú
        revisas, cambias si hace falta y apruebas.
      </p>
      {!q.data ? (
        <p className={styles.muted}>{q.error ? q.error.message : 'Calculando…'}</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Origen</th>
                <th>Estado</th>
                <th className={styles.num}>Recibido</th>
                <th className={styles.num}>En bodega</th>
                <th className={styles.num}>Saldo en tránsito</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((i) => (
                <tr key={i.import_id ?? 'none'}>
                  <td>
                    <strong>{i.reference}</strong>
                  </td>
                  <td>{i.status ?? '—'}</td>
                  <td className={styles.num}>{i.received_units}</td>
                  <td className={styles.num}>{i.on_hand_units}</td>
                  <td className={styles.num}>{formatMoney(i.balance)}</td>
                  <td className={styles.actions}>
                    {i.can_close ? (
                      canWrite && (
                        <Button size="sm" variant="secondary" onClick={() => setEditing(i)}>
                          Revisar asiento
                        </Button>
                      )
                    ) : (
                      <span className={styles.muted}>Aún sin recibir: saldo normal</span>
                    )}
                  </td>
                </tr>
              ))}
              {!q.data.items.length && (
                <tr>
                  <td colSpan={6} className={styles.emptyRow}>
                    No hay saldos en tránsito.
                  </td>
                </tr>
              )}
            </tbody>
            {q.data.items.length > 0 && (
              <tfoot>
                <tr>
                  <td colSpan={4}>
                    <strong>Total</strong>
                  </td>
                  <td className={styles.num}>
                    <strong>{formatMoney(total)}</strong>
                  </td>
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
      {editing && (
        <TransitDialog
          item={editing}
          accounts={accounts.filter((a) => !a.is_group && a.is_active)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void q.refresh();
          }}
        />
      )}
    </>
  );
}

function TransitDialog({
  item,
  accounts,
  onClose,
  onSaved,
}: {
  item: TransitItem;
  accounts: Array<{ id: string; code: string; name: string }>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useFeedback();
  const [date, setDate] = useState(todayEc());
  const [note, setNote] = useState('');
  const [lines, setLines] = useState(item.proposal.map((l) => ({ ...l, debit: l.debit ? String(l.debit) : '', credit: l.credit ? String(l.credit) : '' })));
  const [saving, setSaving] = useState(false);
  const sd = Math.round(lines.reduce((s, l) => s + (Number(l.debit) || 0), 0) * 100) / 100;
  const sc = Math.round(lines.reduce((s, l) => s + (Number(l.credit) || 0), 0) * 100) / 100;
  const balanced = sd > 0 && Math.abs(sd - sc) < 0.01;
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((cur) => cur.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));

  async function save() {
    setSaving(true);
    try {
      await api.post('/api/accounting/transit-review/adjust', {
        import_id: item.import_id,
        entry_date: date,
        note: note.trim() || null,
        lines: lines.map((l) => ({ account_id: l.account_id, description: l.description, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0 })),
      });
      toast('Asiento de cierre de tránsito registrado.', 'success');
      onSaved();
    } catch (e) {
      toast(errMsg(e, 'No se pudo registrar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title={`Cerrar tránsito · ${item.reference}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button loading={saving} disabled={!balanced} onClick={() => void save()}>
            Aprobar y registrar
          </Button>
        </>
      }
    >
      <div className={styles.filters}>
        <Field label="Fecha del asiento">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Nota (opcional)">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ej.: diferencia de IVA y FODINFA de la liquidación" />
        </Field>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Cuenta</th>
              <th>Detalle</th>
              <th className={styles.num}>Debe</th>
              <th className={styles.num}>Haber</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>
                  <Select value={l.account_id} onChange={(e) => set(i, { account_id: e.target.value })}>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} · {a.name}
                      </option>
                    ))}
                  </Select>
                </td>
                <td>
                  <Input value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
                </td>
                <td>
                  <Input inputMode="decimal" value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} />
                </td>
                <td>
                  <Input inputMode="decimal" value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Debe <strong>{formatMoney(sd)}</strong> · Haber <strong>{formatMoney(sc)}</strong>{' '}
        {balanced ? <Badge tone="success">Cuadrado</Badge> : <Badge tone="warning">Debe = Haber requerido</Badge>}
      </p>
    </Dialog>
  );
}
