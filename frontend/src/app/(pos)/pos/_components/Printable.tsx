'use client';

import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { DENOMINATIONS, PAYMENT_LABELS, type ReturnReceipt, type SessionReport, type Ticket } from '../pos-api';
import styles from '../register.module.css';

/*
 * Ticket interno y reportes X/Z con formato de impresora térmica de 80 mm.
 * Se muestran en pantalla y, al imprimir, solo se imprime el contenido de
 * <PrintArea> (ver @media print en register.module.css).
 */

export function PrintArea({ children }: { children: React.ReactNode }) {
  return <div className={styles.printArea}>{children}</div>;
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
      {ticket.invoice_internal_number && <Row label="Ref. interna" value={ticket.invoice_internal_number} />}
      <Row label="Fecha" value={formatDateTime(ticket.created_at)} />
      <Row label="Caja" value={`${ticket.terminal_code} · ${ticket.cashier_name ?? ''}`} />
      <Row label="Cliente" value={ticket.customer_name} />
      {ticket.customer_identification && <Row label="Identificación" value={ticket.customer_identification} />}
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
              {formatNumber(item.quantity)} × {formatMoney(item.unit_price)}
              {item.discount > 0 ? ` −${formatNumber(item.discount)}%` : ''} · IVA {formatNumber(item.tax_rate)}%
            </span>
            <span>{formatMoney(item.total_amount)}</span>
          </div>
        </div>
      ))}
      <hr className={styles.ticketRule} />
      <Row label="Subtotal" value={formatMoney(ticket.subtotal)} />
      {ticket.discount > 0 && <Row label="Descuento" value={`−${formatMoney(ticket.discount)}`} />}
      <Row label="IVA" value={formatMoney(ticket.tax)} />
      <Row label="TOTAL" value={formatMoney(ticket.total_amount)} strong />
      <hr className={styles.ticketRule} />
      {ticket.payments.map((payment, index) => (
        <div key={index}>
          <Row label={payment.method_name ?? PAYMENT_LABELS[payment.method] ?? payment.method} value={formatMoney(payment.amount)} />
          {payment.tendered_amount !== null && <Row label="  Recibido" value={formatMoney(payment.tendered_amount)} />}
          {payment.reference && <Row label="  Ref." value={payment.reference} />}
        </div>
      ))}
      {ticket.change_given > 0 && <Row label="VUELTO" value={formatMoney(ticket.change_given)} strong />}
      {ticket.status === 'cancelled' && (
        <>
          <hr className={styles.ticketRule} />
          <div className={`${styles.ticketCenter} ${styles.ticketStrong}`}>VENTA ANULADA</div>
          {ticket.void_reason && <div className={styles.ticketCenter}>{ticket.void_reason}</div>}
        </>
      )}
      <hr className={styles.ticketRule} />
      <div className={styles.ticketCenter}>Documento interno, no válido como comprobante tributario.</div>
    </article>
  );
}

export function ReportView({ report }: { report: SessionReport }) {
  const { session, sales, cash } = report;
  return (
    <article className={styles.ticket} aria-label={`Reporte ${report.report_type}`}>
      <div className={styles.ticketCenter}>
        <div className={styles.ticketStrong}>
          {report.report_type === 'Z' ? `REPORTE Z N.º ${session.z_number}` : 'REPORTE X (parcial)'}
        </div>
        <div>
          {session.terminal_code} · {session.branch_name}
        </div>
      </div>
      <hr className={styles.ticketRule} />
      <Row label="Cajero" value={session.cashier_name ?? ''} />
      <Row label="Apertura" value={formatDateTime(session.opened_at)} />
      {session.closed_at && <Row label="Cierre" value={formatDateTime(session.closed_at)} />}
      {session.closed_by_name && <Row label="Cerró" value={`${session.closed_by_name}${session.forced_close ? ' (forzado)' : ''}`} />}
      <hr className={styles.ticketRule} />
      <Row label={`Ventas (${sales.count})`} value={formatMoney(sales.total)} strong />
      {sales.voided_count > 0 && <Row label={`Anuladas (${sales.voided_count})`} value={formatMoney(sales.voided_total)} />}
      {report.payments_by_method.map((p) => (
        <Row key={p.method} label={`  ${PAYMENT_LABELS[p.method] ?? p.method} (${p.count})`} value={formatMoney(p.amount)} />
      ))}
      <hr className={styles.ticketRule} />
      <Row label="Fondo inicial" value={formatMoney(cash.opening_float)} />
      <Row label="Ventas en efectivo" value={formatMoney(cash.cash_sales)} />
      <Row label="Ingresos" value={formatMoney(cash.cash_in)} />
      <Row label="Egresos" value={cash.cash_out > 0 ? `−${formatMoney(cash.cash_out)}` : formatMoney(0)} />
      <Row label="Efectivo esperado" value={formatMoney(cash.expected)} strong />
      {cash.counted !== null && (
        <>
          <Row label="Efectivo contado" value={formatMoney(cash.counted)} strong />
          <Row label="Diferencia" value={formatMoney(cash.difference)} strong />
        </>
      )}
      {report.movements.length > 0 && (
        <>
          <hr className={styles.ticketRule} />
          {report.movements.map((m) => (
            <Row
              key={m.id}
              label={`${m.movement_type === 'cash_in' ? 'Ingreso' : 'Egreso'}: ${m.reason}`}
              value={`${m.movement_type === 'cash_out' ? '−' : ''}${formatMoney(m.amount)}`}
            />
          ))}
        </>
      )}
      {session.count_detail && (
        <>
          <hr className={styles.ticketRule} />
          {DENOMINATIONS.filter((d) => session.count_detail?.[d]).map((d) => (
            <Row key={d} label={`${formatMoney(Number(d))} × ${session.count_detail?.[d]}`} value={formatMoney(Number(d) * (session.count_detail?.[d] ?? 0))} />
          ))}
        </>
      )}
      {session.closing_notes && (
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
            <span>{formatNumber(item.quantity)} u. · {item.condition === 'damaged' ? 'dañado' : 'buen estado'}</span>
            <span>{formatMoney(item.refund_amount)}</span>
          </div>
        </div>
      ))}
      <hr className={styles.ticketRule} />
      <Row label="Total devuelto" value={formatMoney(receipt.refund_amount)} strong />
      <Row label="Forma" value={receipt.refund_method === 'cash' ? 'Efectivo' : `Nota de crédito ${receipt.credit_number ?? ''}`} />
      {receipt.refund_method === 'credit_note' && receipt.credit_balance !== null && <Row label="Saldo a favor" value={formatMoney(receipt.credit_balance)} />}
      <div>Motivo: {receipt.reason}</div>
      <hr className={styles.ticketRule} />
      <div className={styles.ticketCenter}>
        <div>&nbsp;</div>
        <div>______________________</div>
        <div>Firma del cliente</div>
        <div>Comprobante interno: no es nota de crédito del SRI.</div>
      </div>
    </article>
  );
}
