'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { CheckCircle2, Download, FileCode, KeyRound, Printer, RefreshCw, Send, Trash2, Upload } from 'lucide-react';
import {
  Badge,
  Button,
  Dialog,
  Field,
  Input,
  PageHeader,
  Select,
  Tabs,
  useFeedback,
} from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { useOnChange } from '@/lib/use-on-change';
import styles from '../_bodega/bodega.module.css';
import { ContingencyTab, DebitNotesTab, GuidesTab, SettlementsTab, WithholdingsTab } from './SriExtraTabs';

type TabId = 'documents' | 'withholdings' | 'settlements' | 'debit_notes' | 'guides' | 'contingency' | 'sequences' | 'config';
const TAB_IDS: TabId[] = ['documents', 'withholdings', 'settlements', 'debit_notes', 'guides', 'contingency', 'sequences', 'config'];
const DOC_LABEL: Record<string, string> = { '01': 'Factura', '03': 'Liquidación de compra', '04': 'Nota de crédito', '05': 'Nota de débito', '06': 'Guía de remisión', '07': 'Retención' };

interface SriConfig {
  environment: 'test' | 'production';
  auto_issue_on_sale: boolean;
  has_certificate: boolean;
  certificate_subject: string | null;
  certificate_issuer: string | null;
  certificate_serial: string | null;
  certificate_valid_from: string | null;
  certificate_valid_to: string | null;
  certificate_uploaded_at: string | null;
  rimpe_legend: string | null;
  additional_info_default: string | null;
  auto_retry?: boolean;
  send_deadline_hours?: number;
  system_provider_ruc?: string | null;
  readiness: {
    ruc_ok: boolean;
    legal_name_ok: boolean;
    address_ok: boolean;
    branches_ok: boolean;
  };
  company: {
    tax_id: string | null;
    legal_name: string | null;
    main_address: string | null;
    sri_regime: string | null;
  };
}

interface SriSequence {
  id: string;
  branch_id: string | null;
  branch_name: string | null;
  establishment: string;
  emission_point: string;
  doc_type: string;
  next_sequence: number;
  updated_at: string;
}

interface SriDoc {
  id: string;
  doc_type: string;
  source_type: string;
  source_id: string;
  document_number: string;
  access_key: string;
  environment: '1' | '2';
  issue_date: string;
  status: 'draft_xml' | 'signed' | 'sent' | 'authorized' | 'returned' | 'rejected' | 'error';
  authorization_number: string | null;
  authorized_at: string | null;
  sri_messages: Array<{ code?: string; type?: string; message: string; info?: string }>;
  customer_identification: string | null;
  customer_name: string | null;
  total_amount: number;
  has_signed_xml: boolean;
}

interface DocsPayload {
  documents: SriDoc[];
  pending_sales: Array<{
    id: string;
    sale_number: string;
    sale_date: string;
    total_amount: number;
    customer_name: string;
    customer_identification: string;
  }>;
  pending_returns: Array<{
    id: string;
    return_number: string;
    return_date: string;
    total_amount: number;
    sale_number: string;
    customer_name: string;
  }>;
}

interface RidePayload {
  document: SriDoc & {
    company_ruc: string;
    company_legal_name: string;
    company_trade_name: string | null;
    company_address: string;
    accounting_required: boolean;
    special_taxpayer_resolution: string | null;
    withholding_agent_resolution: string | null;
    branch_address: string | null;
  };
  items: Array<{
    code: string | null;
    description: string;
    quantity: number;
    unit_price?: number;
    discount?: number;
    subtotal: number;
    tax_rate: number;
    tax_amount?: number;
  }>;
}

const errMsg = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

const DOC_STATUS: Record<SriDoc['status'], { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }> = {
  draft_xml: { label: 'XML listo (sin firma)', tone: 'neutral' },
  signed: { label: 'Firmado (pendiente envío)', tone: 'info' },
  sent: { label: 'Enviado al SRI', tone: 'warning' },
  authorized: { label: 'Autorizado SRI', tone: 'success' },
  returned: { label: 'Devuelto por el SRI', tone: 'danger' },
  rejected: { label: 'No autorizado', tone: 'danger' },
  error: { label: 'Error de transmisión', tone: 'danger' },
};

export default function SriPage() {
  return (
    <Suspense fallback={null}>
      <SriView />
    </Suspense>
  );
}

function SriView() {
  const { user } = useAuth();
  const canManage =
    user?.role === 'admin' ||
    Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) ||
    Boolean(user?.permissions?.includes('sri.manage'));

  const asked = useSearchParams().get('tab') as TabId | null;
  const [tab, setTab] = useState<TabId>(
    TAB_IDS.includes((asked ?? '') as TabId) ? (asked as TabId) : 'documents',
  );
  useOnChange(asked, (next) => {
    if (next && TAB_IDS.includes(next)) setTab(next);
  });

  const configQuery = useApiQuery<SriConfig>('/api/sri/config', { staleTime: 0 });
  const cfg = configQuery.data;

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Localización Ecuador"
        title="SRI y comprobantes electrónicos"
        description="Generación de XML, clave de acceso de 49 dígitos, secuenciales por punto de emisión, firma electrónica .p12 y RIDE."
      />
      {cfg && !cfg.has_certificate && (
        <div className={styles.note}>
          <KeyRound size={16} aria-hidden="true" />
          <div>
            <strong>Modo preparación activo (sin firma .p12 todavía):</strong> ya puedes configurar tus dígitos secuenciales, generar claves de acceso, descargar XML e imprimir RIDE en borrador. Cuando obtengas tu firma electrónica, súbela en <strong>Firma .p12 y ambiente</strong> para firmar y enviar al SRI.
          </div>
        </div>
      )}
      <Tabs
        value={tab}
        onChange={(t) => setTab(t as TabId)}
        label="Secciones SRI"
        items={[
          { id: 'documents', label: 'Comprobantes' },
          { id: 'withholdings', label: 'Retenciones' },
          { id: 'settlements', label: 'Liquidaciones de compra' },
          { id: 'debit_notes', label: 'Notas de débito' },
          { id: 'guides', label: 'Guías de remisión' },
          { id: 'contingency', label: 'Contingencia' },
          { id: 'sequences', label: 'Secuenciales y dígitos' },
          { id: 'config', label: 'Firma .p12 y ambiente' },
        ]}
      >
        <div className={styles.tab}>
          {tab === 'documents' && <DocumentsTab cfg={cfg} canManage={canManage} />}
          {tab === 'withholdings' && <WithholdingsTab canManage={canManage} />}
          {tab === 'settlements' && <SettlementsTab canManage={canManage} />}
          {tab === 'debit_notes' && <DebitNotesTab canManage={canManage} />}
          {tab === 'guides' && <GuidesTab canManage={canManage} />}
          {tab === 'contingency' && <ContingencyTab canManage={canManage} />}
          {tab === 'sequences' && <SequencesTab canManage={canManage} />}
          {tab === 'config' && (
            <ConfigTab
              cfg={cfg}
              loading={configQuery.loading}
              error={configQuery.error?.message}
              canManage={canManage}
              onRefresh={() => void configQuery.refresh()}
            />
          )}
        </div>
      </Tabs>
    </main>
  );
}

// ─── Comprobantes ───────────────────────────────────────────────────────────

function DocumentsTab({ cfg, canManage }: { cfg?: SriConfig; canManage: boolean }) {
  const { toast } = useFeedback();
  const [statusFilter, setStatusFilter] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rideId, setRideId] = useState<string | null>(null);
  const [xmlModal, setXmlModal] = useState<{ title: string; xml: string } | null>(null);

  const q = useApiQuery<DocsPayload>(`/api/sri/documents${toQuery({ status: statusFilter })}`, { staleTime: 0 });
  const d = q.data;

  async function emitSale(saleId: string) {
    setBusyId(saleId);
    try {
      const res = await api.post<SriDoc>(`/api/sri/sales/${saleId}/emit`, { send: Boolean(cfg?.has_certificate) });
      toast(
        res.status === 'authorized'
          ? `Factura ${res.document_number} autorizada por el SRI.`
          : `Comprobante ${res.document_number} generado (${DOC_STATUS[res.status]?.label ?? res.status}).`,
        ['rejected', 'returned', 'error'].includes(res.status) ? 'error' : 'success',
      );
      void q.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo generar el comprobante.'), 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function emitReturn(returnId: string) {
    setBusyId(returnId);
    try {
      const res = await api.post<SriDoc>(`/api/sri/returns/${returnId}/emit`, { send: Boolean(cfg?.has_certificate) });
      toast(
        res.status === 'authorized'
          ? `Nota de crédito ${res.document_number} autorizada.`
          : `Nota de crédito ${res.document_number} generada (${DOC_STATUS[res.status]?.label ?? res.status}).`,
        ['rejected', 'returned', 'error'].includes(res.status) ? 'error' : 'success',
      );
      void q.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo generar la nota de crédito.'), 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function retryDoc(id: string) {
    setBusyId(id);
    try {
      const res = await api.post<SriDoc>(`/api/sri/documents/${id}/retry`, {});
      toast(
        res.status === 'authorized'
          ? `Comprobante ${res.document_number} autorizado por el SRI.`
          : `Estado actual: ${DOC_STATUS[res.status]?.label ?? res.status}.`,
        ['rejected', 'returned', 'error'].includes(res.status) ? 'error' : 'success',
      );
      void q.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo enviar al SRI.'), 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function openXml(doc: SriDoc) {
    try {
      const r = await api.get<{ document_number: string; xml: string }>(`/api/sri/documents/${doc.id}/xml`);
      setXmlModal({ title: `${DOC_LABEL[doc.doc_type] ?? 'Comprobante'} ${r.document_number}`, xml: r.xml });
    } catch (e) {
      toast(errMsg(e, 'No se pudo cargar el XML.'), 'error');
    }
  }

  return (
    <>
      <div className={styles.filters}>
        <Field label="Estado">
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">Todos</option>
            {Object.entries(DOC_STATUS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </Select>
        </Field>
        <Button size="sm" variant="ghost" icon={<RefreshCw size={14} />} onClick={() => void q.refresh()}>
          Actualizar
        </Button>
      </div>

      {q.loading ? (
        <p className={styles.muted}>Cargando comprobantes…</p>
      ) : q.error ? (
        <p className={styles.error}>{q.error.message}</p>
      ) : (
        <>
          <section className={styles.card}>
            <h3>Comprobantes generados</h3>
            {!d?.documents.length ? (
              <p className={styles.muted}>Todavía no se ha generado ningún XML electrónico.</p>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Documento</th>
                      <th>Fecha</th>
                      <th>Cliente</th>
                      <th>Clave de acceso (49 dígitos)</th>
                      <th>Estado SRI</th>
                      <th className={styles.num}>Total</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {d.documents.map((doc) => {
                      const st = DOC_STATUS[doc.status];
                      const msg = doc.sri_messages?.[0]?.message;
                      return (
                        <tr key={doc.id}>
                          <td>
                            <strong>{doc.document_number}</strong>
                            <span className={styles.muted}>
                              {DOC_LABEL[doc.doc_type] ?? doc.doc_type} · {doc.environment === '2' ? 'Producción' : 'Pruebas'}
                            </span>
                          </td>
                          <td>{formatDate(doc.issue_date)}</td>
                          <td>
                            {doc.customer_name || 'Consumidor final'}
                            <span className={styles.muted}>{doc.customer_identification}</span>
                          </td>
                          <td className={styles.mono} style={{ fontSize: 11 }}>
                            {doc.access_key}
                          </td>
                          <td>
                            <Badge tone={st.tone}>{st.label}</Badge>
                            {msg && <span className={styles.muted}>{msg}</span>}
                          </td>
                          <td className={styles.num}>
                            <strong>{formatMoney(doc.total_amount)}</strong>
                          </td>
                          <td className={styles.num}>
                            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                              <Button size="sm" variant="ghost" icon={<FileCode size={14} />} onClick={() => void openXml(doc)}>
                                XML
                              </Button>
                              <Button size="sm" variant="ghost" icon={<Printer size={14} />} onClick={() => setRideId(doc.id)}>
                                RIDE
                              </Button>
                              {canManage && doc.status !== 'authorized' && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  icon={<Send size={14} />}
                                  loading={busyId === doc.id}
                                  onClick={() => void retryDoc(doc.id)}
                                >
                                  {doc.status === 'returned' || doc.status === 'rejected'
                                    ? 'Corregir y reenviar'
                                    : doc.status === 'sent' || doc.status === 'error'
                                      ? 'Consultar en el SRI'
                                      : cfg?.has_certificate
                                        ? 'Firmar y enviar'
                                        : 'Reintentar'}
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {Boolean(d?.pending_sales.length) && (
            <section className={styles.card}>
              <h3>Ventas listas para generar factura electrónica</h3>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Venta</th>
                      <th>Fecha</th>
                      <th>Cliente</th>
                      <th className={styles.num}>Total</th>
                      {canManage && <th />}
                    </tr>
                  </thead>
                  <tbody>
                    {d!.pending_sales.map((s) => (
                      <tr key={s.id}>
                        <td className={styles.mono}>{s.sale_number}</td>
                        <td>{formatDate(s.sale_date)}</td>
                        <td>
                          {s.customer_name}
                          <span className={styles.muted}>{s.customer_identification}</span>
                        </td>
                        <td className={styles.num}>{formatMoney(s.total_amount)}</td>
                        {canManage && (
                          <td className={styles.num}>
                            <Button size="sm" loading={busyId === s.id} onClick={() => void emitSale(s.id)}>
                              {cfg?.has_certificate ? 'Emitir al SRI' : 'Generar XML'}
                            </Button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {Boolean(d?.pending_returns.length) && (
            <section className={styles.card}>
              <h3>Devoluciones pendientes de nota de crédito electrónica</h3>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Devolución</th>
                      <th>Venta</th>
                      <th>Fecha</th>
                      <th>Cliente</th>
                      <th className={styles.num}>Total</th>
                      {canManage && <th />}
                    </tr>
                  </thead>
                  <tbody>
                    {d!.pending_returns.map((r) => (
                      <tr key={r.id}>
                        <td className={styles.mono}>{r.return_number}</td>
                        <td className={styles.mono}>{r.sale_number}</td>
                        <td>{formatDate(r.return_date)}</td>
                        <td>{r.customer_name}</td>
                        <td className={styles.num}>{formatMoney(r.total_amount)}</td>
                        {canManage && (
                          <td className={styles.num}>
                            <Button size="sm" loading={busyId === r.id} onClick={() => void emitReturn(r.id)}>
                              {cfg?.has_certificate ? 'Emitir NC' : 'Generar XML NC'}
                            </Button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {xmlModal && (
        <Dialog
          open
          size="wide"
          onClose={() => setXmlModal(null)}
          title={xmlModal.title}
          footer={
            <>
              <Button
                variant="secondary"
                icon={<Download size={14} />}
                onClick={() => {
                  const blob = new Blob([xmlModal.xml], { type: 'application/xml;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `${xmlModal.title.replace(/\s+/g, '_')}.xml`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                Descargar .xml
              </Button>
              <Button onClick={() => setXmlModal(null)}>Cerrar</Button>
            </>
          }
        >
          <pre
            style={{
              maxHeight: 420,
              overflow: 'auto',
              padding: 12,
              background: 'var(--surface-sunken)',
              borderRadius: 'var(--radius-md)',
              fontSize: 12,
            }}
          >
            {xmlModal.xml}
          </pre>
        </Dialog>
      )}

      {rideId && <RideDialog id={rideId} onClose={() => setRideId(null)} />}
    </>
  );
}

function RideDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useApiQuery<RidePayload>(`/api/sri/documents/${id}/ride`, { staleTime: 0 });
  const doc = q.data?.document;
  const items = q.data?.items ?? [];

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title={doc ? `RIDE · ${doc.document_number}` : 'RIDE'}
      footer={
        <>
          <Button variant="secondary" icon={<Printer size={14} />} disabled={!doc} onClick={() => window.print()}>
            Imprimir / Guardar PDF
          </Button>
          <Button onClick={onClose}>Cerrar</Button>
        </>
      }
    >
      {!doc ? (
        <p className={styles.muted}>{q.error ? q.error.message : 'Cargando RIDE…'}</p>
      ) : (
        <div style={{ display: 'grid', gap: 14, fontSize: 13 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, padding: 12, border: '1px solid var(--line)', borderRadius: 8 }}>
            <div>
              <strong style={{ fontSize: 15 }}>{doc.company_trade_name || doc.company_legal_name}</strong>
              <div>{doc.company_legal_name}</div>
              <div>RUC: {doc.company_ruc}</div>
              <div>Matriz: {doc.company_address}</div>
              {doc.branch_address && <div>Sucursal: {doc.branch_address}</div>}
              <div>Obligado a llevar contabilidad: {doc.accounting_required ? 'SI' : 'NO'}</div>
            </div>
            <div>
              <strong>{doc.doc_type === '04' ? 'NOTA DE CRÉDITO' : 'FACTURA'} N.º {doc.document_number}</strong>
              <div>Estado: <strong>{DOC_STATUS[doc.status].label}</strong></div>
              <div>Ambiente: {doc.environment === '2' ? 'PRODUCCIÓN' : 'PRUEBAS'}</div>
              <div>Autorización: <span className={styles.mono} style={{ fontSize: 11 }}>{doc.authorization_number || 'Pendiente'}</span></div>
              <div>Clave de acceso:</div>
              <div className={styles.mono} style={{ fontSize: 11, wordBreak: 'break-all' }}>{doc.access_key}</div>
            </div>
          </div>
          <div style={{ padding: 10, border: '1px solid var(--line)', borderRadius: 8 }}>
            <div><strong>Cliente:</strong> {doc.customer_name || 'CONSUMIDOR FINAL'}</div>
            <div><strong>Identificación:</strong> {doc.customer_identification || '9999999999999'} · <strong>Fecha emisión:</strong> {formatDate(doc.issue_date)}</div>
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Código</th>
                  <th>Descripción</th>
                  <th className={styles.num}>Cant.</th>
                  <th className={styles.num}>IVA</th>
                  <th className={styles.num}>Subtotal</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, idx) => (
                  <tr key={idx}>
                    <td className={styles.mono}>{it.code || '—'}</td>
                    <td>{it.description}</td>
                    <td className={styles.num}>{formatNumber(it.quantity)}</td>
                    <td className={styles.num}>{it.tax_rate} %</td>
                    <td className={styles.num}>{formatMoney(it.subtotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ textAlign: 'right', fontSize: 15 }}>
            <strong>Total: {formatMoney(doc.total_amount)}</strong>
          </div>
        </div>
      )}
    </Dialog>
  );
}

// ─── Secuenciales y dígitos ─────────────────────────────────────────────────

function SequencesTab({ canManage }: { canManage: boolean }) {
  const { toast } = useFeedback();
  const q = useApiQuery<{
    sequences: SriSequence[];
    branches: Array<{ id: string; code: string; name: string; establishment_code: string | null }>;
  }>('/api/sri/sequences', { staleTime: 0 });
  const [form, setForm] = useState({
    branch_id: '',
    establishment: '001',
    emission_point: '001',
    doc_type: '01',
    next_sequence: '1',
  });
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await api.post('/api/sri/sequences', {
        ...form,
        branch_id: form.branch_id || null,
        next_sequence: Number(form.next_sequence),
      });
      toast('Secuencial guardado.', 'success');
      void q.refresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo guardar el secuencial.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {canManage && (
        <section className={styles.card}>
          <h3>Digitar establecimiento, punto de emisión y secuencial</h3>
          <p className={styles.muted}>
            Ingresa los 3 dígitos del establecimiento, los 3 dígitos del punto de emisión y el próximo número secuencial (ej. 1 si empiezas desde cero, o el número siguiente al último emitido en tu facturero anterior).
          </p>
          <div className={styles.filters}>
            {Boolean(q.data?.branches.length) && (
              <Field label="Sucursal">
                <Select
                  value={form.branch_id}
                  onChange={(e) => {
                    const b = q.data?.branches.find((x) => x.id === e.target.value);
                    setForm((c) => ({
                      ...c,
                      branch_id: e.target.value,
                      establishment: b?.establishment_code || c.establishment,
                    }));
                  }}
                >
                  <option value="">General</option>
                  {q.data!.branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.establishment_code || '001'})
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Establecimiento (3 dígitos)">
              <Input
                maxLength={3}
                value={form.establishment}
                onChange={(e) => setForm((c) => ({ ...c, establishment: e.target.value.replace(/\D/g, '') }))}
              />
            </Field>
            <Field label="Punto de emisión (3 dígitos)">
              <Input
                maxLength={3}
                value={form.emission_point}
                onChange={(e) => setForm((c) => ({ ...c, emission_point: e.target.value.replace(/\D/g, '') }))}
              />
            </Field>
            <Field label="Tipo de comprobante">
              <Select value={form.doc_type} onChange={(e) => setForm((c) => ({ ...c, doc_type: e.target.value }))}>
                <option value="01">01 · Factura</option>
                <option value="03">03 · Liquidación de compra</option>
                <option value="04">04 · Nota de crédito</option>
                <option value="05">05 · Nota de débito</option>
                <option value="06">06 · Guía de remisión</option>
                <option value="07">07 · Retención</option>
              </Select>
            </Field>
            <Field label="Próximo secuencial">
              <Input
                inputMode="numeric"
                value={form.next_sequence}
                onChange={(e) => setForm((c) => ({ ...c, next_sequence: e.target.value.replace(/\D/g, '') }))}
              />
            </Field>
            <Button loading={saving} onClick={() => void save()}>
              Guardar secuencial
            </Button>
          </div>
        </section>
      )}

      <section className={styles.card}>
        <h3>Secuenciales activos</h3>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Sucursal</th>
                <th>Serie</th>
                <th>Tipo</th>
                <th className={styles.num}>Próximo número</th>
                <th>Actualizado</th>
              </tr>
            </thead>
            <tbody>
              {(q.data?.sequences ?? []).map((s) => (
                <tr key={s.id}>
                  <td>{s.branch_name || 'General'}</td>
                  <td className={styles.mono}>
                    {s.establishment}-{s.emission_point}
                  </td>
                  <td>{s.doc_type} · {DOC_LABEL[s.doc_type] ?? ''}</td>
                  <td className={styles.num}>
                    <strong className={styles.mono}>
                      {s.establishment}-{s.emission_point}-{String(s.next_sequence).padStart(9, '0')}
                    </strong>
                  </td>
                  <td>{formatDateTime(s.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!q.loading && !(q.data?.sequences.length ?? 0) && (
            <p className={styles.emptyRow}>Configura arriba tu primer establecimiento y punto de emisión.</p>
          )}
        </div>
      </section>
    </>
  );
}

// ─── Firma .p12 y Ambiente ──────────────────────────────────────────────────

function ConfigTab({
  cfg,
  loading,
  error,
  canManage,
  onRefresh,
}: {
  cfg?: SriConfig;
  loading: boolean;
  error?: string;
  canManage: boolean;
  onRefresh: () => void;
}) {
  const { toast } = useFeedback();
  const [env, setEnv] = useState<'test' | 'production'>(cfg?.environment ?? 'test');
  const [autoIssue, setAutoIssue] = useState(cfg?.auto_issue_on_sale ?? false);
  const [rimpe, setRimpe] = useState(cfg?.rimpe_legend ?? '');
  const [addInfo, setAddInfo] = useState(cfg?.additional_info_default ?? '');
  const [autoRetry, setAutoRetry] = useState(cfg?.auto_retry ?? true);
  const [deadline, setDeadline] = useState(String(cfg?.send_deadline_hours ?? 72));
  const [providerRuc, setProviderRuc] = useState(cfg?.system_provider_ruc ?? '');
  const [p12File, setP12File] = useState<File | null>(null);
  const [p12Pass, setP12Pass] = useState('');
  const [saving, setSaving] = useState(false);

  useOnChange(cfg, (next) => {
    if (!next) return;
    setEnv(next.environment);
    setAutoIssue(next.auto_issue_on_sale);
    setRimpe(next.rimpe_legend ?? '');
    setAddInfo(next.additional_info_default ?? '');
    setAutoRetry(next.auto_retry ?? true);
    setDeadline(String(next.send_deadline_hours ?? 72));
    setProviderRuc(next.system_provider_ruc ?? '');
  });

  if (loading || !cfg) return <p className={styles.muted}>{error || 'Cargando configuración SRI…'}</p>;

  async function saveSettings() {
    setSaving(true);
    try {
      await api.patch('/api/sri/config', {
        environment: env,
        auto_issue_on_sale: autoIssue,
        rimpe_legend: rimpe,
        additional_info_default: addInfo,
        auto_retry: autoRetry,
        send_deadline_hours: Number(deadline) || 72,
        system_provider_ruc: providerRuc,
      });
      toast('Configuración SRI guardada.', 'success');
      onRefresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function uploadCert() {
    if (!p12File || !p12Pass) return;
    setSaving(true);
    try {
      const buf = await p12File.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const b64 = btoa(bin);
      await api.post('/api/sri/certificate', { p12_base64: b64, password: p12Pass });
      toast('Certificado .p12 cargado y validado.', 'success');
      setP12File(null);
      setP12Pass('');
      onRefresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo cargar el certificado .p12.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function removeCert() {
    setSaving(true);
    try {
      await api.delete('/api/sri/certificate');
      toast('Certificado eliminado.', 'success');
      onRefresh();
    } catch (e) {
      toast(errMsg(e, 'No se pudo quitar el certificado.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  const r = cfg.readiness;
  return (
    <div className={styles.twoCols}>
      <section className={styles.card}>
        <h3>Datos tributarios y ambiente</h3>
        <ul className={styles.panelList}>
          <li>
            <span>RUC de 13 dígitos ({cfg.company.tax_id || 'sin configurar'})</span>
            <Badge tone={r.ruc_ok ? 'success' : 'danger'}>{r.ruc_ok ? 'Listo' : 'Falta'}</Badge>
          </li>
          <li>
            <span>Razón social ({cfg.company.legal_name || 'sin configurar'})</span>
            <Badge tone={r.legal_name_ok ? 'success' : 'danger'}>{r.legal_name_ok ? 'Listo' : 'Falta'}</Badge>
          </li>
          <li>
            <span>Dirección matriz</span>
            <Badge tone={r.address_ok ? 'success' : 'danger'}>{r.address_ok ? 'Listo' : 'Falta'}</Badge>
          </li>
          <li>
            <span>Sucursal con establecimiento (3 dígitos)</span>
            <Badge tone={r.branches_ok ? 'success' : 'danger'}>{r.branches_ok ? 'Listo' : 'Falta'}</Badge>
          </li>
        </ul>
        {(!r.ruc_ok || !r.legal_name_ok || !r.address_ok || !r.branches_ok) && (
          <p className={styles.muted}>
            Completa estos datos en <Link href="/company">Empresa</Link>.
          </p>
        )}
        <Field label="Ambiente del SRI">
          <Select value={env} disabled={!canManage} onChange={(e) => setEnv(e.target.value as 'test' | 'production')}>
            <option value="test">1 · Pruebas (celcer.sri.gob.ec)</option>
            <option value="production">2 · Producción (cel.sri.gob.ec)</option>
          </Select>
        </Field>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={autoIssue} disabled={!canManage} onChange={(e) => setAutoIssue(e.target.checked)} />
          Emitir comprobante electrónico automáticamente al cobrar en el POS
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={autoRetry} disabled={!canManage} onChange={(e) => setAutoRetry(e.target.checked)} />
          Contingencia: reintentar solo los comprobantes que el SRI no recibió
        </label>
        <Field label="RUC del proveedor del sistema de facturación (Res. NAC-DGERCGC26-00000027)">
          <Input maxLength={13} value={providerRuc} disabled={!canManage} onChange={(e) => setProviderRuc(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label="Plazo para enviar al SRI (horas)">
          <Input inputMode="numeric" value={deadline} disabled={!canManage} onChange={(e) => setDeadline(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label="Leyenda RIMPE (opcional, ej. CONTRIBUYENTE RÉGIMEN RIMPE)">
          <Input value={rimpe} disabled={!canManage} onChange={(e) => setRimpe(e.target.value)} />
        </Field>
        <Field label="Nota adicional por defecto en el XML (opcional)">
          <Input value={addInfo} disabled={!canManage} onChange={(e) => setAddInfo(e.target.value)} />
        </Field>
        {canManage && (
          <Button loading={saving} onClick={() => void saveSettings()}>
            Guardar configuración
          </Button>
        )}
      </section>

      <section className={styles.card}>
        <h3>Firma electrónica (.p12 / .pfx)</h3>
        {cfg.has_certificate ? (
          <div className={styles.tab}>
            <div className={styles.note}>
              <CheckCircle2 size={16} aria-hidden="true" />
              <div>
                <strong>Certificado cargado y listo para firmar</strong>
                <div>{cfg.certificate_subject}</div>
              </div>
            </div>
            <ul className={styles.panelList}>
              <li><span>Emisor</span><strong>{cfg.certificate_issuer || '—'}</strong></li>
              <li><span>Válido desde</span><strong>{cfg.certificate_valid_from ? formatDate(cfg.certificate_valid_from) : '—'}</strong></li>
              <li><span>Vence el</span><strong>{cfg.certificate_valid_to ? formatDate(cfg.certificate_valid_to) : '—'}</strong></li>
            </ul>
            {canManage && (
              <Button variant="danger" size="sm" icon={<Trash2 size={14} />} loading={saving} onClick={() => void removeCert()}>
                Quitar certificado
              </Button>
            )}
          </div>
        ) : (
          <p className={styles.muted}>
            Aún no hay certificado cargado. Cuando obtengas tu firma electrónica del Banco Central, Security Data, ANFAC, Uanataca o Registro Civil, súbela aquí.
          </p>
        )}

        {canManage && (
          <div className={styles.tab}>
            <Field label="Archivo .p12 o .pfx">
              <input
                type="file"
                accept=".p12,.pfx"
                onChange={(e) => setP12File(e.target.files?.[0] ?? null)}
              />
            </Field>
            <Field label="Contraseña del certificado">
              <Input
                type="password"
                autoComplete="off"
                value={p12Pass}
                onChange={(e) => setP12Pass(e.target.value)}
                placeholder="Contraseña de tu firma .p12"
              />
            </Field>
            <Button
              icon={<Upload size={15} />}
              loading={saving}
              disabled={!p12File || !p12Pass}
              onClick={() => void uploadCert()}
            >
              Validar y guardar firma .p12
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
