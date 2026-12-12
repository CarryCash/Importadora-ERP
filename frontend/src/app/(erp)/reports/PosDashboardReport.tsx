'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Download } from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Badge, Button, Field, Input, Select } from '@/components/ui';
import { toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import { downloadXlsx } from '../inventory/_lib/inventory';
import styles from '../_bodega/bodega.module.css';

interface Option {
  id: string;
  name: string;
}

interface PosDashboardData {
  from: string;
  to: string;
  days: number;
  previous: { from: string; to: string };
  branch_id: string | null;
  show_margin: boolean;
  kpis: {
    total: number;
    tickets: number;
    avg_ticket: number;
    units: number;
    units_per_ticket: number;
    subtotal: number;
    tax: number;
    discounts: number;
    discounted_tickets: number;
    customers: number;
    voided_count: number;
    voided_total: number;
    returns_count: number;
    returns_total: number;
    cogs?: number;
    gross_margin?: number;
    margin_pct?: number | null;
    vs_previous: {
      total: number | null;
      tickets: number | null;
      avg_ticket: number | null;
      previous_total: number;
      previous_tickets: number;
    };
  };
  by_day: Array<{ day: string; tickets: number; total: number }>;
  by_hour: Array<{ dow: number; hour: number; tickets: number; total: number }>;
  by_method: Array<{ name: string; kind: string; tickets: number; amount: number }>;
  by_cashier: Array<{
    name: string;
    tickets: number;
    total: number;
    voided: number;
    discounts: number;
    sessions: number;
    differences: number;
    manual_drawer: number;
    avg_ticket: number;
  }>;
  top_products: Array<{ id: string; name: string; sku: string | null; units: number; total: number; margin?: number }>;
  top_categories: Array<{ name: string; units: number; total: number }>;
  alerts: {
    offline_pending: number;
    stock_shortages: number;
    void_requests: number;
    overdue_shifts: number;
    devices_down: number;
    recent_differences: number;
  };
}

const todayEc = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Guayaquil' });
const monthStart = () => `${todayEc().slice(0, 8)}01`;
const daysAgo = (n: number) => {
  const [y, m, d] = todayEc().split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - n));
  return dt.toISOString().slice(0, 10);
};

function deltaHint(delta: number | null, fallback: string) {
  if (delta === null) return fallback;
  const sign = delta > 0 ? '+' : '';
  return `${sign}${formatNumber(delta)} % vs período anterior`;
}

function deltaTone(delta: number | null): 'success' | 'danger' | undefined {
  if (delta === null || delta === 0) return undefined;
  return delta > 0 ? 'success' : 'danger';
}

function MoneyTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ value: number; payload?: { tickets?: number } }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  const point = payload[0];
  return (
    <div
      style={{
        background: 'var(--surface-raised)',
        border: '1px solid var(--line)',
        borderRadius: 'var(--radius-md)',
        padding: '8px 10px',
        fontSize: 'var(--text-xs)',
        boxShadow: '0 4px 12px rgba(0, 0, 0, 0.08)',
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: 2 }}>{label}</div>
      <div>Total: <strong>{formatMoney(point.value)}</strong></div>
      {point.payload?.tickets !== undefined && (
        <div style={{ color: 'var(--text-muted)' }}>{formatNumber(point.payload.tickets)} tickets</div>
      )}
    </div>
  );
}

export default function PosDashboardReport({
  from,
  to,
  setFrom,
  setTo,
  branches,
}: {
  from: string;
  to: string;
  setFrom: (v: string) => void;
  setTo: (v: string) => void;
  branches: Option[];
}) {
  const [branch, setBranch] = useState('');
  const q = useApiQuery<PosDashboardData>(
    `/api/pos/dashboard${toQuery({ from, to, branch_id: branch })}`,
    { staleTime: 0 },
  );
  const d = q.data;

  const hourly = useMemo(() => {
    if (!d) return [];
    const byHour = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      label: `${String(hour).padStart(2, '0')}h`,
      total: 0,
      tickets: 0,
    }));
    for (const row of d.by_hour) {
      const slot = byHour[row.hour];
      if (!slot) continue;
      slot.total = Math.round((slot.total + Number(row.total || 0)) * 100) / 100;
      slot.tickets += Number(row.tickets || 0);
    }
    return byHour.filter((h) => h.tickets > 0 || (h.hour >= 7 && h.hour <= 21));
  }, [d]);

  const daily = useMemo(
    () =>
      (d?.by_day ?? []).map((row) => ({
        ...row,
        label: formatDate(row.day).slice(0, 5),
      })),
    [d],
  );

  const alertItems = useMemo(() => {
    if (!d) return [];
    const a = d.alerts;
    const list: Array<{ label: string; count: number; href: string; tone: 'warning' | 'danger' }> = [];
    if (a.offline_pending > 0) list.push({ label: 'Ventas offline por revisar', count: a.offline_pending, href: '/cash-registers?tab=offline', tone: 'danger' });
    if (a.stock_shortages > 0) list.push({ label: 'Faltantes de stock sin regularizar', count: a.stock_shortages, href: '/cash-registers?tab=holds', tone: 'warning' });
    if (a.void_requests > 0) list.push({ label: 'Solicitudes de anulación pendientes', count: a.void_requests, href: '/cash-registers?tab=holds', tone: 'warning' });
    if (a.overdue_shifts > 0) list.push({ label: 'Turnos vencidos abiertos', count: a.overdue_shifts, href: '/cash-registers', tone: 'warning' });
    if (a.devices_down > 0) list.push({ label: 'Agentes de caja sin señal', count: a.devices_down, href: '/cash-registers?tab=devices', tone: 'danger' });
    if (a.recent_differences > 0) list.push({ label: 'Cierres con diferencia (7 d)', count: a.recent_differences, href: '/cash-registers?tab=reports', tone: 'warning' });
    return list;
  }, [d]);

  const exportXlsx = () => {
    if (!d) return;
    const k = d.kpis;
    void downloadXlsx(`tablero_pos_${from}_${to}.xlsx`, [
      {
        name: 'Resumen',
        rows: [
          ['Indicador', 'Valor'],
          ['Total cobrado (con IVA)', k.total],
          ['Subtotal sin IVA', k.subtotal],
          ['IVA', k.tax],
          ['Tickets', k.tickets],
          ['Ticket promedio', k.avg_ticket],
          ['Unidades vendidas', k.units],
          ['Descuentos', k.discounts],
          ['Anulaciones', k.voided_total],
          ['Devoluciones', k.returns_total],
          ...(d.show_margin ? [['Costo de ventas', k.cogs ?? 0], ['Margen bruto', k.gross_margin ?? 0], ['Margen %', k.margin_pct ?? 0]] : []),
        ],
      },
      {
        name: 'Por día',
        rows: [['Fecha', 'Tickets', 'Total'], ...d.by_day.map((r) => [r.day, r.tickets, r.total])],
      },
      {
        name: 'Por hora',
        rows: [['Hora', 'Tickets', 'Total'], ...hourly.map((h) => [h.label, h.tickets, h.total])],
      },
      {
        name: 'Formas de pago',
        rows: [['Forma de pago', 'Tickets', 'Monto'], ...d.by_method.map((m) => [m.name, m.tickets, m.amount])],
      },
      {
        name: 'Por cajero',
        rows: [
          ['Cajero', 'Tickets', 'Total', 'Ticket prom.', 'Descuentos', 'Anuladas', 'Sesiones', 'Diferencias', 'Cajón manual'],
          ...d.by_cashier.map((c) => [c.name, c.tickets, c.total, c.avg_ticket, c.discounts, c.voided, c.sessions, c.differences, c.manual_drawer]),
        ],
      },
      {
        name: 'Top productos',
        rows: [
          ['SKU', 'Producto', 'Unidades', 'Total', ...(d.show_margin ? ['Margen'] : [])],
          ...d.top_products.map((p) => [p.sku ?? '', p.name, p.units, p.total, ...(d.show_margin ? [p.margin ?? 0] : [])]),
        ],
      },
    ]);
  };

  const k = d?.kpis;
  const totalMethods = (d?.by_method ?? []).reduce((acc, m) => acc + m.amount, 0);

  return (
    <div className={styles.tab}>
      <div className={styles.filters}>
        <Field label="Desde">
          <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Hasta">
          <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </Field>
        {branches.length > 1 && (
          <Field label="Local">
            <Select value={branch} onChange={(e) => setBranch(e.target.value)}>
              <option value="">Todos</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Button size="sm" variant="ghost" onClick={() => { const t = todayEc(); setFrom(t); setTo(t); }}>Hoy</Button>
        <Button size="sm" variant="ghost" onClick={() => { setFrom(daysAgo(6)); setTo(todayEc()); }}>7 días</Button>
        <Button size="sm" variant="ghost" onClick={() => { setFrom(monthStart()); setTo(todayEc()); }}>Este mes</Button>
        <Button size="sm" variant="secondary" icon={<Download size={16} />} disabled={!d} onClick={exportXlsx}>
          Excel
        </Button>
      </div>

      {!d || !k ? (
        <p className={styles.muted}>{q.error ? q.error.message : 'Cargando analítica del POS…'}</p>
      ) : (
        <>
          {alertItems.length > 0 && (
            <div className={styles.warnBox}>
              <AlertTriangle size={16} aria-hidden="true" />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 14px', alignItems: 'center' }}>
                <strong>Atención en cajas:</strong>
                {alertItems.map((item) => (
                  <Link key={item.label} href={item.href} style={{ color: 'inherit', textDecoration: 'underline' }}>
                    <Badge tone={item.tone}>{item.count}</Badge> {item.label}
                  </Link>
                ))}
              </div>
            </div>
          )}

          <div className={styles.kpis}>
            <div className={`${styles.kpi} ${styles.kpiStatic} ${deltaTone(k.vs_previous.total) ? styles[`tone_${deltaTone(k.vs_previous.total)}`] : ''}`}>
              <span>Venta POS (con IVA)</span>
              <strong>{formatMoney(k.total)}</strong>
              <small>{deltaHint(k.vs_previous.total, `${formatMoney(k.subtotal)} sin IVA · ${formatMoney(k.tax)} IVA`)}</small>
            </div>
            <div className={`${styles.kpi} ${styles.kpiStatic} ${deltaTone(k.vs_previous.tickets) ? styles[`tone_${deltaTone(k.vs_previous.tickets)}`] : ''}`}>
              <span>Tickets emitidos</span>
              <strong>{formatNumber(k.tickets)}</strong>
              <small>{deltaHint(k.vs_previous.tickets, `${formatNumber(k.customers)} clientes · ${formatNumber(k.units)} u.`)}</small>
            </div>
            <div className={`${styles.kpi} ${styles.kpiStatic} ${deltaTone(k.vs_previous.avg_ticket) ? styles[`tone_${deltaTone(k.vs_previous.avg_ticket)}`] : ''}`}>
              <span>Ticket promedio</span>
              <strong>{formatMoney(k.avg_ticket)}</strong>
              <small>{deltaHint(k.vs_previous.avg_ticket, `${formatNumber(k.units_per_ticket)} u. por ticket`)}</small>
            </div>
            {d.show_margin && k.gross_margin !== undefined && (
              <div className={`${styles.kpi} ${styles.kpiStatic} ${k.gross_margin >= 0 ? styles.tone_success : styles.tone_danger}`}>
                <span>Margen bruto</span>
                <strong>{formatMoney(k.gross_margin)}</strong>
                <small>{k.margin_pct !== null && k.margin_pct !== undefined ? `${formatNumber(k.margin_pct)} % sobre subtotal · Costo ${formatMoney(k.cogs ?? 0)}` : `Costo ${formatMoney(k.cogs ?? 0)}`}</small>
              </div>
            )}
            <div className={`${styles.kpi} ${styles.kpiStatic} ${k.voided_count + k.returns_count > 0 ? styles.tone_warning : ''}`}>
              <span>Anulaciones y devoluciones</span>
              <strong>{formatMoney(k.voided_total + k.returns_total)}</strong>
              <small>{formatNumber(k.voided_count)} anuladas · {formatNumber(k.returns_count)} devoluciones · Desc. {formatMoney(k.discounts)}</small>
            </div>
          </div>

          <div className={styles.twoCols}>
            <section className={styles.card}>
              <h3>Ventas por día</h3>
              {daily.length === 0 ? (
                <p className={styles.muted}>Sin ventas en este período.</p>
              ) : (
                <div style={{ width: '100%', height: 240 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={daily} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                      <defs>
                        <linearGradient id="posDailyGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#2563eb" stopOpacity={0.28} />
                          <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--line)" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                      <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} tickFormatter={(v) => `$${v}`} />
                      <Tooltip content={<MoneyTooltip />} />
                      <Area type="monotone" dataKey="total" stroke="#2563eb" strokeWidth={2} fill="url(#posDailyGrad)" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </section>

            <section className={styles.card}>
              <h3>Ventas por hora del día</h3>
              {hourly.every((h) => h.tickets === 0) ? (
                <p className={styles.muted}>Sin movimientos horarios en este período.</p>
              ) : (
                <div style={{ width: '100%', height: 240 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={hourly} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--line)" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                      <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} tickFormatter={(v) => `$${v}`} />
                      <Tooltip content={<MoneyTooltip />} />
                      <Bar dataKey="total" fill="#10b981" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </section>
          </div>

          <div className={styles.twoCols}>
            <section className={styles.card}>
              <h3>Cobrado por forma de pago</h3>
              {d.by_method.length === 0 ? (
                <p className={styles.muted}>Sin cobros registrados.</p>
              ) : (
                <ul className={styles.panelList}>
                  {d.by_method.map((m) => {
                    const pct = totalMethods > 0 ? Math.round((m.amount / totalMethods) * 100) : 0;
                    return (
                      <li key={`${m.kind}-${m.name}`}>
                        <span>
                          {m.name} · <span className={styles.muted}>{formatNumber(m.tickets)} tickets ({pct} %)</span>
                        </span>
                        <strong>{formatMoney(m.amount)}</strong>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className={styles.card}>
              <h3>Categorías más vendidas</h3>
              {d.top_categories.length === 0 ? (
                <p className={styles.muted}>Sin ventas por categoría.</p>
              ) : (
                <ul className={styles.panelList}>
                  {d.top_categories.map((c) => (
                    <li key={c.name}>
                      <span>
                        {c.name} · <span className={styles.muted}>{formatNumber(c.units)} u.</span>
                      </span>
                      <strong>{formatMoney(c.total)}</strong>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section className={styles.card}>
            <h3>Rendimiento por cajero</h3>
            {d.by_cashier.length === 0 ? (
              <p className={styles.muted}>Sin actividad de cajeros en este período.</p>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Cajero</th>
                      <th className={styles.num}>Turnos</th>
                      <th className={styles.num}>Tickets</th>
                      <th className={styles.num}>Ticket prom.</th>
                      <th className={styles.num}>Descuentos</th>
                      <th className={styles.num}>Anuladas</th>
                      <th className={styles.num}>Dif. cierre</th>
                      <th className={styles.num}>Cajón manual</th>
                      <th className={styles.num}>Total vendido</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.by_cashier.map((c) => (
                      <tr key={c.name}>
                        <td><strong>{c.name}</strong></td>
                        <td className={styles.num}>{formatNumber(c.sessions)}</td>
                        <td className={styles.num}>{formatNumber(c.tickets)}</td>
                        <td className={styles.num}>{formatMoney(c.avg_ticket)}</td>
                        <td className={styles.num}>{formatMoney(c.discounts)}</td>
                        <td className={styles.num}>{formatNumber(c.voided)}</td>
                        <td className={styles.num}>
                          {c.differences > 0 ? <Badge tone="warning">{formatMoney(c.differences)}</Badge> : formatMoney(0)}
                        </td>
                        <td className={styles.num}>
                          {c.manual_drawer > 0 ? <Badge tone="info">{formatNumber(c.manual_drawer)}</Badge> : '0'}
                        </td>
                        <td className={styles.num}><strong>{formatMoney(c.total)}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className={styles.card}>
            <h3>Top 10 productos en caja</h3>
            {d.top_products.length === 0 ? (
              <p className={styles.muted}>Sin productos vendidos.</p>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th className={styles.num}>Unidades</th>
                      <th className={styles.num}>Total</th>
                      {d.show_margin && <th className={styles.num}>Margen</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {d.top_products.map((p) => (
                      <tr key={p.id}>
                        <td>
                          <strong>{p.name}</strong>
                          {p.sku && <span className={styles.muted}>{p.sku}</span>}
                        </td>
                        <td className={styles.num}>{formatNumber(p.units)}</td>
                        <td className={styles.num}><strong>{formatMoney(p.total)}</strong></td>
                        {d.show_margin && <td className={styles.num}>{formatMoney(p.margin ?? 0)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
