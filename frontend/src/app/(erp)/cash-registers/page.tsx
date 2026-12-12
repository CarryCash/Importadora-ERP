'use client';

import { Suspense, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ExternalLink, Pencil, Plus, Power, Printer, Save, Trash2 } from 'lucide-react';
import { Badge, Button, DataTable, Dialog, Field, Input, KpiCard, PageHeader, Select, Skeleton, Tabs, Textarea, useFeedback, type Column } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { MOVEMENT_LABELS, PAYMENT_LABELS, type MovementType, type PaymentMethod, type SessionReport, type Terminal, type Ticket } from '@/app/(pos)/pos/pos-api';
import { INTERNAL_NOTICE, PrintArea, ReportView, TicketView } from '@/app/(pos)/pos/_components/Printable';
import { openAttachment } from '@/app/(pos)/pos/_components/PaymentFields';
import { HoldsVoidsTab, ReasonsEditor } from './HoldsVoidsTab';
import { OfflineSalesTab } from './OfflineSalesTab';
import { DevicesTab } from './DevicesTab';
import { CardRoutesTab, PricingTab, ShortcutsTab } from './PosConfigTabs';
import styles from './cash-registers.module.css';
import { useOnChange } from '@/lib/use-on-change';

/*
 * Cajas y turnos (vista del administrador). El POS es una aplicación aparte (/pos);
 * aquí se controla todo lo que pasa en él:
 *   - Turnos: cada apertura de caja dura 8 h (parámetro); X/Z y cierre forzado.
 *   - Cajeros: a cada cajero (por su usuario) se le asigna una caja.
 *   - Ventas: todas las ventas del POS por fecha, caja y cajero.
 *   - Reportes de caja (D52): por cajero, medio de pago, movimientos, diferencias, devoluciones,
 *     descuentos y anuladas, por rango de fechas. Son internos: no reemplazan comprobantes del SRI.
 *   - Parámetros: horas de turno, límite de consumidor final y descuento del cajero.
 */

interface SessionRow {
  id: string;
  status: 'open' | 'closed';
  opened_at: string;
  closed_at: string | null;
  shift_ends_at: string | null;
  terminal_code: string;
  terminal_name: string;
  cashier_name: string | null;
  branch_name: string;
  opening_float: number;
  expected_cash: number | null;
  counted_cash: number | null;
  difference: number | null;
  z_number: number | null;
  forced_close: boolean;
  opened_offline?: boolean;
  sales_count: number;
  sales_total: number;
}

interface CashierRow {
  user_id: string;
  username: string;
  full_name: string | null;
  is_active: boolean;
  roles: string[];
  terminal_id: string | null;
  terminal_code: string | null;
  custom_shift_hours: number | null;
  effective_shift_hours: number;
  open_session_id: string | null;
  open_session_shift_ends_at: string | null;
  open_session_terminal_code: string | null;
}

interface SaleRow {
  id: string;
  sale_number: string;
  created_at: string;
  status: 'completed' | 'cancelled';
  total_amount: number;
  terminal_code: string;
  cashier_name: string | null;
  customer_name: string;
  customer_identification: string | null;
  methods: PaymentMethod[];
}

interface SalesReport {
  sales: SaleRow[];
  totals: { count: number; total: number; voided_count: number; by_method: Array<{ method: PaymentMethod; count: number; amount: number }> };
}

interface PosSettings {
  shift_hours: number;
  final_consumer_max_amount: number;
  cashier_max_discount_percent: number;
  /** Diferencia de cierre que el cajero justifica solo; por encima la aprueba un supervisor (D52). */
  difference_approval_amount?: number;
  /** Ventas en espera (D53): horas hasta que vencen y si apartan la mercadería. */
  hold_hours?: number;
  hold_reserve_stock?: boolean;
  /** D54: vender sin stock (queda pendiente) y etiquetas de balanza. */
  allow_negative_stock?: boolean;
  scale_enabled?: boolean;
  scale_prefix?: string;
  scale_mode?: 'weight' | 'price';
  /** Pantalla del cliente (D58): mensaje con la caja libre. */
  display_message?: string;
  /** Días de validez del vale de cambio (D60). */
  exchange_voucher_days?: number;
  /** Venta sin conexión (D61). */
  offline_enabled?: boolean;
  offline_max_amount?: number;
  offline_catalog_hours?: number;
  offline_credit_enabled?: boolean;
  offline_vouchers_enabled?: boolean;
  offline_serials_enabled?: boolean;
  offline_open_enabled?: boolean;
  offline_open_hours?: number;
  /** Descuento máximo por puesto (D51); null: usa el general. */
  role_limits?: Array<{ role_key: string; display_name: string; max_percent: number | null }>;
}

// Fecha local del equipo (en Ecuador, UTC−5): toISOString daría el día siguiente después de las 19:00.
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

function shiftState(row: { status: string; shift_ends_at: string | null }) {
  if (row.status === 'closed') return { tone: 'neutral' as const, label: 'Cerrado' };
  if (row.shift_ends_at && new Date(row.shift_ends_at).getTime() <= Date.now()) return { tone: 'danger' as const, label: 'Turno vencido' };
  return { tone: 'success' as const, label: 'Abierto' };
}

const TAB_IDS = ['shifts', 'cashiers', 'sales', 'reports', 'holds', 'offline', 'devices', 'settings', 'shortcuts', 'pricing', 'cards'];
const UUID = /^[0-9a-f-]{36}$/i;

export default function CashRegistersPage() {
  return (
    <Suspense fallback={null}>
      <CashRegistersView />
    </Suspense>
  );
}

function CashRegistersView() {
  const { user } = useAuth();
  // Enlaces del buscador (D66): ?tab=sales&sale=<id> abre esa venta.
  const params = useSearchParams();
  const router = useRouter();
  const askedTab = params.get('tab');
  const askedSale = params.get('sale');
  const permissions = user?.permissions ?? [];
  const isAdmin = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r)));
  const canManage = isAdmin || permissions.includes('pos.terminals');
  const canSupervise = isAdmin || permissions.includes('pos.supervise');
  const canVoid = isAdmin || permissions.includes('pos.void');
  const canReports = isAdmin || permissions.includes('pos.reports');
  const [tab, setTab] = useState(askedTab && TAB_IDS.includes(askedTab) ? askedTab : 'shifts');
  const [sale, setSale] = useState<string | null>(askedSale && UUID.test(askedSale) ? askedSale : null);
  useOnChange(`${askedTab}|${askedSale}`, () => {
    if (askedTab && TAB_IDS.includes(askedTab)) setTab(askedTab);
    if (askedSale && UUID.test(askedSale)) setSale(askedSale);
  });

  const tabs = [
    { id: 'shifts', label: 'Turnos' },
    { id: 'cashiers', label: 'Cajeros y cajas' },
    { id: 'sales', label: 'Ventas del POS' },
    { id: 'reports', label: 'Reportes de caja' },
    { id: 'holds', label: 'Esperas, devoluciones y anulaciones' },
    { id: 'offline', label: 'Ventas sin conexión' },
    ...(canManage || canReports ? [{ id: 'devices', label: 'Dispositivos' }] : []),
    ...(canManage ? [{ id: 'settings', label: 'Parámetros' }] : []),
    ...(canManage ? [{ id: 'shortcuts', label: 'Atajos de teclado' }] : []),
    ...(canManage ? [{ id: 'pricing', label: 'Precios y margen' }] : []),
    ...(canManage ? [{ id: 'cards', label: 'Tarjetas por adquirente' }] : []),
  ];

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Punto de venta"
        title="Cajas y turnos"
        description="Controla los turnos de cada caja, qué cajero usa cada una y todas las ventas del punto de venta."
        actions={
          <Button variant="secondary" icon={<ExternalLink size={16} />} onClick={() => window.open('/pos', '_blank', 'noopener')}>
            Abrir el POS
          </Button>
        }
      />
      <Tabs items={tabs} value={tab} onChange={setTab} label="Secciones de cajas y turnos">
        {tab === 'shifts' && <ShiftsTab canSupervise={canSupervise} />}
        {tab === 'cashiers' && <CashiersTab canManage={canManage} />}
        {tab === 'sales' && <SalesTab onOpen={setSale} />}
        {tab === 'reports' && <CashReportsTab />}
        {tab === 'holds' && <HoldsVoidsTab canVoid={canVoid} />}
        {tab === 'offline' && <OfflineSalesTab canManage={canManage} />}
        {tab === 'devices' && <DevicesTab canManage={canManage} canReports={canReports} />}
        {tab === 'settings' && canManage && <SettingsTab />}
        {tab === 'shortcuts' && canManage && <ShortcutsTab />}
        {tab === 'pricing' && canManage && <PricingTab />}
        {tab === 'cards' && canManage && <CardRoutesTab />}
      </Tabs>
      {sale && (
        <SaleDetailDialog
          id={sale}
          onClose={() => {
            setSale(null);
            if (askedSale) router.replace('/cash-registers?tab=sales', { scroll: false });
          }}
        />
      )}
    </main>
  );
}

/** Venta del POS vista desde el ERP (D66): el mismo ticket interno, con opción de imprimir. */
function SaleDetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const detail = useApiQuery<Ticket>(`/api/pos/sales/${id}/detail`, { staleTime: 0 });
  const t = detail.data;
  return (
    <Dialog
      open
      onClose={onClose}
      title={t ? `Venta ${t.sale_number}` : 'Venta'}
      description={t ? `${formatDateTime(t.created_at)} · ${t.terminal_code} · ${t.cashier_name ?? 'Cajero'}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cerrar</Button>
          {t && <Button icon={<Printer size={16} />} onClick={() => window.print()}>Imprimir</Button>}
        </>
      }
    >
      {detail.loading && <Skeleton height={240} />}
      {detail.error && <p className={styles.error}>{detail.error.message}</p>}
      {t && (
        <>
          <TicketView ticket={t} />
          <PrintArea paperWidth={t.paper_width ?? 80}>
            <TicketView ticket={t} />
          </PrintArea>
        </>
      )}
    </Dialog>
  );
}

/* ─── Turnos ──────────────────────────────────────────────────────────────── */

function ShiftsTab({ canSupervise }: { canSupervise: boolean }) {
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [status, setStatus] = useState('');
  const sessions = useApiQuery<SessionRow[]>(`/api/pos/sessions?from=${from}&to=${to}${status ? `&status=${status}` : ''}`, { staleTime: 0 });
  const [selected, setSelected] = useState<SessionRow | null>(null);

  const rows = sessions.data ?? [];
  const open = rows.filter((r) => r.status === 'open');
  const differences = rows.reduce((sum, r) => sum + (r.difference ?? 0), 0);

  const columns: Column<SessionRow>[] = [
    { key: 'terminal_code', header: 'Caja', render: (r) => <><strong>{r.terminal_code}</strong><span className={styles.muted}>{r.branch_name}</span></>, sortValue: (r) => r.terminal_code },
    { key: 'cashier_name', header: 'Cajero', sortValue: (r) => r.cashier_name ?? '' },
    { key: 'opened_at', header: 'Inicio del turno', render: (r) => formatDateTime(r.opened_at), sortValue: (r) => r.opened_at },
    {
      key: 'shift_ends_at',
      header: 'Fin',
      render: (r) => (r.closed_at ? formatDateTime(r.closed_at) : r.shift_ends_at ? `Hasta ${formatDateTime(r.shift_ends_at)}` : '—'),
    },
    { key: 'status', header: 'Estado', render: (r) => { const s = shiftState(r); return (<><Badge tone={s.tone}>{s.label}{r.forced_close ? ' (forzado)' : ''}</Badge>{r.opened_offline && <> <Badge tone="warning">Abierto sin conexión</Badge></>}</>); } },
    { key: 'sales_count', header: 'Ventas', align: 'right', render: (r) => formatNumber(r.sales_count), sortValue: (r) => r.sales_count },
    { key: 'sales_total', header: 'Total', align: 'right', render: (r) => formatMoney(r.sales_total), sortValue: (r) => r.sales_total },
    {
      key: 'difference',
      header: 'Diferencia',
      align: 'right',
      render: (r) => (r.difference === null ? '—' : <span className={r.difference === 0 ? undefined : r.difference > 0 ? styles.positive : styles.negative}>{formatMoney(r.difference)}</span>),
      sortValue: (r) => r.difference,
    },
    { key: 'z_number', header: 'Z', align: 'right', render: (r) => (r.z_number ? `N.º ${r.z_number}` : '—') },
  ];

  return (
    <div className={styles.stack}>
      <div className={styles.filters}>
        <Field label="Desde"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Hasta"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Estado">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Todos</option>
            <option value="open">Abiertos</option>
            <option value="closed">Cerrados</option>
          </Select>
        </Field>
      </div>
      <div className={styles.kpis}>
        <KpiCard label="Turnos" value={formatNumber(rows.length)} hint={`${open.length} abiertos ahora`} />
        <KpiCard label="Vendido" value={formatMoney(rows.reduce((s, r) => s + r.sales_total, 0))} hint={`${formatNumber(rows.reduce((s, r) => s + r.sales_count, 0))} ventas`} />
        <KpiCard label="Diferencias de caja" value={formatMoney(differences)} hint="Sobrantes (+) y faltantes (−) al cerrar" />
      </div>
      <DataTable
        caption="Turnos de caja"
        columns={columns}
        rows={rows}
        getRowKey={(r) => r.id}
        loading={sessions.loading}
        emptyTitle="Sin turnos en estas fechas"
        emptyDescription="Cuando un cajero abre su caja en el POS, el turno aparece aquí."
        onRowClick={setSelected}
      />
      {selected && <SessionDialog session={selected} canSupervise={canSupervise} onClose={() => setSelected(null)} onChanged={() => { setSelected(null); void sessions.refresh(); }} />}
    </div>
  );
}

function SessionDialog({ session, canSupervise, onClose, onChanged }: { session: SessionRow; canSupervise: boolean; onClose: () => void; onChanged: () => void }) {
  const { toast } = useFeedback();
  const report = useApiQuery<SessionReport>(`/api/pos/sessions/${session.id}/report`, { staleTime: 0 });
  const [forcing, setForcing] = useState(false);
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  async function forceClose() {
    const amount = Number(counted.replace(',', '.'));
    if (!Number.isFinite(amount) || amount < 0 || !reason.trim()) return;
    setSaving(true);
    try {
      await api.post(`/api/pos/sessions/${session.id}/force-close`, { counted_cash: Math.round(amount * 100) / 100, notes: reason.trim() });
      toast(`Turno de ${session.terminal_code} cerrado.`, 'success');
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo cerrar el turno.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title={`${session.terminal_code} · ${session.cashier_name ?? 'Cajero'}`}
      description={`Turno iniciado ${formatDateTime(session.opened_at)}`}
      footer={
        <>
          {report.data && (
            <Button variant="secondary" icon={<Printer size={16} />} onClick={() => window.print()}>
              Imprimir {report.data.report_type}
            </Button>
          )}
          {canSupervise && session.status === 'open' && !forcing && (
            <Button variant="danger" onClick={() => setForcing(true)}>
              Forzar cierre
            </Button>
          )}
          <Button onClick={onClose}>Cerrar</Button>
        </>
      }
    >
      {report.loading && <Skeleton height={240} />}
      {report.error && <p className={styles.error}>{report.error.message}</p>}
      {forcing && (
        <div className={styles.forceBox}>
          <p>Úsalo si el cajero no cerró su caja (turno vencido o abandonado). Cuenta el efectivo de la gaveta.</p>
          <div className={styles.filters}>
            <Field label="Efectivo contado (USD)"><Input inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} /></Field>
          </div>
          <Field label="Motivo (obligatorio)"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} /></Field>
          <div className={styles.actions}>
            <Button variant="ghost" onClick={() => setForcing(false)} disabled={saving}>Cancelar</Button>
            <Button variant="danger" loading={saving} disabled={!counted.trim() || !reason.trim()} onClick={() => void forceClose()}>Cerrar turno</Button>
          </div>
        </div>
      )}
      {report.data && (
        <>
          <ReportView report={report.data} />
          <PrintArea>
            <ReportView report={report.data} />
          </PrintArea>
        </>
      )}
    </Dialog>
  );
}

/* ─── Cajeros y cajas ─────────────────────────────────────────────────────── */

function HoursInput({ row, companyHours, canManage, onSaved }: { row: CashierRow; companyHours: number; canManage: boolean; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [value, setValue] = useState(row.custom_shift_hours === null ? '' : String(row.custom_shift_hours));
  const [saving, setSaving] = useState(false);
  const initial = row.custom_shift_hours === null ? '' : String(row.custom_shift_hours);

  async function save(next: string) {
    if (next === initial) return;
    const hours = next.trim() === '' ? null : Number(next.replace(',', '.'));
    if (hours !== null && (!Number.isFinite(hours) || hours < 1 || hours > 24)) {
      toast('Las horas deben estar entre 1 y 24.', 'error');
      setValue(initial);
      return;
    }
    setSaving(true);
    try {
      await api.put(`/api/pos/cashiers/${row.user_id}/shift`, { shift_hours: hours });
      toast(hours === null ? `${row.full_name || row.username}: vuelve a ${companyHours} h (empresa).` : `${row.full_name || row.username}: turnos de ${hours} h desde su próxima apertura.`, 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudieron guardar las horas.'), 'error');
      setValue(initial);
    } finally {
      setSaving(false);
    }
  }

  if (!canManage) return <>{row.effective_shift_hours} h{row.custom_shift_hours === null ? ' (empresa)' : ''}</>;
  return (
    <div className={styles.hoursCell}>
      <Input
        aria-label={`Horas de turno de ${row.full_name || row.username}`}
        inputMode="decimal"
        value={value}
        disabled={saving}
        placeholder={`${companyHours} (empresa)`}
        onChange={(e) => setValue(e.target.value)}
        onBlur={(e) => void save(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      <span>h</span>
    </div>
  );
}

interface TerminalDraft {
  id?: string;
  branch_id: string;
  code: string;
  name: string;
  emission_point: string;
  paper_width?: 58 | 80;
  print_copies?: number;
  auto_print?: boolean;
  default_mode?: 'keyboard' | 'touch';
  /** Fondo fijo de apertura (D64); null = sin fondo fijo. */
  opening_fund?: number | null;
}

function TerminalDialog({ draft, branches, onClose, onSaved }: { draft: TerminalDraft; branches: Array<{ id: string; name: string }>; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({ ...draft, paper_width: draft.paper_width ?? 80, print_copies: draft.print_copies ?? 1, auto_print: draft.auto_print ?? false, default_mode: draft.default_mode ?? 'keyboard' });
  const [fund, setFund] = useState(draft.opening_fund === null || draft.opening_fund === undefined ? '' : String(draft.opening_fund));
  const fundValue = fund.trim() === '' ? null : Number(fund.replace(',', '.'));
  const fundInvalid = fundValue !== null && (!Number.isFinite(fundValue) || fundValue < 0);
  const [saving, setSaving] = useState(false);
  const editing = Boolean(draft.id);

  async function save() {
    setSaving(true);
    try {
      const printer = { paper_width: form.paper_width, print_copies: form.print_copies, auto_print: form.auto_print, default_mode: form.default_mode, opening_fund: fundValue };
      if (editing) await api.patch(`/api/pos/terminals/${draft.id}`, { name: form.name, emission_point: form.emission_point, ...printer });
      else {
        const created = await api.post<{ id?: string }>('/api/pos/terminals', { branch_id: form.branch_id, code: form.code, name: form.name, emission_point: form.emission_point });
        if (created?.id) await api.patch(`/api/pos/terminals/${created.id}`, printer);
      }
      toast(editing ? 'Caja actualizada.' : 'Caja creada. Asígnala a un cajero.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar la caja.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={editing ? `Editar ${draft.code}` : 'Nueva caja'}
      description="El punto de emisión (3 dígitos) es el que usará la factura electrónica del SRI en esta caja."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={fundInvalid || !form.name.trim() || (!editing && (!form.code.trim() || !form.branch_id))} onClick={() => void save()}>
            {editing ? 'Guardar' : 'Crear caja'}
          </Button>
        </>
      }
    >
      <div className={styles.formGrid}>
        {!editing && (
          <>
            <Field label="Sucursal">
              <Select value={form.branch_id} onChange={(e) => setForm({ ...form, branch_id: e.target.value })}>
                <option value="">Elige…</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Código" hint="Letras, números y guiones. Ej.: CAJA-02">
              <Input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} maxLength={20} />
            </Field>
          </>
        )}
        <Field label="Nombre">
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Caja 2 · Mostrador" />
        </Field>
        <Field
          label="Fondo fijo de apertura (USD)"
          error={fundInvalid ? 'Escribe un importe válido.' : undefined}
          hint="Lo que dejas en esta caja para dar vuelto. El cajero cuenta sin ver este valor; si no cuadra, la apertura necesita la clave de un supervisor. Vacío: sin fondo fijo."
        >
          <Input inputMode="decimal" value={fund} onChange={(e) => setFund(e.target.value)} placeholder="Ej.: 50,00" />
        </Field>
        <Field label="Punto de emisión (SRI)">
          <Input value={form.emission_point} inputMode="numeric" maxLength={3} onChange={(e) => setForm({ ...form, emission_point: e.target.value.replace(/\D/g, '') })} />
        </Field>
        <Field label="Papel de la impresora" hint="Ancho del rollo de la impresora térmica de esta caja.">
          <Select value={String(form.paper_width)} onChange={(e) => setForm({ ...form, paper_width: e.target.value === '58' ? 58 : 80 })}>
            <option value="80">80 mm</option>
            <option value="58">58 mm</option>
          </Select>
        </Field>
        <Field label="Copias del ticket">
          <Select value={String(form.print_copies)} onChange={(e) => setForm({ ...form, print_copies: Number(e.target.value) })}>
            <option value="1">1 copia</option>
            <option value="2">2 copias</option>
            <option value="3">3 copias</option>
          </Select>
        </Field>
        <Field label="Imprimir al cobrar" hint="Abre la impresión del ticket apenas se registra la venta.">
          <Select value={form.auto_print ? 'yes' : 'no'} onChange={(e) => setForm({ ...form, auto_print: e.target.value === 'yes' })}>
            <option value="no">No, imprimir con el botón</option>
            <option value="yes">Sí, imprimir solo</option>
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}

function CashiersTab({ canManage }: { canManage: boolean }) {
  const { toast, confirm } = useFeedback();
  const cashiers = useApiQuery<CashierRow[]>('/api/pos/cashiers', { staleTime: 0 });
  const terminals = useApiQuery<Terminal[]>('/api/pos/terminals', { staleTime: 0 });
  const settings = useApiQuery<PosSettings>('/api/pos/settings');
  const branches = useApiQuery<Array<{ id: string; name: string }>>(canManage ? '/api/pos/branches' : null);
  const [saving, setSaving] = useState<string | null>(null);
  const [terminalDraft, setTerminalDraft] = useState<TerminalDraft | null>(null);
  const companyHours = settings.data?.shift_hours ?? 8;

  const refreshAll = () => Promise.all([cashiers.refresh(), terminals.refresh()]);

  async function assign(userId: string, terminalId: string) {
    setSaving(userId);
    try {
      await api.put(`/api/pos/cashiers/${userId}/assignment`, { terminal_id: terminalId || null });
      toast(terminalId ? 'Caja asignada.' : 'Asignación quitada.', 'success');
      await refreshAll();
    } catch (error) {
      toast(message(error, 'No se pudo asignar la caja.'), 'error');
    } finally {
      setSaving(null);
    }
  }

  async function toggleTerminal(t: Terminal) {
    try {
      await api.patch(`/api/pos/terminals/${t.id}`, { is_active: !t.is_active });
      toast(t.is_active ? `${t.code} desactivada.` : `${t.code} activada.`, 'success');
      await refreshAll();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar la caja.'), 'error');
    }
  }

  async function deleteTerminal(t: Terminal) {
    const ok = await confirm({
      title: `Eliminar ${t.code}`,
      message: 'Solo se puede eliminar una caja que nunca tuvo turnos. Si ya se usó, desactívala para conservar su historial.',
      confirmLabel: 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/pos/terminals/${t.id}`);
      toast(`${t.code} eliminada.`, 'success');
      await refreshAll();
    } catch (error) {
      toast(message(error, 'No se pudo eliminar la caja.'), 'error');
    }
  }

  const activeTerminals = (terminals.data ?? []).filter((t) => t.is_active);

  const columns: Column<CashierRow>[] = [
    {
      key: 'full_name',
      header: 'Cajero',
      render: (r) => <><strong>{r.full_name || r.username}</strong><span className={styles.muted}>Usuario: {r.username} · {r.roles.join(', ')}</span></>,
      sortValue: (r) => r.full_name || r.username,
    },
    {
      key: 'terminal_id',
      header: 'Caja asignada',
      render: (r) =>
        canManage ? (
          <Select aria-label={`Caja de ${r.full_name || r.username}`} value={r.terminal_id ?? ''} disabled={saving === r.user_id} onChange={(e) => void assign(r.user_id, e.target.value)}>
            <option value="">Sin caja</option>
            {activeTerminals.map((t) => (
              <option key={t.id} value={t.id}>{t.code} · {t.name}</option>
            ))}
          </Select>
        ) : (
          r.terminal_code ?? 'Sin caja'
        ),
    },
    {
      key: 'effective_shift_hours',
      header: 'Horas por turno',
      render: (r) => <HoursInput key={`${r.user_id}-${r.custom_shift_hours}`} row={r} companyHours={companyHours} canManage={canManage} onSaved={() => void cashiers.refresh()} />,
      sortValue: (r) => r.effective_shift_hours,
    },
    {
      key: 'open_session_id',
      header: 'Turno actual',
      render: (r) =>
        r.open_session_id ? (
          <Badge tone={shiftState({ status: 'open', shift_ends_at: r.open_session_shift_ends_at }).tone}>
            {shiftState({ status: 'open', shift_ends_at: r.open_session_shift_ends_at }).label} en {r.open_session_terminal_code}
            {r.open_session_shift_ends_at ? ` · hasta ${formatDateTime(r.open_session_shift_ends_at)}` : ''}
          </Badge>
        ) : (
          <span className={styles.muted}>Sin turno abierto</span>
        ),
    },
  ];

  return (
    <div className={styles.stack}>
      <p className={styles.hint}>
        Cada cajero entra al POS con su usuario y solo abre la caja que le asignes. Su turno dura las horas que pongas aquí (vacío = {companyHours} h de la
        empresa, se cambia en Parámetros); el cambio rige desde su próxima apertura. Para crear cajeros, ve a Usuarios y permisos y dales el rol «Cajero».
      </p>
      <DataTable
        caption="Cajeros, su caja y sus horas de turno"
        columns={columns}
        rows={cashiers.data ?? []}
        getRowKey={(r) => r.user_id}
        loading={cashiers.loading}
        emptyTitle="No hay cajeros"
        emptyDescription="Crea usuarios con el rol Cajero en Usuarios y permisos."
      />
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>Cajas</h2>
        {canManage && (
          <Button
            variant="secondary"
            icon={<Plus size={16} />}
            onClick={() => setTerminalDraft({ branch_id: branches.data?.length === 1 ? branches.data[0].id : '', code: '', name: '', emission_point: String((terminals.data?.length ?? 0) + 1).padStart(3, '0') })}
          >
            Nueva caja
          </Button>
        )}
      </div>
      {terminals.loading ? (
        <Skeleton height={80} />
      ) : (
        <div className={styles.terminalGrid}>
          {(terminals.data ?? []).map((t) => (
            <article key={t.id} className={styles.terminalCard}>
              <div className={styles.terminalHead}>
                <strong>{t.code}</strong>
                <Badge tone={!t.is_active ? 'neutral' : t.open_session_id ? 'success' : 'info'}>{!t.is_active ? 'Desactivada' : t.open_session_id ? 'En turno' : 'Libre'}</Badge>
              </div>
              <span>{t.name}</span>
              <span className={styles.muted}>{t.branch_name} · punto de emisión {t.emission_point} · papel {t.paper_width ?? 80} mm{t.auto_print ? ' · imprime al cobrar' : ''}</span>
              <span className={styles.muted}>Cajeros: {t.assigned_cashiers?.length ? t.assigned_cashiers.map((c) => c.full_name || c.username).join(', ') : 'ninguno'}</span>
              {t.open_session_id && <span className={styles.muted}>En turno: {t.open_session_cashier_name}</span>}
              {canManage && (
                <div className={styles.cardActions}>
                  <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setTerminalDraft({ id: t.id, branch_id: t.branch_id, code: t.code, name: t.name, emission_point: t.emission_point, paper_width: t.paper_width, print_copies: t.print_copies, auto_print: t.auto_print, default_mode: t.default_mode, opening_fund: t.opening_fund })}>
                    Editar
                  </Button>
                  <Button variant="ghost" size="sm" icon={<Power size={14} />} disabled={Boolean(t.open_session_id) && t.is_active} onClick={() => void toggleTerminal(t)}>
                    {t.is_active ? 'Desactivar' : 'Activar'}
                  </Button>
                  <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} onClick={() => void deleteTerminal(t)}>
                    Eliminar
                  </Button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
      {terminalDraft && (
        <TerminalDialog
          draft={terminalDraft}
          branches={branches.data ?? []}
          onClose={() => setTerminalDraft(null)}
          onSaved={() => {
            setTerminalDraft(null);
            void refreshAll();
          }}
        />
      )}
    </div>
  );
}

/* ─── Ventas del POS ──────────────────────────────────────────────────────── */

function SalesTab({ onOpen }: { onOpen: (id: string) => void }) {
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const report = useApiQuery<SalesReport>(`/api/pos/sales?from=${from}&to=${to}`, { staleTime: 0 });
  const rows = report.data?.sales ?? [];

  const columns: Column<SaleRow>[] = [
    { key: 'sale_number', header: 'Venta', render: (r) => <>{r.sale_number}{r.status === 'cancelled' && <> <Badge tone="danger">Anulada</Badge></>}</>, sortValue: (r) => r.sale_number },
    { key: 'created_at', header: 'Fecha', render: (r) => formatDateTime(r.created_at), sortValue: (r) => r.created_at },
    { key: 'terminal_code', header: 'Caja', sortValue: (r) => r.terminal_code },
    { key: 'cashier_name', header: 'Cajero', sortValue: (r) => r.cashier_name ?? '' },
    { key: 'customer_name', header: 'Cliente', render: (r) => <>{r.customer_name}{r.customer_identification && <span className={styles.muted}>{r.customer_identification}</span>}</>, sortValue: (r) => r.customer_name },
    { key: 'methods', header: 'Pago', render: (r) => r.methods.map((m) => PAYMENT_LABELS[m] ?? m).join(' + ') },
    { key: 'total_amount', header: 'Total', align: 'right', render: (r) => formatMoney(r.total_amount), sortValue: (r) => r.total_amount },
    { key: 'open', header: '', render: (r) => <Button size="sm" variant="ghost" onClick={() => onOpen(r.id)}>Ver</Button> },
  ];

  return (
    <div className={styles.stack}>
      <div className={styles.filters}>
        <Field label="Desde"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Hasta"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      {report.data && (
        <div className={styles.kpis}>
          <KpiCard label="Ventas" value={formatMoney(report.data.totals.total)} hint={`${formatNumber(report.data.totals.count)} ventas · ${formatNumber(report.data.totals.voided_count)} anuladas`} />
          {report.data.totals.by_method.map((m) => (
            <KpiCard key={m.method} label={PAYMENT_LABELS[m.method] ?? m.method} value={formatMoney(m.amount)} hint={`${formatNumber(m.count)} ventas`} />
          ))}
        </div>
      )}
      {report.error && <p className={styles.error}>{report.error.message}</p>}
      <DataTable
        caption="Ventas del punto de venta"
        columns={columns}
        rows={rows}
        getRowKey={(r) => r.id}
        loading={report.loading}
        emptyTitle="Sin ventas en estas fechas"
      />
    </div>
  );
}

/* ─── Reportes de caja ────────────────────────────────────────────────────── */

interface CashReports {
  from: string;
  to: string;
  by_cashier: Array<{ cashier_name: string | null; sessions: number; sales_count: number; sales_total: number; voided_count: number; difference: number }>;
  by_method: Array<{ kind: 'sale' | 'collection' | 'advance'; method: PaymentMethod; method_name: string | null; count: number; amount: number }>;
  movements: Array<{ created_at: string; movement_type: MovementType; amount: number; reason: string; reference: string | null; attachment_id: string | null; created_by_name: string | null; authorized_by_name: string | null; terminal_code: string }>;
  opening_differences?: Array<{ id: string; opened_at: string; terminal_code: string; cashier_name: string | null; expected_opening: number; opening_float: number; opening_difference: number; opening_notes: string | null; approved_by_name: string | null }>;
  differences: Array<{ id: string; closed_at: string; terminal_code: string; z_number: number; cashier_name: string | null; expected_cash: number; counted_cash: number; difference: number; reason: string | null; approved_by_name: string | null; forced_close: boolean }>;
  returns: Array<{ return_number: string; created_at: string; refund_amount: number; refund_method: string | null; reason: string; sale_number: string | null; created_by_name: string | null }>;
  discounts: Array<{ sale_number: string; created_at: string; cashier_name: string | null; total: number; discount: number; authorized_by: string | null }>;
  voided: Array<{ sale_number: string; voided_at: string; total: number; void_reason: string | null; cashier_name: string | null; voided_by_name: string | null }>;
  /** Cuadre por forma de pago de los cierres (D59) y lo que debe llegar a cada cuenta. */
  reconciliation?: Array<{
    session_id: string; closed_at: string; terminal_code: string; z_number: number; cashier_name: string | null; method_name: string; kind: string;
    operations: number; expected: number; declared: number | null; difference: number | null; commission: number; net: number; account_name: string | null; reason: string | null;
  }>;
  by_account?: Array<{ account_name: string; sessions: number; operations: number; expected: number; declared: number; commission: number; net: number; difference: number }>;
}

const KIND_LABELS = { sale: 'Ventas', collection: 'Cobros de deudas', advance: 'Anticipos' } as const;
const sum = <T,>(rows: T[], pick: (r: T) => number) => rows.reduce((total, r) => total + pick(r), 0);

/** Reportes internos de caja por rango de fechas (D52). */
function CashReportsTab() {
  const { toast } = useFeedback();
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [view, setView] = useState('cashier');
  const printRef = useRef<HTMLDivElement>(null);
  const report = useApiQuery<CashReports>(`/api/pos/cash-reports?from=${from}&to=${to}`, { staleTime: 0 });
  const d = report.data;
  const views = [
    { id: 'cashier', label: 'Por cajero' },
    { id: 'method', label: 'Por medio de pago' },
    { id: 'reconcile', label: `Cuadre y cuentas${d?.reconciliation ? ` (${d.reconciliation.length})` : ''}` },
    { id: 'movements', label: `Movimientos${d ? ` (${d.movements.length})` : ''}` },
    { id: 'differences', label: `Diferencias${d ? ` (${d.differences.length})` : ''}` },
    { id: 'returns', label: `Devoluciones${d ? ` (${d.returns.length})` : ''}` },
    { id: 'discounts', label: `Descuentos${d ? ` (${d.discounts.length})` : ''}` },
    { id: 'voided', label: `Anuladas${d ? ` (${d.voided.length})` : ''}` },
  ];
  const open = (id: string) => openAttachment(id).catch((e) => toast(message(e, 'No se pudo abrir el comprobante.'), 'error'));

  return (
    <div className={styles.stack}>
      <div className={styles.filters}>
        <Field label="Desde"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Hasta"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Button variant="secondary" icon={<Printer size={16} />} disabled={!d} onClick={() => printReport(`Reporte de caja · ${views.find((v) => v.id === view)?.label} · ${from} a ${to}`, printRef.current)}>Imprimir</Button>
      </div>
      <p className={styles.muted}>{INTERNAL_NOTICE}. Turnos abiertos en el rango de fechas.</p>
      {report.error && <p className={styles.error}>{report.error.message}</p>}
      {report.loading && <Skeleton height={200} />}
      {d && (
        <div className={styles.kpis}>
          <KpiCard label="Ventas" value={formatMoney(sum(d.by_cashier, (r) => r.sales_total))} hint={`${formatNumber(sum(d.by_cashier, (r) => r.sales_count))} ventas`} />
          <KpiCard label="Diferencias" value={formatMoney(sum(d.differences, (r) => r.difference))} hint={`${d.differences.length} cierres con diferencia`} />
          <KpiCard label="Salidas de caja" value={formatMoney(sum(d.movements.filter((m) => m.movement_type !== 'cash_in'), (m) => m.amount))} hint="Retiros, gastos, pagos y egresos" />
          <KpiCard label="Devoluciones" value={formatMoney(sum(d.returns, (r) => r.refund_amount))} hint={`${d.returns.length} devoluciones`} />
          <KpiCard label="Descuentos" value={formatMoney(sum(d.discounts, (r) => r.discount))} hint={`${d.discounts.length} ventas`} />
        </div>
      )}
      {d && (
        <Tabs items={views} value={view} onChange={setView} label="Reportes de caja">
          <div ref={printRef}>
          {view === 'cashier' && (
            <ReportTable
              head={['Cajero', 'Turnos', 'Ventas', 'Total vendido', 'Anuladas', 'Diferencia']}
              rows={d.by_cashier.map((r) => [r.cashier_name ?? '—', formatNumber(r.sessions), formatNumber(r.sales_count), formatMoney(r.sales_total), formatNumber(r.voided_count), formatMoney(r.difference)])}
              numeric={[1, 2, 3, 4, 5]}
            />
          )}
          {view === 'method' && (
            <ReportTable
              head={['Origen', 'Medio de pago', 'Operaciones', 'Monto']}
              rows={d.by_method.map((r) => [KIND_LABELS[r.kind], r.method_name ?? PAYMENT_LABELS[r.method] ?? r.method, formatNumber(r.count), formatMoney(r.amount)])}
              numeric={[2, 3]}
            />
          )}
          {view === 'reconcile' && (
            <div className={styles.stack}>
              <p className={styles.muted}>Cajas cerradas: lo que el sistema registró con cada forma de pago (que no es efectivo), lo que declaró el cajero, la comisión y el neto que debe llegar a cada cuenta. Compáralo con el estado de cuenta del banco o del procesador.</p>
              <ReportTable
                head={['Cuenta', 'Cierres', 'Operaciones', 'Registrado', 'Declarado', 'Diferencia', 'Comisión', 'Neto que debe llegar']}
                rows={(d.by_account ?? []).map((r) => [
                  r.account_name,
                  formatNumber(r.sessions),
                  formatNumber(r.operations),
                  formatMoney(r.expected),
                  formatMoney(r.declared),
                  r.difference ? <Badge key="d" tone="danger">{formatMoney(r.difference)}</Badge> : formatMoney(0),
                  formatMoney(r.commission),
                  formatMoney(r.net),
                ])}
                numeric={[1, 2, 3, 4, 6, 7]}
              />
              <ReportTable
                head={['Cierre', 'Caja · Z', 'Cajero', 'Forma de pago', 'Operaciones', 'Registrado', 'Declarado', 'Diferencia', 'Comisión', 'Neto', 'Cuenta']}
                rows={(d.reconciliation ?? []).map((r) => [
                  formatDateTime(r.closed_at),
                  `${r.terminal_code} · Z ${r.z_number}`,
                  r.cashier_name ?? '—',
                  r.method_name,
                  formatNumber(r.operations),
                  formatMoney(r.expected),
                  r.declared === null ? 'No se cuadra' : formatMoney(r.declared),
                  r.difference === null ? '—' : r.difference === 0 ? <Badge key="d" tone="success">Cuadra</Badge> : <Badge key="d" tone="danger">{r.difference > 0 ? 'Sobra ' : 'Falta '}{formatMoney(Math.abs(r.difference))}</Badge>,
                  formatMoney(r.commission),
                  formatMoney(r.net),
                  r.account_name ?? 'Sin cuenta',
                ])}
                numeric={[4, 5, 6, 8, 9]}
              />
            </div>
          )}
          {view === 'movements' && (
            <ReportTable
              head={['Fecha', 'Caja', 'Tipo', 'Motivo', 'Registró', 'Autorizó', 'Respaldo', 'Monto']}
              rows={d.movements.map((m) => [
                formatDateTime(m.created_at),
                m.terminal_code,
                MOVEMENT_LABELS[m.movement_type] ?? m.movement_type,
                m.reason,
                m.created_by_name ?? '—',
                m.authorized_by_name ?? '—',
                m.attachment_id ? <button key="a" type="button" className={styles.link} onClick={() => void open(m.attachment_id!)}>{m.reference ?? 'Ver comprobante'}</button> : m.reference ?? '—',
                `${m.movement_type === 'cash_in' ? '' : '−'}${formatMoney(m.amount)}`,
              ])}
              numeric={[7]}
            />
          )}
          {view === 'differences' && (
            <ReportTable
              head={['Cierre', 'Caja · Z', 'Cajero', 'Esperado', 'Contado', 'Diferencia', 'Justificación', 'Aprobó']}
              rows={d.differences.map((r) => [
                formatDateTime(r.closed_at),
                `${r.terminal_code} · Z ${r.z_number}`,
                r.cashier_name ?? '—',
                formatMoney(r.expected_cash),
                formatMoney(r.counted_cash),
                <Badge key="d" tone={r.difference < 0 ? 'danger' : 'warning'}>{r.difference > 0 ? 'Sobrante ' : 'Faltante '}{formatMoney(Math.abs(r.difference))}</Badge>,
                r.reason ?? '—',
                r.approved_by_name ?? (r.forced_close ? 'Cierre forzado' : '—'),
              ])}
              numeric={[3, 4]}
            />
          )}
          {view === 'differences' && (d.opening_differences?.length ?? 0) > 0 && (
            <>
              <h3>Aperturas que no cuadraron con el fondo</h3>
              <ReportTable
                head={['Apertura', 'Caja', 'Cajero', 'Esperado', 'Contado', 'Diferencia', 'Explicación', 'Aprobó']}
                rows={(d.opening_differences ?? []).map((r) => [
                  formatDateTime(r.opened_at),
                  r.terminal_code,
                  r.cashier_name ?? '—',
                  formatMoney(r.expected_opening),
                  formatMoney(r.opening_float),
                  <Badge key="d" tone={r.opening_difference < 0 ? 'danger' : 'warning'}>{r.opening_difference > 0 ? 'Sobrante ' : 'Faltante '}{formatMoney(Math.abs(r.opening_difference))}</Badge>,
                  r.opening_notes ?? '—',
                  r.approved_by_name ?? '—',
                ])}
                numeric={[3, 4]}
              />
            </>
          )}
          {view === 'returns' && (
            <ReportTable
              head={['Fecha', 'Devolución', 'Venta', 'Motivo', 'Registró', 'Reembolso', 'Monto']}
              rows={d.returns.map((r) => [formatDateTime(r.created_at), r.return_number, r.sale_number ?? '—', r.reason, r.created_by_name ?? '—', r.refund_method === 'cash' ? 'Efectivo' : r.refund_method === 'credit_note' ? 'Nota de crédito' : r.refund_method ?? '—', formatMoney(r.refund_amount)])}
              numeric={[6]}
            />
          )}
          {view === 'discounts' && (
            <ReportTable
              head={['Fecha', 'Venta', 'Cajero', 'Autorizó', 'Total venta', 'Descuento']}
              rows={d.discounts.map((r) => [formatDateTime(r.created_at), r.sale_number, r.cashier_name ?? '—', r.authorized_by ?? 'Dentro del límite', formatMoney(r.total), formatMoney(r.discount)])}
              numeric={[4, 5]}
            />
          )}
          {view === 'voided' && (
            <ReportTable
              head={['Anulada', 'Venta', 'Cajero', 'Anuló', 'Motivo', 'Total']}
              rows={d.voided.map((r) => [r.voided_at ? formatDateTime(r.voided_at) : '—', r.sale_number, r.cashier_name ?? '—', r.voided_by_name ?? '—', r.void_reason ?? '—', formatMoney(r.total)])}
              numeric={[5]}
            />
          )}
          </div>
        </Tabs>
      )}
    </div>
  );
}

/** Tabla simple que se ve en pantalla y también se imprime. */
function ReportTable({ head, rows, numeric = [] }: { head: string[]; rows: React.ReactNode[][]; numeric?: number[] }) {
  if (rows.length === 0) return <p className={styles.muted}>Sin registros en estas fechas.</p>;
  return (
    <div className={styles.tableWrap}>
    <table className={styles.reportTable}>
      <thead>
        <tr>{head.map((h, i) => <th key={h} className={numeric.includes(i) ? styles.num : undefined}>{h}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((row, r) => (
          <tr key={r}>{row.map((cell, i) => <td key={i} className={numeric.includes(i) ? styles.num : undefined}>{cell}</td>)}</tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

/** Imprime la tabla del reporte en una hoja A4 aparte (la impresión del POS es de 80 mm). */
function printReport(title: string, element: HTMLElement | null) {
  if (!element) return;
  const win = window.open('', '_blank', 'width=1000,height=700');
  if (!win) return;
  const doc = win.document;
  doc.title = title;
  const style = doc.createElement('style');
  style.textContent = `body{font-family:system-ui,sans-serif;font-size:11px;margin:16px}h1{font-size:15px;margin:0 0 4px}p{margin:0 0 12px;color:#555}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:4px 6px;text-align:left;vertical-align:top}th{background:#f2f2f2}
.num{text-align:right;white-space:nowrap}button{all:unset}@page{size:A4 landscape;margin:12mm}`;
  doc.head.appendChild(style);
  const h1 = doc.createElement('h1');
  h1.textContent = title;
  const p = doc.createElement('p');
  p.textContent = `${INTERNAL_NOTICE} · Impreso ${formatDateTime(new Date())}`;
  doc.body.append(h1, p);
  const clone = element.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[class]').forEach((node) => {
    const keep = node.classList.contains(styles.num);
    node.removeAttribute('class');
    if (keep) node.setAttribute('class', 'num');
  });
  doc.body.appendChild(clone);
  win.focus();
  win.print();
}

/* ─── Parámetros ──────────────────────────────────────────────────────────── */

function SettingsTab() {
  const { toast } = useFeedback();
  const settings = useApiQuery<PosSettings>('/api/pos/settings', { staleTime: 0 });
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [limitsDraft, setLimitsDraft] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);
  if (settings.loading || !settings.data) return <Skeleton height={160} />;
  const values = draft ?? {
    shift_hours: String(settings.data.shift_hours),
    final_consumer_max_amount: String(settings.data.final_consumer_max_amount),
    cashier_max_discount_percent: String(settings.data.cashier_max_discount_percent),
    difference_approval_amount: String(settings.data.difference_approval_amount ?? 5),
    hold_hours: String(settings.data.hold_hours ?? 24),
    hold_reserve_stock: settings.data.hold_reserve_stock ? 'true' : 'false',
    allow_negative_stock: settings.data.allow_negative_stock ? 'true' : 'false',
    scale_enabled: settings.data.scale_enabled ? 'true' : 'false',
    scale_prefix: settings.data.scale_prefix ?? '27',
    scale_mode: settings.data.scale_mode ?? 'weight',
    display_message: settings.data.display_message ?? '',
    exchange_voucher_days: String(settings.data.exchange_voucher_days ?? 30),
    offline_enabled: settings.data.offline_enabled === false ? 'false' : 'true',
    offline_max_amount: String(settings.data.offline_max_amount ?? 300),
    offline_catalog_hours: String(settings.data.offline_catalog_hours ?? 24),
    offline_credit_enabled: settings.data.offline_credit_enabled ? 'true' : 'false',
    offline_vouchers_enabled: settings.data.offline_vouchers_enabled ? 'true' : 'false',
    offline_serials_enabled: settings.data.offline_serials_enabled ? 'true' : 'false',
    offline_open_enabled: settings.data.offline_open_enabled ? 'true' : 'false',
    offline_open_hours: String(settings.data.offline_open_hours ?? 72),
  };
  const set = (key: string, value: string) => setDraft({ ...values, [key]: value });
  const roles = settings.data.role_limits ?? [];
  const limits = limitsDraft ?? Object.fromEntries(roles.map((r) => [r.role_key, r.max_percent === null ? '' : String(r.max_percent)]));
  const setLimit = (role: string, value: string) => setLimitsDraft({ ...limits, [role]: value.replace(/[^\d.,]/g, '') });

  async function save() {
    setSaving(true);
    try {
      await api.patch('/api/pos/settings', {
        shift_hours: Number(values.shift_hours.replace(',', '.')),
        final_consumer_max_amount: Number(values.final_consumer_max_amount.replace(',', '.')),
        cashier_max_discount_percent: Number(values.cashier_max_discount_percent.replace(',', '.')),
        difference_approval_amount: Number(values.difference_approval_amount.replace(',', '.')),
        hold_hours: Number(values.hold_hours.replace(',', '.')),
        hold_reserve_stock: values.hold_reserve_stock === 'true',
        allow_negative_stock: values.allow_negative_stock === 'true',
        scale_enabled: values.scale_enabled === 'true',
        scale_prefix: values.scale_prefix,
        scale_mode: values.scale_mode,
        display_message: values.display_message,
        exchange_voucher_days: Number(values.exchange_voucher_days),
        offline_enabled: values.offline_enabled === 'true',
        offline_max_amount: Number(values.offline_max_amount.replace(',', '.')),
        offline_catalog_hours: Number(values.offline_catalog_hours),
        offline_credit_enabled: values.offline_credit_enabled === 'true',
        offline_vouchers_enabled: values.offline_vouchers_enabled === 'true',
        offline_serials_enabled: values.offline_serials_enabled === 'true',
        offline_open_enabled: values.offline_open_enabled === 'true',
        offline_open_hours: Number(values.offline_open_hours),
        ...(limitsDraft
          ? { role_limits: roles.map((r) => ({ role_key: r.role_key, max_percent: limits[r.role_key]?.trim() ? Number(limits[r.role_key].replace(',', '.')) : null })) }
          : {}),
      });
      toast('Parámetros guardados. Las cajas que se abran desde ahora usan los nuevos valores.', 'success');
      setDraft(null);
      setLimitsDraft(null);
      await settings.refresh();
    } catch (error) {
      toast(message(error, 'No se pudieron guardar los parámetros.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.stack}>
      <div className={styles.settingsGrid}>
        <Field label="Duración del turno (horas)" hint="Cuenta desde que el cajero abre la caja. Al cumplirse, la caja deja de vender y debe cerrarse.">
          <Input inputMode="decimal" value={values.shift_hours} onChange={(e) => set('shift_hours', e.target.value)} />
        </Field>
        <Field label="Límite de consumidor final (USD)" hint="Ventas por encima de este valor exigen cédula o RUC del cliente (SRI). Valida el monto vigente con tu asesor tributario.">
          <Input inputMode="decimal" value={values.final_consumer_max_amount} onChange={(e) => set('final_consumer_max_amount', e.target.value)} />
        </Field>
        <Field label="Descuento máximo general (%)" hint="Para los puestos sin límite propio. Por encima, la caja pide la clave de un supervisor.">
          <Input inputMode="decimal" value={values.cashier_max_discount_percent} onChange={(e) => set('cashier_max_discount_percent', e.target.value)} />
        </Field>
        <Field label="Diferencia de cierre sin supervisor (USD)" hint="Toda diferencia se justifica. Si el faltante o sobrante pasa de este valor, además la aprueba un supervisor con su clave.">
          <Input inputMode="decimal" value={values.difference_approval_amount} onChange={(e) => set('difference_approval_amount', e.target.value)} />
        </Field>
        <Field label="Vencimiento de ventas en espera (horas)" hint="Pasado ese tiempo la venta en espera queda «Vencida» (no se borra) y ya no se puede retomar.">
          <Input inputMode="decimal" value={values.hold_hours} onChange={(e) => set('hold_hours', e.target.value)} />
        </Field>
        <Field label="Apartar mercadería en ventas en espera" hint="Si se activa, las unidades de una venta en espera no se pueden vender a otro cliente hasta que se cobre, descarte o venza.">
          <Select value={values.hold_reserve_stock} onChange={(e) => set('hold_reserve_stock', e.target.value)}>
            <option value="false">No apartar (recomendado)</option>
            <option value="true">Apartar la mercadería</option>
          </Select>
        </Field>
        <Field label="Mensaje en la pantalla del cliente" hint="Lo ve el cliente cuando la caja está libre: bienvenida, horario, promoción del día. Vacío: solo el nombre de la empresa.">
          <Input value={values.display_message} maxLength={160} placeholder="¡Bienvenido! Pregunta por nuestras promociones." onChange={(e) => set('display_message', e.target.value)} />
        </Field>
        <Field label="Validez del vale de cambio (días)" hint="Cuando el cliente cambia un producto, la caja le da un vale por lo devuelto. Pasado este plazo el vale ya no se acepta (de 1 a 365 días).">
          <Input inputMode="numeric" value={values.exchange_voucher_days} onChange={(e) => set('exchange_voucher_days', e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label="Vender sin conexión" hint="Si se cae Internet, la caja sigue vendiendo de contado con el catálogo guardado y envía las ventas al volver. Lo que no pudo validar queda en «Ventas sin conexión» para revisar.">
          <Select value={values.offline_enabled} onChange={(e) => set('offline_enabled', e.target.value)}>
            <option value="true">Sí, seguir vendiendo (recomendado)</option>
            <option value="false">No, esperar a que vuelva la conexión</option>
          </Select>
        </Field>
        <Field label="Tope por venta sin conexión (USD)" hint="Una venta sin conexión no puede pasar este valor. 0 = sin tope.">
          <Input inputMode="decimal" value={values.offline_max_amount} onChange={(e) => set('offline_max_amount', e.target.value)} />
        </Field>
        <Field label="Validez del catálogo guardado (horas)" hint="La caja renueva el catálogo cada 30 minutos con conexión. Si el guardado es más viejo que esto, no vende sin conexión (precios viejos). De 1 a 168.">
          <Input inputMode="numeric" value={values.offline_catalog_hours} onChange={(e) => set('offline_catalog_hours', e.target.value.replace(/\D/g, ''))} />
        </Field>
        {values.offline_enabled === 'true' && (
          <>
            <Field label="Crédito sin conexión" hint="Solo a clientes con cupo aprobado y sin deuda vencida. La caja guarda el cupo disponible al conectarse y no deja pasarlo.">
              <Select value={values.offline_credit_enabled} onChange={(e) => set('offline_credit_enabled', e.target.value)}>
                <option value="false">No, crédito solo con conexión</option>
                <option value="true">Sí, hasta el cupo guardado</option>
              </Select>
            </Field>
            <Field label="Vales y notas de crédito sin conexión" hint="La caja guarda los vales vigentes. El que se usa queda bloqueado en esa caja y el servidor lo confirma al volver la conexión.">
              <Select value={values.offline_vouchers_enabled} onChange={(e) => set('offline_vouchers_enabled', e.target.value)}>
                <option value="false">No, solo con conexión</option>
                <option value="true">Sí, con los vales guardados</option>
              </Select>
            </Field>
            <Field label="Productos con serie sin conexión" hint="La caja guarda las series en stock de su sucursal y solo acepta esas; cada serie se usa una vez.">
              <Select value={values.offline_serials_enabled} onChange={(e) => set('offline_serials_enabled', e.target.value)}>
                <option value="false">No, series solo con conexión</option>
                <option value="true">Sí, con las series guardadas</option>
              </Select>
            </Field>
            <Field label="Abrir la caja sin servidor" hint="El cajero que ya trabajó en ese equipo abre turno con su clave aunque no haya servidor. El turno se registra al volver la conexión, marcado «abierto sin conexión».">
              <Select value={values.offline_open_enabled} onChange={(e) => set('offline_open_enabled', e.target.value)}>
                <option value="false">No, abrir siempre con conexión</option>
                <option value="true">Sí, con permiso guardado en el equipo</option>
              </Select>
            </Field>
            {values.offline_open_enabled === 'true' && (
              <Field label="Validez del permiso para abrir sin conexión (horas)" hint="Desde la última vez que la caja estuvo en línea con ese cajero. De 1 a 168.">
                <Input inputMode="numeric" value={values.offline_open_hours} onChange={(e) => set('offline_open_hours', e.target.value.replace(/\D/g, ''))} />
              </Field>
            )}
          </>
        )}
        <Field label="Vender sin stock" hint="Si se permite, la caja vende aunque el sistema no tenga stock; lo que falta queda en «Ventas sin stock» para que bodega lo descuente cuando llegue la mercadería.">
          <Select value={values.allow_negative_stock} onChange={(e) => set('allow_negative_stock', e.target.value)}>
            <option value="false">No, exigir stock (recomendado)</option>
            <option value="true">Sí, dejar pendiente lo que falte</option>
          </Select>
        </Field>
        <Field label="Etiquetas de balanza" hint="La balanza imprime un EAN-13 con el PLU del producto y el peso o el importe. La caja lo lee y pone la cantidad sola.">
          <Select value={values.scale_enabled} onChange={(e) => set('scale_enabled', e.target.value)}>
            <option value="false">No uso balanza</option>
            <option value="true">Sí, leer etiquetas de balanza</option>
          </Select>
        </Field>
        {values.scale_enabled === 'true' && (
          <>
            <Field label="Prefijo de la etiqueta" hint="Los 2 primeros dígitos que pone la balanza (21 a 29). El 20 lo usan los códigos internos.">
              <Input inputMode="numeric" maxLength={2} value={values.scale_prefix} onChange={(e) => set('scale_prefix', e.target.value.replace(/\D/g, ''))} />
            </Field>
            <Field label="La etiqueta trae" hint="Peso: los 5 dígitos son gramos. Importe: son centavos con IVA, y la caja calcula la cantidad con el precio.">
              <Select value={values.scale_mode} onChange={(e) => set('scale_mode', e.target.value)}>
                <option value="weight">El peso (gramos)</option>
                <option value="price">El importe (centavos)</option>
              </Select>
            </Field>
          </>
        )}
      </div>
      {roles.length > 0 && (
        <>
          <div>
            <h3>Descuento máximo por puesto</h3>
            <p className={styles.muted}>
              Cada persona descuenta hasta el mayor límite de sus puestos, y como supervisor solo autoriza hasta ese mismo límite.
              Vacío: usa el general ({formatNumber(Number(values.cashier_max_discount_percent.replace(',', '.')) || 0)} %; administradores 100 %).
              Vender bajo el costo pide aparte el permiso «Vender bajo costo».
            </p>
          </div>
          <div className={styles.settingsGrid}>
            {roles.map((r) => (
              <Field key={r.role_key} label={`${r.display_name} (%)`}>
                <Input inputMode="decimal" placeholder="General" value={limits[r.role_key] ?? ''} onChange={(e) => setLimit(r.role_key, e.target.value)} />
              </Field>
            ))}
          </div>
        </>
      )}
      <div className={styles.actions}>
        <Button icon={<Save size={16} />} loading={saving} disabled={!draft && !limitsDraft} onClick={() => void save()}>
          Guardar parámetros
        </Button>
      </div>
      <ReasonsEditor />
    </div>
  );
}
