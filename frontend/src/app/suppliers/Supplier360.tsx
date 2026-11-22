'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Building2,
  ClipboardList,
  FileText,
  Package,
  ShoppingCart,
  Ship,
  Wallet,
  CreditCard,
  Users,
  Star,
  CircleAlert,
  ShieldCheck,
  History,
  RefreshCw,
  Download,
  Upload,
} from 'lucide-react';
import Navbar from '../../components/Navbar';
import { useAuth } from '../../components/AuthProvider';

type TabId =
  | 'summary'
  | 'contacts'
  | 'products'
  | 'purchases'
  | 'imports'
  | 'finance'
  | 'payments'
  | 'documents'
  | 'evaluations'
  | 'incidents'
  | 'risks'
  | 'audit';
const tabs: { id: TabId; label: string; icon: any }[] = [
  { id: 'summary', label: 'Resumen', icon: Building2 },
  { id: 'contacts', label: 'Contactos', icon: Users },
  { id: 'products', label: 'Productos', icon: Package },
  { id: 'purchases', label: 'Compras', icon: ShoppingCart },
  { id: 'imports', label: 'Importaciones', icon: Ship },
  { id: 'finance', label: 'Finanzas', icon: Wallet },
  { id: 'payments', label: 'Pagos', icon: CreditCard },
  { id: 'documents', label: 'Documentos', icon: FileText },
  { id: 'evaluations', label: 'Evaluaciones', icon: Star },
  { id: 'incidents', label: 'Incidencias', icon: CircleAlert },
  { id: 'risks', label: 'Riesgos', icon: ShieldCheck },
  { id: 'audit', label: 'Auditoría', icon: History },
];
const dateFmt = (value: any) => (value ? new Date(value).toLocaleDateString('es-EC') : '—');
const moneyFmt = (value: any, currency = 'USD') =>
  value == null
    ? '—'
    : new Intl.NumberFormat('es-EC', {
        style: 'currency',
        currency,
        maximumFractionDigits: 2,
      }).format(Number(value) || 0);
const labelStatus: Record<string, string> = {
  active: 'Activo',
  draft: 'Borrador',
  blocked: 'Bloqueado',
  suspended: 'Suspendido',
  archived: 'Archivado',
  pending: 'Pendiente',
  in_review: 'En revisión',
  approved: 'Aprobado',
  rejected: 'Rechazado',
  partial: 'Parcial',
  received: 'Recibida',
  cancelled: 'Cancelada',
  COMPLETED: 'Completada',
  PENDING: 'Pendiente',
  IN_TRANSIT: 'En tránsito',
  CUSTOMS: 'Aduana',
  WAREHOUSE: 'Bodega',
};

function DataTable({
  rows,
  columns,
  empty,
}: {
  rows: any[];
  columns: { key: string; label: string; render?: (row: any) => any }[];
  empty: string;
}) {
  if (!rows?.length) return <div className="supplier360-empty">{empty}</div>;
  return (
    <div className="supplier360-table-wrap">
      <table className="supplier360-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={row.id || index}>
              {columns.map((c) => (
                <td key={c.key}>{c.render ? c.render(row) : row[c.key] || '—'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Supplier360({ supplierId }: { supplierId: string }) {
  const { token, user } = useAuth();
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState<TabId>('summary');
  const [loading, setLoading] = useState(true);
  const [unlocking, setUnlocking] = useState(false);
  const [notice, setNotice] = useState('');
  const [riskSummary, setRiskSummary] = useState<any>(null);
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [documentType, setDocumentType] = useState('supporting');
  const [documentBusy, setDocumentBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const response = await fetch(`/api/suppliers/${supplierId}/360`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || 'No se pudo cargar la ficha.');
      setData(body);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar la ficha.');
    } finally {
      setLoading(false);
    }
  }, [token, supplierId]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (tab === 'risks' && token) {
      void fetch(`/api/suppliers/${supplierId}/risks`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then(async (response) => {
          const body = await response.json();
          if (!response.ok)
            throw new Error(body.message || 'No se pudieron consultar los riesgos.');
          setRiskSummary(body);
        })
        .catch((e) =>
          setError(e instanceof Error ? e.message : 'No se pudieron consultar los riesgos.'),
        );
    }
  }, [tab, token, supplierId]);
  const requestUnlock = async () => {
    setUnlocking(true);
    setNotice('');
    setError('');
    try {
      const response = await fetch(`/api/suppliers/${supplierId}/unlock-request`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || 'No se pudo solicitar el desbloqueo.');
      setNotice('Solicitud de desbloqueo enviada a aprobación.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo solicitar el desbloqueo.');
    } finally {
      setUnlocking(false);
    }
  };
  const canManageDocuments =
    user?.role === 'admin' ||
    user?.roles?.includes('erp_admin') ||
    user?.permissions?.includes('suppliers.documents');
  const uploadDocument = async (event: FormEvent) => {
    event.preventDefault();
    if (!documentFile) return;
    setDocumentBusy(true);
    setError('');
    try {
      const form = new FormData();
      form.append('file', documentFile);
      form.append('document_type', documentType);
      const response = await fetch(`/api/suppliers/${supplierId}/documents`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || 'No se pudo guardar el documento.');
      setDocumentFile(null);
      setNotice('Documento guardado en almacenamiento privado.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar el documento.');
    } finally {
      setDocumentBusy(false);
    }
  };
  const downloadDocument = async (row: any) => {
    try {
      const response = await fetch(`/api/suppliers/${supplierId}/documents/${row.id}/download`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        const body = await response.json();
        throw new Error(body.message || 'No se pudo descargar el documento.');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = row.original_filename || 'documento';
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo descargar el documento.');
    }
  };
  const s = data?.supplier;
  const m = data?.metrics || {};
  const currency = s?.payment_currency || 'USD';
  const pageTitle = s?.trade_name || s?.legal_name || s?.name || 'Ficha del proveedor';
  const status = (value: string) => (
    <span className={`supplier360-badge ${value || 'unknown'}`}>
      {labelStatus[value] || value || 'Sin estado'}
    </span>
  );
  const tableConfigs: Record<string, any> = {
    contacts: {
      rows: data?.contacts || [],
      empty: 'No hay contactos adicionales registrados. El contacto principal está en el resumen.',
      columns: [
        { key: 'full_name', label: 'Nombre' },
        { key: 'role_title', label: 'Cargo' },
        { key: 'email', label: 'Correo' },
        { key: 'phone', label: 'Teléfono' },
        { key: 'is_primary', label: 'Principal', render: (r: any) => (r.is_primary ? 'Sí' : 'No') },
        {
          key: 'is_active',
          label: 'Estado',
          render: (r: any) => (r.is_active ? 'Activo' : 'Inactivo'),
        },
      ],
    },
    products: {
      rows: data?.products || [],
      empty: 'No hay productos relacionados con este proveedor.',
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product_name', label: 'Producto' },
        { key: 'supplier_product_code', label: 'Código proveedor' },
        {
          key: 'quoted_unit_cost',
          label: 'Costo cotizado',
          render: (r: any) => moneyFmt(r.quoted_unit_cost, r.currency || currency),
        },
        { key: 'currency', label: 'Moneda' },
        { key: 'minimum_order_quantity', label: 'Pedido mínimo' },
        { key: 'lead_time_days', label: 'Plazo (días)' },
        {
          key: 'is_preferred',
          label: 'Preferido',
          render: (r: any) => (r.is_preferred ? 'Sí' : 'No'),
        },
        { key: 'valid_from', label: 'Vigente desde', render: (r: any) => dateFmt(r.valid_from) },
      ],
    },
    purchases: {
      rows: data?.purchases || [],
      empty: 'No hay órdenes de compra registradas.',
      columns: [
        { key: 'order_number', label: 'Orden' },
        { key: 'created_at', label: 'Fecha', render: (r: any) => dateFmt(r.created_at) },
        {
          key: 'expected_date',
          label: 'Fecha esperada',
          render: (r: any) => dateFmt(r.expected_date),
        },
        { key: 'status', label: 'Estado', render: (r: any) => status(r.status) },
        { key: 'ordered_units', label: 'Unidades pedidas' },
        { key: 'received_units', label: 'Unidades recibidas' },
        {
          key: 'total_value',
          label: 'Valor',
          render: (r: any) => moneyFmt(r.total_value, currency),
        },
      ],
    },
    imports: {
      rows: data?.imports || [],
      empty: 'No hay expedientes de importación relacionados.',
      columns: [
        { key: 'import_date', label: 'Fecha', render: (r: any) => dateFmt(r.import_date) },
        { key: 'country', label: 'Origen' },
        { key: 'bl_number', label: 'BL / referencia' },
        { key: 'incoterm', label: 'Incoterm' },
        { key: 'status', label: 'Estado', render: (r: any) => status(r.status) },
        {
          key: 'estimated_arrival',
          label: 'Arribo estimado',
          render: (r: any) => dateFmt(r.estimated_arrival),
        },
        {
          key: 'actual_arrival',
          label: 'Arribo real',
          render: (r: any) => dateFmt(r.actual_arrival),
        },
        {
          key: 'total_cost',
          label: 'Costo de operación',
          render: (r: any) => moneyFmt(r.total_cost, currency),
        },
      ],
    },
    documents: {
      rows: data?.documents || [],
      empty: 'No hay documentos asociados a la ficha del proveedor.',
      columns: [
        { key: 'document_type', label: 'Tipo' },
        { key: 'original_filename', label: 'Archivo' },
        { key: 'document_number', label: 'Número' },
        { key: 'expires_at', label: 'Vencimiento', render: (r: any) => dateFmt(r.expires_at) },
        { key: 'status', label: 'Estado', render: (r: any) => status(r.status) },
        { key: 'created_at', label: 'Cargado', render: (r: any) => dateFmt(r.created_at) },
        {
          key: 'download',
          label: 'Archivo privado',
          render: (r: any) => (
            <button className="supplier360-download" onClick={() => void downloadDocument(r)}>
              <Download size={14} />
              Descargar
            </button>
          ),
        },
      ],
    },
    evaluations: {
      rows: data?.evaluations || [],
      empty: 'Aún no hay evaluaciones de desempeño.',
      columns: [
        {
          key: 'period_start',
          label: 'Período desde',
          render: (r: any) => dateFmt(r.period_start),
        },
        { key: 'period_end', label: 'Período hasta', render: (r: any) => dateFmt(r.period_end) },
        { key: 'score', label: 'Calificación' },
        { key: 'performance_class', label: 'Desempeño' },
        { key: 'risk_level', label: 'Riesgo' },
        { key: 'notes', label: 'Observaciones' },
      ],
    },
    incidents: {
      rows: data?.incidents || [],
      empty: 'No hay incidencias registradas.',
      columns: [
        { key: 'created_at', label: 'Fecha', render: (r: any) => dateFmt(r.created_at) },
        { key: 'title', label: 'Incidencia' },
        { key: 'incident_type', label: 'Tipo' },
        { key: 'severity', label: 'Severidad' },
        { key: 'status', label: 'Estado', render: (r: any) => status(r.status) },
        { key: 'description', label: 'Detalle' },
      ],
    },
    audit: {
      rows: data?.audit || [],
      empty: 'No hay eventos de auditoría registrados.',
      columns: [
        { key: 'created_at', label: 'Fecha', render: (r: any) => dateFmt(r.created_at) },
        { key: 'event_type', label: 'Evento' },
        { key: 'actor_name', label: 'Responsable' },
        { key: 'notes', label: 'Observaciones' },
      ],
    },
  };
  const cfg = tableConfigs[tab];
  return (
    <div className="dashboard-layout">
      <Navbar />
      <main className="supplier360-page">
        <header className="supplier360-heading">
          <div>
            <p className="eyebrow">PROVEEDORES · FICHA 360°</p>
            <h1>{pageTitle}</h1>
            <p>
              {s?.supplier_type === 'national' ? 'Proveedor nacional' : 'Proveedor internacional'} ·{' '}
              {s?.country || 'País no indicado'} · Código {s?.supplier_code || 'pendiente'}
            </p>
          </div>
          <div className="supplier360-heading-actions">
            <Link
              href={
                s?.supplier_type === 'national' ? '/suppliers/national' : '/suppliers/international'
              }
              className="settings-secondary-button"
            >
              <ArrowLeft size={15} />
              Listado
            </Link>
            {s && ['blocked', 'suspended'].includes(s.supplier_status) && (
              <button
                className="settings-primary-button"
                onClick={() => void requestUnlock()}
                disabled={unlocking}
              >
                <ShieldCheck size={15} />
                {unlocking ? 'Enviando…' : 'Solicitar desbloqueo'}
              </button>
            )}
            <button
              className="settings-secondary-button"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw size={15} />
              Actualizar
            </button>
          </div>
        </header>
        {notice && <p className="settings-message success">{notice}</p>}
        {error && <p className="settings-message error">{error}</p>}
        {loading && !data ? (
          <div className="supplier360-loading">
            <RefreshCw className="spin" />
            Cargando ficha del proveedor…
          </div>
        ) : (
          s && (
            <>
              <section className="supplier360-overview">
                <div>
                  <span>Estado</span>
                  {status(s.supplier_status)}
                </div>
                <div>
                  <span>Aprobación</span>
                  {status(s.approval_status)}
                </div>
                <div>
                  <span>Nivel de riesgo</span>
                  <strong>{s.risk_level || 'Sin evaluar'}</strong>
                </div>
                <div>
                  <span>Contacto principal</span>
                  <strong>{s.contact_person || '—'}</strong>
                  <small>{s.email || s.phone || ''}</small>
                </div>
              </section>
              <section className="supplier360-kpis">
                <article>
                  <span>Importaciones históricas</span>
                  <strong>{moneyFmt(m.imports_total, currency)}</strong>
                </article>
                <article>
                  <span>Importaciones del año</span>
                  <strong>{moneyFmt(m.imports_year, currency)}</strong>
                </article>
                <article>
                  <span>Órdenes de compra</span>
                  <strong>{m.purchase_orders || 0}</strong>
                </article>
                <article>
                  <span>Importaciones abiertas · criterio de Finanzas</span>
                  <strong>{moneyFmt(m.open_imports_value, currency)}</strong>
                </article>
                <article>
                  <span>Entrega promedio</span>
                  <strong>
                    {m.avg_delivery_days == null ? 'Sin datos' : `${m.avg_delivery_days} días`}
                  </strong>
                </article>
                <article>
                  <span>Entregas a tiempo</span>
                  <strong>
                    {m.on_time_percent == null ? 'Sin datos' : `${m.on_time_percent}%`}
                  </strong>
                </article>
                <article>
                  <span>Productos rechazados</span>
                  <strong>
                    {m.rejected_percent == null ? 'Sin datos' : `${m.rejected_percent}%`}
                  </strong>
                </article>
                <article>
                  <span>Última transacción</span>
                  <strong>{dateFmt(m.last_transaction)}</strong>
                </article>
                <article>
                  <span>Desempeño</span>
                  <strong>
                    {m.performance_score == null ? 'Sin evaluar' : `${m.performance_score}/100`}
                  </strong>
                </article>
              </section>
              <nav className="supplier360-tabs" aria-label="Secciones de la ficha">
                {tabs.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      className={tab === item.id ? 'active' : ''}
                      onClick={() => setTab(item.id)}
                    >
                      <Icon size={15} />
                      {item.label}
                    </button>
                  );
                })}
              </nav>
              <section className="supplier360-panel">
                {tab === 'summary' && (
                  <div className="supplier360-summary-grid">
                    <article>
                      <h2>
                        <Building2 size={17} />
                        Información empresarial
                      </h2>
                      <dl>
                        <dt>Razón social</dt>
                        <dd>{s.legal_name || s.name}</dd>
                        <dt>Nombre comercial</dt>
                        <dd>{s.trade_name || '—'}</dd>
                        <dt>Identificación fiscal</dt>
                        <dd>{s.tax_id || '—'}</dd>
                        <dt>País</dt>
                        <dd>{s.country || '—'}</dd>
                        <dt>Categoría</dt>
                        <dd>{s.category_name || 'Sin categoría'}</dd>
                        <dt>Fecha de registro</dt>
                        <dd>{dateFmt(s.created_at)}</dd>
                      </dl>
                    </article>
                    <article>
                      <h2>
                        <ClipboardList size={17} />
                        Estado y aprobación
                      </h2>
                      <dl>
                        <dt>Estado operativo</dt>
                        <dd>{status(s.supplier_status)}</dd>
                        <dt>Estado de aprobación</dt>
                        <dd>{status(s.approval_status)}</dd>
                        <dt>Proveedor desde</dt>
                        <dd>{dateFmt(s.approved_at || s.created_at)}</dd>
                        <dt>Incoterm</dt>
                        <dd>{s.incoterm_default || '—'}</dd>
                        <dt>Moneda</dt>
                        <dd>{currency}</dd>
                        <dt>Plazo estimado</dt>
                        <dd>{s.estimated_lead_time ? `${s.estimated_lead_time} días` : '—'}</dd>
                      </dl>
                    </article>
                    <article>
                      <h2>
                        <Wallet size={17} />
                        Indicadores económicos
                      </h2>
                      <p>
                        Las cifras provienen de las operaciones registradas en Importaciones y del
                        criterio actual de Finanzas. Compras e importaciones se presentan separadas
                        para evitar duplicar órdenes convertidas en expedientes.
                      </p>
                      <dl>
                        <dt>Valor de órdenes (referencial)</dt>
                        <dd>{moneyFmt(m.ordered_value, currency)}</dd>
                        <dt>Saldo abierto (criterio actual de Finanzas)</dt>
                        <dd>{moneyFmt(m.open_imports_value, currency)}</dd>
                        <dt>Facturas y pagos vinculados</dt>
                        <dd>Sin libro de cuentas por pagar por proveedor</dd>
                      </dl>
                    </article>
                  </div>
                )}
                {tab === 'contacts' && <DataTable {...cfg} />}
                {tab === 'products' && <DataTable {...cfg} />}
                {tab === 'purchases' && <DataTable {...cfg} />}
                {tab === 'imports' && <DataTable {...cfg} />}
                {tab === 'finance' && (
                  <>
                    <div className="supplier360-note">
                      No se vuelven a guardar importes en Proveedores. El valor de importaciones
                      abiertas refleja el criterio actualmente implementado en Finanzas (
                      {'importe con estado distinto de COMPLETED'}); no equivale a una conciliación
                      de facturas y pagos.
                    </div>
                    <DataTable
                      rows={data?.finance?.importCosts || []}
                      columns={[
                        { key: 'date', label: 'Fecha', render: (r: any) => dateFmt(r.date) },
                        { key: 'reference', label: 'BL / referencia' },
                        { key: 'country', label: 'País' },
                        { key: 'status', label: 'Estado', render: (r: any) => status(r.status) },
                        {
                          key: 'amount',
                          label: 'Costo',
                          render: (r: any) => moneyFmt(r.amount, currency),
                        },
                      ]}
                      empty="No hay operaciones financieras asociadas."
                    />
                  </>
                )}
                {tab === 'payments' && (
                  <div className="supplier360-empty">
                    No existe un registro de pagos a proveedores relacionado con esta ficha en el
                    módulo de Finanzas.
                  </div>
                )}
                {tab === 'documents' && (
                  <>
                    {canManageDocuments && (
                      <form className="supplier360-upload" onSubmit={uploadDocument}>
                        <label>
                          Tipo de documento
                          <select
                            value={documentType}
                            onChange={(e) => setDocumentType(e.target.value)}
                          >
                            <option value="supporting">Documento de respaldo</option>
                            <option value="tax">Tributario</option>
                            <option value="bank">Bancario</option>
                            <option value="contract">Contrato</option>
                            <option value="certificate">Certificado</option>
                            <option value="catalog">Catálogo o ficha técnica</option>
                          </select>
                        </label>
                        <label>
                          Archivo (máximo 20 MB)
                          <input
                            type="file"
                            accept=".pdf,.jpg,.jpeg,.png,.webp,.docx,.xlsx,.txt"
                            onChange={(e) => setDocumentFile(e.target.files?.[0] || null)}
                          />
                        </label>
                        <button
                          className="settings-primary-button"
                          disabled={!documentFile || documentBusy}
                        >
                          <Upload size={15} />
                          {documentBusy ? 'Guardando…' : 'Subir documento'}
                        </button>
                      </form>
                    )}
                    <DataTable {...cfg} />
                  </>
                )}
                {tab === 'evaluations' && <DataTable {...cfg} />}
                {tab === 'incidents' && <DataTable {...cfg} />}
                {tab === 'risks' && (
                  <>
                    <div className="supplier360-risk-summary">
                      <strong>Riesgo registrado: {s.risk_level || 'Sin evaluar'}</strong>
                      <span>
                        Alertas activas:{' '}
                        {riskSummary?.alerts?.filter((a: any) => !a.resolved_at).length || 0}
                      </span>
                      {riskSummary?.requiresReview && (
                        <b className="supplier360-mandatory-review">
                          Revisión obligatoria pendiente
                        </b>
                      )}
                    </div>
                    <div className="supplier360-risk-categories">
                      {(riskSummary?.categories || []).map((category: any) => (
                        <article key={category.category}>
                          <span>
                            {(
                              {
                                commercial: 'Comercial',
                                financial: 'Financiero',
                                logistical: 'Logístico',
                                documentary: 'Documental',
                                compliance: 'Cumplimiento',
                              } as any
                            )[category.category] || category.category}
                          </span>
                          <strong>
                            {category.openCount ? `${category.openCount} alerta(s)` : 'Sin alertas'}
                          </strong>
                          {category.requiresReview && <small>Requiere revisión</small>}
                        </article>
                      ))}
                    </div>
                    {riskSummary?.alerts?.filter((a: any) => !a.resolved_at).length ? (
                      <div className="supplier360-alert-list">
                        {riskSummary.alerts
                          .filter((a: any) => !a.resolved_at)
                          .map((risk: any) => (
                            <article key={risk.id}>
                              <CircleAlert size={16} />
                              <span>
                                <strong>{risk.title}</strong>
                                <small>
                                  {risk.description} ·{' '}
                                  {risk.severity === 'critical'
                                    ? 'Crítico'
                                    : risk.severity === 'high'
                                      ? 'Alto'
                                      : risk.severity === 'medium'
                                        ? 'Medio'
                                        : 'Bajo'}
                                  {risk.review_required
                                    ? ` · ${risk.review_status === 'reviewed' ? 'Revisión completada' : 'Revisión obligatoria'}`
                                    : ''}
                                </small>
                              </span>
                            </article>
                          ))}
                      </div>
                    ) : (
                      <div className="supplier360-empty">
                        No hay alertas de riesgo activas en los datos conectados.
                      </div>
                    )}
                    <h3>Cuentas bancarias y verificación</h3>
                    <DataTable
                      rows={data?.bankAccounts || []}
                      columns={[
                        { key: 'bank_name', label: 'Banco' },
                        { key: 'account_holder', label: 'Titular' },
                        {
                          key: 'account_last_four',
                          label: 'Terminación',
                          render: (r: any) =>
                            r.account_last_four ? `•••• ${r.account_last_four}` : '—',
                        },
                        { key: 'currency', label: 'Moneda' },
                        {
                          key: 'verification_status',
                          label: 'Verificación',
                          render: (r: any) => status(r.verification_status),
                        },
                        {
                          key: 'verified_at',
                          label: 'Fecha',
                          render: (r: any) => dateFmt(r.verified_at),
                        },
                      ]}
                      empty="No hay cuentas bancarias registradas."
                    />
                  </>
                )}
                {tab === 'audit' && <DataTable {...cfg} />}
              </section>
            </>
          )
        )}
        <style jsx>{`
          .supplier360-page {
            width: min(1600px, 100%);
            margin: auto;
            padding: 28px clamp(16px, 3vw, 40px) 60px;
          }
          .supplier360-heading {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 16px;
            margin-bottom: 22px;
          }
          .supplier360-heading h1 {
            margin: 4px 0;
            font-size: clamp(1.7rem, 3vw, 2.4rem);
          }
          .supplier360-heading p:last-child {
            margin: 5px 0;
            color: var(--muted-foreground);
          }
          .supplier360-heading-actions {
            display: flex;
            gap: 8px;
          }
          .supplier360-heading-actions button,
          .supplier360-heading-actions a {
            display: inline-flex;
            align-items: center;
            gap: 7px;
            text-decoration: none;
          }
          .supplier360-overview,
          .supplier360-kpis {
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: 11px;
            margin-bottom: 14px;
          }
          .supplier360-overview > div,
          .supplier360-kpis article {
            min-width: 0;
            padding: 15px;
            border: 1px solid var(--border);
            border-radius: 12px;
            background: var(--card);
          }
          .supplier360-overview > div {
            display: grid;
            align-content: start;
            gap: 7px;
          }
          .supplier360-overview > div > span:first-child,
          .supplier360-kpis article > span {
            color: var(--muted-foreground);
            font-size: 0.69rem;
            font-weight: 650;
          }
          .supplier360-overview strong,
          .supplier360-overview small {
            overflow-wrap: anywhere;
          }
          .supplier360-overview small {
            color: var(--muted-foreground);
          }
          .supplier360-kpis article {
            display: grid;
            gap: 10px;
          }
          .supplier360-kpis strong {
            font-size: 1.1rem;
            color: var(--foreground);
          }
          .supplier360-badge {
            width: max-content;
            max-width: 100%;
            padding: 4px 8px;
            border-radius: 30px;
            background: var(--secondary);
            font-size: 0.68rem;
            font-weight: 750;
          }
          .supplier360-badge.active,
          .supplier360-badge.approved,
          .supplier360-badge.verified {
            color: #188452;
          }
          .supplier360-badge.blocked,
          .supplier360-badge.suspended,
          .supplier360-badge.rejected,
          .supplier360-badge.high,
          .supplier360-badge.critical {
            color: #bd3d3d;
          }
          .supplier360-tabs {
            display: flex;
            gap: 5px;
            overflow: auto;
            margin: 16px 0 12px;
            padding: 8px;
            border: 1px solid var(--border);
            border-radius: 12px;
            background: var(--card);
          }
          .supplier360-tabs button {
            display: flex;
            align-items: center;
            gap: 7px;
            flex: 0 0 auto;
            padding: 9px 11px;
            border: 1px solid transparent;
            border-radius: 8px;
            color: var(--muted-foreground);
            background: transparent;
            font: inherit;
            font-size: 0.72rem;
            font-weight: 700;
            cursor: pointer;
          }
          .supplier360-tabs button:hover:not(.active) {
            background: var(--secondary);
            color: var(--foreground);
          }
          .supplier360-tabs button.active {
            border-color: var(--action-color, var(--primary));
            color: var(--primary-foreground);
            background: var(--action-color, var(--primary));
          }
          .supplier360-panel {
            min-height: 280px;
            padding: 20px;
            border: 1px solid var(--border);
            border-radius: 14px;
            background: var(--card);
          }
          .supplier360-table-wrap {
            width: 100%;
            overflow: auto;
          }
          .supplier360-table {
            width: 100%;
            min-width: 780px;
            border-collapse: collapse;
            text-align: left;
          }
          .supplier360-table th {
            padding: 11px;
            border-bottom: 1px solid var(--border);
            color: var(--muted-foreground);
            font-size: 0.66rem;
            text-transform: uppercase;
            white-space: nowrap;
          }
          .supplier360-table td {
            padding: 12px 11px;
            border-bottom: 1px solid var(--border);
            color: var(--foreground);
            font-size: 0.76rem;
            vertical-align: middle;
          }
          .supplier360-empty,
          .supplier360-loading {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 9px;
            min-height: 150px;
            color: var(--muted-foreground);
            font-size: 0.82rem;
            text-align: center;
          }
          .supplier360-summary-grid {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 13px;
          }
          .supplier360-summary-grid article {
            padding: 16px;
            border: 1px solid var(--border);
            border-radius: 11px;
            background: var(--background);
          }
          .supplier360-summary-grid h2 {
            display: flex;
            align-items: center;
            gap: 8px;
            margin: 0 0 15px;
            font-size: 0.9rem;
          }
          .supplier360-summary-grid h2 svg {
            color: var(--primary);
          }
          .supplier360-summary-grid dl {
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            gap: 9px;
            margin: 0;
            font-size: 0.72rem;
          }
          .supplier360-summary-grid dt {
            color: var(--muted-foreground);
          }
          .supplier360-summary-grid dd {
            margin: 0;
            text-align: right;
            font-weight: 700;
            overflow-wrap: anywhere;
          }
          .supplier360-summary-grid p,
          .supplier360-note {
            color: var(--muted-foreground);
            font-size: 0.75rem;
            line-height: 1.55;
          }
          .supplier360-note {
            padding: 11px 13px;
            margin-bottom: 14px;
            border: 1px solid var(--border);
            border-radius: 9px;
            background: var(--background);
          }
          .supplier360-risk-summary {
            display: flex;
            justify-content: space-between;
            gap: 10px;
            flex-wrap: wrap;
            margin-bottom: 13px;
          }
          .supplier360-risk-summary span {
            color: var(--muted-foreground);
            font-size: 0.75rem;
          }
          .supplier360-mandatory-review {
            padding: 5px 9px;
            border-radius: 99px;
            background: #b4231814;
            color: #b42318;
            font-size: 0.7rem;
          }
          .supplier360-risk-categories {
            display: grid;
            grid-template-columns: repeat(5, minmax(0, 1fr));
            gap: 8px;
            margin-bottom: 14px;
          }
          .supplier360-risk-categories article {
            display: grid;
            gap: 7px;
            padding: 11px;
            border: 1px solid var(--border);
            border-radius: 9px;
            background: var(--background);
          }
          .supplier360-risk-categories span,
          .supplier360-risk-categories small {
            color: var(--muted-foreground);
            font-size: 0.68rem;
          }
          .supplier360-risk-categories strong {
            font-size: 0.76rem;
          }
          .supplier360-alert-list {
            display: grid;
            gap: 7px;
            margin-bottom: 20px;
          }
          .supplier360-alert-list article {
            display: flex;
            gap: 8px;
            align-items: center;
            padding: 10px;
            border: 1px solid var(--border);
            border-radius: 9px;
            color: var(--foreground);
            font-size: 0.75rem;
          }
          .supplier360-alert-list article > span {
            display: grid;
            gap: 4px;
          }
          .supplier360-alert-list article small {
            color: var(--muted-foreground);
            font-size: 0.68rem;
            line-height: 1.45;
          }
          .supplier360-alert-list svg {
            flex: 0 0 auto;
            color: #b54747;
          }
          .supplier360-upload {
            display: flex;
            align-items: flex-end;
            gap: 12px;
            flex-wrap: wrap;
            margin-bottom: 18px;
            padding: 14px;
            border: 1px solid var(--border);
            border-radius: 11px;
            background: var(--background);
          }
          .supplier360-upload label {
            display: grid;
            gap: 6px;
            color: var(--muted-foreground);
            font-size: 0.7rem;
            font-weight: 650;
          }
          .supplier360-upload input,
          .supplier360-upload select {
            max-width: min(100%, 380px);
            min-height: 38px;
            padding: 7px;
            border: 1px solid var(--border);
            border-radius: 8px;
            background: var(--card);
            color: var(--foreground);
            font: inherit;
          }
          .supplier360-upload button,
          .supplier360-download {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
          }
          .supplier360-download {
            padding: 6px 9px;
            border: 1px solid var(--border);
            border-radius: 8px;
            background: var(--background);
            color: var(--foreground);
            font: inherit;
            font-size: 0.7rem;
            cursor: pointer;
          }
          .supplier360-panel h3 {
            margin: 20px 0 10px;
            font-size: 0.85rem;
          }
          .supplier360-loading {
            margin: 40px auto;
          }
          @media (max-width: 950px) {
            .supplier360-overview,
            .supplier360-kpis {
              grid-template-columns: repeat(2, minmax(0, 1fr));
            }
            .supplier360-summary-grid {
              grid-template-columns: 1fr;
            }
            .supplier360-risk-categories {
              grid-template-columns: repeat(3, minmax(0, 1fr));
            }
          }
          @media (max-width: 650px) {
            .supplier360-heading {
              align-items: flex-start;
              flex-direction: column;
            }
            .supplier360-heading-actions {
              width: 100%;
              flex-wrap: wrap;
            }
            .supplier360-overview,
            .supplier360-kpis {
              grid-template-columns: 1fr 1fr;
            }
            .supplier360-panel {
              padding: 12px;
            }
            .supplier360-summary-grid dl {
              grid-template-columns: 1fr;
            }
            .supplier360-summary-grid dd {
              text-align: left;
            }
            .supplier360-risk-categories {
              grid-template-columns: repeat(2, minmax(0, 1fr));
            }
          }
        `}</style>
      </main>
    </div>
  );
}
