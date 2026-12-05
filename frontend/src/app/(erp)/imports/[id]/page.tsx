'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { AlertTriangle, ArrowLeft, Ban, FilePlus2, MapPin, PackageCheck, Pencil, Plus, Save } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, PageHeader, Select, Skeleton, Tabs, Textarea, useFeedback } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { ImportLiquidationPanel, type ImportDetail } from '../_lib/ImportLiquidationPanel';
import { FLOW, IMPORT_STATUS, MODE, TRANSPORT_DOC, day, isLate, type Expedition, type ImportAdminDetail, type Tracking } from '../_lib/imports';
import styles from '../../_bodega/bodega.module.css';

/*
 * Ficha de la importación (D40): estado con su orden (Pedido → En tránsito → En aduana →
 * Recibida en parte → En bodega), datos del embarque editables, productos y costeo (liquidación
 * ecuatoriana, D19), seguimiento del embarque (antes «Embarques y aduana») y recepciones en bodega.
 */

const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
type TabId = 'summary' | 'costs' | 'tracking';

export default function ImportDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { toast } = useFeedback();
  const { user } = useAuth();
  const canWrite = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) || Boolean(user?.permissions?.includes('imports.write'));
  const admin = useApiQuery<ImportAdminDetail>(`/api/import-admin/imports/${id}`, { staleTime: 0 });
  const costs = useApiQuery<ImportDetail>(`/api/imports/${id}`, { staleTime: 0 });
  const [tab, setTab] = useState<TabId>('summary');
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const d = admin.data;

  const refresh = () => { void admin.refresh(); void costs.refresh(); };

  async function move(status: string) {
    setBusy(true);
    try {
      await api.post(`/api/import-admin/imports/${id}/status`, { status });
      toast(`Estado: ${IMPORT_STATUS[status]?.label ?? status}.`, 'success');
      refresh();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar el estado.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (!d) {
    return (
      <main className={`dashboard-content ${styles.page}`}>
        {admin.error ? <p className={styles.warnBox}>{admin.error.message}</p> : <Skeleton height={360} />}
      </main>
    );
  }
  const imp = d.import;
  const st = IMPORT_STATUS[imp.status] ?? IMPORT_STATUS.PENDING;
  const late = isLate(imp);
  const cancelled = imp.status === 'CANCELED';

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Importación"
        title={imp.bl_number ? `BL ${imp.bl_number}` : 'Importación sin BL'}
        description={`${imp.supplier}${imp.country ? ` · ${imp.country}` : ''} · pedido ${formatDate(imp.import_date)}${imp.incoterm ? ` · ${imp.incoterm}` : ''}`}
        actions={
          <>
            <Button variant="ghost" icon={<ArrowLeft size={16} />} onClick={() => router.push('/imports')}>Importaciones</Button>
            {canWrite && d.can_cancel && <Button variant="ghost" icon={<Ban size={16} />} onClick={() => setCancelling(true)}>Anular</Button>}
            {d.can_receive && <Button icon={<PackageCheck size={16} />} onClick={() => router.push(`/receiving?import=${imp.id}`)}>Recibir en bodega</Button>}
          </>
        }
      />

      <section className={styles.card}>
        <div className={styles.flow} aria-label="Estado de la importación">
          {cancelled ? (
            <Badge tone="danger">Anulada {imp.cancelled_at ? formatDate(imp.cancelled_at) : ''}</Badge>
          ) : (
            FLOW.map((s, i) => {
              const at = FLOW.indexOf(imp.status);
              return (
                <span key={s} className={[styles.flowStep, i < at && styles.flowDone, i === at && styles.flowNow].filter(Boolean).join(' ')}>
                  {IMPORT_STATUS[s].label}
                </span>
              );
            })
          )}
        </div>
        <div className={styles.rowActions}>
          <Badge tone={st.tone}>{st.label}</Badge>
          {imp.status_changed_at && <span className={styles.muted}>desde {formatDateTime(imp.status_changed_at)}</span>}
          {late && <Badge tone="danger"><AlertTriangle size={12} aria-hidden="true" /> Atrasada: debía llegar {formatDate(imp.estimated_arrival!)}</Badge>}
          {canWrite && d.allowed.map((s) => (
            <Button key={s} size="sm" variant="secondary" loading={busy} onClick={() => void move(s)}>Pasar a «{IMPORT_STATUS[s].label}»</Button>
          ))}
          {['PARTIAL', 'WAREHOUSE'].includes(imp.status) && <span className={styles.muted}>Lo recibido lo registra Bodega → Recepción.</span>}
        </div>
        {cancelled && imp.cancel_reason && <p className={styles.warnBox}>Anulada{imp.cancelled_by ? ` por ${imp.cancelled_by}` : ''}: {imp.cancel_reason}</p>}
      </section>

      <div className={styles.kpis}>
        <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Valor FOB</span><strong>{formatMoney(imp.fob_value)}</strong></div>
        <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Costo nacionalizado</span><strong>{imp.liquidated_at && imp.total_cost !== null ? formatMoney(imp.total_cost) : '—'}</strong><small>{imp.liquidated_at ? `liquidada ${formatDate(imp.liquidated_at)}` : 'sin liquidar'}</small></div>
        <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Recibido</span><strong>{formatNumber(d.totals.received)} / {formatNumber(d.totals.units)} u.</strong><small>{formatNumber(d.totals.lines)} productos</small></div>
        <div className={`${styles.kpi} ${styles.kpiStatic}`}><span>Llegada</span><strong>{imp.actual_arrival ? formatDate(imp.actual_arrival) : imp.estimated_arrival ? formatDate(imp.estimated_arrival) : '—'}</strong><small>{imp.actual_arrival ? 'real' : 'estimada'}</small></div>
      </div>

      <Tabs
        value={tab}
        onChange={(t) => setTab(t as TabId)}
        label="Importación"
        items={[
          { id: 'summary', label: 'Resumen' },
          { id: 'costs', label: 'Productos y costeo' },
          { id: 'tracking', label: `Seguimiento${d.tracking.events.length ? ` (${d.tracking.events.length})` : ''}` },
        ]}
      >
        {tab === 'summary' && <SummaryTab detail={d} canWrite={canWrite && !cancelled} onSaved={refresh} />}
        {tab === 'costs' && (costs.data ? <ImportLiquidationPanel details={costs.data} onChanged={refresh} /> : costs.error ? <p className={styles.warnBox}>{costs.error.message}</p> : <Skeleton height={240} />)}
        {tab === 'tracking' && <TrackingTab importId={imp.id} tracking={d.tracking} documentTypes={d.document_types} canWrite={canWrite && !cancelled} onSaved={refresh} />}
      </Tabs>

      {cancelling && <CancelDialog importId={imp.id} onClose={() => setCancelling(false)} onDone={() => { setCancelling(false); refresh(); }} />}
    </main>
  );
}

function SummaryTab({ detail, canWrite, onSaved }: { detail: ImportAdminDetail; canWrite: boolean; onSaved: () => void }) {
  const { toast } = useFeedback();
  const imp = detail.import;
  const initial = {
    bl_number: imp.bl_number ?? '', tracking_number: imp.tracking_number ?? '', courier: imp.courier ?? '', country: imp.country ?? '',
    supplier_invoice_number: imp.supplier_invoice_number ?? '', customs_declaration_number: imp.customs_declaration_number ?? '',
    import_date: day(imp.import_date), estimated_arrival: day(imp.estimated_arrival), notes: imp.notes ?? '',
  };
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  async function save() {
    setSaving(true);
    try {
      await api.patch(`/api/import-admin/imports/${imp.id}`, form);
      toast('Datos del embarque guardados.', 'success');
      setEditing(false);
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  const fact = (label: string, value: React.ReactNode) => (
    <div><dt>{label}</dt><dd>{value === null || value === undefined || value === '' ? <span className={styles.muted}>Sin registrar</span> : value}</dd></div>
  );

  return (
    <div className={styles.twoCols}>
      <section className={styles.card}>
        <h3>Datos del embarque</h3>
        {editing ? (
          <>
            <div className={styles.grid2}>
              <Field label="N.º de BL o guía aérea"><Input value={form.bl_number} onChange={(e) => set({ bl_number: e.target.value })} /></Field>
              <Field label="Tracking"><Input value={form.tracking_number} onChange={(e) => set({ tracking_number: e.target.value })} /></Field>
              <Field label="Naviera / aerolínea / courier"><Input value={form.courier} onChange={(e) => set({ courier: e.target.value })} /></Field>
              <Field label="País de origen"><Input value={form.country} onChange={(e) => set({ country: e.target.value })} /></Field>
              <Field label="Factura del proveedor"><Input value={form.supplier_invoice_number} onChange={(e) => set({ supplier_invoice_number: e.target.value })} /></Field>
              <Field label="Declaración aduanera (DAI)"><Input value={form.customs_declaration_number} onChange={(e) => set({ customs_declaration_number: e.target.value })} /></Field>
              <Field label="Fecha del pedido" required><Input type="date" value={form.import_date} onChange={(e) => set({ import_date: e.target.value })} /></Field>
              <Field label="Llegada estimada"><Input type="date" value={form.estimated_arrival} onChange={(e) => set({ estimated_arrival: e.target.value })} /></Field>
            </div>
            <Field label="Notas"><Textarea rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
            <div className={styles.rowActions}>
              <Button variant="secondary" onClick={() => { setForm(initial); setEditing(false); }} disabled={saving}>Cancelar</Button>
              <Button icon={<Save size={16} />} loading={saving} disabled={!form.import_date} onClick={() => void save()}>Guardar</Button>
            </div>
          </>
        ) : (
          <>
            <dl className={styles.guideFacts}>
              {fact('Proveedor', <Link href={`/suppliers?open=${imp.supplier_id}`}>{imp.supplier}</Link>)}
              {fact('BL o guía aérea', imp.bl_number)}
              {fact('Tracking', imp.tracking_number)}
              {fact('Naviera / courier', imp.courier)}
              {fact('País de origen', imp.country)}
              {fact('Incoterm', imp.incoterm)}
              {fact('Factura del proveedor', imp.supplier_invoice_number)}
              {fact('Declaración aduanera (DAI)', imp.customs_declaration_number)}
              {fact('Fecha del pedido', formatDate(imp.import_date))}
              {fact('Llegada estimada', imp.estimated_arrival ? formatDate(imp.estimated_arrival) : null)}
              {fact('Llegada real', imp.actual_arrival ? formatDate(imp.actual_arrival) : null)}
            </dl>
            {imp.notes && <p className={styles.muted}>Notas: {imp.notes}</p>}
            {canWrite && <Button variant="secondary" icon={<Pencil size={16} />} onClick={() => { setForm(initial); setEditing(true); }}>Editar datos</Button>}
          </>
        )}
      </section>

      <section className={styles.card}>
        <h3>Recepciones en bodega</h3>
        {!detail.receipts.length ? (
          <p className={styles.muted}>Todavía no se recibe nada. Cuando llegue, usa «Recibir en bodega».</p>
        ) : (
          <table className={styles.table}>
            <thead><tr><th>Recepción</th><th>Bodega</th><th>Estado</th><th className={styles.num}>Unidades</th></tr></thead>
            <tbody>
              {detail.receipts.map((r) => (
                <tr key={r.id}>
                  <td className={styles.mono}>{r.receipt_number}<span className={styles.muted}>{r.closed_at ? formatDateTime(r.closed_at) : ''}</span></td>
                  <td>{r.warehouse ?? '—'}</td>
                  <td>{r.status === 'closed' ? <Badge tone="success">Recibida</Badge> : r.status === 'cancelled' ? <Badge tone="neutral">Anulada</Badge> : <Badge tone="warning">Abierta</Badge>}</td>
                  <td className={styles.num}>{formatNumber(r.units)}{r.damaged > 0 && <span className={`${styles.muted} ${styles.bad}`}>{formatNumber(r.damaged)} dañadas</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Link href="/receiving?tab=history" className={styles.panelMore}>Ver notas de ingreso en Recepción</Link>
      </section>
    </div>
  );
}

const TRACKING_INITIAL = (e: Expedition | null) => ({
  mode: e?.mode ?? '', transport_document_type: e?.transport_document_type ?? '', container_number: e?.container_number ?? '', seal_number: e?.seal_number ?? '',
  cargo_type: e?.cargo_type ?? '', origin_port: e?.origin_port ?? '', transshipment_ports: e?.transshipment_ports ?? '', destination_port: e?.destination_port ?? '',
  etd: day(e?.etd), actual_departure: day(e?.actual_departure), freight_forwarder: e?.freight_forwarder ?? '', customs_broker: e?.customs_broker ?? '',
  temporary_depot: e?.temporary_depot ?? '', temporary_depot_entry: day(e?.temporary_depot_entry), temporary_depot_release: day(e?.temporary_depot_release),
  domestic_carrier: e?.domestic_carrier ?? '', notes: e?.notes ?? '',
});

/** Seguimiento del embarque: contenedor, puertos, fechas, depósito temporal, agente de aduana, eventos y documentos. */
function TrackingTab({ importId, tracking, documentTypes, canWrite, onSaved }: { importId: string; tracking: Tracking; documentTypes: Record<string, string>; canWrite: boolean; onSaved: () => void }) {
  const { toast } = useFeedback();
  const e = tracking.expedition;
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(TRACKING_INITIAL(e));
  const [event, setEvent] = useState({ title: '', location: '', occurred_at: '', description: '', is_incident: false });
  const [doc, setDoc] = useState({ document_type: 'commercial_invoice', document_number: '', notes: '' });
  const [saving, setSaving] = useState<string | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  async function run(kind: string, fn: () => Promise<unknown>, ok: string, after: () => void) {
    setSaving(kind);
    try {
      await fn();
      toast(ok, 'success');
      after();
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving(null);
    }
  }

  const fact = (label: string, value: React.ReactNode) => (
    <div><dt>{label}</dt><dd>{value === null || value === undefined || value === '' ? <span className={styles.muted}>—</span> : value}</dd></div>
  );

  return (
    <div className={styles.twoCols}>
      <section className={styles.card}>
        <h3>Embarque y aduana</h3>
        {editing ? (
          <>
            <div className={styles.grid2}>
              <Field label="Medio">
                <Select value={form.mode} onChange={(ev) => set({ mode: ev.target.value })}>
                  <option value="">—</option>
                  {Object.entries(MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Field>
              <Field label="Documento de transporte">
                <Select value={form.transport_document_type} onChange={(ev) => set({ transport_document_type: ev.target.value })}>
                  <option value="">—</option>
                  {Object.entries(TRANSPORT_DOC).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Field>
              <Field label="Contenedor"><Input value={form.container_number} placeholder="MSCU1234567" onChange={(ev) => set({ container_number: ev.target.value.toUpperCase() })} /></Field>
              <Field label="Sello"><Input value={form.seal_number} onChange={(ev) => set({ seal_number: ev.target.value })} /></Field>
              <Field label="Tipo de carga"><Input value={form.cargo_type} placeholder="FCL 40', LCL, suelta…" onChange={(ev) => set({ cargo_type: ev.target.value })} /></Field>
              <Field label="Agente de carga"><Input value={form.freight_forwarder} onChange={(ev) => set({ freight_forwarder: ev.target.value })} /></Field>
              <Field label="Puerto de origen"><Input value={form.origin_port} onChange={(ev) => set({ origin_port: ev.target.value })} /></Field>
              <Field label="Transbordos"><Input value={form.transshipment_ports} onChange={(ev) => set({ transshipment_ports: ev.target.value })} /></Field>
              <Field label="Puerto de destino"><Input value={form.destination_port} placeholder="Guayaquil" onChange={(ev) => set({ destination_port: ev.target.value })} /></Field>
              <Field label="Salida estimada (ETD)"><Input type="date" value={form.etd} onChange={(ev) => set({ etd: ev.target.value })} /></Field>
              <Field label="Salida real"><Input type="date" value={form.actual_departure} onChange={(ev) => set({ actual_departure: ev.target.value })} /></Field>
              <Field label="Agente de aduana"><Input value={form.customs_broker} onChange={(ev) => set({ customs_broker: ev.target.value })} /></Field>
              <Field label="Depósito temporal"><Input value={form.temporary_depot} placeholder="Contecon, TPG, Fertisa…" onChange={(ev) => set({ temporary_depot: ev.target.value })} /></Field>
              <Field label="Ingreso al depósito"><Input type="date" value={form.temporary_depot_entry} onChange={(ev) => set({ temporary_depot_entry: ev.target.value })} /></Field>
              <Field label="Salida del depósito"><Input type="date" value={form.temporary_depot_release} onChange={(ev) => set({ temporary_depot_release: ev.target.value })} /></Field>
              <Field label="Transporte a bodega"><Input value={form.domestic_carrier} onChange={(ev) => set({ domestic_carrier: ev.target.value })} /></Field>
            </div>
            <Field label="Notas"><Textarea rows={2} value={form.notes} onChange={(ev) => set({ notes: ev.target.value })} /></Field>
            <div className={styles.rowActions}>
              <Button variant="secondary" onClick={() => setEditing(false)} disabled={saving === 'tracking'}>Cancelar</Button>
              <Button icon={<Save size={16} />} loading={saving === 'tracking'} onClick={() => void run('tracking', () => api.patch(`/api/import-admin/imports/${importId}/tracking`, form), 'Seguimiento guardado.', () => setEditing(false))}>Guardar</Button>
            </div>
          </>
        ) : (
          <>
            <dl className={styles.guideFacts}>
              {fact('Medio', e?.mode ? MODE[e.mode] : null)}
              {fact('Documento de transporte', e?.transport_document_type ? TRANSPORT_DOC[e.transport_document_type] : null)}
              {fact('Contenedor / sello', [e?.container_number, e?.seal_number].filter(Boolean).join(' · '))}
              {fact('Tipo de carga', e?.cargo_type)}
              {fact('Ruta', [e?.origin_port, e?.transshipment_ports, e?.destination_port].filter(Boolean).join(' → '))}
              {fact('Salida', e?.actual_departure ? `${formatDate(e.actual_departure)} (real)` : e?.etd ? `${formatDate(e.etd)} (estimada)` : null)}
              {fact('Agente de carga', e?.freight_forwarder)}
              {fact('Agente de aduana', e?.customs_broker)}
              {fact('Depósito temporal', e?.temporary_depot ? `${e.temporary_depot}${e.temporary_depot_entry ? ` · ingresó ${formatDate(e.temporary_depot_entry)}` : ''}${e.temporary_depot_release ? ` · salió ${formatDate(e.temporary_depot_release)}` : ''}` : null)}
              {fact('Transporte a bodega', e?.domestic_carrier)}
            </dl>
            {e?.notes && <p className={styles.muted}>Notas: {e.notes}</p>}
            {canWrite && <Button variant="secondary" icon={<Pencil size={16} />} onClick={() => { setForm(TRACKING_INITIAL(e)); setEditing(true); }}>{e ? 'Editar seguimiento' : 'Agregar seguimiento'}</Button>}
          </>
        )}
      </section>

      <section className={styles.card}>
        <h3>Eventos</h3>
        {canWrite && (
          <div className={styles.grid2}>
            <Field label="Qué pasó"><Input value={event.title} placeholder="Zarpó, llegó a puerto, aforo físico…" onChange={(ev) => setEvent({ ...event, title: ev.target.value })} /></Field>
            <Field label="Dónde"><Input value={event.location} onChange={(ev) => setEvent({ ...event, location: ev.target.value })} /></Field>
            <Field label="Cuándo"><Input type="datetime-local" value={event.occurred_at} onChange={(ev) => setEvent({ ...event, occurred_at: ev.target.value })} /></Field>
            <Field label="Detalle"><Input value={event.description} onChange={(ev) => setEvent({ ...event, description: ev.target.value })} /></Field>
            <label className={styles.muted} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input type="checkbox" checked={event.is_incident} onChange={(ev) => setEvent({ ...event, is_incident: ev.target.checked })} /> Es un problema (retraso, aforo, multa…)
            </label>
            <Button size="sm" icon={<Plus size={14} />} loading={saving === 'event'} disabled={event.title.trim().length < 3}
              onClick={() => void run('event', () => api.post(`/api/import-admin/imports/${importId}/events`, { ...event, occurred_at: event.occurred_at ? new Date(event.occurred_at).toISOString() : '' }), 'Evento agregado.', () => setEvent({ title: '', location: '', occurred_at: '', description: '', is_incident: false }))}>
              Agregar evento
            </Button>
          </div>
        )}
        {!tracking.events.length ? <p className={styles.muted}>Sin eventos todavía. Los cambios de estado se anotan solos.</p> : (
          <ul className={styles.panelList}>
            {tracking.events.map((ev) => (
              <li key={ev.id}>
                <span>
                  {ev.is_incident && <Badge tone="danger">Problema</Badge>} <strong>{ev.title}</strong>
                  {ev.location && <> · <MapPin size={12} aria-hidden="true" /> {ev.location}</>}
                  {ev.description && <span className={styles.muted}>{ev.description}</span>}
                </span>
                <span className={styles.muted}>{formatDateTime(ev.occurred_at)}{ev.created_by ? ` · ${ev.created_by}` : ''}</span>
              </li>
            ))}
          </ul>
        )}

        <h3>Documentos</h3>
        {canWrite && (
          <div className={styles.grid2}>
            <Field label="Tipo">
              <Select value={doc.document_type} onChange={(ev) => setDoc({ ...doc, document_type: ev.target.value })}>
                {Object.entries(documentTypes).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
            <Field label="Número" hint={doc.document_type === 'dai' ? 'Se guarda también como DAI de la importación.' : undefined}><Input value={doc.document_number} onChange={(ev) => setDoc({ ...doc, document_number: ev.target.value })} /></Field>
            <Field label="Nota"><Input value={doc.notes} placeholder="Dónde está el archivo, observaciones…" onChange={(ev) => setDoc({ ...doc, notes: ev.target.value })} /></Field>
            <Button size="sm" icon={<FilePlus2 size={14} />} loading={saving === 'doc'} disabled={!doc.document_number.trim() && !doc.notes.trim()}
              onClick={() => void run('doc', () => api.post(`/api/import-admin/imports/${importId}/documents`, doc), 'Documento registrado.', () => setDoc({ document_type: doc.document_type, document_number: '', notes: '' }))}>
              Registrar documento
            </Button>
          </div>
        )}
        {!tracking.documents.length ? <p className={styles.muted}>Sin documentos registrados.</p> : (
          <ul className={styles.panelList}>
            {tracking.documents.map((dc) => (
              <li key={dc.id}>
                <span><strong>{documentTypes[dc.document_type] ?? dc.document_type}</strong>{dc.document_number ? ` · ${dc.document_number}` : ''}{dc.notes && <span className={styles.muted}>{dc.notes}</span>}</span>
                <span className={styles.muted}>{formatDate(dc.created_at)}{dc.uploaded_by ? ` · ${dc.uploaded_by}` : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function CancelDialog({ importId, onClose, onDone }: { importId: string; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    try {
      await api.post(`/api/import-admin/imports/${importId}/cancel`, { reason: reason.trim() });
      toast('Importación anulada.', 'success');
      onDone();
    } catch (error) {
      toast(message(error, 'No se pudo anular.'), 'error');
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title="Anular importación"
      description="Solo se anula si todavía no se recibió nada en bodega. Queda en el historial con su motivo."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Volver</Button>
          <Button variant="danger" loading={saving} disabled={reason.trim().length < 5} onClick={() => void save()}>Anular</Button>
        </>
      }
    >
      <Field label="Motivo" required hint="Mínimo 5 caracteres.">
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="Pedido duplicado, el proveedor no despachó…" />
      </Field>
    </Dialog>
  );
}
