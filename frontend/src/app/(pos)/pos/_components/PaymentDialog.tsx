'use client';

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Dialog, Field, Input, Select } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney } from '@/lib/format';
import {
  cents,
  PAYMENT_LABELS,
  posApi,
  type ConfiguredPaymentMethod,
  type CreditNote,
  type DeliveryInput,
  type PaymentMethod,
  type PosCustomer,
  type SaleDraft,
  type SalePreview,
  type SaleResult,
} from '../pos-api';
import styles from '../register.module.css';

interface Line {
  method: PaymentMethod;
  /** Forma de pago configurada por el admin (si la hay). */
  methodId: string | null;
  amount: string;
  reference: string;
  /** Nota de crédito del cliente usada como pago (D38). */
  creditNote?: CreditNote;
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
}: {
  preview: SalePreview;
  draft: SaleDraft;
  customerName: string | null;
  customer?: PosCustomer | null;
  idempotencyKey: string;
  onClose: () => void;
  onPaid: (result: SaleResult) => void;
}) {
  const total = preview.total_amount;
  // Formas de pago que el admin configuró (Empresa → Formas de pago). Si aún no carga, se usa el tipo.
  const methodsQuery = useApiQuery<{ methods: ConfiguredPaymentMethod[] }>('/api/payment-methods');
  const methods = methodsQuery.data?.methods ?? [];
  const cashMethod = methods.find((m) => m.kind === 'cash');
  const [lines, setLines] = useState<Line[]>([{ method: 'cash', methodId: null, amount: total.toFixed(2), reference: '' }]);
  const methodOf = (line: Line) => methods.find((m) => m.id === (line.methodId ?? (line.method === 'cash' ? cashMethod?.id : undefined)));
  const [received, setReceived] = useState('');
  // Saldo a favor del cliente (notas de crédito por devoluciones): se puede usar como pago.
  const creditQuery = useApiQuery<CreditNote[]>(draft.customer_id ? `/api/pos/customers/${draft.customer_id}/credit-notes` : null);
  const unusedNotes = (creditQuery.data ?? []).filter((n) => !lines.some((l) => l.creditNote?.id === n.id));
  function applyCreditNote(note: CreditNote) {
    setLines((current) => {
      const credits = [...current.filter((l) => l.creditNote), { method: 'credit_note' as PaymentMethod, methodId: null, amount: '', reference: '', creditNote: note }];
      let left = total;
      for (const c of credits) {
        const applied = cents(Math.min(c.creditNote!.balance, Math.max(left, 0)));
        c.amount = applied.toFixed(2);
        left = cents(left - applied);
      }
      const usable = credits.filter((c) => Number(c.amount) > 0);
      const rest = current.find((l) => !l.creditNote) ?? { method: 'cash' as PaymentMethod, methodId: null, amount: '', reference: '' };
      return left > 0 ? [...usable, { ...rest, amount: left.toFixed(2) }] : usable;
    });
    setReceived('');
  }
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Entrega a domicilio: la venta pasa a Bodega → Despacho. Se propone la dirección del cliente.
  const [deliver, setDeliver] = useState(false);
  const [delivery, setDelivery] = useState<DeliveryInput>({ address: customer?.address ?? '', city: customer?.city ?? '', phone: customer?.phone ?? '', notes: '' });
  const deliveryMissing = deliver && (delivery.address.trim().length < 5 || !delivery.city.trim());

  const amounts = lines.map((line) => parse(line.amount));
  const paid = cents(amounts.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0));
  const remaining = cents(total - paid);
  const cashIndex = lines.findIndex((line) => line.method === 'cash');
  const cashAmount = cashIndex >= 0 ? amounts[cashIndex] : 0;
  const receivedValue = received.trim() === '' ? cashAmount : parse(received);
  const change = cashIndex >= 0 && Number.isFinite(receivedValue) ? cents(receivedValue - cashAmount) : 0;

  const invalidAmount = amounts.some((value) => !Number.isFinite(value) || value <= 0);
  const missingReference = lines.some((line) => methodOf(line)?.requires_reference && !line.reference.trim());
  const duplicateCash = lines.filter((line) => line.method === 'cash').length > 1;
  const receivedTooLow = cashIndex >= 0 && (!Number.isFinite(receivedValue) || receivedValue < cashAmount);
  const overCredit = lines.some((line, i) => line.creditNote && amounts[i] > line.creditNote.balance + 0.001);
  const canConfirm = !invalidAmount && !duplicateCash && !missingReference && !overCredit && remaining === 0 && !receivedTooLow && !deliveryMissing && !saving;

  const update = (index: number, patch: Partial<Line>) =>
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));

  // Billetes de cambio sugeridos para el efectivo recibido.
  const quickCash = Array.from(new Set([cashAmount, ...[5, 10, 20, 50, 100].map((bill) => Math.ceil(cashAmount / bill) * bill)]))
    .filter((value) => Number.isFinite(value) && value >= cashAmount && value > 0)
    .slice(0, 5);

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
            ...(line.reference.trim() ? { reference: line.reference.trim() } : {}),
            ...(line.creditNote ? { credit_note_id: line.creditNote.id } : {}),
          })),
        },
        idempotencyKey,
      );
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
      onClose={onClose}
      dismissible={!saving}
      title="Cobrar"
      description={customerName ? `Cliente: ${customerName}` : 'Consumidor final'}
      size="wide"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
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
          <div className={`${styles.row} ${styles.rowTotal}`}>
            <span>Total a cobrar</span>
            <span className={styles.bigAmount}>{formatMoney(total)}</span>
          </div>
        </div>

        {lines.map((line, index) => (
          <div key={index} className={styles.paymentLine}>
            <Field label="Forma de pago">
              {line.creditNote ? (
                <Input value={`Nota de crédito ${line.creditNote.credit_number}`} readOnly aria-readonly="true" />
              ) : methods.length > 0 ? (
                <Select
                  value={methodOf(line)?.id ?? ''}
                  onChange={(e) => {
                    const chosen = methods.find((m) => m.id === e.target.value);
                    if (chosen) update(index, { method: chosen.kind, methodId: chosen.id });
                  }}
                >
                  {methods.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </Select>
              ) : (
                <Select value={line.method} onChange={(e) => update(index, { method: e.target.value as PaymentMethod, methodId: null })}>
                  {(Object.keys(PAYMENT_LABELS) as PaymentMethod[]).filter((method) => method !== 'credit_note').map((method) => (
                    <option key={method} value={method}>
                      {PAYMENT_LABELS[method]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Importe">
              <Input inputMode="decimal" value={line.amount} onChange={(e) => update(index, { amount: e.target.value })} />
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
              <Field label={methodOf(line)?.requires_reference ? 'Referencia (obligatoria)' : 'Referencia (opcional)'}>
                <Input value={line.reference} onChange={(e) => update(index, { reference: e.target.value })} placeholder="Voucher, lote, n.º de transacción…" />
              </Field>
            )}
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Quitar forma de pago"
              disabled={lines.length === 1}
              onClick={() => setLines((current) => current.filter((_, i) => i !== index))}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}

        {unusedNotes.length > 0 && (
          <div className={styles.quick}>
            <span className={styles.hint}>Saldo a favor del cliente:</span>
            {unusedNotes.map((n) => (
              <Button key={n.id} variant="secondary" size="sm" onClick={() => applyCreditNote(n)}>
                Usar {n.credit_number} ({formatMoney(n.balance)})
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
                    ? { method: next.kind, methodId: next.id, amount: Math.max(remaining, 0).toFixed(2), reference: '' }
                    : { method: 'card', methodId: null, amount: Math.max(remaining, 0).toFixed(2), reference: '' },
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

        <div
          className={[styles.status, remaining === 0 ? styles.statusOk : remaining > 0 ? styles.statusWarn : styles.statusDanger].join(' ')}
          role="status"
        >
          <span>{remaining === 0 ? 'Pago completo' : remaining > 0 ? 'Falta por cobrar' : 'Los pagos superan el total'}</span>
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
        {missingReference && <p className={styles.error}>Escribe la referencia de las formas de pago que la exigen.</p>}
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
