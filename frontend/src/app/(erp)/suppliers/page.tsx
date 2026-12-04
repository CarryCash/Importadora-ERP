'use client';

import { Suspense, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AlertTriangle, Globe2, Plus } from 'lucide-react';
import { Badge, Button, DataTable, Field, Input, PageHeader, Pagination, Select, type Column } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import { SupplierForm } from './_lib/SupplierForm';
import { SupplierSheet } from './_lib/SupplierSheet';
import { STATUS, TAXPAYER, type SupplierDetail, type SupplierList, type SupplierRow, type SupplierType } from './_lib/suppliers';
import styles from './_lib/suppliers.module.css';

/*
 * Proveedores (reducido, 2026-12-01): una sola lista paginada de nacionales y del exterior,
 * con avisos de lo que falta (RUC, contacto, cuenta para pagos), ficha con productos e
 * importaciones, y un formulario corto enfocado en Ecuador.
 */

const ALERTS = [
  { key: 'no_tax_id', label: 'Sin RUC / identificación' },
  { key: 'no_contact', label: 'Sin teléfono ni correo' },
  { key: 'no_bank', label: 'Sin cuenta para pagos' },
] as const;

export default function SuppliersPage() {
  return (
    <Suspense fallback={null}>
      <SuppliersView />
    </Suspense>
  );
}

function SuppliersView() {
  // Desde el buscador de arriba: /suppliers?open=<id> abre la ficha.
  const openParam = useSearchParams().get('open');
  const { user } = useAuth();
  const canWrite = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) || Boolean(user?.permissions?.includes('suppliers.write'));
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('current');
  const [alert, setAlert] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [open, setOpen] = useState<string | null>(openParam && /^[0-9a-f-]{36}$/i.test(openParam) ? openParam : null);
  const [form, setForm] = useState<{ type: SupplierType; detail: SupplierDetail | null } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const list = useApiQuery<SupplierList>(`/api/supplier-admin/suppliers${toQuery({ search: query, type, status, alert, page, pageSize })}`, { staleTime: 0 });
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const alerts = list.data?.alerts;

  const onSearch = (value: string) => {
    setSearch(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setQuery(value.trim());
      setPage(1);
    }, 300);
  };

  const columns: Column<SupplierRow>[] = [
    {
      key: 'name',
      header: 'Proveedor',
      render: (s) => (
        <>
          <strong>{s.name}</strong>
          <span className={styles.muted}>
            {s.supplier_type === 'national'
              ? `RUC ${s.tax_id ?? '—'} · ${TAXPAYER[s.national_profile?.taxpayer_type ?? ''] ?? 'Contribuyente'}`
              : `${s.country ?? '—'}${s.tax_id ? ` · ${s.tax_id}` : ''}`}
          </span>
        </>
      ),
    },
    {
      key: 'type',
      header: 'Origen',
      render: (s) => (s.supplier_type === 'national' ? <Badge tone="neutral">Nacional</Badge> : <Badge tone="info">Exterior</Badge>),
    },
    {
      key: 'contact',
      header: 'Contacto',
      render: (s) => (s.contact_person || s.phone || s.email ? <>{s.contact_person ?? '—'}<span className={styles.muted}>{[s.phone, s.email].filter(Boolean).join(' · ')}</span></> : <span className={styles.warn}>Sin contacto</span>),
    },
    {
      key: 'terms',
      header: 'Condiciones',
      render: (s) =>
        s.supplier_type === 'national' ? (
          s.national_profile?.credit_days ? `Crédito ${s.national_profile.credit_days} días` : 'Contado'
        ) : (
          <>{[s.incoterm_default, s.payment_currency].filter(Boolean).join(' · ') || '—'}<span className={styles.muted}>{s.international_profile?.advance_percent != null ? `${formatNumber(s.international_profile.advance_percent)} % anticipo` : ''}</span></>
        ),
    },
    { key: 'products', header: 'Productos', align: 'right', render: (s) => formatNumber(s.products) },
    {
      key: 'imports',
      header: 'Compras',
      align: 'right',
      render: (s) =>
        s.supplier_type === 'national' ? (
          s.purchases ? <>{formatNumber(s.purchases)} {s.purchases === 1 ? 'factura' : 'facturas'}<span className={styles.muted}>{s.last_purchase ? `Última ${formatDate(s.last_purchase)}` : ''}</span></> : '—'
        ) : s.imports ? (
          <>{formatNumber(s.imports)} {s.imports === 1 ? 'importación' : 'importaciones'}<span className={styles.muted}>FOB {formatMoney(s.fob_total)}{s.last_import ? ` · ${formatDate(s.last_import)}` : ''}</span></>
        ) : '—',
    },
    {
      key: 'status',
      header: 'Estado',
      render: (s) => {
        const st = STATUS[s.supplier_status] ?? STATUS.active;
        return <Badge tone={st.tone}>{st.label}</Badge>;
      },
    },
  ];

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Gestión empresarial"
        title="Proveedores"
        description="Nacionales con RUC y su perfil del SRI, y del exterior con Incoterm, plazos y banco para pagar."
        actions={
          canWrite && (
            <>
              <Button variant="secondary" icon={<Globe2 size={16} />} onClick={() => setForm({ type: 'international', detail: null })}>Nuevo del exterior</Button>
              <Button icon={<Plus size={16} />} onClick={() => setForm({ type: 'national', detail: null })}>Nuevo nacional</Button>
            </>
          )
        }
      />

      {alerts && (alerts.no_tax_id > 0 || alerts.no_contact > 0 || alerts.no_bank > 0 || alerts.pending > 0) && (
        <div className={styles.alerts}>
          <AlertTriangle size={16} aria-hidden="true" />
          {ALERTS.map((a) =>
            alerts[a.key] > 0 ? (
              <button
                key={a.key}
                type="button"
                className={[styles.alertChip, alert === a.key && styles.alertChipActive].filter(Boolean).join(' ')}
                onClick={() => { setAlert(alert === a.key ? '' : a.key); setPage(1); }}
              >
                {a.label} ({formatNumber(alerts[a.key])})
              </button>
            ) : null,
          )}
          {alerts.pending > 0 && (
            <button type="button" className={[styles.alertChip, status === 'pending' && styles.alertChipActive].filter(Boolean).join(' ')} onClick={() => { setStatus(status === 'pending' ? 'current' : 'pending'); setPage(1); }}>
              Por activar ({formatNumber(alerts.pending)})
            </button>
          )}
        </div>
      )}

      <div className={styles.filters}>
        <Field label="Buscar">
          <Input value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Nombre, razón social, RUC o país" />
        </Field>
        <Field label="Origen">
          <Select value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
            <option value="">Todos{alerts ? ` (${formatNumber(alerts.national + alerts.international)})` : ''}</option>
            <option value="national">Nacionales{alerts ? ` (${formatNumber(alerts.national)})` : ''}</option>
            <option value="international">Del exterior{alerts ? ` (${formatNumber(alerts.international)})` : ''}</option>
          </Select>
        </Field>
        <Field label="Estado">
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="current">Vigentes</option>
            <option value="active">Activos</option>
            <option value="pending">Por activar</option>
            <option value="suspended">Suspendidos</option>
            <option value="archived">Archivados</option>
            <option value="all">Todos</option>
          </Select>
        </Field>
      </div>

      {list.error && <p className={styles.error}>{list.error.message}</p>}

      <DataTable
        caption="Proveedores"
        columns={columns}
        rows={rows}
        getRowKey={(s) => s.id}
        loading={list.loading}
        emptyTitle={query || alert || type ? 'Sin resultados' : 'Aún no hay proveedores'}
        emptyDescription={query || alert || type ? 'Prueba con otra búsqueda o quita el filtro.' : 'Registra el primero con «Nuevo nacional» o «Nuevo del exterior».'}
        onRowClick={(s) => setOpen(s.id)}
      />

      <Pagination page={page} pageSize={pageSize} total={total} noun="proveedores" sizes={[10, 25, 50, 100]} onPage={setPage} onPageSize={setPageSize} />

      {open && !form && (
        <SupplierSheet
          id={open}
          canWrite={canWrite}
          onClose={() => setOpen(null)}
          onChanged={() => void list.refresh()}
          onEdit={(d) => setForm({ type: d.supplier.supplier_type, detail: d })}
        />
      )}
      {form && (
        <SupplierForm
          type={form.type}
          detail={form.detail}
          onClose={() => setForm(null)}
          onSaved={(id) => {
            setForm(null);
            setOpen(id);
            void list.refresh();
          }}
        />
      )}
    </main>
  );
}

