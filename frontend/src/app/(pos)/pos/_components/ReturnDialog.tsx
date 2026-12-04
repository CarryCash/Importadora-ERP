'use client';

import { useState } from 'react';
import { RotateCcw, Search, ShieldCheck } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, Skeleton } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { posApi, type ReturnLookup, type ReturnReceipt } from '../pos-api';
import { PrintArea, ReturnView } from './Printable';
import styles from '../register.module.css';

/*
 * Devolución de un cliente en la caja (D38). Se busca la venta por su número (está en el ticket),
 * se eligen cantidades y el estado de cada producto (bueno vuelve a la venta; dañado va a
 * cuarentena) y cómo se devuelve el dinero: efectivo de esta caja o nota de crédito (saldo a favor).
 * Si el usuario no puede anular ventas, la autoriza un supervisor con su usuario y clave.
 */

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

export function ReturnDialog({ canAuthorize, onClose }: { canAuthorize: boolean; onClose: () => void }) {
  const [number, setNumber] = useState('');
  const [sale, setSale] = useState<ReturnLookup | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [damaged, setDamaged] = useState<Record<string, boolean>>({});
  const [method, setMethod] = useState<'cash' | 'credit_note'>('cash');
  const [reason, setReason] = useState('');
  const [supervisor, setSupervisor] = useState({ username: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  async function find() {
    if (number.trim().length < 3) return;
    setBusy(true);
    setError(null);
    try {
      const found = await posApi.returnLookup(number.trim());
      setSale(found);
      setQty({});
      setDamaged({});
      setMethod('cash');
    } catch (err) {
      setSale(null);
      setError(message(err, 'No se encontró la venta.'));
    } finally {
      setBusy(false);
    }
  }

  const chosen = (sale?.lines ?? [])
    .map((l) => ({ line: l, quantity: Number(qty[l.sale_item_id] || 0) }))
    .filter((c) => c.quantity > 0);
  const tooMany = chosen.find((c) => !Number.isInteger(c.quantity) || c.quantity > c.line.returnable);
  // Estimado en pantalla; el backend calcula el importe exacto (sin centavos sueltos).
  const estimate = chosen.reduce((t, c) => t + c.line.unit_refund * c.quantity, 0);
  const needsSupervisor = !canAuthorize;
  const valid =
    Boolean(sale) && !sale?.blocked && chosen.length > 0 && !tooMany && reason.trim().length >= 5 &&
    (!needsSupervisor || (supervisor.username.trim() && supervisor.password));

  async function submit() {
    if (!sale || !valid) return;
    setBusy(true);
    setError(null);
    try {
      let authorization_id: string | undefined;
      if (needsSupervisor) {
        const auth = await posApi.authorize({ username: supervisor.username.trim(), password: supervisor.password, action: 'return' });
        authorization_id = auth.authorization_id;
      }
      const result = await posApi.createReturn({
        sale_id: sale.id,
        refund_method: method,
        reason: reason.trim(),
        items: chosen.map((c) => ({ sale_item_id: c.line.sale_item_id, quantity: c.quantity, condition: damaged[c.line.sale_item_id] ? 'damaged' : 'good' })),
        ...(authorization_id ? { authorization_id } : {}),
      });
      setDone(result.id);
    } catch (err) {
      setError(message(err, 'No se pudo registrar la devolución.'));
      setSupervisor((s) => ({ ...s, password: '' }));
    } finally {
      setBusy(false);
    }
  }

  if (done) return <ReturnReceiptDialog id={done} onClose={onClose} />;

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!busy}
      title="Devolución de cliente"
      description="Busca la venta con el número del ticket."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button icon={<RotateCcw size={16} />} loading={busy && Boolean(sale)} disabled={!valid || busy} onClick={() => void submit()}>
            {method === 'cash' ? `Devolver ${formatMoney(estimate)} en efectivo` : `Emitir nota de crédito por ${formatMoney(estimate)}`}
          </Button>
        </>
      }
    >
      <div className={styles.stack}>
        <form
          className={styles.returnSearch}
          onSubmit={(event) => {
            event.preventDefault();
            void find();
          }}
        >
          <Field label="N.º de venta">
            <Input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="VTA-…" data-autofocus />
          </Field>
          <Button type="submit" variant="secondary" icon={<Search size={16} />} loading={busy && !sale} disabled={number.trim().length < 3}>Buscar</Button>
        </form>

        {sale && (
          <>
            <div className={styles.rows}>
              <div className={styles.row}><span>Venta {sale.sale_number}</span><span>{formatDateTime(sale.created_at)}</span></div>
              <div className={styles.row}><span>Cliente</span><span>{sale.customer_name ?? 'Consumidor final'}{sale.customer_identification ? ` · ${sale.customer_identification}` : ''}</span></div>
              <div className={styles.row}><span>Total de la venta</span><span>{formatMoney(sale.total_amount)}</span></div>
            </div>
            {sale.blocked ? (
              <p className={styles.error} role="alert">{sale.blocked}</p>
            ) : (
              <>
                <table className={styles.returnTable}>
                  <thead><tr><th>Producto</th><th>Vendido</th><th>Devuelve</th><th>Estado</th><th>Reembolso</th></tr></thead>
                  <tbody>
                    {sale.lines.map((l) => {
                      const q = Number(qty[l.sale_item_id] || 0);
                      return (
                        <tr key={l.sale_item_id}>
                          <td>{l.product}<small>{l.sku}</small></td>
                          <td>{formatNumber(l.quantity)}{l.returned > 0 && <small>{formatNumber(l.returned)} ya devueltas</small>}</td>
                          <td>
                            <Input
                              inputMode="numeric"
                              aria-label={`Unidades de ${l.product} que devuelve`}
                              disabled={l.returnable === 0}
                              value={qty[l.sale_item_id] ?? ''}
                              placeholder={l.returnable ? `0 – ${l.returnable}` : '—'}
                              onChange={(e) => setQty((c) => ({ ...c, [l.sale_item_id]: e.target.value.replace(/\D/g, '') }))}
                            />
                          </td>
                          <td>
                            <Select aria-label={`Estado de ${l.product}`} disabled={l.returnable === 0} value={damaged[l.sale_item_id] ? 'damaged' : 'good'} onChange={(e) => setDamaged((c) => ({ ...c, [l.sale_item_id]: e.target.value === 'damaged' }))}>
                              <option value="good">Buen estado (vuelve a la venta)</option>
                              <option value="damaged">Dañado (a cuarentena)</option>
                            </Select>
                          </td>
                          <td>{q > 0 ? formatMoney(l.unit_refund * q) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {tooMany && <p className={styles.error}>De {tooMany.line.product} solo quedan {tooMany.line.returnable} por devolver.</p>}

                <Field label="¿Cómo se devuelve el dinero?">
                  <Select value={method} onChange={(e) => setMethod(e.target.value as 'cash' | 'credit_note')}>
                    <option value="cash">Efectivo de esta caja</option>
                    <option value="credit_note" disabled={!sale.customer_id}>
                      Nota de crédito (saldo a favor){sale.customer_id ? '' : ' · necesita cliente'}
                    </option>
                  </Select>
                </Field>
                {method === 'credit_note' && sale.customer_credit_balance > 0 && (
                  <p className={styles.hint}>El cliente ya tiene {formatMoney(sale.customer_credit_balance)} a favor; se suma una nota nueva.</p>
                )}
                <Field label="Motivo" required>
                  <Input value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="No le quedó, llegó roto, cambio de opinión…" />
                </Field>
                {needsSupervisor && (
                  <div className={styles.deliveryBox}>
                    <strong><ShieldCheck size={14} aria-hidden="true" /> Autoriza un supervisor</strong>
                    <div className={styles.deliveryFields}>
                      <Field label="Usuario del supervisor"><Input autoComplete="off" value={supervisor.username} onChange={(e) => setSupervisor((s) => ({ ...s, username: e.target.value }))} /></Field>
                      <Field label="Clave"><Input type="password" autoComplete="off" value={supervisor.password} onChange={(e) => setSupervisor((s) => ({ ...s, password: e.target.value }))} /></Field>
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

/** Comprobante de la devolución, para imprimir y que firme el cliente. */
export function ReturnReceiptDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const receipt = useApiQuery<ReturnReceipt>(`/api/pos/returns/${id}`);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Devolución registrada"
      footer={
        <>
          {receipt.data && <Button variant="secondary" onClick={() => window.print()}>Imprimir</Button>}
          <Button onClick={onClose} data-autofocus>Listo</Button>
        </>
      }
    >
      {receipt.loading && <Skeleton height={240} />}
      {receipt.error && <p className={styles.error}>{receipt.error.message}</p>}
      {receipt.data && (
        <>
          <ReturnView receipt={receipt.data} />
          <PrintArea>
            <ReturnView receipt={receipt.data} />
          </PrintArea>
        </>
      )}
    </Dialog>
  );
}
