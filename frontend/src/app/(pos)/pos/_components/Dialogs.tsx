'use client';

import { useRef, useState } from 'react';
import { Printer } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, Skeleton, Textarea, useFeedback } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney } from '@/lib/format';
import { cents, DENOMINATIONS, posApi, type PosCustomer, type SessionReport, type Ticket } from '../pos-api';
import { PrintArea, ReportView, TicketView } from './Printable';
import styles from '../register.module.css';

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

function PrintButton() {
  return (
    <Button variant="secondary" icon={<Printer size={16} />} onClick={() => window.print()}>
      Imprimir
    </Button>
  );
}

/** Ticket de la venta recién cobrada, listo para imprimir. */
export function TicketDialog({ saleId, onClose }: { saleId: string; onClose: () => void }) {
  const ticket = useApiQuery<Ticket>(`/api/pos/sales/${saleId}`);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Venta registrada"
      footer={
        <>
          {ticket.data && <PrintButton />}
          <Button onClick={onClose} data-autofocus>
            Nueva venta
          </Button>
        </>
      }
    >
      {ticket.loading && <Skeleton height={240} />}
      {ticket.error && <p className={styles.error}>{ticket.error.message}</p>}
      {ticket.data && (
        <>
          <TicketView ticket={ticket.data} />
          <PrintArea>
            <TicketView ticket={ticket.data} />
          </PrintArea>
        </>
      )}
    </Dialog>
  );
}

/** Ingreso o egreso manual de efectivo, con motivo obligatorio. */
export function MovementDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const { toast } = useFeedback();
  const [type, setType] = useState<'cash_in' | 'cash_out'>('cash_out');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const value = Number(amount.replace(',', '.'));
  const valid = amount.trim() !== '' && Number.isFinite(value) && value > 0 && reason.trim().length > 0;

  async function save() {
    if (!valid) return;
    setSaving(true);
    setError(null);
    try {
      await posApi.addMovement(sessionId, { movement_type: type, amount: cents(value), reason: reason.trim() });
      toast(`${type === 'cash_in' ? 'Ingreso' : 'Egreso'} de ${formatMoney(value)} registrado.`, 'success');
      onClose();
    } catch (err) {
      setError(message(err, 'No se pudo registrar el movimiento.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title="Ingreso o egreso de efectivo"
      description="Queda registrado con tu usuario y aparece en los reportes X y Z."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={save} loading={saving} disabled={!valid}>
            Registrar
          </Button>
        </>
      }
    >
      <form
        className={styles.stack}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className={styles.grid2}>
          <Field label="Tipo">
            <Select value={type} onChange={(e) => setType(e.target.value as 'cash_in' | 'cash_out')}>
              <option value="cash_out">Egreso (sale dinero)</option>
              <option value="cash_in">Ingreso (entra dinero)</option>
            </Select>
          </Field>
          <Field label="Importe (USD)" required>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} data-autofocus />
          </Field>
        </div>
        <Field label="Motivo" required>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Ej.: compra de fundas, cambio adicional" />
        </Field>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/** Reporte X: estado de la caja en este momento, sin cerrarla. */
export function ReportDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const report = useApiQuery<SessionReport>(`/api/pos/sessions/${sessionId}/report`, { staleTime: 0 });
  return (
    <Dialog open onClose={onClose} title="Reporte X" description="Parcial: no cierra la caja." footer={<>{report.data && <PrintButton />}<Button onClick={onClose}>Cerrar</Button></>}>
      {report.loading && <Skeleton height={240} />}
      {report.error && <p className={styles.error}>{report.error.message}</p>}
      {report.data && (
        <>
          <ReportView report={report.data} />
          <PrintArea>
            <ReportView report={report.data} />
          </PrintArea>
        </>
      )}
    </Dialog>
  );
}

/**
 * Cierre de caja: conteo por denominación, diferencia contra lo esperado y motivo si no cuadra.
 * Al cerrar muestra la Z para imprimir; al salir de ella la pantalla vuelve a la apertura.
 */
export function CloseSessionDialog({ sessionId, onCancel, onClosed }: { sessionId: string; onCancel: () => void; onClosed: () => void }) {
  const report = useApiQuery<SessionReport>(`/api/pos/sessions/${sessionId}/report`, { staleTime: 0 });
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [zReport, setZReport] = useState<SessionReport | null>(null);

  const detail: Record<string, number> = {};
  let invalid = false;
  for (const denomination of DENOMINATIONS) {
    const raw = (counts[denomination] ?? '').trim();
    if (!raw) continue;
    const quantity = Number(raw);
    if (!Number.isInteger(quantity) || quantity < 0) invalid = true;
    else if (quantity > 0) detail[denomination] = quantity;
  }
  const counted = Object.entries(detail).reduce((sum, [d, q]) => sum + Math.round(Number(d) * 100) * q, 0) / 100;
  const expected = report.data?.cash.expected ?? null;
  const difference = expected === null ? null : cents(counted - expected);
  const needsNotes = difference !== null && difference !== 0 && !notes.trim();

  async function close() {
    if (invalid || needsNotes || saving) return;
    setSaving(true);
    setError(null);
    try {
      setZReport(await posApi.close(sessionId, { count_detail: detail, notes: notes.trim() || undefined }));
    } catch (err) {
      setError(message(err, 'No se pudo cerrar la caja.'));
    } finally {
      setSaving(false);
    }
  }

  if (zReport) {
    return (
      <Dialog open onClose={onClosed} title={`Caja cerrada · Z N.º ${zReport.session.z_number}`} footer={<><PrintButton /><Button onClick={onClosed} data-autofocus>Terminar</Button></>}>
        <ReportView report={zReport} />
        <PrintArea>
          <ReportView report={zReport} />
        </PrintArea>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onCancel}
      dismissible={!saving}
      size="wide"
      title="Cerrar caja"
      description="Cuenta el efectivo de la gaveta por denominación. Después del cierre la sesión no se puede modificar."
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={saving}>
            Cancelar
          </Button>
          <Button variant="danger" onClick={close} loading={saving} disabled={invalid || needsNotes || !report.data}>
            Cerrar caja
          </Button>
        </>
      }
    >
      <form
        className={styles.stack}
        onSubmit={(event) => {
          event.preventDefault();
          void close();
        }}
      >
        <div className={styles.denominations}>
          {DENOMINATIONS.map((denomination) => (
            <label key={denomination} className={styles.denomination}>
              {formatMoney(Number(denomination))}
              <input
                inputMode="numeric"
                value={counts[denomination] ?? ''}
                onChange={(e) => setCounts((current) => ({ ...current, [denomination]: e.target.value }))}
                placeholder="0"
                aria-label={`Cantidad de ${formatMoney(Number(denomination))}`}
              />
            </label>
          ))}
        </div>
        {invalid && <p className={styles.error}>Las cantidades deben ser números enteros.</p>}
        <div className={styles.grid2}>
          <div className={styles.status}>
            <span>Contado</span>
            <span>{formatMoney(counted)}</span>
          </div>
          <div className={styles.status}>
            <span>Esperado</span>
            <span>{expected === null ? '…' : formatMoney(expected)}</span>
          </div>
        </div>
        {difference !== null && (
          <div className={[styles.status, difference === 0 ? styles.statusOk : styles.statusDanger].join(' ')} role="status">
            <span>{difference === 0 ? 'La caja cuadra' : difference > 0 ? 'Sobrante' : 'Faltante'}</span>
            <span className={styles.bigAmount}>{formatMoney(Math.abs(difference))}</span>
          </div>
        )}
        <Field label="Notas de cierre" required={difference !== null && difference !== 0} hint={difference ? 'Obligatorio cuando hay diferencia.' : undefined}>
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
        </Field>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/** Búsqueda de cliente por nombre o identificación; por defecto la venta es a consumidor final. */
export function CustomerDialog({ onClose, onSelect }: { onClose: () => void; onSelect: (customer: PosCustomer | null) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PosCustomer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abort = useRef<AbortController | null>(null);

  function search(value: string) {
    setQuery(value);
    if (timer.current) clearTimeout(timer.current);
    if (value.trim().length < 2) {
      setResults([]);
      return;
    }
    timer.current = setTimeout(async () => {
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      try {
        setResults(await posApi.customers(value.trim(), controller.signal));
        setError(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(message(err, 'No se pudo buscar clientes.'));
      }
    }, 250);
  }

  return (
    <Dialog open onClose={onClose} title="Cliente de la venta" footer={<><Button variant="secondary" onClick={() => onSelect(null)}>Consumidor final</Button><Button variant="ghost" onClick={onClose}>Cancelar</Button></>}>
      <div className={styles.stack}>
        <Field label="Nombre, cédula o RUC">
          <Input value={query} onChange={(e) => search(e.target.value)} data-autofocus />
        </Field>
        {error && <p className={styles.error}>{error}</p>}
        {query.trim().length >= 2 && results.length === 0 && !error && <p className={styles.note}>Sin resultados.</p>}
        <ul className={styles.list}>
          {results.map((customer) => (
            <li key={customer.id}>
              <button type="button" className={styles.listItem} onClick={() => onSelect(customer)}>
                <span>{customer.name}</span>
                <span className={styles.note}>{customer.identification_number}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}
