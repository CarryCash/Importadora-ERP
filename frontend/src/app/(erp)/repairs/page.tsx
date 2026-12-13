'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileSignature, Plus, ScanLine } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';
import { Badge, Button, DataTable, Dialog, Field, Input, PageHeader, Textarea, useFeedback, type Column } from '@/components/ui';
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

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const value = search.trim();
    // Lector de QR o de código de barras: escribe el número de la orden y Enter.
    if (ORDER_NUMBER.test(value)) {
      setFilter('all');
    }
    setQuery(value);
  };

  const rows = list.data?.items ?? [];
  // Al escanear el QR, si la orden existe se abre directamente.
  const scanned = ORDER_NUMBER.test(query) && rows.length === 1 && rows[0].number.toUpperCase() === query.toUpperCase() ? rows[0].id : null;
  useEffect(() => {
    if (scanned) router.push(`/repairs/${scanned}`);
  }, [scanned, router]);

  const columns: Column<RepairListItem>[] = [
    { key: 'number', header: 'Orden', render: (r) => <strong>{r.number}</strong>, sortValue: (r) => r.number },
    { key: 'created_at', header: 'Recibido', render: (r) => formatDateTime(r.created_at), sortValue: (r) => r.created_at },
    { key: 'customer_name', header: 'Cliente', render: (r) => (<><div>{r.customer_name}</div><div className={styles.muted}>{r.contact_phone}</div></>), sortValue: (r) => r.customer_name },
    { key: 'device', header: 'Equipo', render: (r) => (<><div>{r.brand} {r.model}</div>{r.imei && <div className={styles.muted}>{r.imei}</div>}</>), sortValue: (r) => `${r.brand} ${r.model}` },
    { key: 'issue', header: 'Falla reportada', render: (r) => <span className={styles.small}>{r.reported_issue.length > 70 ? `${r.reported_issue.slice(0, 70)}…` : r.reported_issue}</span> },
    { key: 'findings', header: 'Hallazgos', align: 'center', render: (r) => (r.findings ? <Badge tone="warning">{r.findings}</Badge> : '—'), sortValue: (r) => r.findings },
    { key: 'technician', header: 'Técnico', render: (r) => r.technician_name ?? '—' },
    { key: 'price', header: 'Precio', align: 'right', render: (r) => formatMoney(r.final_price ?? r.estimated_price), sortValue: (r) => Number(r.final_price ?? r.estimated_price ?? 0) },
    { key: 'status', header: 'Estado', render: (r) => <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>, sortValue: (r) => r.status },
  ];

  const countFor = (f: (typeof FILTERS)[number]) => (f.statuses ? f.statuses.reduce((s, k) => s + (counts[k] ?? 0), 0) : Object.values(counts).reduce((s, n) => s + n, 0));

  return (
    <div className={styles.stack}>
      <PageHeader
        title="Servicio técnico"
        description="Equipos recibidos para reparar: estado al recibirlos con fotos y firma, hallazgos, aviso al cliente y entrega con garantía."
        actions={
          <>
            {canManage && (
              <Button variant="secondary" icon={<FileSignature size={16} />} onClick={() => setConditionsOpen(true)}>
                Condiciones y garantía
              </Button>
            )}
            {canManage && (
              <Button icon={<Plus size={16} />} onClick={() => router.push('/repairs/new')}>
                Recibir equipo
              </Button>
            )}
          </>
        }
      />

      <section className={styles.panel}>
        <form className={styles.toolbar} onSubmit={submit}>
          <div className={styles.grow}>
            <Field label="Buscar" hint="Número de orden, cliente, WhatsApp, IMEI o modelo. También puede escanear el QR de la orden o de la etiqueta del equipo.">
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="OS-000123, 0991234567, iPhone 11…" autoFocus />
            </Field>
          </div>
          <Button type="submit" variant="secondary" icon={<ScanLine size={16} />}>
            Buscar
          </Button>
        </form>
        <div className={styles.filters} role="group" aria-label="Filtrar por estado">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" className={styles.filter} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
              {f.label}
              <span>{countFor(f)}</span>
            </button>
          ))}
        </div>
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
      </section>

      {conditionsOpen && <ConditionsDialog onClose={() => setConditionsOpen(false)} />}
    </div>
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
      title="Condiciones del servicio y garantía"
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
          <Field label="Condiciones que firma el cliente al dejar el equipo" hint="Una condición por línea.">
            <Textarea rows={9} value={value.conditions} onChange={(e) => setForm({ ...value, conditions: e.target.value })} />
          </Field>
          <Field label="Días de garantía por defecto">
            <Input type="number" min={0} max={365} value={value.warrantyDays} onChange={(e) => setForm({ ...value, warrantyDays: Number(e.target.value) })} />
          </Field>
          <Field label="Qué cubre la garantía">
            <Textarea rows={4} value={value.warrantyTerms} onChange={(e) => setForm({ ...value, warrantyTerms: e.target.value })} />
          </Field>
        </div>
      )}
    </Dialog>
  );
}
