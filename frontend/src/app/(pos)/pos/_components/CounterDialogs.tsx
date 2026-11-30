'use client';

import { useRef, useState } from 'react';
import { Ban, Printer, RotateCcw, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, Skeleton, useFeedback } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { validateEcuadorianID } from '@/lib/ecuador-id-validator';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import {
  PAYMENT_LABELS,
  posApi,
  type Authorization,
  type CartLine,
  type IdentificationType,
  type PosCustomer,
  type SessionSale,
} from '../pos-api';
import styles from '../register.module.css';

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/** Valida cédula (10) o RUC (13) con el dígito verificador; el pasaporte solo exige texto. */
export function identificationError(type: IdentificationType, value: string) {
  const text = value.trim();
  if (!text) return 'Escribe el número.';
  if (type === 'PASAPORTE') return text.length < 5 ? 'Pasaporte demasiado corto.' : null;
  if (type === 'CEDULA' && text.length !== 10) return 'La cédula tiene 10 dígitos.';
  if (type === 'RUC' && text.length !== 13) return 'El RUC tiene 13 dígitos.';
  const result = validateEcuadorianID(text);
  return result.isValid ? null : result.error ?? 'Identificación no válida.';
}

/* ─── Cliente: buscar o crear ─────────────────────────────────────────────── */

/**
 * Cliente de la venta. Busca por nombre, cédula o RUC; si no existe, se crea aquí mismo
 * con la identificación validada. `notice` explica por qué se pide (p. ej. límite de consumidor final).
 */
export function CustomerDialog({
  notice,
  allowFinalConsumer = true,
  onClose,
  onSelect,
}: {
  notice?: string;
  allowFinalConsumer?: boolean;
  onClose: () => void;
  onSelect: (customer: PosCustomer | null) => void;
}) {
  const [mode, setMode] = useState<'search' | 'create'>('search');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PosCustomer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abort = useRef<AbortController | null>(null);

  const [type, setType] = useState<IdentificationType>('CEDULA');
  const [number, setNumber] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);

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

  function startCreate() {
    // Si lo buscado parece una identificación, se pasa al formulario.
    const digits = query.trim();
    if (/^\d{10}$/.test(digits)) {
      setType('CEDULA');
      setNumber(digits);
    } else if (/^\d{13}$/.test(digits)) {
      setType('RUC');
      setNumber(digits);
    } else if (digits && !/^\d+$/.test(digits)) {
      setName(digits);
    }
    setError(null);
    setMode('create');
  }

  const idError = identificationError(type, number);
  const nameError = name.trim().length < 3 ? 'Escribe el nombre o la razón social.' : null;
  const emailError = email.trim() && !/^\S+@\S+\.\S+$/.test(email.trim()) ? 'Correo no válido.' : null;

  async function create() {
    setTouched(true);
    if (idError || nameError || emailError) return;
    setSaving(true);
    setError(null);
    try {
      const created = await posApi.createCustomer({
        identification_type: type,
        identification_number: number.trim(),
        name: name.trim(),
        phone: phone.trim() || undefined,
        email: email.trim() || undefined,
        address: address.trim() || undefined,
      });
      onSelect(created);
    } catch (err) {
      setError(message(err, 'No se pudo crear el cliente.'));
    } finally {
      setSaving(false);
    }
  }

  if (mode === 'create') {
    return (
      <Dialog
        open
        onClose={onClose}
        dismissible={!saving}
        title="Nuevo cliente"
        description="Se guarda en Clientes y queda asignado a esta venta."
        footer={
          <>
            <Button variant="ghost" onClick={() => setMode('search')} disabled={saving}>
              Volver a buscar
            </Button>
            <Button onClick={() => void create()} loading={saving}>
              Guardar y usar
            </Button>
          </>
        }
      >
        <form
          className={styles.stack}
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          {notice && <p className={styles.notice}>{notice}</p>}
          <div className={styles.formGrid}>
            <Field label="Tipo">
              <Select value={type} onChange={(e) => setType(e.target.value as IdentificationType)}>
                <option value="CEDULA">Cédula</option>
                <option value="RUC">RUC</option>
                <option value="PASAPORTE">Pasaporte</option>
              </Select>
            </Field>
            <Field
              label="Número"
              error={(touched || number.length >= (type === 'RUC' ? 13 : 10)) && idError ? idError : undefined}
              hint={!idError ? '✓ Identificación válida' : undefined}
            >
              <Input
                value={number}
                inputMode={type === 'PASAPORTE' ? 'text' : 'numeric'}
                maxLength={type === 'RUC' ? 13 : type === 'CEDULA' ? 10 : 20}
                onChange={(e) => setNumber(type === 'PASAPORTE' ? e.target.value.toUpperCase() : e.target.value.replace(/\D/g, ''))}
                data-autofocus
              />
            </Field>
          </div>
          <Field label={type === 'RUC' ? 'Razón social o nombre' : 'Nombres y apellidos'} error={touched && nameError ? nameError : undefined}>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className={styles.formGrid}>
            <Field label="Teléfono (opcional)">
              <Input value={phone} inputMode="tel" onChange={(e) => setPhone(e.target.value)} />
            </Field>
            <Field label="Correo (opcional)" error={emailError ?? undefined} hint="Para enviar la factura electrónica.">
              <Input value={email} inputMode="email" onChange={(e) => setEmail(e.target.value)} />
            </Field>
          </div>
          <Field label="Dirección (opcional)">
            <Input value={address} onChange={(e) => setAddress(e.target.value)} />
          </Field>
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Cliente de la venta"
      footer={
        <>
          {allowFinalConsumer && (
            <Button variant="secondary" onClick={() => onSelect(null)}>
              Consumidor final
            </Button>
          )}
          <Button icon={<UserPlus size={16} />} onClick={startCreate}>
            Nuevo cliente
          </Button>
        </>
      }
    >
      <div className={styles.stack}>
        {notice && <p className={styles.notice}>{notice}</p>}
        <Field label="Nombre, cédula o RUC">
          <Input
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (results.length === 1) onSelect(results[0]);
                else if (query.trim().length >= 2 && results.length === 0) startCreate();
              }
            }}
            data-autofocus
          />
        </Field>
        {error && <p className={styles.error}>{error}</p>}
        {query.trim().length >= 2 && results.length === 0 && !error && (
          <p className={styles.note}>
            No existe. Pulsa <strong>Nuevo cliente</strong> (o Enter) para crearlo.
          </p>
        )}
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

/* ─── Descuentos ──────────────────────────────────────────────────────────── */

/** Descuento de una línea o de toda la venta, en %. */
export function DiscountDialog({
  title,
  base,
  initial,
  cashierLimit,
  onClose,
  onApply,
}: {
  title: string;
  base: number;
  initial: number;
  cashierLimit: number | null;
  onClose: () => void;
  onApply: (percent: number) => void;
}) {
  const [mode, setMode] = useState<'percent' | 'amount'>('percent');
  const [value, setValue] = useState(initial ? String(initial) : '');
  const parsed = Number(value.replace(',', '.'));
  const percent = value.trim() === '' ? 0 : mode === 'percent' ? parsed : base > 0 ? (parsed / base) * 100 : NaN;
  const rounded = Math.round(percent * 100) / 100;
  const invalid = !Number.isFinite(rounded) || rounded < 0 || rounded > 100;

  const apply = () => !invalid && onApply(rounded);

  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      description={`Base antes de IVA: ${formatMoney(base)}`}
      footer={
        <>
          {initial > 0 && (
            <Button variant="ghost" onClick={() => onApply(0)}>
              Quitar descuento
            </Button>
          )}
          <Button onClick={apply} disabled={invalid}>
            Aplicar
          </Button>
        </>
      }
    >
      <form
        className={styles.stack}
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <div className={styles.quick}>
          <Button variant={mode === 'percent' ? 'primary' : 'secondary'} size="sm" onClick={() => setMode('percent')}>
            Porcentaje
          </Button>
          <Button variant={mode === 'amount' ? 'primary' : 'secondary'} size="sm" onClick={() => setMode('amount')}>
            Valor en $
          </Button>
        </div>
        <Field label={mode === 'percent' ? 'Descuento (%)' : 'Descuento ($)'} error={invalid ? 'Debe estar entre 0 y 100 % de la base.' : undefined}>
          <Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} data-autofocus />
        </Field>
        <div className={styles.quick}>
          {[5, 10, 15, 20].map((p) => (
            <Button key={p} variant="secondary" size="sm" onClick={() => onApply(p)}>
              {p} %
            </Button>
          ))}
        </div>
        {!invalid && rounded > 0 && (
          <p className={styles.note}>
            {formatNumber(rounded)} % = {formatMoney((base * rounded) / 100)} menos.
            {cashierLimit !== null && rounded > cashierLimit && ` Supera tu límite de ${formatNumber(cashierLimit)} %: al cobrar se pedirá la clave de un supervisor.`}
          </p>
        )}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/** Un supervisor escribe su usuario y clave para autorizar el descuento. */
export function SupervisorDialog({
  percent,
  limit,
  onClose,
  onAuthorized,
}: {
  percent: number;
  limit: number;
  onClose: () => void;
  onAuthorized: (authorization: Authorization) => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit() {
    if (!username.trim() || !password) return;
    setSaving(true);
    setError(null);
    try {
      onAuthorized(await posApi.authorize({ username: username.trim(), password, max_percent: percent }));
    } catch (err) {
      setError(message(err, 'No se pudo autorizar.'));
      setPassword('');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title="Autorización de supervisor"
      description={`Descuento de ${formatNumber(percent)} % (tu límite es ${formatNumber(limit)} %).`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button icon={<ShieldCheck size={16} />} onClick={() => void submit()} loading={saving} disabled={!username.trim() || !password}>
            Autorizar
          </Button>
        </>
      }
    >
      <form
        className={styles.stack}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Usuario del supervisor">
          <Input value={username} autoComplete="off" onChange={(e) => setUsername(e.target.value)} data-autofocus />
        </Field>
        <Field label="Clave">
          <Input type="password" value={password} autoComplete="off" onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/* ─── Ventas en espera ────────────────────────────────────────────────────── */

export interface HeldSale {
  id: string;
  held_at: string;
  label: string;
  cart: CartLine[];
  customer: PosCustomer | null;
  discount: number;
  price_list_id: string | null;
}

/** Ventas aparcadas en esta caja (se guardan en el navegador de la caja). */
export function HeldSalesDialog({
  held,
  onClose,
  onResume,
  onDiscard,
}: {
  held: HeldSale[];
  onClose: () => void;
  onResume: (sale: HeldSale) => void;
  onDiscard: (id: string) => void;
}) {
  return (
    <Dialog open onClose={onClose} title="Ventas en espera" description="Retoma una venta aparcada." footer={<Button onClick={onClose}>Cerrar</Button>}>
      {held.length === 0 ? (
        <p className={styles.note}>No hay ventas en espera.</p>
      ) : (
        <ul className={styles.list}>
          {held.map((sale) => {
            const units = sale.cart.reduce((sum, line) => sum + line.quantity, 0);
            return (
              <li key={sale.id} className={styles.heldItem}>
                <button type="button" className={styles.listItem} onClick={() => onResume(sale)}>
                  <span>
                    <strong>{sale.label}</strong> · {sale.customer?.name ?? 'Consumidor final'}
                  </span>
                  <span className={styles.note}>
                    {formatNumber(units)} artículos · {formatDateTime(sale.held_at)}
                  </span>
                </button>
                <button type="button" className={styles.iconButton} aria-label={`Descartar ${sale.label}`} onClick={() => onDiscard(sale.id)}>
                  <Trash2 size={16} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}

/* ─── Historial del turno ─────────────────────────────────────────────────── */

/** Ventas de la sesión: reimprimir ticket y anular (con permiso de supervisor). */
export function HistoryDialog({
  sessionId,
  canVoid,
  onClose,
  onReprint,
}: {
  sessionId: string;
  canVoid: boolean;
  onClose: () => void;
  onReprint: (saleId: string) => void;
}) {
  const { toast } = useFeedback();
  const sales = useApiQuery<SessionSale[]>(`/api/pos/sessions/${sessionId}/sales`, { staleTime: 0 });
  const [voiding, setVoiding] = useState<SessionSale | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  async function confirmVoid() {
    if (!voiding || !reason.trim()) return;
    setSaving(true);
    try {
      await posApi.voidSale(voiding.id, reason.trim());
      toast(`Venta ${voiding.sale_number} anulada.`, 'success');
      setVoiding(null);
      setReason('');
      sales.refresh();
    } catch (err) {
      toast(message(err, 'No se pudo anular la venta.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  if (voiding) {
    return (
      <Dialog
        open
        onClose={() => setVoiding(null)}
        dismissible={!saving}
        title={`Anular ${voiding.sale_number}`}
        description={`${formatMoney(voiding.total_amount)} · ${voiding.customer_name}. Se devuelve el stock y sale del efectivo esperado.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setVoiding(null)} disabled={saving}>
              Volver
            </Button>
            <Button variant="danger" icon={<Ban size={16} />} onClick={() => void confirmVoid()} loading={saving} disabled={!reason.trim()}>
              Anular venta
            </Button>
          </>
        }
      >
        <Field label="Motivo (obligatorio)">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} data-autofocus />
        </Field>
      </Dialog>
    );
  }

  const list = sales.data ?? [];
  const completed = list.filter((s) => s.status === 'completed');

  return (
    <Dialog
      open
      onClose={onClose}
      size="wide"
      title="Ventas del turno"
      description={sales.data ? `${completed.length} ventas · ${formatMoney(completed.reduce((sum, s) => sum + s.total_amount, 0))}` : undefined}
      footer={<Button onClick={onClose}>Cerrar</Button>}
    >
      {sales.loading && <Skeleton height={200} />}
      {sales.error && <p className={styles.error}>{sales.error.message}</p>}
      {sales.data && list.length === 0 && <p className={styles.note}>Todavía no hay ventas en este turno.</p>}
      {list.length > 0 && (
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Venta</th>
              <th>Hora</th>
              <th>Cliente</th>
              <th>Pago</th>
              <th className={styles.num}>Total</th>
              <th aria-label="Acciones" />
            </tr>
          </thead>
          <tbody>
            {list.map((sale) => (
              <tr key={sale.id} className={sale.status === 'cancelled' ? styles.voided : undefined}>
                <td>
                  {sale.sale_number}
                  {sale.status === 'cancelled' && (
                    <>
                      {' '}
                      <Badge tone="danger">Anulada</Badge>
                    </>
                  )}
                </td>
                <td>{formatDateTime(sale.created_at)}</td>
                <td>{sale.customer_name}</td>
                <td>{sale.methods.map((m) => PAYMENT_LABELS[m] ?? m).join(' + ')}</td>
                <td className={styles.num}>{formatMoney(sale.total_amount)}</td>
                <td className={styles.rowActions}>
                  <Button variant="ghost" size="sm" icon={<Printer size={14} />} onClick={() => onReprint(sale.id)}>
                    Ticket
                  </Button>
                  {canVoid && sale.status === 'completed' && (
                    <Button variant="ghost" size="sm" icon={<RotateCcw size={14} />} onClick={() => setVoiding(sale)}>
                      Anular
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Dialog>
  );
}
