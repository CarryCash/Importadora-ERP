'use client';

import { useState } from 'react';
import { RotateCcw, ScanLine, Search, ShieldCheck } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, Skeleton } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import {
  posApi,
  type PosReason,
  type RefundMethod,
  type ReturnCondition,
  type ReturnLookup,
  type ReturnReceipt,
  type ReturnSearchRow,
} from '../pos-api';
import { PrintArea, PrintButton, ReturnView } from './Printable';
import styles from '../register.module.css';

/*
 * Devolución de un cliente en la caja (D38, ampliada en D53). Se busca la venta escaneando el código
 * del ticket o escribiendo su número; sin ticket, por cliente o fechas. Se eligen cantidades y el
 * estado de cada producto (sellado o abierto vuelve a la venta; dañado o defectuoso va a cuarentena),
 * el motivo del catálogo con detalle, y cómo se devuelve el dinero: efectivo, nota de crédito, bajar la
 * deuda o por el mismo medio del pago (reverso en tarjeta o transferencia al cliente, con referencia).
 * Cambio de producto (D60): la devolución deja un vale con vencimiento (al portador si la venta no tenía
 * cliente) que se usa como pago en la venta de lo que se lleva. Defectuoso va a la bodega de dañados.
 * Si el usuario no puede hacer devoluciones solo, la autoriza un supervisor con su usuario y clave.
 */

const CONDITIONS: Array<{ value: ReturnCondition; label: string }> = [
  { value: 'sealed', label: 'Sellado (vuelve a la venta)' },
  { value: 'opened', label: 'Abierto, buen estado (vuelve a la venta)' },
  { value: 'damaged', label: 'Dañado (a cuarentena)' },
  { value: 'defective', label: 'Defectuoso (a dañados, para reparar o reclamar)' },
];

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

export function ReturnDialog({
  canAuthorize,
  onClose,
  onExchange,
}: {
  canAuthorize: boolean;
  onClose: () => void;
  /** Cambio de producto (D60): la caja sigue con la venta nueva y aplica este vale al cobrar. */
  onExchange?: (voucherNumber: string) => void;
}) {
  const [number, setNumber] = useState('');
  const [sale, setSale] = useState<ReturnLookup | null>(null);
  // Búsqueda sin ticket (D53).
  const [noTicket, setNoTicket] = useState(false);
  const [query, setQuery] = useState({ q: '', from: '', to: '' });
  const [found, setFound] = useState<ReturnSearchRow[] | null>(null);
  const reasons = useApiQuery<PosReason[]>('/api/pos/reasons?kind=return');
  const [reasonId, setReasonId] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [conditions, setConditions] = useState<Record<string, ReturnCondition>>({});
  const [refund, setRefund] = useState({ reference: '', bank: '' });
  // Series que devuelve el cliente, por línea (D49).
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [method, setMethod] = useState<RefundMethod>('cash');
  const [reason, setReason] = useState('');
  const [supervisor, setSupervisor] = useState({ username: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string; voucher: string | null } | null>(null);

  async function find(saleNumber = number) {
    if (saleNumber.trim().length < 3) return;
    setBusy(true);
    setError(null);
    try {
      const found = await posApi.returnLookup(saleNumber.trim());
      setSale(found);
      setNumber(found.sale_number);
      setNoTicket(false);
      setQty({});
      setConditions({});
      setPicked({});
      setRefund({ reference: '', bank: '' });
      // Venta a crédito que aún se debe: lo normal es bajar la deuda (D47).
      setMethod(found.receivable_balance > 0 ? 'receivable' : 'cash');
    } catch (err) {
      setSale(null);
      setError(message(err, 'No se encontró la venta.'));
    } finally {
      setBusy(false);
    }
  }

  async function search() {
    setBusy(true);
    setError(null);
    try {
      setFound(await posApi.returnSearch({ q: query.q.trim() || undefined, from: query.from || undefined, to: query.to || undefined }));
    } catch (err) {
      setFound(null);
      setError(message(err, 'No se pudo buscar.'));
    } finally {
      setBusy(false);
    }
  }

  const chosen = (sale?.lines ?? [])
    .map((l) => ({ line: l, quantity: l.serials?.length ? (picked[l.sale_item_id] ?? []).length : Number(qty[l.sale_item_id] || 0) }))
    .filter((c) => c.quantity > 0);
  const tooMany = chosen.find((c) => !Number.isInteger(c.quantity) || c.quantity > c.line.returnable);
  // Estimado en pantalla; el backend calcula el importe exacto (sin centavos sueltos).
  const estimate = chosen.reduce((t, c) => t + c.line.unit_refund * c.quantity, 0);
  const needsSupervisor = !canAuthorize;
  const byMethod = sale?.refundable_by_method ?? { card: 0, transfer: 0 };
  const reasonOk = reasonId ? true : reason.trim().length >= 5;
  const refundOk =
    method === 'card' ? refund.reference.trim().length > 0 && estimate <= byMethod.card + 0.005
    : method === 'transfer' ? refund.reference.trim().length > 0 && refund.bank.trim().length > 0 && estimate <= byMethod.transfer + 0.005
    : true;
  const valid =
    Boolean(sale) && !sale?.blocked && chosen.length > 0 && !tooMany && reasonOk && refundOk &&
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
        ...(reasonId ? { reason_id: reasonId } : {}),
        reason: reason.trim(),
        ...(method === 'card' || method === 'transfer' ? { refund_reference: refund.reference.trim() } : {}),
        ...(method === 'transfer' ? { refund_bank: refund.bank.trim() } : {}),
        items: chosen.map((c) => ({
          sale_item_id: c.line.sale_item_id,
          quantity: c.quantity,
          condition: conditions[c.line.sale_item_id] ?? 'opened',
          ...(c.line.serials?.length ? { serials: picked[c.line.sale_item_id] ?? [] } : {}),
        })),
        ...(authorization_id ? { authorization_id } : {}),
      });
      setDone({ id: result.id, voucher: result.refund_method === 'exchange' ? result.credit_note?.credit_number ?? null : null });
    } catch (err) {
      setError(message(err, 'No se pudo registrar la devolución.'));
      setSupervisor((s) => ({ ...s, password: '' }));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    const voucher = done.voucher;
    return <ReturnReceiptDialog id={done.id} onClose={onClose} onUseVoucher={voucher && onExchange ? () => onExchange(voucher) : undefined} />;
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!busy}
      title="Devolución de cliente"
      description="Escanea el código del ticket o escribe el número de la venta."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button icon={<RotateCcw size={16} />} loading={busy && Boolean(sale)} disabled={!valid || busy} onClick={() => void submit()}>
            {method === 'cash' ? `Devolver ${formatMoney(estimate)} en efectivo`
              : method === 'receivable' ? `Bajar ${formatMoney(estimate)} de la deuda`
              : method === 'card' ? `Reversar ${formatMoney(estimate)} en la tarjeta`
              : method === 'transfer' ? `Transferir ${formatMoney(estimate)} al cliente`
              : `Emitir nota de crédito por ${formatMoney(estimate)}`}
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
          <Field label="N.º de venta (escanea el ticket)">
            <Input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="VTA-…" data-autofocus />
          </Field>
          <Button type="submit" variant="secondary" icon={<ScanLine size={16} />} loading={busy && !sale && !noTicket} disabled={number.trim().length < 3}>Buscar</Button>
          <Button type="button" variant="ghost" icon={<Search size={16} />} onClick={() => { setNoTicket((v) => !v); setFound(null); }}>
            {noTicket ? 'Ocultar búsqueda' : 'Sin ticket'}
          </Button>
        </form>

        {noTicket && (
          <div className={styles.deliveryBox}>
            <strong>Buscar sin ticket</strong>
            <form
              className={styles.deliveryFields}
              onSubmit={(event) => {
                event.preventDefault();
                void search();
              }}
            >
              <Field label="Cliente, cédula/RUC o parte del número"><Input value={query.q} onChange={(e) => setQuery((c) => ({ ...c, q: e.target.value }))} /></Field>
              <Field label="Desde"><Input type="date" value={query.from} onChange={(e) => setQuery((c) => ({ ...c, from: e.target.value }))} /></Field>
              <Field label="Hasta"><Input type="date" value={query.to} onChange={(e) => setQuery((c) => ({ ...c, to: e.target.value }))} /></Field>
              <Button type="submit" variant="secondary" loading={busy && noTicket} disabled={query.q.trim().length < 2 && !query.from}>Buscar ventas</Button>
            </form>
            {found && found.length === 0 && <p className={styles.note}>No hay ventas con esos datos.</p>}
            {found && found.length > 0 && (
              <ul className={styles.list}>
                {found.map((row) => (
                  <li key={row.id}>
                    <button type="button" className={styles.listItem} onClick={() => void find(row.sale_number)}>
                      <span><strong>{row.sale_number}</strong> · {row.customer_name ?? 'Consumidor final'}{row.customer_identification ? ` · ${row.customer_identification}` : ''}</span>
                      <span className={styles.note}>
                        {formatDateTime(row.created_at)} · {formatMoney(row.total_amount)}{row.returned_units > 0 ? ` · ${formatNumber(row.returned_units)} ya devueltas` : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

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
                      const q = l.serials?.length ? (picked[l.sale_item_id] ?? []).length : Number(qty[l.sale_item_id] || 0);
                      return (
                        <tr key={l.sale_item_id}>
                          <td>{l.product}<small>{l.sku}</small></td>
                          <td>{formatNumber(l.quantity)}{l.returned > 0 && <small>{formatNumber(l.returned)} ya devueltas</small>}</td>
                          <td>
                            {l.serials?.length ? (
                              <div className={styles.serialPick}>
                                {l.serials.map((serial) => (
                                  <label key={serial}>
                                    <input
                                      type="checkbox"
                                      checked={(picked[l.sale_item_id] ?? []).includes(serial)}
                                      onChange={(e) =>
                                        setPicked((c) => {
                                          const current = c[l.sale_item_id] ?? [];
                                          return { ...c, [l.sale_item_id]: e.target.checked ? [...current, serial] : current.filter((s) => s !== serial) };
                                        })
                                      }
                                    />
                                    {serial}
                                  </label>
                                ))}
                              </div>
                            ) : (
                            <Input
                              inputMode="numeric"
                              aria-label={`Unidades de ${l.product} que devuelve`}
                              disabled={l.returnable === 0}
                              value={qty[l.sale_item_id] ?? ''}
                              placeholder={l.returnable ? `0 – ${l.returnable}` : '—'}
                              onChange={(e) => setQty((c) => ({ ...c, [l.sale_item_id]: e.target.value.replace(/\D/g, '') }))}
                            />
                            )}
                          </td>
                          <td>
                            <Select aria-label={`Estado de ${l.product}`} disabled={l.returnable === 0} value={conditions[l.sale_item_id] ?? 'opened'} onChange={(e) => setConditions((c) => ({ ...c, [l.sale_item_id]: e.target.value as ReturnCondition }))}>
                              {CONDITIONS.map((c) => (
                                <option key={c.value} value={c.value}>{c.label}</option>
                              ))}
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
                  <Select value={method} onChange={(e) => setMethod(e.target.value as RefundMethod)}>
                    {sale.receivable_balance > 0 && <option value="receivable">Bajar de la deuda (se deben {formatMoney(sale.receivable_balance)})</option>}
                    <option value="exchange">Cambio de producto (vale para usar ahora o después)</option>
                    <option value="cash">Efectivo de esta caja</option>
                    <option value="credit_note" disabled={!sale.customer_id}>
                      Nota de crédito (saldo a favor){sale.customer_id ? '' : ' · necesita cliente'}
                    </option>
                    {byMethod.card > 0 && <option value="card">Reverso en la tarjeta (hasta {formatMoney(byMethod.card)})</option>}
                    {byMethod.transfer > 0 && <option value="transfer">Transferencia al cliente (hasta {formatMoney(byMethod.transfer)})</option>}
                  </Select>
                </Field>
                {(method === 'card' || method === 'transfer') && (
                  <div className={styles.deliveryFields}>
                    <Field label={method === 'card' ? 'Referencia del reverso en el datáfono' : 'N.º de la transferencia'} required>
                      <Input value={refund.reference} onChange={(e) => setRefund((r) => ({ ...r, reference: e.target.value.slice(0, 100) }))} />
                    </Field>
                    {method === 'transfer' && (
                      <Field label="Banco del cliente" required>
                        <Input value={refund.bank} onChange={(e) => setRefund((r) => ({ ...r, bank: e.target.value.slice(0, 80) }))} />
                      </Field>
                    )}
                  </div>
                )}
                {method === 'card' && estimate > byMethod.card + 0.005 && <p className={styles.error}>Por tarjeta se puede devolver hasta {formatMoney(byMethod.card)}.</p>}
                {method === 'transfer' && estimate > byMethod.transfer + 0.005 && <p className={styles.error}>Por transferencia se puede devolver hasta {formatMoney(byMethod.transfer)}.</p>}
                {sale.receivable_balance > 0 && method !== 'receivable' && estimate <= sale.receivable_balance + 0.005 && (
                  <p className={styles.error}>Esta venta fue a crédito y aún se debe: la devolución tiene que bajar la deuda.</p>
                )}
                {method === 'exchange' && (
                  <p className={styles.hint}>
                    Se emite un vale por {formatMoney(estimate)} que vence según la configuración de la caja
                    {sale.customer_id ? `; solo lo usa ${sale.customer_name ?? 'el cliente'}` : '; es al portador (la venta no tenía cliente)'}. No sale dinero de la caja.
                  </p>
                )}
                {method === 'credit_note' && sale.customer_credit_balance > 0 && (
                  <p className={styles.hint}>El cliente ya tiene {formatMoney(sale.customer_credit_balance)} a favor; se suma una nota nueva.</p>
                )}
                <div className={styles.deliveryFields}>
                  <Field label="Motivo" required>
                    <Select value={reasonId} onChange={(e) => setReasonId(e.target.value)}>
                      <option value="">Otro (escríbelo)</option>
                      {(reasons.data ?? []).map((r) => (
                        <option key={r.id} value={r.id}>{r.label}</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={reasonId ? 'Detalle (opcional)' : 'Explica el motivo'}>
                    <Input value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="Qué pasó con el producto" />
                  </Field>
                </div>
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
export function ReturnReceiptDialog({ id, onClose, onUseVoucher }: { id: string; onClose: () => void; onUseVoucher?: () => void }) {
  const receipt = useApiQuery<ReturnReceipt>(`/api/pos/returns/${id}`);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Devolución registrada"
      footer={
        <>
          {receipt.data && <PrintButton />}
          {onUseVoucher ? (
            <>
              <Button variant="secondary" onClick={onClose}>Usar después</Button>
              <Button onClick={onUseVoucher} data-autofocus>Elegir el producto nuevo</Button>
            </>
          ) : (
            <Button onClick={onClose} data-autofocus>Listo</Button>
          )}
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
