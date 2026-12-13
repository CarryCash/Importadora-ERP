'use client';

import Link from 'next/link';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Boxes, CircleDollarSign, Ship, Store, Users } from 'lucide-react';
import { KpiCard, PageHeader, Skeleton } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import { useTheme } from '@/components/ThemeProvider';
import { MODULES, canAccessModule, isAdmin, isModuleEnabled } from '@/modules/registry';
import styles from './dashboard.module.css';

/*
 * Inicio de una importadora/distribuidora ecuatoriana: ventas (con IVA y margen), cajas y
 * turnos, cartera por cobrar, inventario, importaciones en camino y alertas para corregir.
 * Los datos vienen de GET /api/dashboard/overview (fechas en la zona horaria de la empresa).
 */

interface Overview {
  today: string;
  sales: {
    today: { count: number; total: number; tax: number };
    yesterday_total: number;
    month: { count: number; total: number; tax: number; net: number; margin: number; margin_percent: number | null };
    last7: Array<{ day: string; total: number; count: number }>;
    top_products: Array<{ id: string; name: string; sku: string | null; units: number; total: number }>;
  };
  cash: { open: number; expired: number; differences_today: number; with_difference_today: number };
  receivables: { total: number; overdue: number; customers: number };
  inventory: {
    value: number;
    products: number;
    out_of_stock: number;
    low_stock: number;
    expiring: Array<{ name: string; batch_number: string; expiration_date: string; quantity: number }>;
  };
  imports: {
    in_transit: Array<{ id: string; bl_number: string | null; tracking_number: string | null; status: string; estimated_arrival: string | null; total_cost: number; country: string | null; supplier_name: string; pending_units: number }>;
    iva_credit_month: number;
  };
  alerts: {
    products_no_price: number;
    products_iva_invalid: number;
    customers_ruc_no_email: number;
    cashiers_without_register: number;
    credit_requests_pending: number;
    company_incomplete: boolean;
  };
}

const IMPORT_STATUS: Record<string, string> = {
  PENDING: 'Pedido',
  IN_TRANSIT: 'En tránsito',
  CUSTOMS: 'En aduana',
  RECEIVING: 'Recibiendo',
};

const WEEKDAY = new Intl.DateTimeFormat('es-EC', { weekday: 'short' });
const dayLabel = (iso: string) => WEEKDAY.format(new Date(`${iso}T12:00:00`)).replace('.', '');
const daysUntil = (iso: string, today: string) => Math.round((new Date(`${iso}T12:00:00`).getTime() - new Date(`${today}T12:00:00`).getTime()) / 86_400_000);

export default function DashboardPage() {
  const { user } = useAuth();
  const { preferences } = useTheme();
  // Sin permiso de Inicio (cajero, bodeguero…): se muestran sus pantallas en lugar de un error (D42).
  const canSee = user?.role === 'admin' || !user?.permissions || user.permissions.includes('dashboard.read');
  const data = useApiQuery<Overview>(canSee ? '/api/dashboard/overview' : null, { staleTime: 60_000 });
  const d = data.data;

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Buenos días' : hour < 19 ? 'Buenas tardes' : 'Buenas noches';

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow={d ? formatDate(d.today) : undefined}
        title={`${greeting}${user?.full_name ? `, ${user.full_name.split(' ')[0]}` : ''}`}
        description={canSee ? 'Así va el negocio hoy.' : 'Entra a lo que necesitas desde aquí o desde el menú.'}
      />

      {isAdmin(user ?? {}) && !preferences.setupCompletedAt && (
        <section className={styles.card}>
          <h2>Configura tu empresa</h2>
          <p>Elige el tipo de negocio (importadora, distribuidora o negocio pequeño) y el ERP enciende solo las funciones que usas. Son cuatro pasos y todo se puede cambiar después.</p>
          <Link href="/setup">Abrir la configuración inicial</Link>
        </section>
      )}
      {!canSee && (
        <section className={styles.card}>
          <h2>Tus pantallas</h2>
          <ul className={styles.list}>
            {MODULES.filter((m) => m.id !== 'dashboard' && m.status === 'available' && canAccessModule(m, user) && isModuleEnabled(m, preferences.enabledModules)).map((m) => (
              <li key={m.id}><Link href={m.path}>{m.name}</Link></li>
            ))}
            <li><Link href="/profile">Mi perfil</Link></li>
          </ul>
        </section>
      )}
      {canSee && data.loading && <Skeleton height={420} />}
      {data.error && <p className={styles.error}>{data.error.message}</p>}
      {d && (
        <>
          <Alerts alerts={d.alerts} cash={d.cash} />

          <section className={styles.kpis} aria-label="Indicadores principales">
            <KpiCard
              label="Ventas de hoy"
              value={formatMoney(d.sales.today.total)}
              hint={`${formatNumber(d.sales.today.count)} ventas · ${trend(d.sales.today.total, d.sales.yesterday_total)}`}
            />
            <KpiCard
              label="Ventas del mes"
              value={formatMoney(d.sales.month.total)}
              hint={`${formatNumber(d.sales.month.count)} ventas · IVA cobrado ${formatMoney(d.sales.month.tax)}`}
            />
            <KpiCard
              label="Margen bruto del mes"
              value={d.sales.month.margin_percent !== null ? `${formatNumber(d.sales.month.margin_percent)} %` : '—'}
              hint={`${formatMoney(d.sales.month.margin)} sobre ${formatMoney(d.sales.month.net)} sin IVA`}
            />
            <KpiCard
              label="Por cobrar"
              value={formatMoney(d.receivables.total)}
              hint={d.receivables.overdue > 0 ? `${formatMoney(d.receivables.overdue)} vencido · ${d.receivables.customers} clientes` : `${d.receivables.customers} clientes · nada vencido`}
            />
            <KpiCard label="Inventario a costo" value={formatMoney(d.inventory.value)} hint={`${formatNumber(d.inventory.products)} productos activos`} />
            <KpiCard label="Crédito de IVA en importaciones" value={formatMoney(d.imports.iva_credit_month)} hint="Del mes: se descuenta del IVA de tus ventas" />
          </section>

          <div className={styles.grid}>
            <section className={styles.card}>
              <header className={styles.cardHead}>
                <h2><CircleDollarSign size={18} aria-hidden="true" /> Ventas de los últimos 7 días</h2>
                <Link href="/cash-registers">Ver ventas</Link>
              </header>
              <Bars days={d.sales.last7} today={d.today} />
            </section>

            <section className={styles.card}>
              <header className={styles.cardHead}>
                <h2><Store size={18} aria-hidden="true" /> Cajas</h2>
                <Link href="/cash-registers">Cajas y turnos</Link>
              </header>
              <ul className={styles.stats}>
                <li><span>Turnos abiertos ahora</span><strong>{d.cash.open}</strong></li>
                <li className={d.cash.expired ? styles.bad : undefined}><span>Turnos vencidos sin cerrar</span><strong>{d.cash.expired}</strong></li>
                <li className={d.cash.differences_today ? styles.warnRow : undefined}>
                  <span>Diferencia de caja hoy</span>
                  <strong>{formatMoney(d.cash.differences_today)}</strong>
                </li>
              </ul>
            </section>

            <section className={styles.card}>
              <header className={styles.cardHead}>
                <h2><Boxes size={18} aria-hidden="true" /> Inventario</h2>
                <Link href="/products">Productos</Link>
              </header>
              <ul className={styles.stats}>
                <li className={d.inventory.out_of_stock ? styles.bad : undefined}>
                  <Link href="/products">Sin stock</Link>
                  <strong>{d.inventory.out_of_stock}</strong>
                </li>
                <li className={d.inventory.low_stock ? styles.warnRow : undefined}>
                  <Link href="/products">Bajo el stock mínimo</Link>
                  <strong>{d.inventory.low_stock}</strong>
                </li>
              </ul>
              {d.inventory.expiring.length > 0 && (
                <>
                  <h3 className={styles.subTitle}>Lotes que vencen en 60 días</h3>
                  <ul className={styles.list}>
                    {d.inventory.expiring.map((l) => {
                      const days = daysUntil(l.expiration_date, d.today);
                      return (
                        <li key={`${l.name}-${l.batch_number}`}>
                          <span>{l.name}<span className={styles.muted}>Lote {l.batch_number} · {formatNumber(l.quantity)} u.</span></span>
                          <strong className={days <= 15 ? styles.badText : undefined}>{days < 0 ? 'Vencido' : `${days} días`}</strong>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </section>

            <section className={styles.card}>
              <header className={styles.cardHead}>
                <h2><Ship size={18} aria-hidden="true" /> Importaciones en camino</h2>
                <Link href="/imports">Importaciones</Link>
              </header>
              {d.imports.in_transit.length === 0 ? (
                <p className={styles.muted}>No hay importaciones pendientes de recibir.</p>
              ) : (
                <ul className={styles.list}>
                  {d.imports.in_transit.map((i) => {
                    const days = i.estimated_arrival ? daysUntil(i.estimated_arrival, d.today) : null;
                    return (
                      <li key={i.id}>
                        <Link href={`/imports/${i.id}`} className={styles.listLink}>
                          {i.supplier_name}
                          <span className={styles.muted}>
                            {IMPORT_STATUS[i.status] ?? i.status} · {i.bl_number || i.tracking_number || 'sin BL'} · {formatNumber(i.pending_units)} u. · {formatMoney(i.total_cost)}
                          </span>
                        </Link>
                        <strong className={days !== null && days < 0 ? styles.badText : undefined}>
                          {days === null ? 'Sin ETA' : days < 0 ? `Atrasada ${-days} d` : days === 0 ? 'Llega hoy' : `En ${days} d`}
                        </strong>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className={styles.card}>
              <header className={styles.cardHead}>
                <h2><ArrowUpRight size={18} aria-hidden="true" /> Más vendidos del mes</h2>
              </header>
              {d.sales.top_products.length === 0 ? (
                <p className={styles.muted}>Aún no hay ventas este mes.</p>
              ) : (
                <ol className={styles.ranking}>
                  {d.sales.top_products.map((p) => (
                    <li key={p.id}>
                      <span>{p.name}<span className={styles.muted}>{formatNumber(p.units)} u.</span></span>
                      <strong>{formatMoney(p.total)}</strong>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <section className={styles.card}>
              <header className={styles.cardHead}>
                <h2><Users size={18} aria-hidden="true" /> Cartera</h2>
                <Link href="/customers">Clientes</Link>
              </header>
              <ul className={styles.stats}>
                <li><span>Saldo por cobrar</span><strong>{formatMoney(d.receivables.total)}</strong></li>
                <li className={d.receivables.overdue ? styles.bad : undefined}><span>Vencido</span><strong>{formatMoney(d.receivables.overdue)}</strong></li>
                <li className={d.alerts.credit_requests_pending ? styles.warnRow : undefined}>
                  <Link href="/customers">Solicitudes de crédito por aprobar</Link>
                  <strong>{d.alerts.credit_requests_pending}</strong>
                </li>
              </ul>
            </section>
          </div>
        </>
      )}
    </main>
  );
}

function trend(today: number, yesterday: number) {
  if (!yesterday) return today ? 'ayer sin ventas' : 'sin ventas ayer';
  const diff = Math.round(((today - yesterday) / yesterday) * 100);
  return `${diff >= 0 ? '+' : ''}${diff} % vs. ayer`;
}

function Bars({ days, today }: { days: Overview['sales']['last7']; today: string }) {
  const max = Math.max(1, ...days.map((d) => d.total));
  const total = days.reduce((s, d) => s + d.total, 0);
  return (
    <div>
      <div className={styles.bars} role="img" aria-label={`Ventas de los últimos 7 días: ${formatMoney(total)}`}>
        {days.map((d) => (
          <div key={d.day} className={styles.barCol} title={`${formatDate(d.day)}: ${formatMoney(d.total)} (${d.count} ventas)`}>
            <span className={styles.barValue}>{d.total ? formatMoney(d.total, { decimals: false }) : ''}</span>
            <div className={[styles.bar, d.day === today && styles.barToday].filter(Boolean).join(' ')} style={{ height: `${Math.max(2, (d.total / max) * 100)}%` }} />
            <span className={styles.barLabel}>{d.day === today ? 'Hoy' : dayLabel(d.day)}</span>
          </div>
        ))}
      </div>
      <p className={styles.muted}>Total de la semana: {formatMoney(total)}</p>
    </div>
  );
}

function Alerts({ alerts, cash }: { alerts: Overview['alerts']; cash: Overview['cash'] }) {
  const items: Array<{ text: string; href: string }> = [];
  if (alerts.company_incomplete) items.push({ text: 'Completa los datos tributarios de la empresa (RUC, dirección matriz, correo).', href: '/company' });
  if (alerts.products_iva_invalid) items.push({ text: `${alerts.products_iva_invalid} productos con una tarifa de IVA no vigente.`, href: '/products' });
  if (alerts.products_no_price) items.push({ text: `${alerts.products_no_price} productos activos sin precio de venta.`, href: '/products' });
  if (cash.expired) items.push({ text: `${cash.expired} turnos de caja vencidos sin cerrar.`, href: '/cash-registers' });
  if (alerts.cashiers_without_register) items.push({ text: `${alerts.cashiers_without_register} cajeros sin caja asignada.`, href: '/cash-registers' });
  if (alerts.customers_ruc_no_email) items.push({ text: `${alerts.customers_ruc_no_email} clientes con RUC sin correo para la factura electrónica.`, href: '/customers' });
  if (!items.length) return null;
  return (
    <section className={styles.alerts} aria-label="Pendientes por corregir">
      <h2><AlertTriangle size={18} aria-hidden="true" /> Por corregir</h2>
      <ul>
        {items.map((i) => (
          <li key={i.text}>
            <Link href={i.href}>
              {i.text} <ArrowDownRight size={14} aria-hidden="true" className={styles.alertArrow} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
