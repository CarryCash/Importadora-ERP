'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { Badge, Button, Field, Input, Select, Skeleton } from '@/components/ui';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime } from '@/lib/format';
import { downloadXlsx } from '../inventory/_lib/inventory';
import styles from '../_bodega/bodega.module.css';

/*
 * Configuración → Historial de cambios (D79). Quién cambió qué y cuándo en la configuración de la empresa
 * (caja, precios, formas de pago, impuestos, SRI, contabilidad, tesorería, usuarios, plugins), con el valor
 * anterior y el nuevo cuando la pantalla lo registra. Los cambios hechos antes de D79 o en pantallas que
 * no guardan valores muestran solo quién, cuándo y qué.
 */

interface Change {
  field: string;
  before: unknown;
  after: unknown;
}

interface HistoryRow {
  id: string;
  created_at: string;
  actor_name: string | null;
  module: string;
  module_label: string;
  action: string;
  resource: string | null;
  resource_id: string | null;
  with_values: boolean;
  changes: Change[];
}

interface HistoryData {
  rows: HistoryRow[];
  modules: Array<{ key: string; label: string }>;
  users: Array<{ id: string; name: string }>;
}

/** Nombres de campo más comunes en español; el resto se muestra tal cual. */
const FIELD_LABELS: Record<string, string> = {
  shift_hours: 'Horas de turno',
  final_consumer_max_amount: 'Límite consumidor final',
  cashier_max_discount_percent: 'Descuento máximo',
  difference_approval_amount: 'Diferencia sin supervisor',
  hold_hours: 'Vencimiento de esperas',
  hold_reserve_stock: 'Apartar en espera',
  allow_negative_stock: 'Vender sin stock',
  scale_enabled: 'Balanza',
  display_message: 'Mensaje pantalla cliente',
  exchange_voucher_days: 'Validez vale de cambio',
  offline_enabled: 'Vender sin conexión',
  offline_max_amount: 'Tope sin conexión',
  offline_catalog_hours: 'Validez del catálogo',
  offline_credit_enabled: 'Crédito sin conexión',
  offline_vouchers_enabled: 'Vales sin conexión',
  offline_serials_enabled: 'Series sin conexión',
  offline_open_enabled: 'Abrir sin servidor',
  offline_open_hours: 'Validez permiso sin servidor',
  shortcuts: 'Atajos',
  min_margin_percent: 'Margen mínimo',
  min_margin_action: 'Si no cumple el margen',
  price_priority: 'Orden de precios',
  promotion_mode: 'Promoción frente al cliente',
  name: 'Nombre',
  is_active: 'Activo',
  commission_percent: 'Comisión %',
  commission_fixed: 'Comisión fija',
  account_id: 'Cuenta de dinero',
  requires_reference: 'Exige referencia',
  min_percent: 'Margen mínimo %',
  priority: 'Prioridad',
  provider: 'Adquirente',
  card_brand: 'Marca',
  card_type: 'Tipo de tarjeta',
  credit_mode: 'Plazo',
  deferred_months: 'Meses diferidos',
  payment_method_id: 'Forma de pago',
  closed_period_policy: 'Asientos en mes cerrado',
};

const show = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

export function ConfigHistory() {
  const [filters, setFilters] = useState({ module: '', user_id: '', from: '', to: '' });
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  const data = useApiQuery<HistoryData>(`/api/config-history${query ? `?${query}` : ''}`, { staleTime: 0 });
  const rows = data.data?.rows ?? [];

  function exportXlsx() {
    void downloadXlsx('historial-configuracion', [
      {
        name: 'Historial',
        rows: [
          ['Fecha', 'Usuario', 'Módulo', 'Acción', 'Campo', 'Antes', 'Después', 'Ruta'],
          ...rows.flatMap((r) =>
            (r.changes.length ? r.changes : [null]).map((c) => [
              formatDateTime(r.created_at),
              r.actor_name ?? '',
              r.module_label,
              r.action,
              c ? FIELD_LABELS[c.field] ?? c.field : '',
              c ? show(c.before) : '',
              c ? show(c.after) : '',
              r.resource ?? '',
            ]),
          ),
        ],
      },
    ]);
  }

  return (
    <div className={styles.card}>
      <div className={styles.filters}>
        <Field label="Módulo">
          <Select value={filters.module} onChange={(e) => setFilters({ ...filters, module: e.target.value })}>
            <option value="">Todos</option>
            {(data.data?.modules ?? []).map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </Select>
        </Field>
        <Field label="Usuario">
          <Select value={filters.user_id} onChange={(e) => setFilters({ ...filters, user_id: e.target.value })}>
            <option value="">Todos</option>
            {(data.data?.users ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </Select>
        </Field>
        <Field label="Desde">
          <Input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
        </Field>
        <Field label="Hasta">
          <Input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
        </Field>
        <Button variant="secondary" icon={<Download size={16} />} disabled={!rows.length} onClick={exportXlsx}>Exportar a Excel</Button>
      </div>
      {data.error && <p className={styles.error}>{data.error.message}</p>}
      {data.loading ? (
        <Skeleton height={200} />
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr><th>Fecha</th><th>Usuario</th><th>Módulo</th><th>Qué cambió</th></tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={4} className={styles.emptyRow}>Sin cambios en el período.</td></tr>}
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className={styles.mono}>{formatDateTime(r.created_at)}</td>
                  <td>{r.actor_name ?? 'Sistema'}</td>
                  <td>{r.module_label}</td>
                  <td>
                    <div>
                      <strong>{r.action}</strong>{' '}
                      {!r.with_values && <Badge tone="neutral">sin valores</Badge>}{' '}
                      <span className={styles.muted}>{r.resource}</span>
                    </div>
                    {r.changes.length > 0 && (
                      <ul>
                        {r.changes.slice(0, 12).map((c) => (
                          <li key={c.field}>
                            {FIELD_LABELS[c.field] ?? c.field}: <span className={styles.muted}>{show(c.before)}</span> → <strong>{show(c.after)}</strong>
                          </li>
                        ))}
                        {r.changes.length > 12 && <li className={styles.muted}>y {r.changes.length - 12} campos más (ver en Excel)</li>}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
