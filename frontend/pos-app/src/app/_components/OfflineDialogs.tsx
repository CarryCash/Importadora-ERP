'use client';

import { useState } from 'react';
import { Plus, Trash2, WifiOff } from 'lucide-react';
import { Button, Dialog, Field, Input, Select } from '@/components/ui';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { cents, PAYMENT_LABELS, type ConfiguredPaymentMethod, type PaymentInput, type PaymentMethod } from '../pos-api';
import { creditAvailable, voucherBalance, type OfflineCatalog, type OfflineUsed, type ProvisionalTicket, type QueuedSale } from '../offline';
import { detailsPayload, detailsProblem, emptyDetails, PaymentDetailsFields, type PaymentDetailsInput } from './PaymentFields';
import { INTERNAL_NOTICE, PrintArea, PrintButton } from './Printable';
import styles from '../register.module.css';

/*
 * Cobro y ticket sin conexión (D61). Efectivo y las formas de pago configuradas (tarjeta con su voucher,
 * transferencia con su número…). D79: si la empresa lo permite, también crédito hasta el cupo guardado
 * y vales o notas de crédito guardados en la caja (lo usado queda bloqueado en esta caja).
 */

/** Crédito y vale del cobro sin conexión (D79). */
export interface OfflineExtras {
  credit_amount: number;
  credit_customer: { id: string; name: string } | null;
  voucher: { id: string; credit_number: string; amount: number } | null;
}

interface PayLine {
  methodId: string;
  amount: string;
  details: PaymentDetailsInput;
}

const parse = (value: string) => {
  const n = Number(value.replace(',', '.'));
  return value.trim() === '' || !Number.isFinite(n) ? NaN : n;
};

export function OfflinePaymentDialog({
  total,
  methods,
  catalog,
  used,
  customerId,
  onClose,
  onConfirm,
}: {
  total: number;
  methods: ConfiguredPaymentMethod[];
  catalog?: OfflineCatalog | null;
  used?: OfflineUsed;
  /** Cliente ya elegido en la venta (para el crédito y los vales nominativos). */
  customerId?: string | null;
  onClose: () => void;
  onConfirm: (payments: PaymentInput[], ticketPayments: ProvisionalTicket['payments'], change: number, extras: OfflineExtras) => void;
}) {
  const usage = used ?? { vouchers: {}, serials: [], credit: {} };
  const creditCustomers = catalog?.offline_credit ? catalog.credit_customers ?? [] : [];
  const [creditId, setCreditId] = useState(() => (creditCustomers.some((c) => c.id === customerId) ? customerId ?? '' : ''));
  const [creditText, setCreditText] = useState('');
  const creditCustomer = creditCustomers.find((c) => c.id === creditId) ?? null;
  const creditValue = creditText.trim() === '' ? 0 : parse(creditText);
  const [voucherCode, setVoucherCode] = useState('');
  const [voucherText, setVoucherText] = useState('');
  const voucher = catalog?.offline_vouchers ? (catalog.vouchers ?? []).find((v) => v.credit_number.toLowerCase() === voucherCode.trim().toLowerCase()) ?? null : null;
  const voucherLeft = voucher ? voucherBalance(voucher, usage) : 0;
  const voucherValue = voucherCode.trim() === '' ? 0 : voucherText.trim() === '' ? Math.min(voucherLeft, total) : parse(voucherText);
  const saleCustomer = creditCustomer?.id ?? customerId ?? null;
  const extrasProblem =
    creditValue !== 0 && (!Number.isFinite(creditValue) || creditValue < 0) ? 'El crédito no es válido.'
    : creditValue > 0 && !creditCustomer ? 'Elige el cliente del crédito.'
    : creditCustomer && creditValue > creditAvailable(creditCustomer, usage) + 0.005 ? `El cupo guardado de ${creditCustomer.name} es ${formatMoney(Math.max(creditAvailable(creditCustomer, usage), 0))}.`
    : voucherCode.trim() && !voucher ? 'Ese vale no está guardado en esta caja (o ya venció).'
    : voucher && voucherLeft <= 0.005 ? 'Ese vale ya se usó en esta caja.'
    : voucher && voucher.customer_id && voucher.customer_id !== saleCustomer ? `Ese vale es de ${voucher.customer_name ?? 'otro cliente'}: elige a ese cliente.`
    : voucher && (!Number.isFinite(voucherValue) || voucherValue <= 0 || voucherValue > voucherLeft + 0.005) ? `El vale tiene ${formatMoney(voucherLeft)}.`
    : null;
  const extraPaid = cents((creditValue > 0 ? creditValue : 0) + (voucher && Number.isFinite(voucherValue) ? voucherValue : 0));
  // Sin formas configuradas guardadas, queda el efectivo.
  const list: ConfiguredPaymentMethod[] = methods.length ? methods : [{ id: '', name: PAYMENT_LABELS.cash, kind: 'cash', sri_code: '01', requires_reference: false }];
  const cash = list.find((m) => m.kind === 'cash') ?? list[0];
  const [lines, setLines] = useState<PayLine[]>([{ methodId: cash.id, amount: total.toFixed(2), details: emptyDetails() }]);
  const [noOther, setNoOther] = useState(false);
  const [received, setReceived] = useState('');
  const methodOf = (line: PayLine) => list.find((m) => m.id === line.methodId) ?? cash;
  const activeLines = noOther ? [] : lines;
  const amounts = activeLines.map((l) => parse(l.amount));
  const paid = cents(amounts.reduce((t, v) => t + (Number.isFinite(v) ? v : 0), 0) + extraPaid);
  const remaining = cents(total - paid);
  const cashIndex = activeLines.findIndex((l) => methodOf(l).kind === 'cash');
  const cashAmount = cashIndex >= 0 ? amounts[cashIndex] : 0;
  const receivedValue = received.trim() === '' ? cashAmount : parse(received);
  const change = cashIndex >= 0 && Number.isFinite(receivedValue) ? cents(receivedValue - cashAmount) : 0;
  const problem =
    extrasProblem ??
    (amounts.some((v) => !Number.isFinite(v) || v <= 0) ? 'Cada pago debe ser mayor a cero.'
    : Math.abs(remaining) > 0.005 ? (remaining > 0 ? `Faltan ${formatMoney(remaining)}.` : `Los pagos pasan el total por ${formatMoney(-remaining)}.`)
    : change < -0.005 ? 'El efectivo recibido no alcanza.'
    : activeLines.map((l) => detailsProblem(methodOf(l).kind, l.details, methodOf(l).requires_reference)).find(Boolean) ?? null);

  const update = (index: number, patch: Partial<PayLine>) => setLines((current) => current.map((l, i) => (i === index ? { ...l, ...patch } : l)));

  function confirm() {
    if (problem) return;
    const payments: PaymentInput[] = activeLines.map((l, i) => {
      const m = methodOf(l);
      return {
        method: m.kind,
        ...(m.id ? { payment_method_id: m.id } : {}),
        amount: amounts[i],
        ...(m.kind === 'cash' && i === cashIndex && Number.isFinite(receivedValue) ? { tendered_amount: cents(receivedValue) } : {}),
        ...detailsPayload(m.kind, l.details),
      };
    });
    const voucherPay = voucher && voucherValue > 0 ? { id: voucher.id, credit_number: voucher.credit_number, amount: cents(voucherValue) } : null;
    if (voucherPay) payments.push({ method: 'credit_note', credit_note_id: voucherPay.id, amount: voucherPay.amount, reference: voucherPay.credit_number });
    const ticketPayments = [
      ...activeLines.map((l, i) => ({ name: methodOf(l).name, amount: amounts[i] })),
      ...(voucherPay ? [{ name: `Vale ${voucherPay.credit_number}`, amount: voucherPay.amount }] : []),
      ...(creditValue > 0 ? [{ name: 'Crédito', amount: cents(creditValue) }] : []),
    ];
    onConfirm(payments, ticketPayments, Math.max(change, 0), {
      credit_amount: creditValue > 0 ? cents(creditValue) : 0,
      credit_customer: creditValue > 0 && creditCustomer ? { id: creditCustomer.id, name: creditCustomer.name } : null,
      voucher: voucherPay,
    });
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Cobrar sin conexión"
      description="La venta queda guardada en esta caja y se envía sola cuando vuelva la conexión."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Volver</Button>
          <Button onClick={confirm} disabled={Boolean(problem)}>Confirmar venta</Button>
        </>
      }
    >
      <form
        className={styles.stack}
        onSubmit={(e) => {
          e.preventDefault();
          confirm();
        }}
      >
        <p className={styles.notice}>
          <WifiOff size={14} aria-hidden="true" />{' '}
          {catalog?.offline_credit || catalog?.offline_vouchers
            ? 'Sin cupones. El crédito y los vales se confirman al volver la conexión. El ticket es provisional.'
            : 'Solo contado: sin crédito, notas de crédito, vales ni cupones. El ticket es provisional.'}
        </p>
        <div className={`${styles.row} ${styles.rowTotal}`}>
          <span>Total a cobrar</span>
          <span className={styles.bigAmount}>{formatMoney(total)}</span>
        </div>
        {activeLines.map((line, index) => {
          const m = methodOf(line);
          return (
            <div key={index} className={styles.paymentBlock}>
              <div className={styles.paymentLine}>
                <Field label="Forma de pago">
                  <Select value={line.methodId} onChange={(e) => update(index, { methodId: e.target.value, details: emptyDetails() })}>
                    {list.map((x) => (
                      <option key={x.id || x.kind} value={x.id}>{x.name}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Importe">
                  <Input inputMode="decimal" value={line.amount} onChange={(e) => update(index, { amount: e.target.value })} />
                </Field>
                {m.kind === 'cash' && index === cashIndex ? (
                  <Field label="Recibido" hint={change > 0 ? `Vuelto ${formatMoney(change)}` : undefined}>
                    <Input inputMode="decimal" value={received} placeholder={line.amount} onChange={(e) => setReceived(e.target.value)} data-autofocus />
                  </Field>
                ) : (
                  <Button variant="ghost" size="sm" aria-label="Quitar pago" icon={<Trash2 size={14} />} disabled={lines.length === 1} onClick={() => setLines((c) => c.filter((_, i) => i !== index))} />
                )}
              </div>
              <PaymentDetailsFields kind={m.kind as PaymentMethod} requiresReference={m.requires_reference} value={line.details} onChange={(patch) => update(index, { details: { ...line.details, ...patch } })} />
            </div>
          );
        })}
        {catalog?.offline_vouchers && (
          <div className={styles.paymentLine}>
            <Field label="Vale o nota de crédito" hint={voucher ? `Saldo ${formatMoney(voucherLeft)}${voucher.customer_name ? ` · ${voucher.customer_name}` : ' · al portador'}` : undefined}>
              <Input value={voucherCode} placeholder="Número del vale" onChange={(e) => setVoucherCode(e.target.value)} />
            </Field>
            {voucher && (
              <Field label="Importe del vale">
                <Input inputMode="decimal" value={voucherText} placeholder={Math.min(voucherLeft, total).toFixed(2)} onChange={(e) => setVoucherText(e.target.value)} />
              </Field>
            )}
          </div>
        )}
        {creditCustomers.length > 0 && (
          <div className={styles.paymentLine}>
            <Field label="Crédito a" hint={creditCustomer ? `Cupo guardado ${formatMoney(Math.max(creditAvailable(creditCustomer, usage), 0))}` : 'Solo clientes con cupo y sin deuda vencida.'}>
              <Select value={creditId} onChange={(e) => setCreditId(e.target.value)}>
                <option value="">Sin crédito</option>
                {creditCustomers.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}{c.identification_number ? ` · ${c.identification_number}` : ''}</option>
                ))}
              </Select>
            </Field>
            {creditCustomer && (
              <Field label="Importe a crédito">
                <Input inputMode="decimal" value={creditText} placeholder="0,00" onChange={(e) => setCreditText(e.target.value)} />
              </Field>
            )}
          </div>
        )}
        {(creditCustomers.length > 0 || catalog?.offline_vouchers) && (
          <label className={styles.quick}>
            <input type="checkbox" checked={noOther} onChange={(e) => setNoOther(e.target.checked)} /> Todo con crédito o vale (sin efectivo ni otras formas)
          </label>
        )}
        {!noOther && list.length > 1 && (
          <div className={styles.quick}>
            <Button
              variant="ghost"
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => {
                const next = list.find((m) => m.kind !== 'cash' && !lines.some((l) => l.methodId === m.id)) ?? list[0];
                setLines((c) => [...c, { methodId: next.id, amount: remaining > 0 ? remaining.toFixed(2) : '', details: emptyDetails() }]);
              }}
            >
              Otra forma de pago
            </Button>
          </div>
        )}
        {problem && <p className={styles.error}>{problem}</p>}
      </form>
    </Dialog>
  );
}

/** Ticket provisional de una venta sin conexión. */
export function OfflineTicketDialog({ sale, companyName, onClose }: { sale: QueuedSale; companyName: string | null; onClose: () => void }) {
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Venta ${sale.offline_number} guardada`}
      description="Se enviará sola al volver la conexión."
      footer={
        <>
          <PrintButton />
          <Button onClick={onClose} data-autofocus>Nueva venta</Button>
        </>
      }
    >
      <OfflineTicketView sale={sale} companyName={companyName} />
      <PrintArea>
        <OfflineTicketView sale={sale} companyName={companyName} />
      </PrintArea>
    </Dialog>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={[styles.ticketRow, strong && styles.ticketStrong].filter(Boolean).join(' ')}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

export function OfflineTicketView({ sale, companyName }: { sale: QueuedSale; companyName: string | null }) {
  const t = sale.ticket;
  return (
    <article className={styles.ticket} aria-label={`Ticket provisional ${sale.offline_number}`}>
      <div className={styles.ticketCenter}>
        {companyName && <div className={styles.ticketStrong}>{companyName}</div>}
        <div className={styles.ticketStrong}>COMPROBANTE PROVISIONAL</div>
        <div>Venta sin conexión</div>
      </div>
      <hr className={styles.ticketRule} />
      <Row label="N.º provisional" value={sale.offline_number} strong />
      <Row label="Fecha" value={formatDateTime(sale.sold_at)} />
      <Row label="Caja" value={`${t.terminal_code} · ${t.cashier_name ?? ''}`} />
      <Row label="Cliente" value={t.customer_name ?? 'Consumidor final'} />
      <hr className={styles.ticketRule} />
      {t.lines.map((line, index) => (
        <div key={index} className={styles.ticketItem}>
          <span>{line.name}</span>
          <div className={styles.ticketRow}>
            <span>
              {formatNumber(line.quantity)}{line.unit ? ` ${line.unit}` : ''} × {formatMoney(line.unit_price)}
              {line.discount > 0 ? ` −${formatNumber(line.discount)}%` : ''}
            </span>
            <span>{formatMoney(line.total)}</span>
          </div>
        </div>
      ))}
      <hr className={styles.ticketRule} />
      <Row label="Subtotal" value={formatMoney(t.subtotal)} />
      {t.discount > 0 && <Row label="Descuento" value={`−${formatMoney(t.discount)}`} />}
      <Row label="IVA" value={formatMoney(t.tax)} />
      <Row label="TOTAL" value={formatMoney(t.total)} strong />
      <hr className={styles.ticketRule} />
      {t.payments.map((p, i) => (
        <Row key={i} label={p.name} value={formatMoney(p.amount)} />
      ))}
      {t.change > 0 && <Row label="Vuelto" value={formatMoney(t.change)} />}
      <hr className={styles.ticketRule} />
      <div className={styles.ticketCenter}>
        <div>El número definitivo de la venta se asigna al volver la conexión; con este ticket se reclama.</div>
        <div>{INTERNAL_NOTICE}</div>
      </div>
    </article>
  );
}
