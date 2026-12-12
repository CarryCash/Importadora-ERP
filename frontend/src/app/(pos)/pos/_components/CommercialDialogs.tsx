'use client';

import { Button, Dialog, Skeleton } from '@/components/ui';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import type { CustomerHistory, PosCombo } from '../pos-api';
import styles from '../register.module.css';

/*
 * Posventa y comercial en la caja (D60): historial de compras del cliente y aviso de combos.
 */

/** Historial del cliente: cuánto y qué compra, sus últimas ventas y su saldo a favor. */
export function CustomerHistoryDialog({ customerId, onClose, onReprint }: { customerId: string; onClose: () => void; onReprint: (saleId: string) => void }) {
  const history = useApiQuery<CustomerHistory>(`/api/pos/customers/${customerId}/history`, { staleTime: 0 });
  const data = history.data;
  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title={data ? `Historial de ${data.customer.name}` : 'Historial del cliente'}
      description={data?.customer.identification_number ?? undefined}
      footer={<Button onClick={onClose} data-autofocus>Cerrar</Button>}
    >
      {history.loading && <Skeleton height={240} />}
      {history.error && <p className={styles.error}>{history.error.message}</p>}
      {data && (
        <div className={styles.stack}>
          <div className={styles.historyStats}>
            <Stat label="Compras" value={formatNumber(data.summary.sales)} />
            <Stat label="Total comprado" value={formatMoney(data.summary.total)} />
            <Stat label="Ticket promedio" value={formatMoney(data.summary.average)} />
            <Stat label="Última compra" value={data.summary.last_purchase ? formatDate(data.summary.last_purchase) : '—'} />
            <Stat label="Saldo a favor" value={formatMoney(data.summary.credit_balance)} />
          </div>
          {data.summary.sales === 0 && <p className={styles.note}>Este cliente todavía no tiene compras.</p>}
          {data.products.length > 0 && (
            <>
              <span className={styles.panelLabel}>Lo que más compra</span>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th className={styles.num}>Unidades</th>
                    <th className={styles.num}>Veces</th>
                    <th>Última vez</th>
                  </tr>
                </thead>
                <tbody>
                  {data.products.map((p) => (
                    <tr key={p.id}>
                      <td>{p.name}</td>
                      <td className={styles.num}>{formatNumber(p.quantity)}</td>
                      <td className={styles.num}>{p.times}</td>
                      <td>{formatDate(p.last_bought)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {data.sales.length > 0 && (
            <>
              <span className={styles.panelLabel}>Últimas compras</span>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Venta</th>
                    <th>Fecha</th>
                    <th>Local</th>
                    <th className={styles.num}>Total</th>
                    <th aria-label="Acciones" />
                  </tr>
                </thead>
                <tbody>
                  {data.sales.map((s) => (
                    <tr key={s.id} className={s.status === 'cancelled' ? styles.voided : undefined}>
                      <td>
                        {s.sale_number}
                        {s.status === 'cancelled' && <span className={styles.lineMeta}> · anulada</span>}
                        {s.has_returns && <span className={styles.lineMeta}> · con devolución</span>}
                      </td>
                      <td>{formatDateTime(s.created_at)}</td>
                      <td>{s.branch_name}</td>
                      <td className={styles.num}>{formatMoney(s.total)}</td>
                      <td>
                        <Button variant="ghost" size="sm" onClick={() => onReprint(s.id)}>
                          Ver ticket
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.historyStat}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

/**
 * Combos del carrito: los que ya se arman (se aplican solos al cobrar) y a los que les falta poco.
 * Cuenta por producto (sin presentaciones): es un aviso; el cálculo exacto lo hace el backend.
 */
export function comboHints(combos: PosCombo[], cart: Array<{ productId: string; quantity: number }>) {
  const have = new Map<string, number>();
  for (const line of cart) have.set(line.productId, (have.get(line.productId) ?? 0) + line.quantity);
  const ready: PosCombo[] = [];
  const close: Array<{ combo: PosCombo; missing: string[] }> = [];
  for (const combo of combos) {
    if (!combo.items.length) continue;
    const missing = combo.items.filter((i) => (have.get(i.product_id) ?? 0) < i.quantity);
    if (!missing.length) ready.push(combo);
    else if (missing.length < combo.items.length || combo.items.some((i) => (have.get(i.product_id) ?? 0) > 0)) {
      close.push({ combo, missing: missing.map((i) => `${i.name}${i.quantity > 1 ? ` ×${formatNumber(i.quantity - (have.get(i.product_id) ?? 0))}` : ''}`) });
    }
  }
  return { ready, close };
}
