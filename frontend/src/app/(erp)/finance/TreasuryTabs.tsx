'use client';

/*
 * Tesorería D78: conciliación bancaria (importar estado de cuenta, cuadrar, cerrar el mes), depósitos de
 * efectivo y flujo de caja proyectado.
 */
import { useMemo, useState } from 'react';
import { Check, Download, FileUp, Lock, Plus, RotateCcw, Trash2, Unlock, Wand2 } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, useFeedback } from '@/components/ui';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney } from '@/lib/format';
import { downloadXlsx } from '../inventory/_lib/inventory';
import styles from '../_bodega/bodega.module.css';

const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
const errMsg = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const r2 = (n: number) => Math.round(n * 100) / 100;
const colName = (i: number) => String.fromCharCode(65 + (i % 26)) + (i >= 26 ? String(Math.floor(i / 26)) : '');

interface MoneyAccount {
  id: string;
  name: string;
  kind: string;
  bank_name: string | null;
  account_number: string | null;
  is_active: boolean;
  ledger_account_id: string | null;
  ledger_code: string | null;
  ledger_name: string | null;
  pending_lines: number;
  last_line_date: string | null;
  last_reconciled: string | null;
  mapping: Mapping | null;
}
interface Mapping {
  header_rows: number;
  date: number | null;
  description: number | null;
  reference: number | null;
  amount: number | null;
  debit: number | null;
  credit: number | null;
  balance: number | null;
  date_format: 'dmy' | 'mdy' | 'ymd';
  decimal: '.' | ',';
}
interface Line {
  id: string;
  line_date: string;
  description: string | null;
  reference: string | null;
  amount: number;
  balance: number | null;
  status: 'pending' | 'matched' | 'posted' | 'ignored';
  note: string | null;
  entry_number: string | null;
  matches: Array<{ type: string; id: string; amount: number }>;
}
interface BookItem {
  item_type: string;
  item_id: string;
  item_date: string;
  amount: number;
  label: string;
  reference: string | null;
  commission: number | null;
}
interface Account {
  id: string;
  code: string;
  name: string;
  is_group: boolean;
  is_active: boolean;
  system_key?: string | null;
}


interface PendingLine { id: string; line_date: string; description: string | null; reference: string | null; amount: number }
interface Recon {
  end: string;
  statement_balance: number | null;
  statement_balance_date: string | null;
  book_balance: number;
  pending_book: number;
  pending_bank: number;
  explained_book: number | null;
  difference: number | null;
  shared_ledger: boolean;
  pending_items: BookItem[];
  pending_lines: PendingLine[];
  history: Array<{ id: string; period: string; status: 'closed' | 'reopened'; statement_balance: number; book_balance: number; closed_at: string; reopen_reason: string | null }>;
}
interface PreviewLine { row: number; line_date: string; description: string | null; reference: string | null; amount: number; balance: number | null }
interface Preview { lines: PreviewLine[]; total: number; errors: Array<{ row: number; reason: string }>; error_count: number; sum: number }
interface ImportResult { added: number; duplicated: number; in_closed_period: number; auto_matched: number }
interface Deposit { id: string; deposit_date: string; amount: number; reference: string; account_name: string; branch_name: string | null; voided_at: string | null; reconciled: boolean }
interface Fixed { id?: string; name?: string; direction?: 'in' | 'out'; amount?: number; frequency?: string; day_of?: number; start_date?: string; end_date?: string | null; is_active?: boolean }
interface Adjustment { id?: string; name?: string; direction?: 'in' | 'out'; amount?: number; flow_date?: string; is_active?: boolean }

const STATUS: Record<Line['status'], { label: string; tone: 'warning' | 'success' | 'info' | 'neutral' }> = {
  pending: { label: 'Pendiente', tone: 'warning' },
  matched: { label: 'Cuadrada', tone: 'success' },
  posted: { label: 'Registrada', tone: 'info' },
  ignored: { label: 'Sin cuadre', tone: 'neutral' },
};
const ITEM_LABEL: Record<string, string> = {
  receivable_payment: 'Cobro',
  payable_payment: 'Pago',
  sale_payment: 'Venta',
  card_close: 'Cierre de caja',
  cash_deposit: 'Depósito',
};

function useLedgerAccounts() {
  const q = useApiQuery<{ accounts: Account[] }>('/api/accounting/accounts', { staleTime: 60_000 });
  return (q.data?.accounts ?? []).filter((a) => !a.is_group && a.is_active);
}

function AccountSelect({ value, onChange, accounts }: { value: string; onChange: (v: string) => void; accounts: Account[] }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Elige la cuenta…</option>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.code} · {a.name}
        </option>
      ))}
    </Select>
  );
}

// ═══ Conciliación bancaria ═══════════════════════════════════════════════════

export function ReconciliationTab({ canManage }: { canManage: boolean }) {
  const { toast, prompt, confirm } = useFeedback();
  const accountsQ = useApiQuery<MoneyAccount[]>('/api/treasury/accounts', { staleTime: 0 });
  const accounts = (accountsQ.data ?? []).filter((a) => a.is_active);
  const [accountId, setAccountId] = useState('');
  const current = accounts.find((a) => a.id === accountId) ?? accounts[0];
  const [period, setPeriod] = useState(todayEc().slice(0, 7));
  const [stmtBalance, setStmtBalance] = useState('');
  const ws = useApiQuery<{ closed: boolean; lines: Line[]; unmatched_items: BookItem[] }>(
    current ? `/api/treasury/workspace${toQuery({ money_account_id: current.id, period })}` : null,
    { staleTime: 0 },
  );
  const rec = useApiQuery<Recon>(
    current ? `/api/treasury/reconciliation${toQuery({ money_account_id: current.id, period, statement_balance: stmtBalance || undefined })}` : null,
    { staleTime: 0 },
  );
  const [importing, setImporting] = useState(false);
  const [matching, setMatching] = useState<Line | null>(null);
  const [posting, setPosting] = useState<Line | null>(null);
  const [addingLine, setAddingLine] = useState(false);
  const [busy, setBusy] = useState('');
  const closed = Boolean(ws.data?.closed);

  const refresh = async () => {
    await Promise.all([ws.refresh(), rec.refresh(), accountsQ.refresh()]);
  };
  async function run(key: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(key);
    try {
      await fn();
      toast(ok, 'success');
      await refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo completar.'), 'error');
    } finally {
      setBusy('');
    }
  }

  if (accountsQ.data && !accounts.length) {
    return <p className={styles.emptyRow}>No hay bancos ni procesadoras. Créalos en Empresa → Cuentas de dinero.</p>;
  }
  if (!current) return <p className={styles.muted}>{accountsQ.error ? accountsQ.error.message : 'Cargando…'}</p>;

  const lines = ws.data?.lines ?? [];
  const r = rec.data;

  return (
    <>
      <div className={styles.filters}>
        <Field label="Banco / procesadora">
          <Select value={current.id} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.pending_lines ? ` (${a.pending_lines} pendientes)` : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Mes">
          <Input type="month" value={period} max={todayEc().slice(0, 7)} onChange={(e) => e.target.value && setPeriod(e.target.value)} />
        </Field>
        {canManage && !closed && (
          <>
            <Button size="sm" icon={<FileUp size={16} />} onClick={() => setImporting(true)}>
              Importar estado de cuenta
            </Button>
            <Button size="sm" variant="secondary" icon={<Plus size={16} />} onClick={() => setAddingLine(true)}>
              Línea manual
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<Wand2 size={16} />}
              loading={busy === 'auto'}
              onClick={() => void run('auto', () => api.post('/api/treasury/auto-match', { money_account_id: current.id }), 'Cuadre automático hecho.')}
            >
              Cuadrar automático
            </Button>
          </>
        )}
      </div>
      <p className={styles.muted} style={{ marginTop: 0 }}>
        Cuenta contable: {current.ledger_code ? `${current.ledger_code} · ${current.ledger_name}` : 'por defecto (Bancos y tarjetas por acreditar) — asígnale la suya en Contabilidad → Cuentas por forma de pago'}
        {current.last_reconciled ? ` · Último mes conciliado: ${current.last_reconciled}` : ''}
        {closed && (
          <>
            {' '}
            <Badge tone="neutral">Mes conciliado y cerrado</Badge>
          </>
        )}
      </p>

      <section className={styles.card}>
        <h3 style={{ margin: '0 0 6px' }}>Estado de cuenta del banco</h3>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Concepto</th>
                <th>Referencia</th>
                <th className={styles.num}>Monto</th>
                <th className={styles.num}>Saldo</th>
                <th>Estado</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id}>
                  <td>{formatDate(l.line_date)}</td>
                  <td>
                    {l.description ?? '—'}
                    {l.note && <span className={styles.muted}> · {l.note}</span>}
                  </td>
                  <td className={styles.mono}>{l.reference ?? ''}</td>
                  <td className={styles.num} style={{ color: l.amount < 0 ? 'var(--danger-fg)' : undefined }}>
                    {formatMoney(l.amount)}
                  </td>
                  <td className={styles.num}>{l.balance !== null ? formatMoney(l.balance) : ''}</td>
                  <td>
                    <Badge tone={STATUS[l.status].tone}>{STATUS[l.status].label}</Badge>
                    {l.entry_number && <span className={styles.muted}> {l.entry_number}</span>}
                  </td>
                  <td className={styles.actions}>
                    {canManage && !closed && l.status === 'pending' && (
                      <>
                        <Button size="sm" variant="secondary" icon={<Check size={14} />} onClick={() => setMatching(l)}>
                          Cuadrar
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setPosting(l)}>
                          Registrar
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            const note = await prompt({ title: 'Dejar sin cuadre', label: 'Motivo (ej.: transferencia entre cuentas propias ya registrada)', minLength: 5 });
                            if (note) await run(l.id, () => api.post(`/api/treasury/lines/${l.id}/ignore`, { note }), 'Línea marcada.');
                          }}
                        >
                          Sin cuadre
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Trash2 size={14} />}
                          aria-label="Borrar línea"
                          onClick={async () => {
                            if (await confirm({ title: 'Borrar línea', message: 'Se borra del estado de cuenta importado.', danger: true }))
                              await run(l.id, () => api.delete(`/api/treasury/lines/${l.id}`), 'Línea borrada.');
                          }}
                        />
                      </>
                    )}
                    {canManage && !closed && l.status !== 'pending' && (
                      <Button size="sm" variant="ghost" icon={<RotateCcw size={14} />} loading={busy === l.id} onClick={() => void run(l.id, () => api.post(`/api/treasury/lines/${l.id}/undo`, {}), 'Cuadre deshecho.')}>
                        Deshacer
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {!lines.length && (
                <tr>
                  <td colSpan={7} className={styles.emptyRow}>
                    {ws.loading ? 'Cargando…' : 'Sin movimientos del banco en este mes. Importa el estado de cuenta.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className={styles.card}>
        <h3 style={{ margin: '0 0 6px' }}>Movimientos del ERP sin cuadrar</h3>
        <p className={styles.muted} style={{ marginTop: 0 }}>
          Cobros, pagos, ventas, cierres de caja y depósitos que entran o salen de esta cuenta y aún no aparecen en el banco.
        </p>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Tipo</th>
                <th>Detalle</th>
                <th>Referencia</th>
                <th className={styles.num}>Monto</th>
              </tr>
            </thead>
            <tbody>
              {(ws.data?.unmatched_items ?? []).map((i) => (
                <tr key={`${i.item_type}:${i.item_id}`}>
                  <td>{formatDate(i.item_date)}</td>
                  <td>{ITEM_LABEL[i.item_type] ?? i.item_type}</td>
                  <td>
                    {i.label}
                    {i.commission ? <span className={styles.muted}> · comisión estimada {formatMoney(i.commission)}</span> : null}
                  </td>
                  <td className={styles.mono}>{i.reference ?? ''}</td>
                  <td className={styles.num}>{formatMoney(i.amount)}</td>
                </tr>
              ))}
              {!(ws.data?.unmatched_items ?? []).length && (
                <tr>
                  <td colSpan={5} className={styles.emptyRow}>
                    Todo cuadrado.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {r && (
        <section className={styles.card}>
          <h3 style={{ margin: '0 0 6px' }}>Conciliación al {formatDate(r.end)}</h3>
          <div className={styles.filters}>
            <Field label="Saldo final según el banco" hint={r.statement_balance_date ? `Del archivo: saldo al ${formatDate(r.statement_balance_date)}` : 'Escríbelo del estado de cuenta'}>
              <Input inputMode="decimal" value={stmtBalance} placeholder={r.statement_balance !== null ? String(r.statement_balance) : ''} disabled={closed} onChange={(e) => setStmtBalance(e.target.value.replace(',', '.'))} />
            </Field>
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <tbody>
                <tr>
                  <td>Saldo según el banco</td>
                  <td className={styles.num}>{r.statement_balance !== null ? formatMoney(r.statement_balance) : '—'}</td>
                </tr>
                <tr>
                  <td>(+) Movimientos del ERP que aún no llegan al banco ({r.pending_items.length})</td>
                  <td className={styles.num}>{formatMoney(r.pending_book)}</td>
                </tr>
                <tr>
                  <td>(−) Movimientos del banco aún sin registrar ({r.pending_lines.length})</td>
                  <td className={styles.num}>{formatMoney(r.pending_bank)}</td>
                </tr>
                <tr>
                  <td>
                    <strong>= Saldo que debería tener la contabilidad</strong>
                  </td>
                  <td className={styles.num}>
                    <strong>{r.explained_book !== null ? formatMoney(r.explained_book) : '—'}</strong>
                  </td>
                </tr>
                <tr>
                  <td>Saldo contable real</td>
                  <td className={styles.num}>{formatMoney(r.book_balance)}</td>
                </tr>
                <tr>
                  <td>
                    <strong>Diferencia sin explicar</strong>
                  </td>
                  <td className={styles.num}>
                    {r.difference === null ? '—' : Math.abs(r.difference) < 0.01 ? <Badge tone="success">$0.00 · cuadra</Badge> : <Badge tone="danger">{formatMoney(r.difference)}</Badge>}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          {r.shared_ledger && <p className={styles.warnText}>Esta cuenta usa la cuenta contable por defecto: si otras cuentas la comparten, el saldo contable no es solo de este banco.</p>}
          <div className={styles.actions} style={{ marginTop: 8 }}>
            <Button
              size="sm"
              variant="secondary"
              icon={<Download size={16} />}
              onClick={() =>
                void downloadXlsx(`conciliacion_${current.name}_${period}.xlsx`, [
                  {
                    name: 'Conciliación',
                    rows: [
                      ['Concepto', 'Monto'],
                      ['Saldo según el banco', r.statement_balance],
                      ['(+) ERP en tránsito', r.pending_book],
                      ['(−) Banco sin registrar', r.pending_bank],
                      ['Saldo contable esperado', r.explained_book],
                      ['Saldo contable real', r.book_balance],
                      ['Diferencia', r.difference],
                    ],
                  },
                  { name: 'ERP en tránsito', rows: [['Fecha', 'Tipo', 'Detalle', 'Monto'], ...r.pending_items.map((i: BookItem) => [i.item_date, ITEM_LABEL[i.item_type] ?? i.item_type, i.label, i.amount])] },
                  { name: 'Banco sin registrar', rows: [['Fecha', 'Concepto', 'Referencia', 'Monto'], ...r.pending_lines.map((l) => [l.line_date, l.description, l.reference, l.amount])] },
                ])
              }
            >
              Excel
            </Button>
            <Button size="sm" variant="secondary" onClick={() => window.print()}>
              Imprimir
            </Button>
            {canManage && !closed && (
              <Button
                size="sm"
                icon={<Lock size={16} />}
                loading={busy === 'close'}
                disabled={r.difference === null || Math.abs(r.difference) >= 0.01}
                onClick={() =>
                  void run('close', () => api.post('/api/treasury/reconciliation/close', { money_account_id: current.id, period, statement_balance: stmtBalance || undefined }), `Conciliación de ${period} cerrada.`)
                }
              >
                Cerrar conciliación del mes
              </Button>
            )}
          </div>
          {r.history?.length > 0 && (
            <div className={styles.tableWrap} style={{ marginTop: 10 }}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Mes</th>
                    <th>Estado</th>
                    <th className={styles.num}>Saldo banco</th>
                    <th className={styles.num}>Saldo contable</th>
                    <th>Cerrada</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {r.history.map((h) => (
                    <tr key={h.id}>
                      <td>{h.period}</td>
                      <td>{h.status === 'closed' ? <Badge tone="neutral">Cerrada</Badge> : <Badge tone="warning">Reabierta</Badge>}</td>
                      <td className={styles.num}>{formatMoney(h.statement_balance)}</td>
                      <td className={styles.num}>{formatMoney(h.book_balance)}</td>
                      <td>
                        {formatDate(h.closed_at)}
                        {h.reopen_reason && <span className={styles.muted}> · reabierta: {h.reopen_reason}</span>}
                      </td>
                      <td className={styles.actions}>
                        {canManage && h.status === 'closed' && (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<Unlock size={14} />}
                            onClick={async () => {
                              const reason = await prompt({ title: `Reabrir conciliación ${h.period}`, label: 'Motivo', minLength: 5, danger: true });
                              if (reason) await run(h.id, () => api.post(`/api/treasury/reconciliation/${h.id}/reopen`, { reason }), 'Conciliación reabierta.');
                            }}
                          >
                            Reabrir
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {importing && <ImportDialog account={current} onClose={() => setImporting(false)} onDone={() => { setImporting(false); void refresh(); }} />}
      {matching && <MatchDialog line={matching} onClose={() => setMatching(null)} onDone={() => { setMatching(null); void refresh(); }} />}
      {posting && <PostDialog line={posting} onClose={() => setPosting(null)} onDone={() => { setPosting(null); void refresh(); }} />}
      {addingLine && <ManualLineDialog accountId={current.id} onClose={() => setAddingLine(false)} onDone={() => { setAddingLine(false); void refresh(); }} />}
    </>
  );
}

const EMPTY_MAPPING: Mapping = { header_rows: 1, date: null, description: null, reference: null, amount: null, debit: null, credit: null, balance: null, date_format: 'dmy', decimal: '.' };

function ImportDialog({ account, onClose, onDone }: { account: MoneyAccount; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const [rows, setRows] = useState<unknown[][]>([]);
  const [fileName, setFileName] = useState('');
  const [m, setM] = useState<Mapping>(account.mapping ?? EMPTY_MAPPING);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saving, setSaving] = useState(false);
  const width = useMemo(() => rows.slice(0, 30).reduce((w, r) => Math.max(w, Array.isArray(r) ? r.length : 0), 0), [rows]);
  const set = (patch: Partial<Mapping>) => {
    setM((c) => ({ ...c, ...patch }));
    setPreview(null);
  };

  async function readFile(file: File) {
    try {
      const XLSX = await import('xlsx');
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: false, cellDates: false });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const data = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '' });
      setRows(data.slice(0, 20000));
      setFileName(file.name);
      setPreview(null);
    } catch {
      toast('No se pudo leer el archivo. Usa Excel (.xlsx, .xls) o CSV.', 'error');
    }
  }

  async function doPreview() {
    try {
      setPreview(await api.post('/api/treasury/statements/preview', { money_account_id: account.id, mapping: m, rows }));
    } catch (e) {
      toast(errMsg(e, 'Revisa la plantilla.'), 'error');
    }
  }
  async function doImport() {
    setSaving(true);
    try {
      const r = await api.post<ImportResult>('/api/treasury/statements/import', { money_account_id: account.id, mapping: m, rows, file_name: fileName });
      toast(`Importadas ${r.added} líneas (${r.duplicated} ya estaban${r.in_closed_period ? `, ${r.in_closed_period} en meses cerrados` : ''}). Cuadre automático: ${r.auto_matched}.`, 'success');
      onDone();
    } catch (e) {
      toast(errMsg(e, 'No se pudo importar.'), 'error');
      setSaving(false);
    }
  }

  const colSelect = (label: string, key: keyof Mapping, required = false) => (
    <Field label={label} required={required}>
      <Select value={m[key] === null ? '' : String(m[key])} onChange={(e) => set({ [key]: e.target.value === '' ? null : Number(e.target.value) } as Partial<Mapping>)}>
        <option value="">—</option>
        {Array.from({ length: width }, (_, i) => (
          <option key={i} value={i}>
            {colName(i)}: {String((rows[Math.max(0, m.header_rows - 1)] as unknown[] | undefined)?.[i] ?? '').slice(0, 24)}
          </option>
        ))}
      </Select>
    </Field>
  );

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={`Importar estado de cuenta · ${account.name}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button variant="secondary" disabled={!rows.length} onClick={() => void doPreview()}>
            Vista previa
          </Button>
          <Button loading={saving} disabled={!preview?.total} onClick={() => void doImport()}>
            Importar {preview?.total ? `${preview.total} líneas` : ''}
          </Button>
        </>
      }
    >
      <Field label="Archivo del banco (Excel o CSV)" hint={account.mapping ? 'Se usa la plantilla guardada de este banco; ajústala si cambió el formato.' : 'La primera vez indica qué columna es cada dato; queda guardado para este banco.'}>
        <Input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => e.target.files?.[0] && void readFile(e.target.files[0])} />
      </Field>
      {rows.length > 0 && (
        <>
          <div className={styles.tableWrap} style={{ maxHeight: 220 }}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Fila</th>
                  {Array.from({ length: width }, (_, i) => (
                    <th key={i}>{colName(i)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 10).map((r, i) => (
                  <tr key={i} style={{ opacity: i < m.header_rows ? 0.55 : 1 }}>
                    <td className={styles.muted}>{i + 1}</td>
                    {Array.from({ length: width }, (_, c) => (
                      <td key={c}>{String((r as unknown[])?.[c] ?? '').slice(0, 30)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={styles.filters}>
            <Field label="Filas de encabezado">
              <Input type="number" min={0} max={50} value={m.header_rows} onChange={(e) => set({ header_rows: Math.max(0, Number(e.target.value) || 0) })} />
            </Field>
            {colSelect('Fecha', 'date', true)}
            {colSelect('Concepto', 'description')}
            {colSelect('Referencia / documento', 'reference')}
            {colSelect('Monto con signo', 'amount')}
            {colSelect('Débito (sale)', 'debit')}
            {colSelect('Crédito (entra)', 'credit')}
            {colSelect('Saldo', 'balance')}
            <Field label="Formato de fecha">
              <Select value={m.date_format} onChange={(e) => set({ date_format: e.target.value as Mapping['date_format'] })}>
                <option value="dmy">día/mes/año</option>
                <option value="mdy">mes/día/año</option>
                <option value="ymd">año-mes-día</option>
              </Select>
            </Field>
            <Field label="Decimales">
              <Select value={m.decimal} onChange={(e) => set({ decimal: e.target.value as Mapping['decimal'] })}>
                <option value=".">Punto (1,234.56)</option>
                <option value=",">Coma (1.234,56)</option>
              </Select>
            </Field>
          </div>
          <p className={styles.muted}>Usa «Monto con signo» si el banco trae una sola columna; si trae débito y crédito por separado, elige esas dos.</p>
        </>
      )}
      {preview && (
        <>
          <p>
            <strong>{preview.total}</strong> movimientos reconocidos · suma {formatMoney(preview.sum)}
            {preview.error_count > 0 && <span className={styles.warnText}> · {preview.error_count} filas no reconocidas (se omiten)</span>}
          </p>
          <div className={styles.tableWrap} style={{ maxHeight: 220 }}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Fila</th>
                  <th>Fecha</th>
                  <th>Concepto</th>
                  <th>Referencia</th>
                  <th className={styles.num}>Monto</th>
                  <th className={styles.num}>Saldo</th>
                </tr>
              </thead>
              <tbody>
                {preview.lines.map((l) => (
                  <tr key={l.row}>
                    <td className={styles.muted}>{l.row}</td>
                    <td>{formatDate(l.line_date)}</td>
                    <td>{l.description}</td>
                    <td className={styles.mono}>{l.reference}</td>
                    <td className={styles.num}>{formatMoney(l.amount)}</td>
                    <td className={styles.num}>{l.balance !== null ? formatMoney(l.balance) : ''}</td>
                  </tr>
                ))}
                {preview.errors.map((e) => (
                  <tr key={`e${e.row}`}>
                    <td className={styles.muted}>{e.row}</td>
                    <td colSpan={5} className={styles.warnText}>
                      {e.reason}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Dialog>
  );
}

function MatchDialog({ line, onClose, onDone }: { line: Line; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const cands = useApiQuery<Array<BookItem & { score: number }>>(`/api/treasury/lines/${line.id}/candidates`, { staleTime: 0 });
  const accounts = useLedgerAccounts();
  const [picked, setPicked] = useState<Record<string, BookItem>>({});
  const [adjs, setAdjs] = useState<Array<{ account_id: string; amount: string; description: string }>>([]);
  const [saving, setSaving] = useState(false);
  const itemsSum = r2(Object.values(picked).reduce((s, i) => s + i.amount, 0));
  const adjSum = r2(adjs.reduce((s, a) => s + (Number(a.amount) || 0), 0));
  const gap = r2(line.amount - itemsSum - adjSum);

  function addGap() {
    const expenses = accounts.find((a) => a.system_key === 'expenses');
    setAdjs((c) => [...c, { account_id: expenses?.id ?? '', amount: String(gap), description: gap < 0 ? 'Comisión / retención descontada por el banco' : 'Diferencia a favor' }]);
  }

  async function save() {
    setSaving(true);
    try {
      await api.post(`/api/treasury/lines/${line.id}/match`, {
        items: Object.values(picked).map((i) => ({ type: i.item_type, id: i.item_id })),
        adjustments: adjs.map((a) => ({ account_id: a.account_id, amount: Number(a.amount) || 0, description: a.description })),
      });
      toast('Línea cuadrada.', 'success');
      onDone();
    } catch (e) {
      toast(errMsg(e, 'No se pudo cuadrar.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={`Cuadrar ${formatMoney(line.amount)} · ${line.description ?? ''}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button loading={saving} disabled={!Object.keys(picked).length || Math.abs(gap) > 0.01 || adjs.some((a) => !a.account_id)} onClick={() => void save()}>
            Cuadrar
          </Button>
        </>
      }
    >
      <p className={styles.muted} style={{ marginTop: 0 }}>
        Marca el o los movimientos del ERP que explican esta línea (ej.: varios cierres de tarjeta en una liquidación). Si el banco descontó comisión o
        retenciones, agrega la diferencia como ajuste.
      </p>
      <div className={styles.tableWrap} style={{ maxHeight: 280 }}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th />
              <th>Fecha</th>
              <th>Tipo</th>
              <th>Detalle</th>
              <th className={styles.num}>Monto</th>
            </tr>
          </thead>
          <tbody>
            {(cands.data ?? []).map((i) => {
              const key = `${i.item_type}:${i.item_id}`;
              return (
                <tr key={key}>
                  <td>
                    <input
                      type="checkbox"
                      checked={Boolean(picked[key])}
                      onChange={(e) =>
                        setPicked((c) => {
                          const n = { ...c };
                          if (e.target.checked) n[key] = i;
                          else delete n[key];
                          return n;
                        })
                      }
                      aria-label={`Elegir ${i.label}`}
                    />
                  </td>
                  <td>{formatDate(i.item_date)}</td>
                  <td>{ITEM_LABEL[i.item_type] ?? i.item_type}</td>
                  <td>
                    {i.label}
                    {i.reference && <span className={styles.muted}> · {i.reference}</span>}
                  </td>
                  <td className={styles.num}>{formatMoney(i.amount)}</td>
                </tr>
              );
            })}
            {cands.data && !cands.data.length && (
              <tr>
                <td colSpan={5} className={styles.emptyRow}>
                  No hay movimientos del ERP sin cuadrar en esa dirección. Usa «Registrar» si es una partida solo del banco.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {adjs.map((a, i) => (
        <div key={i} className={styles.filters}>
          <Field label="Cuenta del ajuste">
            <AccountSelect accounts={accounts} value={a.account_id} onChange={(v) => setAdjs((c) => c.map((x, k) => (k === i ? { ...x, account_id: v } : x)))} />
          </Field>
          <Field label="Monto (negativo = lo descontó el banco)">
            <Input inputMode="decimal" value={a.amount} onChange={(e) => setAdjs((c) => c.map((x, k) => (k === i ? { ...x, amount: e.target.value.replace(',', '.') } : x)))} />
          </Field>
          <Field label="Detalle">
            <Input value={a.description} onChange={(e) => setAdjs((c) => c.map((x, k) => (k === i ? { ...x, description: e.target.value } : x)))} />
          </Field>
          <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label="Quitar ajuste" onClick={() => setAdjs((c) => c.filter((_, k) => k !== i))} />
        </div>
      ))}
      <p>
        Línea {formatMoney(line.amount)} · movimientos {formatMoney(itemsSum)} · ajustes {formatMoney(adjSum)} ·{' '}
        {Math.abs(gap) <= 0.01 ? <Badge tone="success">Cuadra</Badge> : <Badge tone="warning">Falta {formatMoney(gap)}</Badge>}{' '}
        {Math.abs(gap) > 0.01 && Object.keys(picked).length > 0 && (
          <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={addGap}>
            Agregar diferencia como ajuste
          </Button>
        )}
      </p>
    </Dialog>
  );
}

function PostDialog({ line, onClose, onDone }: { line: Line; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const accounts = useLedgerAccounts();
  const [accountId, setAccountId] = useState('');
  const [description, setDescription] = useState(line.description ?? '');
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    try {
      await api.post(`/api/treasury/lines/${line.id}/post`, { account_id: accountId, description });
      toast('Asiento registrado.', 'success');
      onDone();
    } catch (e) {
      toast(errMsg(e, 'No se pudo registrar.'), 'error');
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={`Registrar partida del banco · ${formatMoney(line.amount)}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button loading={saving} disabled={!accountId} onClick={() => void save()}>
            Registrar asiento
          </Button>
        </>
      }
    >
      <p className={styles.muted} style={{ marginTop: 0 }}>
        Para lo que solo está en el banco: comisiones, intereses, débitos bancarios, retenciones de la procesadora. El asiento va contra la cuenta del banco
        {line.amount < 0 ? ' (sale dinero: Debe la cuenta elegida, Haber el banco).' : ' (entra dinero: Debe el banco, Haber la cuenta elegida).'}
      </p>
      <Field label="Cuenta de contrapartida" required>
        <AccountSelect accounts={accounts} value={accountId} onChange={setAccountId} />
      </Field>
      <Field label="Detalle">
        <Input value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
    </Dialog>
  );
}

function ManualLineDialog({ accountId, onClose, onDone }: { accountId: string; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const [f, setF] = useState({ line_date: todayEc(), description: '', reference: '', amount: '' });
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    try {
      await api.post('/api/treasury/lines', { ...f, money_account_id: accountId });
      toast('Línea agregada.', 'success');
      onDone();
    } catch (e) {
      toast(errMsg(e, 'No se pudo agregar.'), 'error');
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title="Línea manual del estado de cuenta"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button loading={saving} disabled={!Number(f.amount)} onClick={() => void save()}>
            Agregar
          </Button>
        </>
      }
    >
      <Field label="Fecha">
        <Input type="date" value={f.line_date} max={todayEc()} onChange={(e) => setF({ ...f, line_date: e.target.value })} />
      </Field>
      <Field label="Monto" hint="Positivo si entró al banco, negativo si salió.">
        <Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(',', '.') })} />
      </Field>
      <Field label="Concepto">
        <Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </Field>
      <Field label="Referencia">
        <Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
      </Field>
    </Dialog>
  );
}

// ═══ Depósitos de efectivo ═══════════════════════════════════════════════════

export function DepositsTab({ canManage }: { canManage: boolean }) {
  const { toast, prompt } = useFeedback();
  const [from, setFrom] = useState(`${todayEc().slice(0, 8)}01`);
  const [to, setTo] = useState(todayEc());
  const q = useApiQuery<Deposit[]>(`/api/treasury/deposits${toQuery({ from, to })}`, { staleTime: 0 });
  const accounts = (useApiQuery<MoneyAccount[]>('/api/treasury/accounts', { staleTime: 60_000 }).data ?? []).filter((a) => a.is_active && a.kind !== 'vault');
  const branches = useApiQuery<Array<{ id: string; name: string; is_active: boolean }>>('/api/company/branches', { staleTime: 60_000 }).data ?? [];
  const [form, setForm] = useState({ money_account_id: '', branch_id: '', deposit_date: todayEc(), amount: '', reference: '', notes: '' });
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await api.post('/api/treasury/deposits', { ...form, money_account_id: form.money_account_id || accounts[0]?.id, branch_id: form.branch_id || null });
      toast('Depósito registrado: el efectivo salió de Caja y entró al banco.', 'success');
      setForm((c) => ({ ...c, amount: '', reference: '', notes: '' }));
      await q.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo registrar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {canManage && (
        <section className={styles.card}>
          <h3 style={{ margin: '0 0 6px' }}>Registrar depósito de efectivo</h3>
          <div className={styles.filters}>
            <Field label="Banco">
              <Select value={form.money_account_id || accounts[0]?.id || ''} onChange={(e) => setForm({ ...form, money_account_id: e.target.value })}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Sucursal">
              <Select value={form.branch_id} onChange={(e) => setForm({ ...form, branch_id: e.target.value })}>
                <option value="">—</option>
                {(Array.isArray(branches) ? branches : []).filter((b) => b.is_active).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Fecha">
              <Input type="date" value={form.deposit_date} max={todayEc()} onChange={(e) => setForm({ ...form, deposit_date: e.target.value })} />
            </Field>
            <Field label="Monto">
              <Input inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(',', '.') })} />
            </Field>
            <Field label="N.º de papeleta" required>
              <Input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
            </Field>
            <Field label="Nota">
              <Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </Field>
            <Button loading={saving} disabled={!(Number(form.amount) > 0) || !form.reference.trim() || !accounts.length} onClick={() => void save()}>
              Registrar
            </Button>
          </div>
        </section>
      )}
      <div className={styles.filters}>
        <Field label="Desde">
          <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Hasta">
          <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </Field>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Banco</th>
              <th>Sucursal</th>
              <th>Papeleta</th>
              <th className={styles.num}>Monto</th>
              <th>Estado</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(q.data ?? []).map((d) => (
              <tr key={d.id}>
                <td>{formatDate(d.deposit_date)}</td>
                <td>{d.account_name}</td>
                <td>{d.branch_name ?? '—'}</td>
                <td className={styles.mono}>{d.reference}</td>
                <td className={styles.num}>{formatMoney(d.amount)}</td>
                <td>
                  {d.voided_at ? <Badge tone="danger">Anulado</Badge> : d.reconciled ? <Badge tone="success">En el banco</Badge> : <Badge tone="warning">En tránsito</Badge>}
                </td>
                <td className={styles.actions}>
                  {canManage && !d.voided_at && !d.reconciled && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        const reason = await prompt({ title: 'Anular depósito', label: 'Motivo', minLength: 5, danger: true });
                        if (!reason) return;
                        try {
                          await api.post(`/api/treasury/deposits/${d.id}/void`, { reason });
                          toast('Depósito anulado.', 'success');
                          await q.refresh();
                        } catch (e) {
                          toast(errMsg(e, 'No se pudo anular.'), 'error');
                        }
                      }}
                    >
                      Anular
                    </Button>
                  )}
                </td>
              </tr>
            ))}
            {q.data && !q.data.length && (
              <tr>
                <td colSpan={7} className={styles.emptyRow}>
                  Sin depósitos en el período.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ═══ Flujo de caja proyectado ════════════════════════════════════════════════

interface Cashflow {
  mode: 'week' | 'month';
  opening: number;
  opening_accounts: Array<{ id: string; code: string; name: string; balance: number }>;
  min_balance: number;
  overdue_receivable: number;
  overdue_payable: number;
  sri: { date: string | null; amount: number; detail: Record<string, number> };
  buckets: Array<{ index: number; from: string; to: string; label: string; opening: number; income: number; outflow: number; net: number; closing: number; below_min: boolean }>;
  flows: Array<{ date: string; direction: 'in' | 'out'; amount: number; source: string; label: string; overdue?: boolean }>;
  first_below_min: { label: string; closing: number } | null;
}
const SOURCE: Record<string, string> = { receivable: 'Por cobrar', payable: 'Por pagar', sri: 'SRI', recurring: 'Gasto/ingreso fijo', adjustment: 'Escenario' };
const FREQ: Record<string, string> = { weekly: 'Semanal', biweekly: 'Quincenal', monthly: 'Mensual', yearly: 'Anual' };
const DOW = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

export function CashflowTab({ canManage }: { canManage: boolean }) {
  const { toast } = useFeedback();
  const [mode, setMode] = useState<'week' | 'month'>('week');
  const [overdue, setOverdue] = useState(false);
  const [bucket, setBucket] = useState<number | null>(null);
  const q = useApiQuery<Cashflow>(`/api/treasury/cashflow${toQuery({ mode, include_overdue: overdue ? 'true' : undefined })}`, { staleTime: 0 });
  const recurring = useApiQuery<Array<Required<Pick<Fixed, 'id' | 'name' | 'direction' | 'amount' | 'frequency' | 'day_of' | 'start_date' | 'is_active'>> & { end_date: string | null }>>('/api/treasury/cashflow/recurring', { staleTime: 0 });
  const adjustments = useApiQuery<Array<Required<Adjustment>>>('/api/treasury/cashflow/adjustments', { staleTime: 0 });
  const [editingFixed, setEditingFixed] = useState<Fixed | null>(null);
  const [editingAdj, setEditingAdj] = useState<Adjustment | null>(null);
  const [minBal, setMinBal] = useState('');
  const d = q.data;
  const refresh = async () => {
    await Promise.all([q.refresh(), recurring.refresh(), adjustments.refresh()]);
  };

  async function saveMin() {
    try {
      await api.patch('/api/treasury/cashflow/settings', { min_balance: Number(minBal) || 0 });
      toast('Saldo mínimo guardado.', 'success');
      setMinBal('');
      await q.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo guardar.'), 'error');
    }
  }
  async function toggleAdj(a: Required<Adjustment>) {
    try {
      await api.patch(`/api/treasury/cashflow/adjustments/${a.id}`, { ...a, is_active: !a.is_active });
      await refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo cambiar.'), 'error');
    }
  }
  async function deleteAdj(a: Required<Adjustment>) {
    try {
      await api.delete(`/api/treasury/cashflow/adjustments/${a.id}`);
      await refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo borrar.'), 'error');
    }
  }

  const shown = d ? (bucket === null ? d.flows : d.flows.filter((f) => f.date >= d.buckets[bucket].from && f.date <= d.buckets[bucket].to)) : [];

  return (
    <>
      <div className={styles.filters}>
        <Field label="Vista">
          <Select value={mode} onChange={(e) => { setMode(e.target.value as 'week' | 'month'); setBucket(null); }}>
            <option value="week">Próximas 13 semanas</option>
            <option value="month">Próximos 6 meses</option>
          </Select>
        </Field>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} /> Contar lo vencido por cobrar como cobro de esta semana
        </label>
        {canManage && (
          <>
            <Field label={`Saldo mínimo (hoy ${d ? formatMoney(d.min_balance) : '—'})`}>
              <Input inputMode="decimal" value={minBal} placeholder="Ej.: 5000" onChange={(e) => setMinBal(e.target.value.replace(',', '.'))} />
            </Field>
            <Button size="sm" variant="secondary" disabled={minBal === ''} onClick={() => void saveMin()}>
              Guardar mínimo
            </Button>
          </>
        )}
        <Button
          size="sm"
          variant="secondary"
          icon={<Download size={16} />}
          disabled={!d}
          onClick={() =>
            d &&
            void downloadXlsx(`flujo_caja_${mode}_${todayEc()}.xlsx`, [
              { name: 'Flujo', rows: [['Período', 'Desde', 'Hasta', 'Saldo inicial', 'Entradas', 'Salidas', 'Neto', 'Saldo final'], ...d.buckets.map((b) => [b.label, b.from, b.to, b.opening, b.income, b.outflow, b.net, b.closing])] },
              { name: 'Detalle', rows: [['Fecha', 'Origen', 'Detalle', 'Entrada', 'Salida'], ...d.flows.map((f) => [f.date, SOURCE[f.source] ?? f.source, f.label, f.direction === 'in' ? f.amount : null, f.direction === 'out' ? f.amount : null])] },
            ])
          }
        >
          Excel
        </Button>
      </div>

      {!d ? (
        <p className={styles.muted}>{q.error ? q.error.message : 'Calculando…'}</p>
      ) : (
        <>
          <div className={styles.kpis}>
            <div className={`${styles.kpi} ${styles.kpiStatic}`} title={d.opening_accounts.map((a) => `${a.code} ${a.name}: ${a.balance.toFixed(2)}`).join('\n')}>
              <span>Saldo hoy en cajas y bancos</span>
              <strong>{formatMoney(d.opening)}</strong>
            </div>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}>
              <span>Vencido por cobrar</span>
              <strong>{formatMoney(d.overdue_receivable)}</strong>
            </div>
            <div className={`${styles.kpi} ${styles.kpiStatic} ${d.overdue_payable > 0 ? styles.tone_danger : ''}`}>
              <span>Vencido por pagar (en esta semana)</span>
              <strong>{formatMoney(d.overdue_payable)}</strong>
            </div>
            <div className={`${styles.kpi} ${styles.kpiStatic}`}>
              <span>SRI {d.sri.date ? formatDate(d.sri.date) : '(falta RUC)'}</span>
              <strong>{formatMoney(d.sri.amount)}</strong>
            </div>
          </div>
          {d.first_below_min && (
            <p className={styles.warnText}>
              Atención: en «{d.first_below_min.label}» el saldo baja a {formatMoney(d.first_below_min.closing)}, por debajo del mínimo de {formatMoney(d.min_balance)}.
            </p>
          )}
          <p className={styles.muted} style={{ marginTop: 0 }}>
            El saldo de hoy incluye «Bancos y tarjetas por acreditar». El SRI es un estimado: IVA cobrado menos IVA pagado y retenciones que te hicieron, más
            ICE y retenciones hechas a proveedores, en la fecha que corresponde al noveno dígito del RUC.
          </p>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Período</th>
                  <th className={styles.num}>Saldo inicial</th>
                  <th className={styles.num}>Entradas</th>
                  <th className={styles.num}>Salidas</th>
                  <th className={styles.num}>Neto</th>
                  <th className={styles.num}>Saldo final</th>
                </tr>
              </thead>
              <tbody>
                {d.buckets.map((b) => (
                  <tr key={b.index} onClick={() => setBucket(bucket === b.index ? null : b.index)} style={{ cursor: 'pointer', background: bucket === b.index ? 'var(--surface-2, #f3f4f6)' : undefined }}>
                    <td>
                      <strong>{b.label}</strong> <span className={styles.muted}>{formatDate(b.from)} – {formatDate(b.to)}</span>
                    </td>
                    <td className={styles.num}>{formatMoney(b.opening)}</td>
                    <td className={styles.num}>{formatMoney(b.income)}</td>
                    <td className={styles.num}>{formatMoney(b.outflow)}</td>
                    <td className={styles.num}>{formatMoney(b.net)}</td>
                    <td className={styles.num} style={{ color: b.below_min ? 'var(--danger-fg)' : undefined }}>
                      <strong>{formatMoney(b.closing)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <section className={styles.card}>
            <h3 style={{ margin: '0 0 6px' }}>
              Detalle {bucket !== null ? `· ${d.buckets[bucket].label}` : '· todo el horizonte'} {bucket !== null && <Button size="sm" variant="ghost" onClick={() => setBucket(null)}>Ver todo</Button>}
            </h3>
            <div className={styles.tableWrap} style={{ maxHeight: 360 }}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Origen</th>
                    <th>Detalle</th>
                    <th className={styles.num}>Entrada</th>
                    <th className={styles.num}>Salida</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((f, i) => (
                    <tr key={i}>
                      <td>{formatDate(f.date)}</td>
                      <td>
                        {SOURCE[f.source] ?? f.source}
                        {f.overdue && <Badge tone="warning">Vencido</Badge>}
                      </td>
                      <td>{f.label}</td>
                      <td className={styles.num}>{f.direction === 'in' ? formatMoney(f.amount) : ''}</td>
                      <td className={styles.num}>{f.direction === 'out' ? formatMoney(f.amount) : ''}</td>
                    </tr>
                  ))}
                  {!shown.length && (
                    <tr>
                      <td colSpan={5} className={styles.emptyRow}>
                        Sin movimientos.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      <section className={styles.card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>Gastos e ingresos fijos</h3>
          {canManage && (
            <Button size="sm" icon={<Plus size={14} />} onClick={() => setEditingFixed({})}>
              Agregar
            </Button>
          )}
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Tipo</th>
                <th>Frecuencia</th>
                <th className={styles.num}>Monto</th>
                <th>Vigencia</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(recurring.data ?? []).map((r) => (
                <tr key={r.id} style={{ opacity: r.is_active ? 1 : 0.55 }}>
                  <td>
                    <strong>{r.name}</strong>
                  </td>
                  <td>{r.direction === 'in' ? 'Ingreso' : 'Gasto'}</td>
                  <td>
                    {FREQ[r.frequency]} · {r.frequency === 'weekly' || r.frequency === 'biweekly' ? DOW[r.day_of - 1] : `día ${r.day_of}`}
                  </td>
                  <td className={styles.num}>{formatMoney(r.amount)}</td>
                  <td>
                    desde {formatDate(r.start_date)}
                    {r.end_date ? ` hasta ${formatDate(r.end_date)}` : ''}
                  </td>
                  <td className={styles.actions}>
                    {canManage && (
                      <Button size="sm" variant="ghost" onClick={() => setEditingFixed(r)}>
                        Editar
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {recurring.data && !recurring.data.length && (
                <tr>
                  <td colSpan={6} className={styles.emptyRow}>
                    Agrega arriendo, sueldos, servicios básicos, IESS, cuotas de préstamos…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className={styles.card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>Escenarios («¿qué pasa si…?»)</h3>
          {canManage && (
            <Button size="sm" icon={<Plus size={14} />} onClick={() => setEditingAdj({ flow_date: todayEc(), direction: 'in' })}>
              Agregar
            </Button>
          )}
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Activo</th>
                <th>Fecha</th>
                <th>Escenario</th>
                <th className={styles.num}>Entrada</th>
                <th className={styles.num}>Salida</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(adjustments.data ?? []).map((a) => (
                <tr key={a.id} style={{ opacity: a.is_active ? 1 : 0.55 }}>
                  <td>
                    <input type="checkbox" checked={a.is_active} disabled={!canManage} onChange={() => void toggleAdj(a)} aria-label={`Activar ${a.name}`} />
                  </td>
                  <td>{formatDate(a.flow_date)}</td>
                  <td>{a.name}</td>
                  <td className={styles.num}>{a.direction === 'in' ? formatMoney(a.amount) : ''}</td>
                  <td className={styles.num}>{a.direction === 'out' ? formatMoney(a.amount) : ''}</td>
                  <td className={styles.actions}>
                    {canManage && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setEditingAdj(a)}>
                          Editar
                        </Button>
                        <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label="Borrar escenario" onClick={() => void deleteAdj(a)} />
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {adjustments.data && !adjustments.data.length && (
                <tr>
                  <td colSpan={6} className={styles.emptyRow}>
                    Ej.: «Si cobro la factura grande de X el día 20» o «Si pago la importación el 5».
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {editingFixed && <FixedDialog item={editingFixed} onClose={() => setEditingFixed(null)} onDone={() => { setEditingFixed(null); void refresh(); }} />}
      {editingAdj && <AdjustmentDialog item={editingAdj} onClose={() => setEditingAdj(null)} onDone={() => { setEditingAdj(null); void refresh(); }} />}
    </>
  );
}

function FixedDialog({ item, onClose, onDone }: { item: Fixed; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const [f, setF] = useState({
    name: item.name ?? '',
    direction: item.direction ?? 'out',
    amount: item.amount ? String(item.amount) : '',
    frequency: item.frequency ?? 'monthly',
    day_of: String(item.day_of ?? 1),
    start_date: item.start_date ?? todayEc(),
    end_date: item.end_date ?? '',
    is_active: item.is_active !== false,
  });
  const [saving, setSaving] = useState(false);
  const weekly = f.frequency === 'weekly' || f.frequency === 'biweekly';
  async function save() {
    setSaving(true);
    try {
      const body = { ...f, end_date: f.end_date || null };
      if (item.id) await api.patch(`/api/treasury/cashflow/recurring/${item.id}`, body);
      else await api.post('/api/treasury/cashflow/recurring', body);
      toast('Guardado.', 'success');
      onDone();
    } catch (e) {
      toast(errMsg(e, 'No se pudo guardar.'), 'error');
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={item.id ? `Editar ${item.name}` : 'Nuevo gasto o ingreso fijo'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button loading={saving} disabled={f.name.trim().length < 2 || !(Number(f.amount) > 0)} onClick={() => void save()}>
            Guardar
          </Button>
        </>
      }
    >
      <Field label="Nombre" required>
        <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Arriendo local, Sueldos, IESS…" />
      </Field>
      <Field label="Tipo">
        <Select value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value as 'in' | 'out' })}>
          <option value="out">Gasto (sale dinero)</option>
          <option value="in">Ingreso (entra dinero)</option>
        </Select>
      </Field>
      <Field label="Monto">
        <Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(',', '.') })} />
      </Field>
      <Field label="Frecuencia">
        <Select value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value, day_of: '1' })}>
          {Object.entries(FREQ).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={weekly ? 'Día de la semana' : 'Día del mes'} hint={weekly ? undefined : 'Si el mes es más corto, cae el último día.'}>
        {weekly ? (
          <Select value={f.day_of} onChange={(e) => setF({ ...f, day_of: e.target.value })}>
            {DOW.map((dname, i) => (
              <option key={i} value={i + 1}>
                {dname}
              </option>
            ))}
          </Select>
        ) : (
          <Input type="number" min={1} max={31} value={f.day_of} onChange={(e) => setF({ ...f, day_of: e.target.value })} />
        )}
      </Field>
      <Field label="Desde">
        <Input type="date" value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} />
      </Field>
      <Field label="Hasta (opcional)">
        <Input type="date" value={f.end_date} onChange={(e) => setF({ ...f, end_date: e.target.value })} />
      </Field>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input type="checkbox" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} /> Activo
      </label>
    </Dialog>
  );
}

function AdjustmentDialog({ item, onClose, onDone }: { item: Adjustment; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const [f, setF] = useState({ name: item.name ?? '', direction: item.direction ?? 'in', amount: item.amount ? String(item.amount) : '', flow_date: item.flow_date ?? todayEc(), is_active: item.is_active !== false });
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    try {
      if (item.id) await api.patch(`/api/treasury/cashflow/adjustments/${item.id}`, f);
      else await api.post('/api/treasury/cashflow/adjustments', f);
      toast('Escenario guardado.', 'success');
      onDone();
    } catch (e) {
      toast(errMsg(e, 'No se pudo guardar.'), 'error');
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={item.id ? 'Editar escenario' : 'Nuevo escenario'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button loading={saving} disabled={f.name.trim().length < 2 || !(Number(f.amount) > 0)} onClick={() => void save()}>
            Guardar
          </Button>
        </>
      }
    >
      <Field label="Descripción" required>
        <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Si cobro la factura de X…" />
      </Field>
      <Field label="Tipo">
        <Select value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value as 'in' | 'out' })}>
          <option value="in">Entrada</option>
          <option value="out">Salida</option>
        </Select>
      </Field>
      <Field label="Monto">
        <Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(',', '.') })} />
      </Field>
      <Field label="Fecha">
        <Input type="date" value={f.flow_date} onChange={(e) => setF({ ...f, flow_date: e.target.value })} />
      </Field>
    </Dialog>
  );
}
