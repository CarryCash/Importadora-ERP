'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileSignature, Plus } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';
import { Badge, Button, DataTable, Dialog, Field, Input, KpiCard, PageHeader, Select, Textarea, useFeedback, type Column } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { invalidate, useApiQuery } from '@/lib/api/query';
import { formatDateTime, formatMoney } from '@/lib/format';
import { ORDER_NUMBER, STATUS, type RepairListItem, type RepairMeta, type RepairStatus } from './_lib/repairs';
import styles from './_lib/repairs.module.css';

/* Servicio técnico (D87): órdenes de reparación. */

const FILTERS: Array<{ key: string; label: string; statuses?: RepairStatus[] }> = [
  { key: 'open', label: 'En el local', statuses: ['received', 'diagnosing', 'waiting_approval', 'repairing', 'ready'] },
  { key: 'waiting_approval', label: 'Esperando aprobación', statuses: ['waiting_approval'] },
  { key: 'ready', label: 'Listos para retirar', statuses: ['ready'] },
  { key: 'delivered', label: 'Entregados', statuses: ['delivered'] },
  { key: 'returned', label: 'Devueltos', statuses: ['returned'] },
  { key: 'all', label: 'Todos' },
];

export default function RepairsPage() {
  const router = useRouter();
  const { user } = useAuth();
  const canManage = Boolean(user?.permissions?.includes('repairs.manage') || ['admin', 'erp_admin'].includes(String(user?.role)));
  const [filter, setFilter] = useState('open');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [conditionsOpen, setConditionsOpen] = useState(false);
  const list = useApiQuery<{ items: RepairListItem[]; counts: Record<string, number> }>(`/api/repairs?status=${filter}&q=${encodeURIComponent(query)}`, { staleTime: 5_000 });
  const counts = list.data?.counts ?? {};

  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const apply = (value: string) => {
    // Lector de QR o de código de barras: escribe el número de la orden y Enter.
    if (ORDER_NUMBER.test(value)) setFilter('all');
    setQuery(value);
  };
  const onSearch = (value: string) => {
    setSearch(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => apply(value.trim()), 350);
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (searchTimer.current) clearTimeout(searchTimer.current);
    apply(search.trim());
  };

  const rows = list.data?.items ?? [];
  // Al escanear el QR, si la orden existe se abre directamente.
  const scanned = ORDER_NUMBER.test(query) && rows.length === 1 && rows[0].number.toUpperCase() === query.toUpperCase() ? rows[0].id : null;
  useEffect(() => {
    if (scanned) router.push(`/repairs/${scanned}`);
  }, [scanned, router]);

  const columns: Column<RepairListItem>[] = [
    { key: 'number', header: 'Orden', render: (r) => (<><strong className={styles.nowrap}>{r.number}</strong><div className={`${styles.muted} ${styles.nowrap}`}>{formatDateTime(r.created_at)}</div>{r.intake_source === 'pos' && <Badge tone={r.intake_reviewed_at ? 'neutral' : 'warning'}>{r.intake_reviewed_at ? 'Caja' : 'Caja · revisar'}</Badge>}</>), sortValue: (r) => r.number },
    { key: 'customer_name', header: 'Cliente', render: (r) => (<><div>{r.customer_name}</div><div className={styles.muted}>{r.contact_phone}</div></>), sortValue: (r) => r.customer_name },
    { key: 'device', header: 'Equipo', render: (r) => (<><div className={styles.nowrap}>{r.brand} {r.model}</div>{r.imei && <div className={styles.muted}>{r.imei}</div>}</>), sortValue: (r) => `${r.brand} ${r.model}` },
    { key: 'issue', header: 'Falla reportada', render: (r) => (<><div className={styles.small}>{r.reported_issue.length > 60 ? `${r.reported_issue.slice(0, 60)}…` : r.reported_issue}</div>{r.technician_name && <div className={styles.muted}>Técnico: {r.technician_name}</div>}</>) },
    { key: 'findings', header: 'Hallazgos', align: 'center', render: (r) => (r.findings ? <Badge tone="warning">{r.findings}</Badge> : '—'), sortValue: (r) => r.findings },
    { key: 'price', header: 'Precio', align: 'right', render: (r) => <span className={styles.nowrap}>{formatMoney(r.final_price ?? r.estimated_price)}</span>, sortValue: (r) => Number(r.final_price ?? r.estimated_price ?? 0) },
    { key: 'status', header: 'Estado', render: (r) => <span className={styles.nowrap}><Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge></span>, sortValue: (r) => r.status },
  ];

  const countFor = (f: (typeof FILTERS)[number]) => (f.statuses ? f.statuses.reduce((s, k) => s + (counts[k] ?? 0), 0) : Object.values(counts).reduce((s, n) => s + n, 0));

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Gestión empresarial"
        title="Servicio técnico"
        description="Equipos recibidos para reparar, con fotos, hallazgos, aviso al cliente y garantía."
        actions={
          canManage && (
            <>
              <Button variant="ghost" icon={<FileSignature size={16} />} onClick={() => setConditionsOpen(true)}>
                Condiciones y garantía
              </Button>
              <Button icon={<Plus size={16} />} onClick={() => router.push('/repairs/new')}>
                Recibir equipo
              </Button>
            </>
          )
        }
      />

      <div className={styles.kpis}>
        <KpiCard label="En el local" value={countFor(FILTERS[0])} hint="Recibidos sin entregar" />
        <KpiCard label="Esperando aprobación" value={counts.waiting_approval ?? 0} hint="Clientes por responder" />
        <KpiCard label="Listos para retirar" value={counts.ready ?? 0} hint="Avisar al cliente" />
        <KpiCard label="Entregados" value={counts.delivered ?? 0} hint="Con acta y garantía" />
      </div>

      <form className={styles.listFilters} onSubmit={submit}>
        <Field label="Buscar">
          <Input
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Orden, cliente, WhatsApp, IMEI o modelo (o escanee el QR)"
            autoFocus
          />
        </Field>
        <Field label="Estado">
          <Select value={filter} onChange={(e) => setFilter(e.target.value)}>
            {FILTERS.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label} ({countFor(f)})
              </option>
            ))}
          </Select>
        </Field>
      </form>

      {list.error && <p className={styles.error}>{list.error.message}</p>}
      <DataTable
        caption="Órdenes de servicio técnico"
        columns={columns}
        rows={rows}
        getRowKey={(r) => r.id}
        loading={list.loading}
        emptyTitle={query ? 'No hay órdenes con esa búsqueda' : 'No hay equipos en este estado'}
        emptyDescription={canManage && !query ? 'Use «Recibir equipo» cuando un cliente deje un celular.' : undefined}
        onRowClick={(r) => router.push(`/repairs/${r.id}`)}
      />

      {conditionsOpen && <ConditionsDialog onClose={() => setConditionsOpen(false)} />}
    </main>
  );
}

function ConditionsDialog({ onClose }: { onClose: () => void }) {
  const { toast } = useFeedback();
  const meta = useApiQuery<RepairMeta>('/api/repairs/meta');
  const [form, setForm] = useState<RepairMeta['settings'] | null>(null);
  const [saving, setSaving] = useState(false);
  const value = form ?? meta.data?.settings ?? null;

  const save = async () => {
    if (!value) return;
    setSaving(true);
    try {
      await api.put('/api/repairs/settings', value);
      invalidate('/api/repairs/meta');
      toast('Condiciones guardadas. Se aplican a las órdenes nuevas.', 'success');
      onClose();
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo guardar.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="wide"
      title="Condiciones, garantía y privacidad"
      description="Se imprimen en la orden de recepción y en el acta de entrega. Cada orden guarda las condiciones vigentes el día que se recibió el equipo."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancelar</Button>
          <Button onClick={save} loading={saving} disabled={!value}>Guardar</Button>
        </>
      }
    >
      {!value ? (
        <p className={styles.muted}>Cargando…</p>
      ) : (
        <div className={styles.stack}>
          <Field label="Condiciones del servicio" hint="Una condición por línea. Se imprimen en la orden de recepción.">
            <Textarea rows={9} value={value.conditions} onChange={(e) => setForm({ ...value, conditions: e.target.value })} />
          </Field>
          <Field label="Días de garantía por defecto" hint="Garantía comercial, contada desde la entrega del equipo.">
            <Input type="number" min={0} max={365} value={value.warrantyDays} onChange={(e) => setForm({ ...value, warrantyDays: Number(e.target.value) })} />
          </Field>
          <Field label="Qué cubre la garantía">
            <Textarea rows={4} value={value.warrantyTerms} onChange={(e) => setForm({ ...value, warrantyTerms: e.target.value })} />
          </Field>
          <label className={styles.checkLine} style={{ alignItems: 'flex-start' }}>
            <input type="checkbox" checked={value.showQr !== false} onChange={(e) => setForm({ ...value, showQr: e.target.checked })} />
            <span>
              <strong>Imprimir el código QR en los documentos</strong>
              <span className={styles.muted}> — Hoy el QR solo abre la orden dentro del ERP. Apáguelo si no lo usa; cuando exista la página para el cliente, el QR llevará a esa página.</span>
            </span>
          </label>
          <Field label="Producto para cobrar saldos en la Caja" hint="Producto de tipo servicio (por ejemplo «Servicio técnico»). Con él la Caja factura el saldo de una orden; el precio de la línea es el saldo. Créelo en Productos si no existe.">
            <Select value={value.balanceProductId ?? ''} onChange={(e) => setForm({ ...value, balanceProductId: e.target.value || null })}>
              <option value="">— Sin elegir: la Caja no cobra saldos —</option>
              {(meta.data?.service_products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="Trabajos rápidos de la Caja" hint="Uno por línea (máximo 24). Son los botones que la cajera toca al recibir un equipo, por ejemplo «Pantalla (DP)» o «Batería (BAT)».">
            <Textarea rows={5} value={(value.quickJobs ?? []).join('\n')} onChange={(e) => setForm({ ...value, quickJobs: e.target.value.split('\n') })} />
          </Field>
          <Field label="Aviso de privacidad" hint="Quién trata los datos, para qué, con qué base, cuánto tiempo y cómo ejercer los derechos. {empresa}, {ruc} y {contacto} se reemplazan al imprimir (el contacto sale de Configuración → Protección de datos).">
            <Textarea rows={7} value={value.privacyNotice ?? ''} onChange={(e) => setForm({ ...value, privacyNotice: e.target.value })} />
          </Field>
        </div>
      )}
    </Dialog>
  );
}
