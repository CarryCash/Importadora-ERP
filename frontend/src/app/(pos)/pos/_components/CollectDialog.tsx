'use client';

import { useRef, useState } from 'react';
import { HandCoins } from 'lucide-react';
import { Button, Dialog, Field, Input, Select } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney } from '@/lib/format';
import { cents, posApi, type CollectResult, type ConfiguredPaymentMethod, type CustomerCredit, type PosCustomer } from '../pos-api';
import { detailsPayload, detailsProblem, emptyDetails, PaymentDetailsFields } from './PaymentFields';
import styles from '../register.module.css';

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/**
 * Cobro de deudas de clientes en la caja (D47): se busca al cliente, se elige la venta a crédito
 * (la más antigua primero) y se registra el abono. El efectivo entra al arqueo de esta caja.
 */
export function CollectDialog({ initialCustomer, onClose }: { initialCustomer: PosCustomer | null; onClose: () => void }) {
  const [customer, setCustomer] = useState<PosCustomer | null>(initialCustomer);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PosCustomer[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const credit = useApiQuery<CustomerCredit>(customer ? `/api/pos/customers/${customer.id}/credit` : null, { staleTime: 0 });
  const methodsQuery = useApiQuery<{ methods: ConfiguredPaymentMethod[] }>('/api/payment-methods');
  const methods = (methodsQuery.data?.methods ?? []).filter((m) => m.kind !== 'credit_note');
  const [receivableId, setReceivableId] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [methodId, setMethodId] = useState('');
  const [details, setDetails] = useState(emptyDetails);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<CollectResult | null>(null);

  function search(value: string) {
    setQuery(value);
    if (timer.current) clearTimeout(timer.current);
    if (value.trim().length < 2) return setResults([]);
    timer.current = setTimeout(async () => {
      try {
        setResults(await posApi.customers(value.trim()));
      } catch (err) {
        setError(message(err, 'No se pudo buscar clientes.'));
      }
    }, 250);
  }

  const open = credit.data?.open ?? [];
  const chosen = open.find((r) => r.id === receivableId) ?? open[0];
  const method = methods.find((m) => m.id === methodId) ?? methods.find((m) => m.kind === 'cash') ?? methods[0];
  const value = Number(amount.replace(',', '.'));
  const shown = amount.trim() === '' && chosen ? chosen.balance : value;
  const invalid = !chosen || !Number.isFinite(shown) || shown <= 0 || shown > chosen.balance + 0.001;
  const problem = method ? detailsProblem(method.kind, details, method.requires_reference) : null;

  async function submit() {
    if (!chosen || invalid || !method || problem) return;
    setSaving(true);
    setError(null);
    try {
      const result = await posApi.collect(chosen.id, { amount: cents(shown), method: method.kind, payment_method_id: method.id, ...detailsPayload(method.kind, details) });
      setDone(result);
      await credit.refresh();
      setAmount('');
      setDetails(emptyDetails());
      setReceivableId(null);
    } catch (err) {
      setError(message(err, 'No se pudo registrar el cobro.'));
    } finally {
      setSaving(false);
    }
  }

  const c = credit.data;
  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title="Cobrar deuda de cliente"
      description={customer ? customer.name : 'Busca al cliente que viene a pagar.'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>Cerrar</Button>
          {customer && open.length > 0 && (
            <Button icon={<HandCoins size={16} />} loading={saving} disabled={invalid || !method || Boolean(problem)} onClick={() => void submit()}>
              Cobrar {Number.isFinite(shown) && shown > 0 ? formatMoney(shown) : ''}
            </Button>
          )}
        </>
      }
    >
      <div className={styles.stack}>
        {done && (
          <p className={`${styles.status} ${styles.statusOk}`} role="status">
            <span>Cobro {done.payment_number} de {done.document_number}: {formatMoney(done.amount)}</span>
            <span>{done.balance > 0 ? `Queda ${formatMoney(done.balance)}` : 'Pagada'}</span>
          </p>
        )}
        {!customer ? (
          <>
            <Field label="Nombre, cédula o RUC">
              <Input value={query} onChange={(e) => search(e.target.value)} data-autofocus />
            </Field>
            <ul className={styles.list}>
              {results.map((r) => (
                <li key={r.id}>
                  <button type="button" className={styles.listItem} onClick={() => { setCustomer(r); setDone(null); }}>
                    <span>{r.name}</span>
                    <span className={styles.note}>{r.identification_number}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : !c ? (
          <p className={styles.note}>{credit.error ? credit.error.message : 'Cargando…'}</p>
        ) : !c.enabled ? (
          <p className={styles.note}>La empresa no vende a crédito.</p>
        ) : (
          <>
            <div className={styles.rows}>
              <div className={styles.row}><span>Debe en total</span><strong>{formatMoney(c.used ?? 0)}</strong></div>
              {(c.overdue ?? 0) > 0 && <div className={styles.row}><span>Vencido</span><strong className={styles.error}>{formatMoney(c.overdue ?? 0)}</strong></div>}
              <div className={styles.row}><span>Cupo disponible</span><span>{formatMoney(c.available ?? 0)} de {formatMoney(c.credit_limit ?? 0)}</span></div>
            </div>
            {open.length === 0 ? (
              <p className={styles.note}>No tiene deudas pendientes.</p>
            ) : (
              <>
                <ul className={styles.list}>
                  {open.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        className={`${styles.listItem} ${chosen?.id === r.id ? styles.resultActive : ''}`}
                        aria-pressed={chosen?.id === r.id}
                        onClick={() => { setReceivableId(r.id); setAmount(''); }}
                      >
                        <span>{r.document_number} · {formatDate(r.document_date)}</span>
                        <span className={r.days_overdue > 0 ? styles.error : styles.note}>
                          {formatMoney(r.balance)} · {r.days_overdue > 0 ? `vencida hace ${r.days_overdue} d` : `vence ${formatDate(r.due_date)}`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <div className={styles.paymentLine}>
                  <Field label="Importe">
                    <Input inputMode="decimal" value={amount} placeholder={chosen ? chosen.balance.toFixed(2) : ''} onChange={(e) => setAmount(e.target.value)} />
                  </Field>
                  <Field label="Forma de pago">
                    <Select value={method?.id ?? ''} onChange={(e) => { setMethodId(e.target.value); setDetails(emptyDetails()); }}>
                      {methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </Select>
                  </Field>
                  <span className={styles.hint}>{problem ?? 'Datos completos'}</span>
                </div>
                {method && <PaymentDetailsFields kind={method.kind} requiresReference={method.requires_reference} value={details} onChange={(patch) => setDetails((d) => ({ ...d, ...patch }))} />}
                {chosen && Number.isFinite(shown) && shown > chosen.balance + 0.001 && <p className={styles.error}>El cobro supera el saldo de esa venta ({formatMoney(chosen.balance)}).</p>}
                {method?.kind === 'cash' && <p className={styles.hint}>El efectivo entra al arqueo de esta caja.</p>}
              </>
            )}
            {!initialCustomer && <Button variant="ghost" size="sm" onClick={() => { setCustomer(null); setDone(null); setQuery(''); setResults([]); }}>Otro cliente</Button>}
          </>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
