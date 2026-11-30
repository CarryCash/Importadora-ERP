'use client';

import { useState } from 'react';
import { ExternalLink, Pencil, Plus, Power, Printer, Save, Trash2 } from 'lucide-react';
import { Badge, Button, DataTable, Dialog, Field, Input, KpiCard, PageHeader, Select, Skeleton, Tabs, Textarea, useFeedback, type Column } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { PAYMENT_LABELS, type PaymentMethod, type SessionReport, type Terminal } from '@/app/(pos)/pos/pos-api';
import { PrintArea, ReportView } from '@/app/(pos)/pos/_components/Printable';
import styles from './cash-registers.module.css';

/*
 * Cajas y turnos (vista del administrador). El POS es una aplicación aparte (/pos);
 * aquí se controla todo lo que pasa en él:
 *   - Turnos: cada apertura de caja dura 8 h (parámetro); X/Z y cierre forzado.
 *   - Cajeros: a cada cajero (por su usuario) se le asigna una caja.
 *   - Ventas: todas las ventas del POS por fecha, caja y cajero.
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

export default function CashRegistersPage() {
  const { user } = useAuth();
  const permissions = user?.permissions ?? [];
  const isAdmin = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r)));
  const canManage = isAdmin || permissions.includes('pos.terminals');
  const canSupervise = isAdmin || permissions.includes('pos.supervise');
  const [tab, setTab] = useState('shifts');

  const tabs = [
    { id: 'shifts', label: 'Turnos' },
    { id: 'cashiers', label: 'Cajeros y cajas' },
    { id: 'sales', label: 'Ventas del POS' },
    ...(canManage ? [{ id: 'settings', label: 'Parámetros' }] : []),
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
        {tab === 'sales' && <SalesTab />}
        {tab === 'settings' && canManage && <SettingsTab />}
      </Tabs>
    </main>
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
    { key: 'status', header: 'Estado', render: (r) => { const s = shiftState(r); return <Badge tone={s.tone}>{s.label}{r.forced_close ? ' (forzado)' : ''}</Badge>; } },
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
}

function TerminalDialog({ draft, branches, onClose, onSaved }: { draft: TerminalDraft; branches: Array<{ id: string; name: string }>; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState(draft);
  const [saving, setSaving] = useState(false);
  const editing = Boolean(draft.id);

  async function save() {
    setSaving(true);
    try {
      if (editing) await api.patch(`/api/pos/terminals/${draft.id}`, { name: form.name, emission_point: form.emission_point });
      else await api.post('/api/pos/terminals', form);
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
          <Button loading={saving} disabled={!form.name.trim() || (!editing && (!form.code.trim() || !form.branch_id))} onClick={() => void save()}>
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
        <Field label="Punto de emisión (SRI)">
          <Input value={form.emission_point} inputMode="numeric" maxLength={3} onChange={(e) => setForm({ ...form, emission_point: e.target.value.replace(/\D/g, '') })} />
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
              <span className={styles.muted}>{t.branch_name} · punto de emisión {t.emission_point}</span>
              <span className={styles.muted}>Cajeros: {t.assigned_cashiers?.length ? t.assigned_cashiers.map((c) => c.full_name || c.username).join(', ') : 'ninguno'}</span>
              {t.open_session_id && <span className={styles.muted}>En turno: {t.open_session_cashier_name}</span>}
              {canManage && (
                <div className={styles.cardActions}>
                  <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setTerminalDraft({ id: t.id, branch_id: t.branch_id, code: t.code, name: t.name, emission_point: t.emission_point })}>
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

function SalesTab() {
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

/* ─── Parámetros ──────────────────────────────────────────────────────────── */

function SettingsTab() {
  const { toast } = useFeedback();
  const settings = useApiQuery<PosSettings>('/api/pos/settings', { staleTime: 0 });
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);
  if (settings.loading || !settings.data) return <Skeleton height={160} />;
  const values = draft ?? {
    shift_hours: String(settings.data.shift_hours),
    final_consumer_max_amount: String(settings.data.final_consumer_max_amount),
    cashier_max_discount_percent: String(settings.data.cashier_max_discount_percent),
  };
  const set = (key: string, value: string) => setDraft({ ...values, [key]: value });

  async function save() {
    setSaving(true);
    try {
      await api.patch('/api/pos/settings', {
        shift_hours: Number(values.shift_hours.replace(',', '.')),
        final_consumer_max_amount: Number(values.final_consumer_max_amount.replace(',', '.')),
        cashier_max_discount_percent: Number(values.cashier_max_discount_percent.replace(',', '.')),
      });
      toast('Parámetros guardados. Las cajas que se abran desde ahora usan los nuevos valores.', 'success');
      setDraft(null);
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
        <Field label="Descuento máximo del cajero (%)" hint="Por encima, la caja pide la clave de un supervisor.">
          <Input inputMode="decimal" value={values.cashier_max_discount_percent} onChange={(e) => set('cashier_max_discount_percent', e.target.value)} />
        </Field>
      </div>
      <div className={styles.actions}>
        <Button icon={<Save size={16} />} loading={saving} disabled={!draft} onClick={() => void save()}>
          Guardar parámetros
        </Button>
      </div>
    </div>
  );
}
