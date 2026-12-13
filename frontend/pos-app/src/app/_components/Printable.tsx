'use client';

import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { CONDITION_LABELS, DENOMINATIONS, MOVEMENT_LABELS, PAYMENT_LABELS, type AdvanceReceipt, type PaymentMethod, type ReturnReceipt, type SessionReport, type Ticket } from '../pos-api';
import { useState } from 'react';
import { Printer } from 'lucide-react';
import { Button, useFeedback } from '@/components/ui';
import { smartPrint } from '../hardware';
import { Barcode } from './Barcode';
import styles from '../register.module.css';

/*
 * Ticket interno y reportes X/Z con formato de impresora térmica de 80 mm.
 * Se muestran en pantalla y, al imprimir, solo se imprime el contenido de
 * <PrintArea> (ver @media print en register.module.css).
 */


const AUTH_LABELS: Record<string, string> = { discount: 'Descuento', price: 'Precio cambiado', below_cost: 'Bajo costo', credit: 'Crédito', inactive: 'Producto inactivo', return: 'Devolución', payout: 'Pago autorizado', difference: 'Diferencia de cierre', void: 'Anulación' };

const REFUND_LABELS: Record<string, string> = { cash: 'Efectivo', credit_note: 'Nota de crédito', receivable: 'Baja de la deuda', card: 'Reverso en tarjeta', transfer: 'Transferencia', exchange: 'Vale de cambio' };

/** Leyenda de los documentos de la caja (D52): son internos, la factura la emite el SRI. */
export const INTERNAL_NOTICE = 'Documento interno — no es comprobante tributario';

const methodLabel = (method: PaymentMethod) => PAYMENT_LABELS[method] ?? method;
const minus = (value: number) => (value > 0 ? `−${formatMoney(value)}` : formatMoney(0));

/** Datos de la operación de un pago, en una línea: banco y n.º, o marca ****1234 aut. 123 lote 4. */
export function paymentDetailText(p: { reference?: string | null; bank_name?: string | null; card_brand?: string | null; card_last4?: string | null; authorization_code?: string | null; card_batch?: string | null }) {
  return [
    p.bank_name,
    p.card_brand,
    p.card_last4 ? `****${p.card_last4}` : null,
    p.authorization_code ? `aut. ${p.authorization_code}` : null,
    p.card_batch ? `lote ${p.card_batch}` : null,
    p.reference ? `ref. ${p.reference}` : null,
  ].filter(Boolean).join(' · ');
}
/**
 * Zona que se imprime. D56: papel de 58 u 80 mm (según la caja) y copias del ticket (cada una en
 * su propia hoja del rollo).
 */
export function PrintArea({ children, paperWidth = 80, copies = 1 }: { children: React.ReactNode; paperWidth?: 58 | 80; copies?: number }) {
  const narrow = paperWidth === 58;
  return (
    <div className={[styles.printArea, narrow && styles.printArea58].filter(Boolean).join(' ')} data-copies={Math.min(Math.max(copies, 1), 3)} data-paper={paperWidth}>
      {narrow && <style>{'@media print { @page { size: 58mm auto; margin: 2mm; } }'}</style>}
      {Array.from({ length: Math.min(Math.max(copies, 1), 3) }, (_, i) => (
        <div key={i} className={i > 0 ? styles.printCopy : undefined}>
          {children}
        </div>
      ))}
    </div>
  );
}

/**
 * Botón Imprimir (D62): directo a la ticketera por el agente de la caja; sin agente, con el cuadro
 * de impresión del navegador.
 */
export function PrintButton({ label = 'Imprimir' }: { label?: string }) {
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="secondary"
      icon={<Printer size={16} />}
      loading={busy}
      onClick={async () => {
        setBusy(true);
        const result = await smartPrint();
        setBusy(false);
        if (result.error) toast(`${result.error} Se imprimió por el navegador.`, 'error');
      }}
    >
      {label}
    </Button>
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

export function TicketView({ ticket }: { ticket: Ticket }) {
  return (
    <article className={styles.ticket} aria-label={`Ticket ${ticket.sale_number}`}>
      <div className={styles.ticketCenter}>
        <div className={styles.ticketStrong}>{ticket.company_trade_name || ticket.company_legal_name}</div>
        {ticket.company_tax_id && <div>RUC {ticket.company_tax_id}</div>}
        <div>{[ticket.branch_name, ticket.branch_address, ticket.branch_city].filter(Boolean).join(' · ')}</div>
      </div>
      <hr className={styles.ticketRule} />
      <Row label="Venta" value={ticket.sale_number} strong />
      {ticket.sri_authorization_number ? (
        <>
          {ticket.sri_document_number && <Row label="Factura SRI" value={ticket.sri_document_number} strong />}
          <Row label="Ambiente" value={ticket.sri_environment === '2' ? 'Producción' : 'Pruebas'} />
          {ticket.sri_authorized_at && <Row label="Autorizado" value={formatDateTime(ticket.sri_authorized_at)} />}
          <div>Autorización SRI:</div>
          <div style={{ fontSize: 10, wordBreak: 'break-all' }}>{ticket.sri_authorization_number}</div>
          {ticket.sri_access_key && ticket.sri_access_key !== ticket.sri_authorization_number && (
            <>
              <div>Clave de acceso:</div>
              <div style={{ fontSize: 10, wordBreak: 'break-all' }}>{ticket.sri_access_key}</div>
            </>
          )}
        </>
      ) : (
        ticket.invoice_internal_number && <Row label="Ref. interna" value={ticket.invoice_internal_number} />
      )}
      {ticket.offline_number && <Row label="Vendida sin conexión" value={ticket.offline_number} />}
      <Row label="Fecha" value={formatDateTime(ticket.created_at)} />
      <Row label="Caja" value={ticket.terminal_code} />
      <Row label="Cajero" value={ticket.cashier_name ?? ''} />
      {ticket.cashier_email && <Row label="Correo" value={ticket.cashier_email} />}
      {ticket.seller_name && ticket.seller_name !== ticket.cashier_name && <Row label="Vendedor" value={ticket.seller_name} />}
      {ticket.quote_number && <Row label="Cotización" value={ticket.quote_number} />}
      <Row label="Cliente" value={ticket.customer_name} />
      {ticket.customer_identification && <Row label="Identificación" value={ticket.customer_identification} />}
      {ticket.customer_address && !ticket.delivery_required && <Row label="Dirección" value={ticket.customer_address} />}
      {ticket.delivery_required && (
        <>
          <Row label="Para entregar" value={[ticket.delivery_address, ticket.delivery_city].filter(Boolean).join(', ')} strong />
          {ticket.delivery_phone && <Row label="Contacto" value={ticket.delivery_phone} />}
          {ticket.delivery_notes && <Row label="Indicaciones" value={ticket.delivery_notes} />}
        </>
      )}
      <hr className={styles.ticketRule} />
      {ticket.items.map((item, index) => (
        <div key={index} className={styles.ticketItem}>
          <span>{item.product_name}</span>
          <div className={styles.ticketRow}>
            <span>
              {item.unit_code_snapshot && (item.input_quantity !== item.quantity || item.allows_decimals)
                ? `${formatNumber(item.input_quantity)} ${item.unit_code_snapshot}${item.input_quantity !== item.quantity ? ` (${formatNumber(item.quantity)} u)` : ''}`
                : formatNumber(item.quantity)}{' '}
              × {formatMoney(item.unit_price)}
              {item.discount > 0 ? ` −${formatNumber(item.discount)}%` : ''} · IVA {formatNumber(item.tax_rate)}%
            </span>
            <span>{formatMoney(item.total_amount)}</span>
          </div>
          {item.price_source && item.list_price && item.list_price > item.unit_price && (
            <span>  {item.price_source} · antes {formatMoney(item.list_price)}</span>
          )}
          {item.serials && <span>  Serie: {item.serials}</span>}
          {item.warranty_until && <span>  Garantía hasta {formatDate(item.warranty_until)}</span>}
          {item.other_warehouse && <span>  Sale de {item.other_warehouse}</span>}
          {item.pending_stock && <span>  Pendiente de entrega (sin stock al vender)</span>}
          {item.line_note && <span>  {item.line_note}</span>}
        </div>
      ))}
      <hr className={styles.ticketRule} />
      <Row label="Subtotal" value={formatMoney(ticket.subtotal)} />
      {ticket.discount > 0 && <Row label="Descuento" value={`−${formatMoney(ticket.discount)}`} />}
      {(ticket.promotions ?? []).map((p, index) => (
        <Row key={index} label={`  ${p.kind === 'combo' ? `Combo ${p.name}${p.times > 1 ? ` ×${p.times}` : ''}` : p.name}`} value={`ahorra ${formatMoney(p.amount)}`} />
      ))}
      <Row label="IVA" value={formatMoney(ticket.tax)} />
      <Row label="TOTAL" value={formatMoney(ticket.total_amount)} strong />
      <hr className={styles.ticketRule} />
      {ticket.payments.map((payment, index) => (
        <div key={index}>
          <Row label={payment.method_name ?? PAYMENT_LABELS[payment.method] ?? payment.method} value={formatMoney(payment.amount)} />
          {payment.tendered_amount !== null && <Row label="  Recibido" value={formatMoney(payment.tendered_amount)} />}
          {paymentDetailText(payment) && <div>  {paymentDetailText(payment)}</div>}
        </div>
      ))}
      {ticket.credit && ticket.credit.status !== 'void' && (
        <>
          <Row label="A CRÉDITO" value={formatMoney(ticket.credit.amount)} strong />
          <Row label="  Vence" value={formatDate(ticket.credit.due_date)} />
        </>
      )}
      {ticket.change_given > 0 && <Row label="VUELTO" value={formatMoney(ticket.change_given)} strong />}
      {ticket.status === 'cancelled' && (
        <>
          <hr className={styles.ticketRule} />
          <div className={`${styles.ticketCenter} ${styles.ticketStrong}`}>VENTA ANULADA</div>
          {ticket.void_reason && <div className={styles.ticketCenter}>Motivo: {ticket.void_reason}</div>}
          {ticket.voided_at && <Row label="Fecha" value={formatDateTime(ticket.voided_at)} />}
          {ticket.void_requested_by_name && <Row label="Solicitó" value={ticket.void_requested_by_name} />}
          {ticket.voided_by_name && <Row label="Aprobó" value={ticket.voided_by_name} />}
          {ticket.card_reversal_reference && <Row label="Reverso tarjeta" value={ticket.card_reversal_reference} />}
        </>
      )}
      <hr className={styles.ticketRule} />
      <Barcode value={ticket.sale_number} />
      <div className={styles.ticketCenter}>{ticket.sale_number}</div>
      <div className={styles.ticketCenter}>
        {ticket.sri_authorization_number ? 'Comprobante electrónico autorizado por el SRI' : INTERNAL_NOTICE}
      </div>
    </article>
  );
}

export function ReportView({ report }: { report: SessionReport }) {
  const { session, sales, cash } = report;
  const has = (value: number | undefined) => (value ?? 0) > 0;
  const manual = report.movements.filter((m) => !m.source || m.source === 'manual');
  return (
    <article className={styles.ticket} aria-label={`Reporte ${report.report_type}`}>
      <div className={styles.ticketCenter}>
        <div className={styles.ticketStrong}>
          {report.report_type === 'Z' ? `REPORTE Z N.º ${session.z_number}` : 'REPORTE X (parcial)'}
        </div>
        <div>
          {session.terminal_code} · {session.branch_name}
        </div>
        <div>{INTERNAL_NOTICE}</div>
      </div>
      <hr className={styles.ticketRule} />
      <Row label="Cajero" value={session.cashier_name ?? ''} />
      <Row label="Apertura" value={formatDateTime(session.opened_at)} />
      {session.closed_at && <Row label="Cierre" value={formatDateTime(session.closed_at)} />}
      {session.closed_by_name && <Row label="Cerró" value={`${session.closed_by_name}${session.forced_close ? ' (forzado)' : ''}`} />}
      {report.handover?.handover_from_name && <Row label="Recibió la caja de" value={`${report.handover.handover_from_name} (${formatMoney(report.handover.handover_from_amount ?? 0)})`} />}
      {report.handover?.handover_to_name && <Row label="Entregó la caja a" value={report.handover.handover_to_name} />}
      <hr className={styles.ticketRule} />
      <Row label={`Ventas (${sales.count})`} value={formatMoney(sales.total)} strong />
      {sales.voided_count > 0 && <Row label={`Anuladas (${sales.voided_count})`} value={formatMoney(sales.voided_total)} />}
      {report.payments_by_method.map((p) => (
        <Row key={p.method} label={`  ${methodLabel(p.method)} (${p.count})`} value={formatMoney(p.amount)} />
      ))}
      {(report.collections_by_method?.length ?? 0) > 0 && (
        <>
          <Row label="Cobros de deudas" value={formatMoney(report.collections_by_method!.reduce((s, p) => s + p.amount, 0))} strong />
          {report.collections_by_method!.map((p) => <Row key={p.method} label={`  ${methodLabel(p.method)} (${p.count})`} value={formatMoney(p.amount)} />)}
        </>
      )}
      {(report.advances_by_method?.length ?? 0) > 0 && (
        <>
          <Row label="Anticipos recibidos" value={formatMoney(report.advances_by_method!.reduce((s, p) => s + p.amount, 0))} strong />
          {report.advances_by_method!.map((p) => <Row key={p.method} label={`  ${methodLabel(p.method)} (${p.count})`} value={formatMoney(p.amount)} />)}
        </>
      )}
      {(report.repairs_by_method?.length ?? 0) > 0 && (
        <>
          <Row label="Cobros de servicio técnico" value={formatMoney(report.repairs_by_method!.reduce((s, p) => s + p.amount, 0))} strong />
          {report.repairs_by_method!.map((p) => <Row key={p.method} label={`  ${methodLabel(p.method)} (${p.count})`} value={formatMoney(p.amount)} />)}
        </>
      )}
      {has(report.returns?.count) && <Row label={`Devoluciones (${report.returns!.count})`} value={formatMoney(report.returns!.total)} />}
      {(report.methods ?? []).some((m) => m.operations > 0 || m.expected !== 0) && (
        <>
          <hr className={styles.ticketRule} />
          <div className={styles.ticketStrong}>OTRAS FORMAS DE PAGO</div>
          {report.methods!
            .filter((m) => m.operations > 0 || m.expected !== 0)
            .map((m) => (
              <div key={m.payment_method_id}>
                <Row label={`${m.name} (${m.operations})`} value={formatMoney(m.expected)} strong />
                {m.declared !== null && (
                  <Row
                    label={`  Declarado${m.difference ? (m.difference > 0 ? ' · sobra' : ' · falta') : ' · cuadra'}`}
                    value={m.difference ? `${formatMoney(m.declared)} (${formatMoney(Math.abs(m.difference))})` : formatMoney(m.declared)}
                  />
                )}
                {m.commission > 0 && <Row label="  Comisión" value={minus(m.commission)} />}
                <Row label={`  Neto a ${m.account_name ?? 'cuenta sin asignar'}`} value={formatMoney(m.net)} />
              </div>
            ))}
        </>
      )}
      {has(report.discounts?.sales) && <Row label={`Descuentos (${report.discounts!.sales} ventas)`} value={formatMoney(report.discounts!.total)} />}
      <hr className={styles.ticketRule} />
      <div className={styles.ticketStrong}>EFECTIVO</div>
      <Row label="Fondo inicial" value={formatMoney(cash.opening_float)} />
      <Row label="+ Ventas en efectivo" value={formatMoney(cash.cash_sales)} />
      {cash.collections !== undefined ? (
        <>
          {has(cash.collections) && <Row label="+ Cobros de deudas" value={formatMoney(cash.collections!)} />}
          {has(cash.advances) && <Row label="+ Anticipos" value={formatMoney(cash.advances!)} />}
          {has(cash.repairs) && <Row label="+ Servicio técnico" value={formatMoney(cash.repairs!)} />}
          {has(cash.other_in) && <Row label="+ Ingresos" value={formatMoney(cash.other_in!)} />}
          {has(cash.refunds) && <Row label="− Devoluciones" value={minus(cash.refunds!)} />}
          {has(cash.other_out) && <Row label="− Egresos" value={minus(cash.other_out!)} />}
          {has(cash.withdrawals) && <Row label="− Retiros parciales" value={minus(cash.withdrawals!)} />}
          {has(cash.expenses) && <Row label="− Gastos menores" value={minus(cash.expenses!)} />}
          {has(cash.payouts) && <Row label="− Pagos autorizados" value={minus(cash.payouts!)} />}
        </>
      ) : (
        <>
          <Row label="Ingresos" value={formatMoney(cash.cash_in)} />
          <Row label="Egresos" value={minus(cash.cash_out)} />
        </>
      )}
      <Row label="Efectivo esperado" value={formatMoney(cash.expected)} strong />
      {cash.counted !== null && (
        <>
          <Row label="Efectivo contado" value={formatMoney(cash.counted)} strong />
          <Row label={cash.difference === 0 ? 'Diferencia' : (cash.difference ?? 0) > 0 ? 'Sobrante' : 'Faltante'} value={formatMoney(Math.abs(cash.difference ?? 0))} strong />
          {report.difference_reason && <div>Justificación: {report.difference_reason}</div>}
          {report.handover?.difference_approved_by_name && <Row label="Aprobó la diferencia" value={report.handover.difference_approved_by_name} />}
        </>
      )}
      {manual.length > 0 && (
        <>
          <hr className={styles.ticketRule} />
          <div className={styles.ticketStrong}>MOVIMIENTOS</div>
          {manual.map((m) => (
            <div key={m.id}>
              <Row
                label={`${MOVEMENT_LABELS[m.movement_type] ?? m.movement_type}: ${m.reason}`}
                value={`${m.movement_type === 'cash_in' ? '' : '−'}${formatMoney(m.amount)}`}
              />
              <div>
                {'  '}
                {[formatDateTime(m.created_at), m.created_by_name, m.authorized_by_name ? `autorizó ${m.authorized_by_name}` : null, m.reference ? `ref. ${m.reference}` : null, m.attachment_id ? 'con comprobante' : null]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
          ))}
        </>
      )}
      {(report.counts?.length ?? 0) > 0 && (
        <>
          <hr className={styles.ticketRule} />
          <div className={styles.ticketStrong}>ARQUEOS PARCIALES</div>
          {report.counts!.map((c) => (
            <Row key={c.id} label={`${formatDateTime(c.created_at)} · ${c.created_by_name ?? ''}`} value={`${formatMoney(c.counted_cash)} (${c.difference === 0 ? 'cuadra' : c.difference > 0 ? `+${formatMoney(c.difference)}` : `−${formatMoney(-c.difference)}`})`} />
          ))}
        </>
      )}
      {(report.incidents?.length ?? 0) > 0 && (
        <>
          <hr className={styles.ticketRule} />
          <div className={styles.ticketStrong}>INCIDENCIAS</div>
          {report.incidents!.map((i) => (
            <div key={i.id}>{formatDateTime(i.created_at)} · {i.created_by_name}: {i.description}</div>
          ))}
        </>
      )}
      {(report.voided_sales?.length ?? 0) > 0 && (
        <>
          <hr className={styles.ticketRule} />
          <div className={styles.ticketStrong}>VENTAS ANULADAS</div>
          {report.voided_sales!.map((v) => (
            <Row key={v.sale_number} label={`${v.sale_number}${v.void_reason ? ` · ${v.void_reason}` : ''}`} value={formatMoney(v.total)} />
          ))}
        </>
      )}
      {(report.authorizations?.length ?? 0) > 0 && (
        <>
          <hr className={styles.ticketRule} />
          <Row label="Autorizaciones de supervisor" value={String(report.authorizations!.length)} strong />
          {report.authorizations!.map((a) => (
            <Row
              key={a.id}
              label={`${AUTH_LABELS[a.action] ?? a.action}${a.action === 'discount' ? ` ${formatNumber(a.max_percent)} %` : ''}${a.sale_number ? ` · ${a.sale_number}` : ''}`}
              value={a.supervisor_name ?? '—'}
            />
          ))}
        </>
      )}
      {report.opening_detail && Object.keys(report.opening_detail).length > 0 && (
        <>
          <hr className={styles.ticketRule} />
          <div className={styles.ticketStrong}>FONDO INICIAL POR DENOMINACIÓN</div>
          {DENOMINATIONS.filter((d) => report.opening_detail?.[d]).map((d) => (
            <Row key={d} label={`${formatMoney(Number(d))} × ${report.opening_detail?.[d]}`} value={formatMoney(Number(d) * (report.opening_detail?.[d] ?? 0))} />
          ))}
        </>
      )}
      {session.count_detail && (
        <>
          <hr className={styles.ticketRule} />
          <div className={styles.ticketStrong}>CONTEO DE CIERRE</div>
          {DENOMINATIONS.filter((d) => session.count_detail?.[d]).map((d) => (
            <Row key={d} label={`${formatMoney(Number(d))} × ${session.count_detail?.[d]}`} value={formatMoney(Number(d) * (session.count_detail?.[d] ?? 0))} />
          ))}
        </>
      )}
      {session.closing_notes && session.closing_notes !== report.difference_reason && (
        <>
          <hr className={styles.ticketRule} />
          <div>Notas: {session.closing_notes}</div>
        </>
      )}
      <hr className={styles.ticketRule} />
      <div className={styles.ticketCenter}>Impreso {formatDateTime(new Date())}</div>
    </article>
  );
}

/** Recibo de anticipo (D52): el cliente deja dinero a cuenta; queda como saldo a favor. Se firma. */
export function AdvanceView({ receipt }: { receipt: AdvanceReceipt }) {
  return (
    <article className={styles.ticket} aria-label={`Anticipo ${receipt.advance_number}`}>
      <div className={styles.ticketCenter}>
        <div className={styles.ticketStrong}>{receipt.company_name}</div>
        {receipt.branch_name && <div>{receipt.branch_name}</div>}
        <div className={styles.ticketStrong}>RECIBO DE ANTICIPO {receipt.advance_number}</div>
      </div>
      <hr className={styles.ticketRule} />
      <Row label="Fecha" value={formatDateTime(receipt.created_at)} />
      {receipt.terminal_code && <Row label="Caja" value={`${receipt.terminal_code} · ${receipt.cashier_name ?? ''}`} />}
      <Row label="Cliente" value={receipt.customer_name} />
      {receipt.customer_identification && <Row label="Identificación" value={receipt.customer_identification} />}
      <hr className={styles.ticketRule} />
      <Row label="Valor recibido" value={formatMoney(receipt.amount)} strong />
      <Row label="Forma de pago" value={receipt.method_name ?? methodLabel(receipt.method)} />
      {paymentDetailText(receipt) && <div>  {paymentDetailText(receipt)}</div>}
      {receipt.tendered_amount !== null && <Row label="  Recibido" value={formatMoney(receipt.tendered_amount)} />}
      {receipt.change > 0 && <Row label="VUELTO" value={formatMoney(receipt.change)} strong />}
      <Row label="Saldo a favor del cliente" value={formatMoney(receipt.balance)} strong />
      {receipt.notes && <div>Nota: {receipt.notes}</div>}
      <hr className={styles.ticketRule} />
      <div className={styles.ticketCenter}>
        <div>Se descuenta de sus próximas compras.</div>
        <div>&nbsp;</div>
        <div>______________________</div>
        <div>Recibí conforme</div>
        <div>{INTERNAL_NOTICE}</div>
      </div>
    </article>
  );
}

/** Comprobante de devolución (D38): lo que devolvió el cliente y cómo se le reembolsó. Se firma. */
export function ReturnView({ receipt }: { receipt: ReturnReceipt }) {
  return (
    <article className={styles.ticket} aria-label={`Devolución ${receipt.return_number}`}>
      <div className={styles.ticketCenter}>
        <div className={styles.ticketStrong}>{receipt.company_trade_name || receipt.company_legal_name}</div>
        {receipt.company_tax_id && <div>RUC {receipt.company_tax_id}</div>}
        <div>{[receipt.branch_name, receipt.branch_address].filter(Boolean).join(' · ')}</div>
        <div className={styles.ticketStrong}>DEVOLUCIÓN {receipt.return_number}</div>
      </div>
      <hr className={styles.ticketRule} />
      <Row label="Venta original" value={receipt.sale_number} />
      <Row label="Fecha" value={formatDateTime(receipt.created_at)} />
      {receipt.terminal_code && <Row label="Caja" value={`${receipt.terminal_code} · ${receipt.created_by_name ?? ''}`} />}
      <Row label="Cliente" value={receipt.customer_name ?? 'Consumidor final'} />
      {receipt.customer_identification && <Row label="Identificación" value={receipt.customer_identification} />}
      {receipt.authorized_by_name && <Row label="Autorizó" value={receipt.authorized_by_name} />}
      <hr className={styles.ticketRule} />
      {receipt.items.map((item, index) => (
        <div key={index} className={styles.ticketItem}>
          <span>{item.product}</span>
          <div className={styles.ticketRow}>
            <span>{formatNumber(item.quantity)} u. · {(CONDITION_LABELS[item.condition] ?? item.condition).replace(/ \(.*\)$/, '').toLowerCase()}</span>
            <span>{formatMoney(item.refund_amount)}</span>
          </div>
        </div>
      ))}
      <hr className={styles.ticketRule} />
      <Row label="Total devuelto" value={formatMoney(receipt.refund_amount)} strong />
      <Row
        label="Forma"
        value={
          receipt.refund_method === 'credit_note' ? `Nota de crédito ${receipt.credit_number ?? ''}`
          : receipt.refund_method === 'exchange' ? `Vale de cambio ${receipt.credit_number ?? ''}`
          : REFUND_LABELS[receipt.refund_method] ?? receipt.refund_method
        }
      />
      {receipt.refund_reference && <Row label="Referencia" value={`${receipt.refund_reference}${receipt.refund_bank ? ` · ${receipt.refund_bank}` : ''}`} />}
      {(receipt.refund_method === 'credit_note' || receipt.refund_method === 'exchange') && receipt.credit_balance !== null && <Row label="Saldo a favor" value={formatMoney(receipt.credit_balance)} />}
      {receipt.refund_method === 'exchange' && (
        <>
          {receipt.credit_expires_at && <Row label="Vence" value={formatDate(receipt.credit_expires_at)} />}
          <div className={styles.ticketStrong}>
            {receipt.credit_bearer ? 'Vale al portador: preséntelo para usarlo.' : `Vale a nombre de ${receipt.customer_name ?? 'el cliente'}.`}
          </div>
        </>
      )}
      <div>Motivo: {receipt.reason}</div>
      <hr className={styles.ticketRule} />
      <div className={styles.ticketCenter}>
        <div>&nbsp;</div>
        <div>______________________</div>
        <div>Firma del cliente</div>
        <div>Comprobante interno: no es nota de crédito del SRI.</div>
        {receipt.requires_electronic_credit_note && <div className={styles.ticketStrong}>Requiere nota de crédito electrónica (la venta tuvo factura).</div>}
      </div>
    </article>
  );
}
