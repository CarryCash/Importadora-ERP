'use client';

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Dialog, Field, Input, Select } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { formatMoney } from '@/lib/format';
import {
  cents,
  PAYMENT_LABELS,
  posApi,
  type CartLine,
  type PaymentMethod,
  type PosCustomer,
  type SalePreview,
  type SaleResult,
} from '../pos-api';
import styles from '../register.module.css';

interface Line {
  method: PaymentMethod;
  amount: string;
  reference: string;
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
  cart,
  customer,
  idempotencyKey,
  onClose,
  onPaid,
}: {
  preview: SalePreview;
  cart: CartLine[];
  customer: PosCustomer | null;
  idempotencyKey: string;
  onClose: () => void;
  onPaid: (result: SaleResult) => void;
}) {
  const total = preview.total_amount;
  const [lines, setLines] = useState<Line[]>([{ method: 'cash', amount: total.toFixed(2), reference: '' }]);
  const [received, setReceived] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const amounts = lines.map((line) => parse(line.amount));
  const paid = cents(amounts.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0));
  const remaining = cents(total - paid);
  const cashIndex = lines.findIndex((line) => line.method === 'cash');
  const cashAmount = cashIndex >= 0 ? amounts[cashIndex] : 0;
  const receivedValue = received.trim() === '' ? cashAmount : parse(received);
  const change = cashIndex >= 0 && Number.isFinite(receivedValue) ? cents(receivedValue - cashAmount) : 0;

  const invalidAmount = amounts.some((value) => !Number.isFinite(value) || value <= 0);
  const duplicateCash = lines.filter((line) => line.method === 'cash').length > 1;
  const receivedTooLow = cashIndex >= 0 && (!Number.isFinite(receivedValue) || receivedValue < cashAmount);
  const canConfirm = !invalidAmount && !duplicateCash && remaining === 0 && !receivedTooLow && !saving;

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
          items: cart.map((line) => ({ product_id: line.product.id, quantity: line.quantity })),
          customer_id: customer?.id ?? null,
          payments: lines.map((line, index) => ({
            method: line.method,
            amount: cents(amounts[index]),
            ...(line.method === 'cash' ? { tendered_amount: cents(receivedValue) } : {}),
            ...(line.reference.trim() ? { reference: line.reference.trim() } : {}),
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
      description={customer ? `Cliente: ${customer.name}` : 'Consumidor final'}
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
              <span>Descuento</span>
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
              <Select value={line.method} onChange={(e) => update(index, { method: e.target.value as PaymentMethod })}>
                {(Object.keys(PAYMENT_LABELS) as PaymentMethod[]).map((method) => (
                  <option key={method} value={method}>
                    {PAYMENT_LABELS[method]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Importe">
              <Input inputMode="decimal" value={line.amount} onChange={(e) => update(index, { amount: e.target.value })} />
            </Field>
            {line.method === 'cash' ? (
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
              <Field label="Referencia (opcional)">
                <Input value={line.reference} onChange={(e) => update(index, { reference: e.target.value })} placeholder="Voucher, lote…" />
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

        <div className={styles.quick}>
          <Button
            variant="ghost"
            size="sm"
            icon={<Plus size={14} />}
            onClick={() =>
              setLines((current) => [
                ...current,
                { method: current.some((l) => l.method === 'card') ? 'transfer' : 'card', amount: Math.max(remaining, 0).toFixed(2), reference: '' },
              ])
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
        {receivedTooLow && <p className={styles.error}>El efectivo recibido no alcanza para el importe en efectivo.</p>}
        {duplicateCash && <p className={styles.error}>Usa una sola línea de efectivo.</p>}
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
