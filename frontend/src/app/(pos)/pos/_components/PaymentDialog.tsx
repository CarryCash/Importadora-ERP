'use client';

import { useEffect, useRef, useState } from 'react';
import { Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { Button, Dialog, Field, Input, Select } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney } from '@/lib/format';
import {
  cents,
  PAYMENT_LABELS,
  posApi,
  type ConfiguredPaymentMethod,
  type CreditNote,
  type CustomerCredit,
  type DeliveryInput,
  type PaymentMethod,
  type PosCustomer,
  type SaleDraft,
  type SalePreview,
  type SaleResult,
} from '../pos-api';
import { detailsPayload, detailsProblem, emptyDetails, PaymentDetailsFields, type PaymentDetailsInput } from './PaymentFields';
import { CardCharge, cardProblem, emptyCardLine, type CardLineState } from './CardCharge';
import { agentCard, cardSetup, printVoucher, type CardTerminalConfig } from '../hardware';
import styles from '../register.module.css';

interface Line {
  method: PaymentMethod;
  /** Forma de pago configurada por el admin (si la hay). */
  methodId: string | null;
  amount: string;
  /** Banco, referencia, voucher y comprobante (D52). */
  details: PaymentDetailsInput;
  /** Nota de crédito del cliente usada como pago (D38). */
  creditNote?: CreditNote;
  /** Datáfono integrado (D67): el cobro en el datáfono o el registro manual autorizado. */
  card?: CardLineState;
}

const parse = (value: string) => {
  const parsed = Number(value.replace(',', '.'));
  return value.trim() === '' || !Number.isFinite(parsed) ? NaN : parsed;
};

/**
 * Cobro de la venta. El total viene de la vista previa del backend (exacto al centavo).
 * `idempotencyKey` se genera al abrir el cobro: si la red falla y el cajero reintenta,
 * se envía la misma clave y el backend devuelve la venta ya registrada en vez de duplicarla.
 * El componente se monta de nuevo en cada cobro (key = idempotencyKey), así su estado inicial
 * siempre corresponde al carrito actual.
 */
export function PaymentDialog({
  preview,
  draft,
  customerName,
  customer,
  idempotencyKey,
  onClose,
  onPaid,
  onProgress,
  pendingVoucher,
}: {
  preview: SalePreview;
  draft: SaleDraft;
  customerName: string | null;
  customer?: PosCustomer | null;
  idempotencyKey: string;
  onClose: () => void;
  onPaid: (result: SaleResult) => void;
  /** Avance del cobro para la pantalla del cliente (D58): recibido, falta y vuelto. */
  onProgress?: (progress: { paid: number; remaining: number; change: number }) => void;
  /** Vale de cambio recién emitido en una devolución (D60): se aplica solo al abrir el cobro. */
  pendingVoucher?: string | null;
}) {
  const total = preview.total_amount;
  // Datáfono integrado de esta caja (D67): si hay, la tarjeta se cobra en él (no se escribe a mano).
  const [cardInfo, setCardInfo] = useState<{ terminals: CardTerminalConfig[]; card: { allow_manual: boolean; merchant_copy: 'signature' | 'always' | 'never' } } | null>(null);
  useEffect(() => {
    let alive = true;
    void cardSetup().then((setup) => alive && setCardInfo(setup));
    return () => {
      alive = false;
    };
  }, []);
  const [cardBusy, setCardBusy] = useState(0);
  const integrated = (line: Line) => Boolean(cardInfo && line.method === 'card' && !line.creditNote);
  const cardOf = (line: Line) => line.card ?? emptyCardLine(cardInfo?.terminals ?? []);
  const approvedCard = (line: Line) => line.card?.intent?.status === 'approved';
  // Formas de pago que el admin configuró (Empresa → Formas de pago). Si aún no carga, se usa el tipo.
  const methodsQuery = useApiQuery<{ methods: ConfiguredPaymentMethod[] }>('/api/payment-methods');
  const methods = methodsQuery.data?.methods ?? [];
  const cashMethod = methods.find((m) => m.kind === 'cash');
  const [lines, setLines] = useState<Line[]>([{ method: 'cash', methodId: null, amount: total.toFixed(2), details: emptyDetails() }]);
  const methodOf = (line: Line) => methods.find((m) => m.id === (line.methodId ?? (line.method === 'cash' ? cashMethod?.id : undefined)));
  const [received, setReceived] = useState('');
  // Saldo a favor del cliente (notas de crédito por devoluciones): se puede usar como pago.
  const creditQuery = useApiQuery<CreditNote[]>(draft.customer_id ? `/api/pos/customers/${draft.customer_id}/credit-notes` : null);
  const unusedNotes = (creditQuery.data ?? []).filter((n) => !lines.some((l) => l.creditNote?.id === n.id));
  function applyCreditNote(note: CreditNote) {
    setLines((current) => {
      const credits = [...current.filter((l) => l.creditNote), { method: 'credit_note' as PaymentMethod, methodId: null, amount: '', details: emptyDetails(), creditNote: note }];
      let left = total;
      for (const c of credits) {
        const applied = cents(Math.min(c.creditNote!.balance, Math.max(left, 0)));
        c.amount = applied.toFixed(2);
        left = cents(left - applied);
      }
      const usable = credits.filter((c) => Number(c.amount) > 0);
      const rest = current.find((l) => !l.creditNote) ?? { method: 'cash' as PaymentMethod, methodId: null, amount: '', details: emptyDetails() };
      return left > 0 ? [...usable, { ...rest, amount: left.toFixed(2) }] : usable;
    });
    setReceived('');
  }
  // Vale de cambio o nota de crédito por su número (D60): el vale al portador lo usa cualquiera;
  // el de un cliente, solo en una venta a ese cliente.
  const [voucherText, setVoucherText] = useState('');
  const [voucherBusy, setVoucherBusy] = useState(false);
  const [voucherError, setVoucherError] = useState<string | null>(null);
  async function applyVoucher(number: string) {
    const code = number.trim().toUpperCase();
    if (!code) return;
    if (lines.some((l) => l.creditNote?.credit_number === code)) return setVoucherError('Ese vale ya está aplicado.');
    setVoucherBusy(true);
    setVoucherError(null);
    try {
      const voucher = await posApi.voucher(code);
      if (voucher.customer_id && voucher.customer_id !== draft.customer_id) {
        setVoucherError(`Ese vale es de ${voucher.customer_name ?? 'otro cliente'}: selecciona a ese cliente en la venta para usarlo.`);
        return;
      }
      applyCreditNote({ ...voucher, origin: voucher.origin as CreditNote['origin'] });
      setVoucherText('');
    } catch (err) {
      setVoucherError(err instanceof ApiError ? err.message : 'No se pudo buscar el vale.');
    } finally {
      setVoucherBusy(false);
    }
  }
  const voucherApplied = useRef(false);
  useEffect(() => {
    if (!pendingVoucher || voucherApplied.current) return;
    voucherApplied.current = true;
    void applyVoucher(pendingVoucher);
    // Solo al abrir el cobro.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingVoucher]);
  // Venta a crédito (D47): la parte que no se paga ahora queda como deuda del cliente, dentro de su cupo.
  const creditInfo = useApiQuery<CustomerCredit>(draft.customer_id ? `/api/pos/customers/${draft.customer_id}/credit` : null, { staleTime: 0 });
  const cc = creditInfo.data;
  const canCredit = Boolean(cc?.enabled && (cc.credit_limit ?? 0) > 0);
  const [creditText, setCreditText] = useState('');
  const [openedAt] = useState(() => Date.now());
  const [creditAuth, setCreditAuth] = useState<string | null>(null);
  const [supervisor, setSupervisor] = useState({ username: '', password: '' });
  const [authorizing, setAuthorizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Entrega a domicilio: la venta pasa a Bodega → Despacho. Se propone la dirección del cliente.
  const [deliver, setDeliver] = useState(false);
  const [delivery, setDelivery] = useState<DeliveryInput>({ address: customer?.address ?? '', city: customer?.city ?? '', phone: customer?.phone ?? '', notes: '' });
  const deliveryMissing = deliver && (delivery.address.trim().length < 5 || !delivery.city.trim());

  const amounts = lines.map((line) => parse(line.amount));
  const paid = cents(amounts.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0));
  const creditValue = creditText.trim() === '' ? 0 : parse(creditText);
  const credit = Number.isFinite(creditValue) && creditValue > 0 ? cents(creditValue) : 0;
  const remaining = cents(total - paid - credit);
  const creditInvalid = creditText.trim() !== '' && (!Number.isFinite(creditValue) || creditValue < 0);
  // Pasa el cupo o hay deudas vencidas: hace falta la clave de un supervisor.
  const creditReasons = credit > 0 && cc ? [
    ...(credit > (cc.available ?? 0) + 0.001 ? [`pasa el cupo disponible (${formatMoney(cc.available ?? 0)})`] : []),
    ...((cc.overdue ?? 0) > 0 ? [`el cliente tiene ${formatMoney(cc.overdue ?? 0)} vencido`] : []),
  ] : [];
  const needsCreditAuth = creditReasons.length > 0 && !creditAuth;
  const cashIndex = lines.findIndex((line) => line.method === 'cash');
  const cashAmount = cashIndex >= 0 ? amounts[cashIndex] : 0;
  const receivedValue = received.trim() === '' ? cashAmount : parse(received);
  const change = cashIndex >= 0 && Number.isFinite(receivedValue) ? cents(receivedValue - cashAmount) : 0;

  // La pantalla del cliente muestra lo recibido (con el efectivo entregado), lo que falta y el vuelto.
  const shownChange = Number.isFinite(change) && change > 0 ? change : 0;
  const shownRemaining = Math.max(cents(remaining), 0);
  // Se avisa solo cuando cambian los montos (la función puede cambiar en cada render de la caja).
  const progressRef = useRef(onProgress);
  useEffect(() => {
    progressRef.current = onProgress;
  });
  const shownPaid = cents(paid + shownChange);
  useEffect(() => {
    progressRef.current?.({ paid: shownPaid, remaining: shownRemaining, change: shownChange });
  }, [shownPaid, shownChange, shownRemaining]);

  const invalidAmount = amounts.some((value) => !Number.isFinite(value) || value <= 0);
  // Datos de cada operación (D52): banco y n.º en transferencias y depósitos, autorización del voucher en tarjetas.
  const detailProblems = lines.map((line) =>
    line.creditNote
      ? null
      : integrated(line)
        ? cardProblem(line.card, line.card?.manual ? detailsProblem(line.method, line.details, methodOf(line)?.requires_reference) : null)
        : detailsProblem(line.method, line.details, methodOf(line)?.requires_reference),
  );
  // Un cobro aprobado en el datáfono debe ser por el importe exacto de su línea.
  const cardMismatch = lines.some((line, i) => approvedCard(line) && Math.abs(line.card!.intent!.amount - amounts[i]) > 0.001);
  const missingReference = detailProblems.some(Boolean);
  // La misma operación no puede usarse dos veces en la misma venta.
  const opKeys = lines.filter((l) => !l.creditNote && l.method !== 'cash' && !(integrated(l) && !l.card?.manual)).map((l) => `${l.method}|${(l.details.authorization_code || l.details.reference).trim().toLowerCase()}`).filter((k) => !k.endsWith('|'));
  const repeatedOperation = new Set(opKeys).size !== opKeys.length;
  const duplicateCash = lines.filter((line) => line.method === 'cash').length > 1;
  const receivedTooLow = cashIndex >= 0 && (!Number.isFinite(receivedValue) || receivedValue < cashAmount);
  const overCredit = lines.some((line, i) => line.creditNote && amounts[i] > line.creditNote.balance + 0.001);
  const canConfirm = !invalidAmount && !duplicateCash && !missingReference && !repeatedOperation && !overCredit && !creditInvalid && !needsCreditAuth && remaining === 0 && !receivedTooLow && !deliveryMissing && !saving && !cardMismatch && cardBusy === 0;

  /** Deja a crédito lo que falta (o todo, si se quitan las demás formas de pago). */
  function putOnCredit(all: boolean) {
    if (all) {
      setLines([]);
      setReceived('');
      setCreditText(total.toFixed(2));
    } else {
      setCreditText(Math.max(cents(total - paid), 0).toFixed(2));
    }
    setCreditAuth(null);
  }

  async function authorizeCredit() {
    if (!supervisor.username.trim() || !supervisor.password) return;
    setAuthorizing(true);
    setError(null);
    try {
      const auth = await posApi.authorize({ username: supervisor.username.trim(), password: supervisor.password, action: 'credit' });
      setCreditAuth(auth.authorization_id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo autorizar.');
    } finally {
      setSupervisor((s) => ({ ...s, password: '' }));
      setAuthorizing(false);
    }
  }

  const update = (index: number, patch: Partial<Line>) =>
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));

  // Billetes de cambio sugeridos para el efectivo recibido.
  const quickCash = Array.from(new Set([cashAmount, ...[5, 10, 20, 50, 100].map((bill) => Math.ceil(cashAmount / bill) * bill)]))
    .filter((value) => Number.isFinite(value) && value >= cashAmount && value > 0)
    .slice(0, 5);

  /** Volver sin registrar la venta: lo aprobado en el datáfono se reversa (el cliente no paga dos veces). */
  async function leave() {
    const charged = lines.filter((l) => approvedCard(l));
    if (!charged.length) return onClose();
    if (!window.confirm(`Hay ${charged.length === 1 ? 'un cobro aprobado' : `${charged.length} cobros aprobados`} en el datáfono. Si vuelves, se anulan. ¿Continuar?`)) return;
    setSaving(true);
    setError(null);
    try {
      for (const line of charged) {
        const voidIntent = await posApi.cardVoid(line.card!.intent!.id, { reason: 'El cajero volvió sin registrar la venta' });
        const result = await agentCard('void', voidIntent.id);
        if (result.status !== 'approved') throw new Error(result.response_message || 'El datáfono no aprobó la anulación.');
      }
      onClose();
    } catch (err) {
      setError(`${err instanceof Error ? err.message : 'No se pudo anular en el datáfono.'} El cobro sigue aprobado: anúlalo antes de salir.`);
    } finally {
      setSaving(false);
    }
  }

  async function confirm() {
    if (!canConfirm) return;
    setSaving(true);
    setError(null);
    try {
      const result = await posApi.sell(
        {
          ...draft,
          ...(deliver
            ? { delivery: { address: delivery.address.trim(), city: delivery.city.trim(), ...(delivery.phone?.trim() ? { phone: delivery.phone.trim() } : {}), ...(delivery.notes?.trim() ? { notes: delivery.notes.trim() } : {}) } }
            : {}),
          payments: lines.map((line, index) => ({
            method: line.method,
            ...(methodOf(line) ? { payment_method_id: methodOf(line)!.id } : {}),
            amount: cents(amounts[index]),
            ...(line.method === 'cash' ? { tendered_amount: cents(receivedValue) } : {}),
            ...(line.creditNote
              ? {}
              : integrated(line) && !line.card?.manual
                ? { card_intent_id: line.card?.intent?.id }
                : detailsPayload(line.method, line.details)),
            ...(integrated(line) && line.card?.manual ? { manual_authorization_id: line.card.manual.authorization_id, manual_reason: line.card.manual.reason.trim() } : {}),
            ...(line.creditNote ? { credit_note_id: line.creditNote.id } : {}),
          })),
          ...(credit > 0 ? { credit_amount: credit, ...(creditAuth ? { credit_authorization_id: creditAuth } : {}) } : {}),
        },
        idempotencyKey,
      );
      // Voucher del datáfono: copia del cliente y, si hace falta (firma) o el admin lo pide, la del comercio.
      for (const line of lines) {
        const intent = line.card?.intent;
        if (!approvedCard(line) || !intent) continue;
        const policy = cardInfo?.card.merchant_copy ?? 'signature';
        const copies = 1 + (policy === 'always' || (policy === 'signature' && intent.cvm === 'signature') ? 1 : 0);
        await printVoucher(intent.receipt_lines, copies).catch(() => undefined);
      }
      onPaid(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo registrar la venta. Puedes reintentar: no se duplicará.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={() => void leave()}
      dismissible={!saving && cardBusy === 0}
      title="Cobrar"
      description={customerName ? `Cliente: ${customerName}` : 'Consumidor final'}
      size="wide"
      footer={
        <>
          <Button variant="secondary" onClick={() => void leave()} disabled={saving || cardBusy > 0}>
            Volver
          </Button>
          <Button onClick={confirm} loading={saving} disabled={!canConfirm}>
            Confirmar venta
          </Button>
        </>
      }
    >
      <form
        className={styles.stack}
        onSubmit={(event) => {
          event.preventDefault();
          void confirm();
        }}
      >
        <div className={styles.rows}>
          <div className={styles.row}>
            <span>Subtotal</span>
            <span>{formatMoney(preview.subtotal)}</span>
          </div>
          {preview.discount_amount > 0 && (
            <div className={styles.row}>
              <span>Descuento general</span>
              <span>−{formatMoney(preview.discount_amount)}</span>
            </div>
          )}
          <div className={styles.row}>
            <span>IVA</span>
            <span>{formatMoney(preview.tax)}</span>
          </div>
          {(preview.promotions ?? []).map((p) => (
            <div key={`${p.kind}-${p.name}`} className={`${styles.row} ${styles.rowSaving}`}>
              <span>{p.kind === 'combo' ? `Combo ${p.name}${p.times > 1 ? ` ×${p.times}` : ''}` : p.name}</span>
              <span>ahorra {formatMoney(p.amount)}</span>
            </div>
          ))}
          <div className={`${styles.row} ${styles.rowTotal}`}>
            <span>Total a cobrar</span>
            <span className={styles.bigAmount}>{formatMoney(total)}</span>
          </div>
        </div>

        {lines.map((line, index) => (
          <div key={index} className={styles.paymentBlock}>
          <div className={styles.paymentLine}>
            <Field label="Forma de pago">
              {line.creditNote ? (
                <Input value={`Nota de crédito ${line.creditNote.credit_number}`} readOnly aria-readonly="true" />
              ) : methods.length > 0 ? (
                <Select
                  value={methodOf(line)?.id ?? ''}
                  disabled={approvedCard(line) || cardBusy > 0}
                  onChange={(e) => {
                    const chosen = methods.find((m) => m.id === e.target.value);
                    if (chosen) update(index, { method: chosen.kind, methodId: chosen.id, details: emptyDetails() });
                  }}
                >
                  {methods.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </Select>
              ) : (
                <Select value={line.method} onChange={(e) => update(index, { method: e.target.value as PaymentMethod, methodId: null, details: emptyDetails() })}>
                  {(Object.keys(PAYMENT_LABELS) as PaymentMethod[]).filter((method) => method !== 'credit_note').map((method) => (
                    <option key={method} value={method}>
                      {PAYMENT_LABELS[method]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Importe">
              <Input inputMode="decimal" value={line.amount} readOnly={approvedCard(line)} onChange={(e) => update(index, { amount: e.target.value })} />
            </Field>
            {line.creditNote ? (
              <Field label="Saldo de la nota">
                <Input value={formatMoney(line.creditNote.balance)} readOnly aria-readonly="true" />
              </Field>
            ) : line.method === 'cash' ? (
              <Field label="Recibido">
                <Input
                  inputMode="decimal"
                  value={received}
                  placeholder={Number.isFinite(cashAmount) ? cashAmount.toFixed(2) : ''}
                  onChange={(e) => setReceived(e.target.value)}
                  data-autofocus
                />
              </Field>
            ) : (
              <span className={styles.hint}>{detailProblems[index] ?? 'Datos completos'}</span>
            )}
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Quitar forma de pago"
              disabled={(lines.length === 1 && credit === 0) || approvedCard(line) || cardBusy > 0}
              title={approvedCard(line) ? 'Anula primero el cobro en el datáfono' : undefined}
              onClick={() => setLines((current) => current.filter((_, i) => i !== index))}
            >
              <Trash2 size={16} />
            </button>
          </div>
          {integrated(line) && (
            <CardCharge
              amount={cents(amounts[index])}
              terminals={cardInfo!.terminals}
              allowManual={cardInfo!.card.allow_manual}
              state={cardOf(line)}
              onChange={(patch) =>
                setLines((current) => current.map((l, i) => (i === index ? { ...l, card: { ...(l.card ?? emptyCardLine(cardInfo!.terminals)), ...patch } } : l)))
              }
              details={line.details}
              onDetails={(patch) => update(index, { details: { ...line.details, ...patch } })}
              onBusy={(busy) => setCardBusy((n) => Math.max(0, n + (busy ? 1 : -1)))}
              locked={saving}
            />
          )}
          {!line.creditNote && !integrated(line) && (
            <PaymentDetailsFields
              kind={line.method}
              requiresReference={methodOf(line)?.requires_reference}
              value={line.details}
              onChange={(patch) => update(index, { details: { ...line.details, ...patch } })}
            />
          )}
          </div>
        ))}

        <div className={styles.voucherRow}>
          <Field label="Vale de cambio o nota de crédito" hint="Escribe o escanea el número (NC-…)">
            <Input
              value={voucherText}
              placeholder="NC-2026-15"
              onChange={(e) => setVoucherText(e.target.value.slice(0, 30))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void applyVoucher(voucherText);
                }
              }}
            />
          </Field>
          <Button variant="secondary" size="sm" loading={voucherBusy} disabled={!voucherText.trim()} onClick={() => void applyVoucher(voucherText)}>
            Aplicar vale
          </Button>
        </div>
        {voucherError && <p className={styles.error}>{voucherError}</p>}
        {unusedNotes.length > 0 && (
          <div className={styles.quick}>
            <span className={styles.hint}>Saldo a favor del cliente:</span>
            {unusedNotes.map((n) => (
              <Button key={n.id} variant="secondary" size="sm" onClick={() => applyCreditNote(n)}>
                Usar {n.origin === 'advance' ? 'anticipo ' : ''}{n.credit_number} ({formatMoney(n.balance)})
              </Button>
            ))}
          </div>
        )}
        <div className={styles.quick}>
          <Button
            variant="ghost"
            size="sm"
            icon={<Plus size={14} />}
            onClick={() =>
              setLines((current) => {
                // Siguiente forma de pago que no sea efectivo ni esté ya usada.
                const next = methods.find((m) => m.kind !== 'cash' && !current.some((l) => l.methodId === m.id));
                return [
                  ...current,
                  next
                    ? { method: next.kind, methodId: next.id, amount: Math.max(remaining, 0).toFixed(2), details: emptyDetails() }
                    : { method: 'card', methodId: null, amount: Math.max(remaining, 0).toFixed(2), details: emptyDetails() },
                ];
              })
            }
          >
            Pago mixto
          </Button>
          {cashIndex >= 0 &&
            quickCash.map((value) => (
              <Button key={value} variant="secondary" size="sm" onClick={() => setReceived(value.toFixed(2))}>
                {value === cashAmount ? 'Exacto' : formatMoney(value)}
              </Button>
            ))}
        </div>

        {canCredit && (
          <div className={styles.deliveryBox}>
            <strong>A crédito</strong>
            <small className={styles.hint}>
              Cupo disponible {formatMoney(cc?.available ?? 0)} de {formatMoney(cc?.credit_limit ?? 0)} · plazo {cc?.payment_terms ?? 0} días
              {(cc?.overdue ?? 0) > 0 ? ` · tiene ${formatMoney(cc?.overdue ?? 0)} vencido` : ''}
            </small>
            <div className={styles.paymentLine}>
              <Field label="Monto a crédito">
                <Input inputMode="decimal" value={creditText} placeholder="0.00" onChange={(e) => { setCreditText(e.target.value); setCreditAuth(null); }} />
              </Field>
              <Field label="Vence">
                <Input value={credit > 0 ? formatDate(new Date(openedAt + (cc?.payment_terms ?? 0) * 86_400_000).toISOString().slice(0, 10)) : '—'} readOnly aria-readonly="true" />
              </Field>
            </div>
            <div className={styles.quick}>
              <Button variant="secondary" size="sm" onClick={() => putOnCredit(true)}>Todo a crédito</Button>
              {remaining > 0 && <Button variant="secondary" size="sm" onClick={() => putOnCredit(false)}>Lo que falta a crédito</Button>}
              {credit > 0 && <Button variant="ghost" size="sm" onClick={() => { setCreditText(''); setCreditAuth(null); }}>Quitar crédito</Button>}
            </div>
            {creditReasons.length > 0 && (creditAuth ? (
              <p className={styles.hint}><ShieldCheck size={14} aria-hidden="true" /> Autorizado por un supervisor.</p>
            ) : (
              <>
                <p className={styles.error}>La venta {creditReasons.join(' y ')}: autoriza un supervisor.</p>
                <div className={styles.deliveryFields}>
                  <Field label="Usuario del supervisor"><Input autoComplete="off" value={supervisor.username} onChange={(e) => setSupervisor((s) => ({ ...s, username: e.target.value }))} /></Field>
                  <Field label="Clave"><Input type="password" autoComplete="off" value={supervisor.password} onChange={(e) => setSupervisor((s) => ({ ...s, password: e.target.value }))} /></Field>
                </div>
                <Button size="sm" variant="secondary" icon={<ShieldCheck size={14} />} loading={authorizing} disabled={!supervisor.username.trim() || !supervisor.password} onClick={() => void authorizeCredit()}>Autorizar crédito</Button>
              </>
            ))}
          </div>
        )}
        {cc?.enabled && !canCredit && <p className={styles.hint}>Cliente de contado: no tiene cupo de crédito aprobado.</p>}

        <div
          className={[styles.status, remaining === 0 ? styles.statusOk : remaining > 0 ? styles.statusWarn : styles.statusDanger].join(' ')}
          role="status"
        >
          <span>{remaining === 0 ? (credit > 0 ? `Completo · ${formatMoney(credit)} a crédito` : 'Pago completo') : remaining > 0 ? 'Falta por cobrar' : 'Los pagos superan el total'}</span>
          <span>{formatMoney(Math.abs(remaining))}</span>
        </div>
        {cashIndex >= 0 && !receivedTooLow && (
          <div className={`${styles.status} ${styles.statusOk}`} role="status">
            <span>Vuelto</span>
            <span className={styles.bigAmount}>{formatMoney(change)}</span>
          </div>
        )}
        <div className={styles.deliveryBox}>
          <label className={styles.deliveryToggle}>
            <input type="checkbox" checked={deliver} disabled={!draft.customer_id || saving} onChange={(e) => setDeliver(e.target.checked)} />
            <span>
              <strong>Para entregar a domicilio</strong>
              <small>{draft.customer_id ? 'Bodega la prepara y la despacha con guía de remisión.' : 'Identifica al cliente para poder enviarla.'}</small>
            </span>
          </label>
          {deliver && (
            <div className={styles.deliveryFields}>
              <Field label="Dirección de entrega" required>
                <Input value={delivery.address} onChange={(e) => setDelivery((d) => ({ ...d, address: e.target.value.slice(0, 300) }))} placeholder="Calle principal, número y calle secundaria" />
              </Field>
              <Field label="Ciudad" required>
                <Input value={delivery.city} onChange={(e) => setDelivery((d) => ({ ...d, city: e.target.value.slice(0, 100) }))} />
              </Field>
              <Field label="Teléfono de contacto">
                <Input inputMode="tel" value={delivery.phone ?? ''} onChange={(e) => setDelivery((d) => ({ ...d, phone: e.target.value.slice(0, 20) }))} />
              </Field>
              <Field label="Indicaciones">
                <Input value={delivery.notes ?? ''} onChange={(e) => setDelivery((d) => ({ ...d, notes: e.target.value.slice(0, 300) }))} placeholder="Referencia, horario…" />
              </Field>
            </div>
          )}
          {deliveryMissing && <p className={styles.error}>Escribe la dirección y la ciudad de entrega.</p>}
        </div>
        {receivedTooLow && <p className={styles.error}>El efectivo recibido no alcanza para el importe en efectivo.</p>}
        {duplicateCash && <p className={styles.error}>Usa una sola línea de efectivo.</p>}
        {overCredit && <p className={styles.error}>El importe de una nota de crédito supera su saldo.</p>}
        {missingReference && <p className={styles.error}>Completa los datos del pago: {detailProblems.find(Boolean)}</p>}
        {repeatedOperation && <p className={styles.error}>La misma referencia o autorización aparece en dos pagos.</p>}
        {cardMismatch && <p className={styles.error}>El importe de una tarjeta no coincide con lo cobrado en el datáfono.</p>}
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
