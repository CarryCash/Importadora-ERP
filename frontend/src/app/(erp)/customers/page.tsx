'use client';

import { Suspense, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Download, Plus, Upload } from 'lucide-react';
import { Badge, Button, DataTable, Field, Input, KpiCard, PageHeader, Select, useFeedback, type Column } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { apiRequest, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { getSessionToken } from '@/lib/api/session';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import { idShort, money, PROVINCES, regimeLabel, type Customer, type CustomerList } from './_lib/customers';
import { CustomerForm } from './_lib/CustomerForm';
import { CustomerDetailDialog } from './_lib/CustomerDetailDialog';
import styles from './_lib/customers.module.css';
import { useOnChange } from '@/lib/use-on-change';

/*
 * Cartera de clientes enfocada en Ecuador: identificación SRI validada, condición tributaria
 * (régimen, contribuyente especial, agente de retención, contabilidad), correo para la factura
 * electrónica, provincia y cantón, lista de precios, saldo y crédito.
 */

interface Analytics {
  summary: { customer_count: number; new_this_month: number; receivables: number | string; overdue_customers: number };
}

const PAGE_SIZE = 25;

export default function CustomersPage() {
  return (
    <Suspense fallback={null}>
      <CustomersView />
    </Suspense>
  );
}

function CustomersView() {
  const { user } = useAuth();
  const { toast } = useFeedback();
  const permissions = user?.permissions ?? [];
  const isAdmin = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r)));
  const canWrite = isAdmin || permissions.includes('customers.write');
  const canPrivacy = isAdmin || permissions.includes('privacy.manage');
  const canApproveCredit = isAdmin || permissions.includes('customers.credit.approve') || permissions.includes('customers.approve');

  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('active');
  const [balance, setBalance] = useState('all');
  const [province, setProvince] = useState('all');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Customer | null | 'new'>(null);
  // Enlace del buscador (D66): /customers?open=<id> abre la ficha del cliente.
  const openParam = useSearchParams().get('open');
  const validOpen = openParam && /^[0-9a-f-]{36}$/i.test(openParam) ? openParam : null;
  const [viewing, setViewing] = useState<string | null>(validOpen);
  useOnChange(validOpen, (id) => {
    if (id) setViewing(id);
  });
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const listPath = `/api/customers${toQuery({ search: query, status, balance, province, page, pageSize: PAGE_SIZE })}`;
  const list = useApiQuery<CustomerList>(listPath, { staleTime: 0 });
  const analytics = useApiQuery<Analytics>('/api/customers/analytics');
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  function onSearch(value: string) {
    setSearch(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      setQuery(value.trim());
      setPage(1);
    }, 300);
  }

  async function exportCsv() {
    const response = await fetch('/api/customers/export.csv', { headers: { Authorization: `Bearer ${getSessionToken() ?? ''}` } });
    if (!response.ok) return toast('No se pudo exportar.', 'error');
    const url = URL.createObjectURL(await response.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `clientes-${new Date().toISOString().slice(0, 10)}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  }

  async function importCsv(file: File) {
    try {
      const result = await apiRequest<{ imported: number; failed: number; errors: Array<{ row: number; message: string }> }>('/api/customers/import.csv', {
        method: 'POST',
        body: { csv: await file.text() },
      });
      toast(`Importados ${result.imported}${result.failed ? ` · ${result.failed} con error (fila ${result.errors[0]?.row}: ${result.errors[0]?.message})` : ''}.`, result.failed ? 'error' : 'success');
      void list.refresh();
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo importar el archivo.', 'error');
    }
  }

  const columns: Column<Customer>[] = [
    {
      key: 'name',
      header: 'Cliente',
      render: (c) => (
        <>
          <strong>{c.business_name || c.name}</strong>
          <span className={styles.muted}>
            {c.code}
            {c.trade_name ? ` · ${c.trade_name}` : ''}
            {!c.is_active ? ' · inactivo' : ''}
          </span>
        </>
      ),
      sortValue: (c) => c.business_name || c.name,
    },
    {
      key: 'identification_number',
      header: 'Identificación',
      render: (c) => (
        <span className={styles.idCell}>
          <span className={styles.idType}>{idShort(c.identification_type)}</span>
          {c.identification_number || '—'}
        </span>
      ),
    },
    {
      key: 'sri_regime',
      header: 'Condición SRI',
      render: (c) => (
        <span className={styles.badges}>
          {regimeLabel(c.sri_regime) && <Badge tone="neutral">{regimeLabel(c.sri_regime)}</Badge>}
          {c.withholding_agent && <Badge tone="warning">Agente de retención</Badge>}
          {c.special_taxpayer && <Badge tone="warning">Contrib. especial</Badge>}
        </span>
      ),
    },
    { key: 'city', header: 'Ubicación', render: (c) => [c.city, c.province].filter(Boolean).join(', ') || '—', sortValue: (c) => c.province ?? '' },
    {
      key: 'email',
      header: 'Contacto',
      render: (c) => (
        <>
          {c.phone || '—'}
          <span className={c.email ? styles.muted : styles.warnSmall}>{c.email || 'Sin correo para factura'}</span>
        </>
      ),
    },
    {
      key: 'credit_limit',
      header: 'Crédito',
      render: (c) => (money(c.credit_limit) > 0 ? `${formatMoney(c.credit_limit)} · ${c.payment_terms} d` : 'Contado'),
      sortValue: (c) => money(c.credit_limit),
    },
    {
      key: 'balance',
      header: 'Saldo',
      align: 'right',
      render: (c) => (
        <>
          <span className={money(c.balance) > 0 ? styles.debt : undefined}>{formatMoney(c.balance)}</span>
          {(c.overdue_count ?? 0) > 0 && <span className={styles.warnSmall}>{c.overdue_count} vencidas</span>}
          {c.last_order_date && <span className={styles.muted}>Última: {formatDate(c.last_order_date)}</span>}
        </>
      ),
      sortValue: (c) => money(c.balance),
    },
  ];

  const summary = analytics.data?.summary;

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Gestión empresarial"
        title="Clientes"
        description="Cartera de clientes con sus datos para facturar en Ecuador, su crédito y su saldo."
        actions={
          <>
            <Button variant="ghost" icon={<Download size={16} />} onClick={() => void exportCsv()}>
              Exportar CSV
            </Button>
            {canWrite && (
              <>
                <Button variant="ghost" icon={<Upload size={16} />} onClick={() => fileRef.current?.click()}>
                  Importar CSV
                </Button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,text/csv"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void importCsv(file);
                    e.target.value = '';
                  }}
                />
                <Button icon={<Plus size={16} />} onClick={() => setEditing('new')}>
                  Nuevo cliente
                </Button>
              </>
            )}
          </>
        }
      />

      {summary && (
        <div className={styles.kpis}>
          <KpiCard label="Clientes" value={formatNumber(summary.customer_count)} hint={`${formatNumber(summary.new_this_month)} nuevos este mes`} />
          <KpiCard label="Por cobrar" value={formatMoney(summary.receivables)} hint="Saldo pendiente de todas las ventas" />
          <KpiCard label="Con facturas vencidas" value={formatNumber(summary.overdue_customers)} hint="Clientes a gestionar cobro" />
        </div>
      )}

      <div className={styles.filters}>
        <Field label="Buscar">
          <Input value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Nombre, cédula, RUC, código, teléfono o correo" />
        </Field>
        <Field label="Saldo">
          <Select value={balance} onChange={(e) => { setBalance(e.target.value); setPage(1); }}>
            <option value="all">Todos</option>
            <option value="debt">Con saldo pendiente</option>
            <option value="overdue">Con facturas vencidas</option>
            <option value="clear">Al día</option>
          </Select>
        </Field>
        <Field label="Provincia">
          <Select value={province} onChange={(e) => { setProvince(e.target.value); setPage(1); }}>
            <option value="all">Todas</option>
            {PROVINCES.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </Select>
        </Field>
        <Field label="Estado">
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="active">Activos</option>
            <option value="inactive">Inactivos</option>
            <option value="all">Todos</option>
          </Select>
        </Field>
      </div>

      {list.error && <p className={styles.error}>{list.error.message}</p>}
      <DataTable
        caption="Clientes"
        columns={columns}
        rows={rows}
        getRowKey={(c) => c.id}
        loading={list.loading}
        emptyTitle={query ? 'Sin resultados' : 'Aún no hay clientes'}
        emptyDescription={query ? 'Prueba con otra búsqueda o con la cédula/RUC completo.' : 'Registra el primero con «Nuevo cliente». También se crean desde el POS.'}
        onRowClick={(c) => setViewing(c.id)}
      />

      {total > PAGE_SIZE && (
        <div className={styles.pager}>
          <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Anterior
          </Button>
          <span>
            Página {page} de {pages} · {formatNumber(total)} clientes
          </span>
          <Button variant="secondary" size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            Siguiente
          </Button>
        </div>
      )}

      {editing && (
        <CustomerForm
          customer={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setEditing(null);
            void list.refresh();
            void analytics.refresh();
            setViewing(saved.id);
          }}
        />
      )}
      {viewing && !editing && (
        <CustomerDetailDialog
          customerId={viewing}
          canWrite={canWrite}
          canApproveCredit={canApproveCredit}
          canPrivacy={canPrivacy}
          onClose={() => setViewing(null)}
          onEdit={() => {
            const current = rows.find((r) => r.id === viewing);
            void apiRequest<Customer>(`/api/customers/${viewing}`).then((full) => setEditing(full ?? current ?? null));
          }}
        />
      )}
    </main>
  );
}
