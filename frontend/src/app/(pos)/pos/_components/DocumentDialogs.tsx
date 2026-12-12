'use client';

import { useState } from 'react';
import { FileInput, Search } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import { posApi, type QuoteForSale, type WarrantyRow } from '../pos-api';
import styles from '../register.module.css';

/**
 * Cotización → venta (D55): se busca por número, se revisa y se carga al carrito con sus precios,
 * descuentos, cliente y lista. Al cobrar, la cotización queda «Convertida» con el número de la venta.
 */
export function QuoteDialog({ onClose, onLoad }: { onClose: () => void; onLoad: (quote: QuoteForSale) => void }) {
  const [number, setNumber] = useState('');
  const [quote, setQuote] = useState<QuoteForSale | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function find() {
    if (number.trim().length < 3 || loading) return;
    setLoading(true);
    setError(null);
    setQuote(null);
    try {
      setQuote(await posApi.quoteLookup(number.trim()));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo buscar la cotización.');
    } finally {
      setLoading(false);
    }
  }

  const name = (id: string) => quote?.products.find((p) => p.id === id)?.name ?? 'Producto no disponible';

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title="Cobrar una cotización"
      description="Busca la cotización por su número. Sus precios y descuentos ya están aprobados: no piden clave."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button icon={<FileInput size={16} />} disabled={!quote} onClick={() => quote && onLoad(quote)}>
            Cargar al carrito
          </Button>
        </>
      }
    >
      <div className={styles.inlineForm}>
        <Field label="Número de cotización">
          <Input
            value={number}
            autoFocus
            placeholder="COT-2026-000012"
            onChange={(e) => setNumber(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (quote) onLoad(quote);
                else void find();
              }
            }}
          />
        </Field>
        <Button variant="secondary" icon={<Search size={16} />} loading={loading} onClick={() => void find()}>
          Buscar
        </Button>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {quote && (
        <div className={styles.panel}>
          <p>
            <strong>{quote.quote_number}</strong> · {quote.customer?.name ?? 'Sin cliente'}
            {quote.valid_until && <span className={styles.note}> · vigente hasta {formatDate(quote.valid_until)}</span>}
          </p>
          <table className={styles.cartTable}>
            <thead>
              <tr>
                <th>Producto</th>
                <th className={styles.num}>Cantidad</th>
                <th className={styles.num}>P. unit.</th>
                <th className={styles.num}>Desc.</th>
              </tr>
            </thead>
            <tbody>
              {quote.items.map((item, i) => (
                <tr key={`${item.product_id}-${i}`}>
                  <td>{name(item.product_id)}</td>
                  <td className={styles.num}>{formatNumber(item.quantity)}</td>
                  <td className={styles.num}>{formatMoney(item.unit_price)}</td>
                  <td className={styles.num}>{item.discount > 0 ? `${formatNumber(Math.round(item.discount * 100) / 100)} %` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className={styles.note}>
            Total cotizado {formatMoney(quote.total_amount)}
            {quote.discount_percent > 0 ? ` · descuento general ${formatNumber(quote.discount_percent)} %` : ''}. El total final se recalcula al cobrar con el stock y el IVA vigentes.
            {quote.notes ? ` Nota: ${quote.notes}` : ''}
          </p>
        </div>
      )}
    </Dialog>
  );
}

/** Consulta de garantía (D56): por serie o IMEI, número de venta o cédula/RUC del cliente. */
export function WarrantyDialog({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<WarrantyRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function find() {
    if (q.trim().length < 3 || loading) return;
    setLoading(true);
    setError(null);
    try {
      setRows(await posApi.warranty(q.trim()));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo consultar la garantía.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title="Consultar garantía"
      description="Busca por la serie o IMEI, el número de la venta o la cédula/RUC del cliente."
      footer={<Button onClick={onClose}>Cerrar</Button>}
    >
      <div className={styles.inlineForm}>
        <Field label="Serie, venta o cédula">
          <Input value={q} autoFocus onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void find()} />
        </Field>
        <Button variant="secondary" icon={<Search size={16} />} loading={loading} onClick={() => void find()}>
          Buscar
        </Button>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {rows && rows.length === 0 && <p className={styles.note}>No hay productos con garantía para esa búsqueda.</p>}
      {rows && rows.length > 0 && (
        <table className={styles.cartTable}>
          <thead>
            <tr>
              <th>Producto</th>
              <th>Venta</th>
              <th>Cliente</th>
              <th>Garantía</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={`${r.sale_number}-${i}`}>
                <td>
                  <div className={styles.lineName}>{r.product}</div>
                  <div className={styles.lineMeta}>
                    {[r.sku, r.serials && `Serie: ${r.serials}`].filter(Boolean).join(' · ')}
                  </div>
                </td>
                <td>
                  {r.sale_number}
                  <div className={styles.lineMeta}>{formatDate(r.sold_at)}</div>
                </td>
                <td>
                  {r.customer_name ?? 'Consumidor final'}
                  {r.identification_number && <div className={styles.lineMeta}>{r.identification_number}</div>}
                </td>
                <td>
                  {r.sale_status === 'cancelled' ? (
                    <Badge tone="neutral">Venta anulada</Badge>
                  ) : r.returned ? (
                    <Badge tone="neutral">Devuelto</Badge>
                  ) : r.in_warranty ? (
                    <Badge tone="success">Vigente</Badge>
                  ) : (
                    <Badge tone="danger">Vencida</Badge>
                  )}
                  <div className={styles.lineMeta}>
                    {r.warranty_months} meses · hasta {formatDate(r.warranty_until)}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Dialog>
  );
}
