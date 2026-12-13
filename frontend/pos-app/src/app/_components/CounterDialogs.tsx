'use client';

import { useRef, useState } from 'react';
import { Ban, PauseCircle, Printer, RotateCcw, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, Skeleton, useFeedback } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { validateEcuadorianID } from '@/lib/ecuador-id-validator';
import { SriLookup } from '@/components/SriLookup';
import { splitSriAddress, type SriTaxpayer } from '@/lib/sri';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import {
  PAYMENT_LABELS,
  posApi,
  type Authorization,
  type CardIntent,
  type CartLine,
  type IdentificationType,
  type PosCustomer,
  type PosReason,
  type ServerHeldSale,
  type SessionSale,
} from '../pos-api';
import { agentCard } from '../hardware';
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
  const [privacyNotice, setPrivacyNotice] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const privacy = useApiQuery<{ notice_text: string | null }>(mode === 'create' ? '/api/privacy/settings' : null);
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

  /** Datos del SRI (D65): nombre siempre; dirección solo si el cajero no escribió otra. */
  function fillFromSri(t: SriTaxpayer) {
    if (t.legal_name) setName(t.legal_name);
    if (type === 'RUC' && !address.trim()) {
      const street = splitSriAddress(t.address).street;
      if (street) setAddress(street);
    }
  }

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
        privacy_notice: privacyNotice,
        marketing_consent: marketing,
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
          {type !== 'PASAPORTE' && <SriLookup key={`${type}-${number}`} number={idError ? '' : number} onFound={fillFromSri} compact autoRun />}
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
          {privacy.data?.notice_text && (
            <details>
              <summary>Aviso de privacidad (léelo o entrégalo al cliente)</summary>
              <p className={styles.noticeText}>{privacy.data.notice_text}</p>
            </details>
          )}
          <label className={styles.check}>
            <input type="checkbox" checked={privacyNotice} onChange={(e) => setPrivacyNotice(e.target.checked)} /> Se informó al cliente el aviso de privacidad
          </label>
          <label className={styles.check}>
            <input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} /> Acepta recibir promociones y comunicaciones comerciales
          </label>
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
  // En dólares se guarda el % con 6 decimales para que el descuento dé exacto el valor escrito (D51).
  const rounded = mode === 'amount' ? Math.round(percent * 1e6) / 1e6 : Math.round(percent * 100) / 100;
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

/** Venta aparcada en el navegador antes de D53: solo se usa para subirla al servidor. */
export interface HeldSale {
  id: string;
  held_at: string;
  label: string;
  cart: CartLine[];
  customer: PosCustomer | null;
  discount: number;
  price_list_id: string | null;
}

/** Dejar la venta en espera: observaciones para quien la retome (el número lo da el servidor). */
export function HoldDialog({
  number,
  units,
  total,
  onCancel,
  onHold,
}: {
  number: string | null;
  units: number;
  total: number;
  onCancel: () => void;
  onHold: (notes: string) => Promise<void>;
}) {
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await onHold(notes);
    } catch (err) {
      setError(message(err, 'No se pudo dejar la venta en espera.'));
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onCancel}
      dismissible={!saving}
      title={number ? `Volver a dejar en espera ${number}` : 'Dejar venta en espera'}
      description={`${formatNumber(units)} artículos · ${formatMoney(total)}. Cualquier cajero de la sucursal la puede retomar.`}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={saving}>Volver</Button>
          <Button icon={<PauseCircle size={16} />} loading={saving} onClick={() => void save()}>Dejar en espera</Button>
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
        <Field label="Observaciones (opcional)" hint="Ej.: vuelve a las 4 con el dinero; falta escoger el color.">
          <Input value={notes} onChange={(e) => setNotes(e.target.value.slice(0, 500))} data-autofocus />
        </Field>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/** Ventas en espera de la sucursal (servidor, D53): retomar o descartar con motivo. */
export function HeldSalesDialog({
  held,
  onClose,
  onResume,
  onChanged,
}: {
  held: ServerHeldSale[];
  onClose: () => void;
  onResume: (sale: ServerHeldSale) => void;
  onChanged: () => Promise<void> | void;
}) {
  const { toast } = useFeedback();
  const [discarding, setDiscarding] = useState<ServerHeldSale | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  async function discard() {
    if (!discarding || reason.trim().length < 3) return;
    setSaving(true);
    try {
      await posApi.discardHeld(discarding.id, reason.trim());
      toast(`${discarding.hold_number} descartada.`, 'success');
      setDiscarding(null);
      setReason('');
      await onChanged();
    } catch (err) {
      toast(message(err, 'No se pudo descartar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  if (discarding) {
    return (
      <Dialog
        open
        onClose={() => setDiscarding(null)}
        dismissible={!saving}
        title={`Descartar ${discarding.hold_number}`}
        description="Queda en el historial como descartada; no se borra."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDiscarding(null)} disabled={saving}>Volver</Button>
            <Button variant="danger" icon={<Trash2 size={16} />} loading={saving} disabled={reason.trim().length < 3} onClick={() => void discard()}>
              Descartar
            </Button>
          </>
        }
      >
        <Field label="¿Por qué se descarta?" required>
          <Input value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="El cliente ya no volvió, se cobró en otra venta…" data-autofocus />
        </Field>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title="Ventas en espera"
      description="De toda la sucursal. Al retomarla puedes cambiar productos y cobrarla."
      footer={<Button onClick={onClose}>Cerrar</Button>}
    >
      {held.length === 0 ? (
        <p className={styles.note}>No hay ventas en espera.</p>
      ) : (
        <ul className={styles.list}>
          {held.map((sale) => (
            <li key={sale.id} className={styles.heldItem}>
              <button type="button" className={styles.listItem} onClick={() => onResume(sale)}>
                <span>
                  <strong>{sale.hold_number}</strong> · {sale.customer_name ?? 'Consumidor final'}
                  {sale.status === 'resumed' && (
                    <>
                      {' '}
                      <Badge tone="warning">En atención por {sale.resumed_by_name ?? 'otro cajero'}</Badge>
                    </>
                  )}
                  {sale.reserves_stock && (
                    <>
                      {' '}
                      <Badge tone="info">Mercadería apartada</Badge>
                    </>
                  )}
                  {sale.notes && <small className={styles.note}> {sale.notes}</small>}
                </span>
                <span className={styles.note}>
                  {formatNumber(sale.units)} art. · {formatMoney(sale.estimated_total)} · {sale.held_by_name ?? '—'}
                  {sale.terminal_code ? ` (${sale.terminal_code})` : ''} · {formatDateTime(sale.held_at)} · vence {formatDateTime(sale.expires_at)}
                </span>
              </button>
              <button type="button" className={styles.iconButton} aria-label={`Descartar ${sale.hold_number}`} onClick={() => setDiscarding(sale)}>
                <Trash2 size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/* ─── Historial del turno ─────────────────────────────────────────────────── */

/** Ventas de la sesión: reimprimir ticket y anular (directo con permiso; si no, clave del supervisor o solicitud). */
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
  const sales = useApiQuery<SessionSale[]>(`/api/pos/sessions/${sessionId}/sales`, { staleTime: 0 });
  const [voiding, setVoiding] = useState<SessionSale | null>(null);

  if (voiding) {
    return (
      <VoidDialog
        sale={voiding}
        canVoid={canVoid}
        onCancel={() => setVoiding(null)}
        onDone={() => {
          setVoiding(null);
          sales.refresh();
        }}
      />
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
                  {sale.status === 'completed' && sale.void_request_status === 'pending' && (
                    <>
                      {' '}
                      <Badge tone="warning">Anulación pendiente</Badge>
                    </>
                  )}
                  {sale.status === 'completed' && sale.void_request_status === 'rejected' && (
                    <>
                      {' '}
                      <Badge tone="neutral">Anulación rechazada{sale.void_request_notes ? `: ${sale.void_request_notes}` : ''}</Badge>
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
                  {sale.status === 'completed' && sale.void_request_status !== 'pending' && (
                    <Button variant="ghost" size="sm" icon={<RotateCcw size={14} />} onClick={() => setVoiding(sale)}>
                      {canVoid ? 'Anular' : 'Pedir anulación'}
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

/**
 * Anular una venta del turno (D53). Con permiso se anula en el acto. Sin permiso: un supervisor pone
 * su clave aquí y se anula, o se envía la solicitud para que la apruebe desde el ERP.
 * Si se cobró con tarjeta, primero se anula el voucher en el datáfono y se escribe la referencia del reverso.
 */
function VoidDialog({ sale, canVoid, onCancel, onDone }: { sale: SessionSale; canVoid: boolean; onCancel: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const reasons = useApiQuery<PosReason[]>('/api/pos/reasons?kind=void');
  const [reasonId, setReasonId] = useState('');
  const [detail, setDetail] = useState('');
  const [reversal, setReversal] = useState('');
  const [supervisor, setSupervisor] = useState({ username: '', password: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Datáfono integrado (D67): lo cobrado allí se anula desde aquí, antes de anular la venta.
  const cardIntents = useApiQuery<CardIntent[]>(sale.methods.includes('card') ? `/api/pos/card/sales/${sale.id}` : null, { staleTime: 0 });
  const integratedCards = cardIntents.data ?? [];
  const pendingCards = integratedCards.filter((i) => i.status === 'approved');
  const [authId, setAuthId] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  const hasCard = sale.methods.includes('card') && !cardIntents.loading && integratedCards.length === 0;
  const reasonOk = Boolean(reasonId) || detail.trim().length >= 3;
  const cardOk = (!hasCard || reversal.trim().length > 0) && pendingCards.length === 0;
  const withKey = !canVoid && (Boolean(authId) || (supervisor.username.trim() && supervisor.password));

  /** Clave del supervisor (una vez): sirve para anular en el datáfono y luego la venta. */
  async function supervisorAuth() {
    if (canVoid) return undefined;
    if (authId) return authId;
    if (!supervisor.username.trim() || !supervisor.password) throw new Error('Para anular el cobro en el datáfono pon la clave del supervisor.');
    const auth = await posApi.authorize({ username: supervisor.username.trim(), password: supervisor.password, action: 'void' });
    setAuthId(auth.authorization_id);
    setSupervisor((s) => ({ ...s, password: '' }));
    return auth.authorization_id;
  }

  async function voidCard(intent: CardIntent) {
    setVoiding(intent.id);
    setError(null);
    try {
      const authorization_id = await supervisorAuth();
      const voidIntent = await posApi.cardVoid(intent.id, { reason: [reasons.data?.find((r) => r.id === reasonId)?.label, detail.trim()].filter(Boolean).join(' · ') || 'Anulación de la venta', ...(authorization_id ? { authorization_id } : {}) });
      const result = await agentCard('void', voidIntent.id);
      if (result.status !== 'approved') throw new Error(result.response_message || 'El datáfono no aprobó la anulación.');
      toast(`Cobro de ${formatMoney(intent.amount)} anulado en ${intent.card_terminal_label}.`, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo anular en el datáfono.');
    } finally {
      setVoiding(null);
      void cardIntents.refresh();
    }
  }

  async function submit() {
    if (!reasonOk) return;
    setSaving(true);
    setError(null);
    const body = {
      ...(reasonId ? { reason_id: reasonId } : {}),
      reason: detail.trim(),
      ...(reversal.trim() ? { card_reversal_reference: reversal.trim() } : {}),
    };
    try {
      if (canVoid) {
        await posApi.voidSale(sale.id, body);
        toast(`Venta ${sale.sale_number} anulada.`, 'success');
      } else {
        let authorization_id: string | undefined = authId ?? undefined;
        if (!authorization_id && withKey) {
          const auth = await posApi.authorize({ username: supervisor.username.trim(), password: supervisor.password, action: 'void' });
          authorization_id = auth.authorization_id;
        }
        const result = await posApi.requestVoid(sale.id, { ...body, ...(authorization_id ? { authorization_id } : {}) });
        toast(
          result.status === 'pending'
            ? `Solicitud enviada: un supervisor debe aprobar la anulación de ${sale.sale_number}.`
            : `Venta ${sale.sale_number} anulada con autorización.`,
          'success',
        );
      }
      onDone();
    } catch (err) {
      setError(message(err, 'No se pudo anular la venta.'));
      setSupervisor((s) => ({ ...s, password: '' }));
      setSaving(false);
    }
  }

  const label = canVoid ? 'Anular venta' : withKey ? 'Anular con la clave' : 'Enviar solicitud';

  return (
    <Dialog
      open
      onClose={onCancel}
      dismissible={!saving}
      title={canVoid ? `Anular ${sale.sale_number}` : `Pedir anulación de ${sale.sale_number}`}
      description={`${formatMoney(sale.total_amount)} · ${sale.customer_name}. La venta no se borra: queda «Anulada», vuelve el stock y sale del efectivo esperado.`}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={saving}>Volver</Button>
          <Button variant="danger" icon={<Ban size={16} />} onClick={() => void submit()} loading={saving} disabled={!reasonOk || (Boolean(canVoid || withKey) && !cardOk)}>
            {label}
          </Button>
        </>
      }
    >
      <div className={styles.stack}>
        <Field label="Motivo" required>
          <Select value={reasonId} onChange={(e) => setReasonId(e.target.value)} data-autofocus>
            <option value="">Otro (escríbelo abajo)</option>
            {(reasons.data ?? []).map((r) => (
              <option key={r.id} value={r.id}>{r.label}</option>
            ))}
          </Select>
        </Field>
        <Field label={reasonId ? 'Detalle (opcional)' : 'Explica el motivo'}>
          <Input value={detail} onChange={(e) => setDetail(e.target.value.slice(0, 300))} placeholder="Qué pasó" />
        </Field>
        {integratedCards.length > 0 && (
          <div className={styles.deliveryBox}>
            <strong>Cobros en el datáfono</strong>
            {integratedCards.map((i) => (
              <div key={i.id} className={styles.row}>
                <span>
                  {i.card_terminal_label} · {i.card_brand ?? 'Tarjeta'} ****{i.card_last4 ?? '····'} · {formatMoney(i.amount)}
                </span>
                {i.status === 'approved' ? (
                  <Button size="sm" variant="secondary" loading={voiding === i.id} disabled={Boolean(voiding) || !reasonOk} onClick={() => void voidCard(i)}>
                    Anular en el datáfono
                  </Button>
                ) : (
                  <Badge tone="neutral">{i.status === 'voided' ? 'Anulado en el datáfono' : i.status}</Badge>
                )}
              </div>
            ))}
            {pendingCards.length > 0 && <p className={styles.hint}>Primero escribe el motivo y anula el cobro en el datáfono; después se anula la venta.{!canVoid ? ' Hace falta la clave del supervisor.' : ''}</p>}
          </div>
        )}
        {hasCard && (
          <Field label="Referencia del reverso en el datáfono" required={Boolean(canVoid || withKey)}>
            <Input value={reversal} onChange={(e) => setReversal(e.target.value.slice(0, 100))} placeholder="Anula primero el voucher y copia la referencia" />
          </Field>
        )}
        {!canVoid && (
          <div className={styles.deliveryBox}>
            <strong><ShieldCheck size={14} aria-hidden="true" /> Supervisor presente {pendingCards.length ? '' : '(opcional)'}</strong>
            {authId && <p className={styles.hint}>Clave del supervisor recibida.</p>}
            <p className={styles.hint}>Si un supervisor pone su clave, se anula ahora. Si no, la solicitud queda pendiente y se aprueba desde el ERP.</p>
            <div className={styles.deliveryFields}>
              <Field label="Usuario del supervisor"><Input autoComplete="off" value={supervisor.username} onChange={(e) => setSupervisor((s) => ({ ...s, username: e.target.value }))} /></Field>
              <Field label="Clave"><Input type="password" autoComplete="off" value={supervisor.password} onChange={(e) => setSupervisor((s) => ({ ...s, password: e.target.value }))} /></Field>
            </div>
          </div>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
