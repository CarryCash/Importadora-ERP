'use client';

import { useRef, useState } from 'react';
import { Paperclip, X } from 'lucide-react';
import { Field, Input, Select } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { getSessionToken } from '@/lib/api/session';
import type { PaymentMethod } from '../pos-api';
import styles from '../register.module.css';

/*
 * Datos de cada pago (D52). La caja registra la operación, no la procesa: de la tarjeta solo se piden
 * marca, últimos 4 dígitos, autorización, lote y datáfono; nunca el número completo.
 */

export interface PaymentDetailsInput {
  reference: string;
  bank_name: string;
  card_brand: string;
  card_last4: string;
  authorization_code: string;
  card_batch: string;
  card_terminal: string;
  attachment_id: string | null;
  attachment_name: string | null;
}

export const emptyDetails = (): PaymentDetailsInput => ({
  reference: '',
  bank_name: '',
  card_brand: '',
  card_last4: '',
  authorization_code: '',
  card_batch: '',
  card_terminal: '',
  attachment_id: null,
  attachment_name: null,
});

export const CARD_BRANDS = ['Visa', 'Mastercard', 'Diners', 'American Express', 'Discover', 'Otra'];
export const BANKS = ['Banco Pichincha', 'Banco Guayaquil', 'Banco del Pacífico', 'Produbanco', 'Banco Bolivariano', 'Banco Internacional', 'Banco del Austro', 'Banco de Machala', 'Banco Solidario', 'JEP', 'Otro'];

const PAN = /^\d{13,19}$/;
const looksLikePan = (value: string) => PAN.test(value.replace(/[\s-]/g, ''));

/** Lo que falta para registrar el pago (null = completo). Mismas reglas que el backend. */
export function detailsProblem(kind: PaymentMethod, d: PaymentDetailsInput, requiresReference = false): string | null {
  if ([d.reference, d.authorization_code, d.card_batch, d.card_terminal, d.bank_name].some(looksLikePan)) {
    return 'No escribas el número completo de la tarjeta: solo los últimos 4 dígitos y la autorización del voucher.';
  }
  if (kind === 'card') {
    if (d.card_last4.trim() && !/^\d{4}$/.test(d.card_last4.trim())) return 'De la tarjeta solo van los últimos 4 dígitos.';
    if (!d.authorization_code.trim() && !d.reference.trim()) return 'Escribe el número de autorización del voucher.';
  }
  if (kind === 'transfer' || kind === 'deposit') {
    if (!d.bank_name.trim()) return 'Indica el banco.';
    if (!d.reference.trim()) return `Escribe el número de ${kind === 'deposit' ? 'depósito' : 'la transferencia'}.`;
  }
  if (kind === 'cheque' && !d.reference.trim()) return 'Escribe el número del cheque.';
  if (requiresReference && !d.reference.trim() && !d.authorization_code.trim()) return 'Esta forma de pago requiere una referencia.';
  return null;
}

/** Campos que se envían al backend (solo los que aplican al tipo de pago). */
export function detailsPayload(kind: PaymentMethod, d: PaymentDetailsInput) {
  const out: Record<string, string> = {};
  const put = (key: string, value: string) => {
    if (value.trim()) out[key] = value.trim();
  };
  put('reference', d.reference);
  if (kind === 'card') {
    put('card_brand', d.card_brand);
    put('card_last4', d.card_last4);
    put('authorization_code', d.authorization_code);
    put('card_batch', d.card_batch);
    put('card_terminal', d.card_terminal);
  } else if (kind !== 'cash' && kind !== 'credit_note') {
    put('bank_name', d.bank_name);
  }
  if (d.attachment_id && kind !== 'cash' && kind !== 'credit_note') out.attachment_id = d.attachment_id;
  return out;
}

/** Foto o PDF del comprobante, subido a la caja (máx. 5 MB). */
export function AttachmentPicker({
  value,
  name,
  onChange,
  label = 'Comprobante (foto o PDF)',
}: {
  value: string | null;
  name: string | null;
  onChange: (id: string | null, name: string | null) => void;
  label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    if (file.size > 5 * 1024 * 1024) {
      setError('El archivo pesa más de 5 MB.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const saved = await api.post<{ id: string; file_name: string }>('/api/pos/attachments', form);
      onChange(saved.id, saved.file_name);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo subir el comprobante.');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  return (
    <Field label={label} error={error ?? undefined}>
      <div className={styles.quick}>
        {value ? (
          <span className={styles.attachment}>
            <Paperclip size={14} aria-hidden="true" /> {name ?? 'Comprobante'}
            <button type="button" className={styles.iconButton} aria-label="Quitar comprobante" onClick={() => onChange(null, null)}>
              <X size={14} />
            </button>
          </span>
        ) : (
          <button type="button" className={styles.linkButton} disabled={busy} onClick={() => input.current?.click()}>
            <Paperclip size={14} aria-hidden="true" /> {busy ? 'Subiendo…' : 'Adjuntar'}
          </button>
        )}
        <input
          ref={input}
          type="file"
          hidden
          accept="image/jpeg,image/png,image/webp,image/heic,application/pdf"

          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
      </div>
    </Field>
  );
}

/** Abre un comprobante (descarga autenticada como blob). */
export async function openAttachment(id: string) {
  const response = await fetch(`/api/pos/attachments/${id}`, { headers: { Authorization: `Bearer ${getSessionToken() ?? ''}` } });
  if (!response.ok) throw new Error('No se pudo abrir el comprobante.');
  window.open(URL.createObjectURL(await response.blob()), '_blank', 'noopener');
}

/** Campos según el tipo de pago: banco y referencia, o los datos del voucher de tarjeta. */
export function PaymentDetailsFields({
  kind,
  requiresReference = false,
  value,
  onChange,
}: {
  kind: PaymentMethod;
  requiresReference?: boolean;
  value: PaymentDetailsInput;
  onChange: (patch: Partial<PaymentDetailsInput>) => void;
}) {
  if (kind === 'cash' || kind === 'credit_note') return null;
  if (kind === 'card') {
    return (
      <div className={styles.detailsGrid}>
        <Field label="Marca">
          <Select value={value.card_brand} onChange={(e) => onChange({ card_brand: e.target.value })}>
            <option value="">—</option>
            {CARD_BRANDS.map((b) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </Select>
        </Field>
        <Field label="Últimos 4 dígitos">
          <Input inputMode="numeric" maxLength={4} autoComplete="off" value={value.card_last4} onChange={(e) => onChange({ card_last4: e.target.value.replace(/\D/g, '').slice(0, 4) })} />
        </Field>
        <Field label="Autorización" required>
          <Input autoComplete="off" value={value.authorization_code} onChange={(e) => onChange({ authorization_code: e.target.value.slice(0, 30) })} />
        </Field>
        <Field label="Lote">
          <Input autoComplete="off" value={value.card_batch} onChange={(e) => onChange({ card_batch: e.target.value.slice(0, 30) })} />
        </Field>
        <Field label="Datáfono">
          <Input autoComplete="off" value={value.card_terminal} onChange={(e) => onChange({ card_terminal: e.target.value.slice(0, 40) })} placeholder="Ej.: Datafast 1" />
        </Field>
      </div>
    );
  }
  const bank = kind === 'transfer' || kind === 'deposit' || kind === 'cheque' || kind === 'mobile_payment';
  const refLabel = kind === 'deposit' ? 'N.º de depósito' : kind === 'transfer' ? 'N.º de transferencia' : kind === 'cheque' ? 'N.º de cheque' : 'Referencia';
  const refRequired = kind === 'transfer' || kind === 'deposit' || kind === 'cheque' || requiresReference;
  return (
    <div className={styles.detailsGrid}>
      {bank && (
        <Field label="Banco" required={kind === 'transfer' || kind === 'deposit'}>
          <Input list="pos-banks" autoComplete="off" value={value.bank_name} onChange={(e) => onChange({ bank_name: e.target.value.slice(0, 80) })} />
        </Field>
      )}
      <datalist id="pos-banks">
        {BANKS.map((b) => (
          <option key={b} value={b} />
        ))}
      </datalist>
      <Field label={refRequired ? refLabel : `${refLabel} (opcional)`} required={refRequired}>
        <Input autoComplete="off" value={value.reference} onChange={(e) => onChange({ reference: e.target.value.slice(0, 100) })} />
      </Field>
      <AttachmentPicker value={value.attachment_id} name={value.attachment_name} onChange={(id, name) => onChange({ attachment_id: id, attachment_name: name })} />
    </div>
  );
}
