'use client';

import { Printer } from 'lucide-react';
import { Button, Dialog } from '@/components/ui';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import styles from './bodega.module.css';

/*
 * Nota de ingreso a bodega: comprobante interno de cada recepción (importación o compra nacional)
 * para firmar al recibir. Incluye la factura del proveedor, lotes, vencimientos, dañados y costo.
 */

interface NoteData {
  receipt_number: string;
  source_type: string;
  status: string;
  created_at: string;
  closed_at: string | null;
  notes: string | null;
  supplier: string | null;
  supplier_tax_id: string | null;
  supplier_invoice_number: string | null;
  supplier_invoice_date: string | null;
  supplier_invoice_authorization: string | null;
  supplier_invoice_subtotal_taxed: number | null;
  supplier_invoice_subtotal_zero: number | null;
  supplier_invoice_tax: number | null;
  supplier_invoice_total: number | null;
  supplier_invoice_declared_total: number | null;
  warehouse: string | null;
  created_by: string | null;
  closed_by: string | null;
  bl_number: string | null;
  company: string | null;
  company_legal: string | null;
  company_ruc: string | null;
  items: Array<{ sku: string | null; product: string; batch_number: string | null; expiration_date: string | null; expected: number; received: number; damaged: number; unit_cost: number | null; value: number }>;
  totals: { received: number; damaged: number; value: number };
}

const SOURCE: Record<string, string> = { import: 'Importación', purchase_order: 'Compra nacional', transfer: 'Transferencia', manual: 'Manual' };

export function ReceiptNoteView({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useApiQuery<NoteData>(`/api/bodega/receiving/${id}/note`);
  const d = q.data;
  const invoiceTotals = d && d.supplier_invoice_total !== null;
  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title={d ? `Nota de ingreso ${d.receipt_number}` : 'Nota de ingreso'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cerrar</Button>
          <Button icon={<Printer size={16} />} disabled={!d} onClick={() => window.print()}>Imprimir</Button>
        </>
      }
    >
      {!d ? (
        <p className={styles.muted}>{q.error ? q.error.message : 'Cargando…'}</p>
      ) : (
        <div className={styles.guidePrint}>
          <header className={styles.guideHead}>
            <div>
              <strong>{d.company_legal || d.company}</strong>
              {d.company && d.company_legal && d.company !== d.company_legal && <span>{d.company}</span>}
              <span>RUC {d.company_ruc ?? '—'}</span>
            </div>
            <div className={styles.guideBox}>
              <span>NOTA DE INGRESO A BODEGA</span>
              <strong>N.º {d.receipt_number}</strong>
              <span>{d.closed_at ? `Recibida ${formatDateTime(d.closed_at)}` : `Creada ${formatDateTime(d.created_at)}`}</span>
            </div>
          </header>
          <dl className={styles.guideFacts}>
            <div><dt>Origen</dt><dd>{SOURCE[d.source_type] ?? d.source_type}{d.bl_number ? ` · BL ${d.bl_number}` : ''}</dd></div>
            <div><dt>Bodega</dt><dd>{d.warehouse ?? '—'}</dd></div>
            <div><dt>Proveedor</dt><dd>{d.supplier ?? '—'}{d.supplier_tax_id ? ` · ${d.supplier_tax_id}` : ''}</dd></div>
            {d.supplier_invoice_number && (
              <div><dt>Factura del proveedor</dt><dd>{d.supplier_invoice_number}{d.supplier_invoice_date ? ` · ${formatDate(d.supplier_invoice_date)}` : ''}</dd></div>
            )}
            {d.supplier_invoice_authorization && <div><dt>Autorización SRI</dt><dd className={styles.mono}>{d.supplier_invoice_authorization}</dd></div>}
            <div><dt>Estado</dt><dd>{d.status === 'closed' ? 'Recibida' : d.status === 'cancelled' ? 'Anulada' : 'Abierta'}</dd></div>
          </dl>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Código</th><th>Descripción</th><th>Lote</th><th>Vence</th>
                <th className={styles.num}>Recibido</th><th className={styles.num}>Dañado</th><th className={styles.num}>Costo unit.</th><th className={styles.num}>Valor</th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((i, n) => (
                <tr key={`${i.sku}-${n}`}>
                  <td className={styles.mono}>{i.sku ?? '—'}</td>
                  <td>{i.product}</td>
                  <td className={styles.mono}>{i.batch_number ?? '—'}</td>
                  <td>{i.expiration_date ? formatDate(i.expiration_date) : '—'}</td>
                  <td className={styles.num}>{formatNumber(i.received)}</td>
                  <td className={styles.num}>{i.damaged ? formatNumber(i.damaged) : '—'}</td>
                  <td className={styles.num}>{i.unit_cost !== null ? formatMoney(i.unit_cost) : '—'}</td>
                  <td className={styles.num}>{formatMoney(i.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className={styles.noteTotals}>
            <div><dt>Unidades recibidas</dt><dd>{formatNumber(d.totals.received)}{d.totals.damaged ? ` (${formatNumber(d.totals.damaged)} dañadas a cuarentena)` : ''}</dd></div>
            <div><dt>Valor a costo</dt><dd>{formatMoney(d.totals.value)}</dd></div>
            {invoiceTotals && (
              <>
                <div><dt>Subtotal con IVA</dt><dd>{formatMoney(d.supplier_invoice_subtotal_taxed ?? 0)}</dd></div>
                <div><dt>Subtotal 0 %</dt><dd>{formatMoney(d.supplier_invoice_subtotal_zero ?? 0)}</dd></div>
                <div><dt>IVA</dt><dd>{formatMoney(d.supplier_invoice_tax ?? 0)}</dd></div>
                <div className={styles.invoiceTotal}><dt>Total factura</dt><dd>{formatMoney(d.supplier_invoice_total ?? 0)}</dd></div>
                {d.supplier_invoice_declared_total !== null && Math.abs(d.supplier_invoice_declared_total - (d.supplier_invoice_total ?? 0)) > 0.05 && (
                  <div><dt>Total impreso en la factura</dt><dd>{formatMoney(d.supplier_invoice_declared_total)}</dd></div>
                )}
              </>
            )}
          </dl>
          {d.notes && <p className={styles.muted}>Observaciones: {d.notes}</p>}
          <div className={styles.signatures}>
            <span>Recibido por (bodega){d.closed_by ? ` · ${d.closed_by}` : ''}</span>
            <span>Entregado por (proveedor / transportista)</span>
            <span>Revisado por</span>
          </div>
        </div>
      )}
    </Dialog>
  );
}
