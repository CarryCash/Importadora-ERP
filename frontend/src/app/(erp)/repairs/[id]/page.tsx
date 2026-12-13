'use client';

import { Suspense, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, CheckCircle2, FileDown, MessageCircle, PackageCheck, Plus, Printer, XCircle } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';
import { Badge, Button, Dialog, Field, Input, PageHeader, Select, Skeleton, Textarea, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { invalidate, useApiQuery } from '@/lib/api/query';
import { formatDateTime, formatMoney } from '@/lib/format';
import { openPdf, openWhatsapp, PDF_NAMES, shrinkPhoto, STATUS, uploadPhoto, type RepairDetail, type RepairFinding, type RepairMeta, type RepairPdf, type RepairStatus } from '../_lib/repairs';
import { PhotoPicker, SavedPhoto, type PendingPhoto } from '../_lib/RepairWidgets';
import styles from '../_lib/repairs.module.css';

/* Servicio técnico (D87) → detalle de la orden. */

const KIND_LABEL: Record<RepairFinding['kind'], string> = {
  intake: 'Estado al recibir',
  finding: 'Hallazgo',
  repair: 'Trabajo realizado',
  delivery: 'Entrega',
};

const EVENT_LABEL: Record<string, string> = {
  created: 'Orden creada',
  updated: 'Datos actualizados',
  finding: 'Registro agregado',
  photo: 'Foto agregada',
  notified: 'Aviso enviado al cliente por WhatsApp',
  approved: 'El cliente aprobó continuar',
  rejected: 'El cliente no aprobó',
  status: 'Cambio de estado',
};

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : error instanceof Error ? error.message : fallback);

export default function RepairDetailPage() {
  return (
    <Suspense fallback={null}>
      <RepairDetailView />
    </Suspense>
  );
}

function RepairDetailView() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const isNew = useSearchParams().get('nueva') === '1';
  const { user } = useAuth();
  const { toast, confirm, prompt } = useFeedback();
  const canManage = Boolean(user?.permissions?.includes('repairs.manage') || ['admin', 'erp_admin'].includes(String(user?.role)));
  const path = `/api/repairs/${id}`;
  const order = useApiQuery<RepairDetail>(path, { staleTime: 0 });
  const meta = useApiQuery<RepairMeta>('/api/repairs/meta');
  const [findingOpen, setFindingOpen] = useState<null | 'finding' | 'repair' | 'photos'>(null);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [deliverOpen, setDeliverOpen] = useState<null | 'delivered' | 'returned'>(null);
  const [busy, setBusy] = useState(false);

  const reload = () => {
    invalidate(path);
    invalidate('/api/repairs?');
    order.refresh?.();
  };

  const o = order.data;
  if (order.error) return <main className={`dashboard-content ${styles.page}`}><p className={styles.error}>{order.error.message}</p></main>;
  if (!o) return <main className={`dashboard-content ${styles.page}`}><Skeleton height={320} /></main>;

  const open = ['received', 'diagnosing', 'waiting_approval', 'repairing', 'ready'].includes(o.status);
  const device = `${o.brand} ${o.model}`;
  const firstName = (o.customer?.name ?? '').split(' ')[0];

  const pdf = async (doc: RepairPdf, mode: 'open' | 'download') => {
    try {
      await openPdf(o.id, o.number, doc, mode);
    } catch (e) {
      toast(message(e, 'No se pudo generar el documento.'), 'error');
    }
  };

  /** Descarga el PDF, abre el chat con el mensaje y luego pregunta si se envió para dejarlo registrado. */
  const whatsapp = async (text: string, doc: RepairPdf | null, findingId?: string) => {
    if (!o.whatsapp) return toast('El WhatsApp del cliente no es válido. Corríjalo en los datos de la orden.', 'error');
    if (doc) await pdf(doc, 'download');
    openWhatsapp(o.whatsapp, text);
    if (!findingId) return;
    const sent = await confirm({
      title: '¿Se envió el aviso?',
      message: doc ? 'Adjunte en el chat el PDF que se descargó (arrástrelo a la ventana de WhatsApp). Al confirmar, queda registrado con fecha y hora que se avisó al cliente.' : 'Al confirmar, queda registrado con fecha y hora que se avisó al cliente.',
      confirmLabel: 'Sí, se envió',
    });
    if (!sent) return;
    try {
      await api.post(`${path}/findings/${findingId}/notified`);
      reload();
    } catch (e) {
      toast(message(e, 'No se pudo registrar el aviso.'), 'error');
    }
  };

  const move = async (to: RepairStatus) => {
    let note: string | null = null;
    if (to === 'cancelled') {
      note = await prompt({ title: 'Anular orden', message: 'La orden y sus registros se conservan; solo queda anulada.', label: 'Motivo', minLength: 5, confirmLabel: 'Anular', danger: true });
      if (!note) return;
    }
    setBusy(true);
    try {
      await api.post(`${path}/status`, { status: to, note });
      reload();
      if (to === 'ready') {
        const notify = await confirm({ title: 'Equipo listo', message: '¿Avisar al cliente por WhatsApp que ya puede retirarlo?', confirmLabel: 'Avisar por WhatsApp' });
        if (notify) whatsapp(`Hola ${firstName}, su ${device} (orden ${o.number}) ya está listo para retirar. ¡Le esperamos!`, null);
      }
    } catch (e) {
      toast(message(e, 'No se pudo cambiar el estado.'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const moveLabel: Partial<Record<RepairStatus, string>> = {
    diagnosing: 'Pasar a diagnóstico',
    waiting_approval: 'Esperar aprobación del cliente',
    repairing: 'Pasar a reparación',
    ready: 'Marcar listo para retirar',
    cancelled: 'Anular',
  };

  const findingsShown = o.findings.filter((f) => f.kind !== 'delivery' || !open);
  const checklist = meta.data?.checklist ?? [];

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Servicio técnico"
        title={`${o.number} · ${device}`}
        description={`${o.customer?.name ?? ''} · recibido el ${formatDateTime(o.created_at)}${o.created_by_name ? ` por ${o.created_by_name}` : ''}`}
        actions={
          <>
            <Button variant="ghost" icon={<ArrowLeft size={16} />} onClick={() => router.push('/repairs')}>Órdenes</Button>
            <Badge tone={STATUS[o.status].tone}>{STATUS[o.status].label}</Badge>
          </>
        }
      />

      {isNew && (
        <p className={styles.info}>
          Orden guardada. Imprímala para que el cliente la firme (si no firmó en pantalla) y pegue el QR en el equipo.{' '}
          <Button size="sm" icon={<Printer size={14} />} onClick={() => pdf('intake', 'open')}>Imprimir orden de recepción</Button>
        </p>
      )}

      {o.status === 'waiting_approval' && (
        <p className={styles.notice}>
          Se encontró algo al revisar el equipo. Envíe el informe al cliente por WhatsApp y registre su respuesta antes de continuar.
        </p>
      )}

      <div className={styles.layout}>
        <div className={styles.stack}>
          <section className={styles.panel}>
            <div className={styles.panelHead}>
              <h2>Hallazgos y trabajos</h2>
              {canManage && open && (
                <div className={styles.actionsRow}>
                  <Button size="sm" icon={<Plus size={14} />} onClick={() => setFindingOpen('finding')}>Registrar hallazgo</Button>
                  <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setFindingOpen('repair')}>Registrar trabajo realizado</Button>
                </div>
              )}
            </div>
            <ul className={styles.timeline}>
              {findingsShown.map((f) => (
                <li key={f.id} className={styles.entry} data-kind={f.kind}>
                  <div className={styles.entryHead}>
                    <strong>{KIND_LABEL[f.kind]}{f.kind !== 'intake' ? `: ${f.title}` : ''}</strong>
                    <span className={styles.muted}>{formatDateTime(f.created_at)}{f.created_by_name ? ` · ${f.created_by_name}` : ''}</span>
                  </div>
                  {f.kind === 'intake' && (
                    <>
                      <p><strong>Falla reportada:</strong> {o.reported_issue}</p>
                      {Object.keys(o.intake_checklist ?? {}).length > 0 && (
                        <p className={styles.small}>
                          {checklist.filter((c) => o.intake_checklist[c.key]).map((c, i) => {
                            const v = o.intake_checklist[c.key];
                            return (
                              <span key={c.key}>
                                {i > 0 && ' · '}
                                {c.label}: <span className={v === 'falla' ? styles.bad : v === 'ok' ? styles.ok : styles.muted}>{meta.data?.check_values[v] ?? v}</span>
                              </span>
                            );
                          })}
                        </p>
                      )}
                    </>
                  )}
                  {f.description && <p>{f.description}</p>}
                  {f.photos.length > 0 && (
                    <div className={styles.photos}>
                      {f.photos.map((p, i) => <SavedPhoto key={p.id} id={p.id} label={`${KIND_LABEL[f.kind]} — foto ${i + 1} (${formatDateTime(p.created_at)})`} />)}
                    </div>
                  )}
                  <div className={styles.actionsRow}>
                    {f.kind === 'finding' && (f.notified_at ? (
                      <Badge tone="success">Avisado el {formatDateTime(f.notified_at)}{f.notified_by_name ? ` por ${f.notified_by_name}` : ''}</Badge>
                    ) : canManage ? (
                      <Button size="sm" icon={<MessageCircle size={14} />} onClick={() => whatsapp(`Hola ${firstName}, le escribimos por su ${device} (orden ${o.number}). Al revisarlo encontramos: ${f.title}${f.description ? ` — ${f.description.trim().replace(/[.\s]+$/, '')}` : ''}. Le enviamos el informe con las fotos. Por favor confirme si desea que continuemos con la reparación.`, 'report', f.id)}>
                        Avisar al cliente por WhatsApp
                      </Button>
                    ) : <Badge tone="warning">Sin avisar</Badge>)}
                    {canManage && open && f.photos.length < 12 && f.kind !== 'delivery' && (
                      <AddPhotosButton orderId={o.id} findingId={f.id} onDone={reload} />
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {!o.findings.some((f) => f.kind === 'finding') && <p className={styles.muted}>Si al abrir el equipo encuentra algo (batería inflada, humedad, placa dañada), regístrelo con fotos antes de seguir: es la prueba ante un reclamo.</p>}
          </section>

          <section className={styles.panel}>
            <h2>Historial</h2>
            <ul className={styles.events}>
              {o.events.map((e, i) => (
                <li key={i}>
                  <time>{formatDateTime(e.created_at)}</time>
                  {EVENT_LABEL[e.event] ?? e.event}
                  {e.event === 'status' && e.detail?.to ? `: ${STATUS[e.detail.to as RepairStatus]?.label ?? e.detail.to}` : ''}
                  {e.event === 'finding' && e.detail?.title ? `: ${e.detail.title}` : ''}
                  {typeof e.detail?.note === 'string' && e.detail.note ? ` — ${e.detail.note}` : ''}
                  {e.user_name ? ` · ${e.user_name}` : ''}
                </li>
              ))}
            </ul>
          </section>
        </div>

        <aside className={styles.stack}>
          {canManage && open && (
            <section className={styles.panel}>
              <h3>Siguiente paso</h3>
              <div className={styles.docList}>
                {o.status === 'waiting_approval' && (
                  <Button icon={<CheckCircle2 size={16} />} onClick={() => setApprovalOpen(true)}>Registrar respuesta del cliente</Button>
                )}
                {o.status === 'ready' && (
                  <Button icon={<PackageCheck size={16} />} onClick={() => setDeliverOpen('delivered')}>Entregar equipo reparado</Button>
                )}
                {o.next_statuses.filter((s) => s !== 'cancelled').map((s) => (
                  <Button key={s} variant="secondary" onClick={() => move(s)} loading={busy}>{moveLabel[s] ?? STATUS[s].label}</Button>
                ))}
                <Button variant="ghost" icon={<XCircle size={16} />} onClick={() => setDeliverOpen('returned')}>Devolver sin reparar</Button>
                {o.next_statuses.includes('cancelled') && <Button variant="ghost" onClick={() => move('cancelled')}>Anular orden</Button>}
              </div>
            </section>
          )}

          <section className={styles.panel}>
            <h3>Documentos</h3>
            <div className={styles.docList}>
              {(['intake', 'report', ...(open ? [] : ['delivery'])] as RepairPdf[]).map((d) => (
                <div key={d} className={styles.docRow}>
                  <Button size="sm" variant="secondary" block icon={<Printer size={14} />} onClick={() => pdf(d, 'open')}>{PDF_NAMES[d]}</Button>
                  <Button size="sm" variant="ghost" icon={<FileDown size={14} />} onClick={() => pdf(d, 'download')} aria-label={`Descargar ${PDF_NAMES[d]}`}>PDF</Button>
                </div>
              ))}
              {o.whatsapp && (
                <Button size="sm" variant="ghost" block icon={<MessageCircle size={14} />} onClick={() => whatsapp(`Hola ${firstName}, le escribimos por su ${device} (orden ${o.number}).`, null)}>
                  Abrir chat de WhatsApp
                </Button>
              )}
            </div>
          </section>

          <OrderData order={o} canEdit={canManage && open} technicians={meta.data?.technicians ?? []} onSaved={reload} />

          {o.history.length > 0 && (
            <section className={styles.panel}>
              <h3>Otras órdenes del cliente o de este IMEI</h3>
              <ul className={styles.events}>
                {o.history.map((h) => (
                  <li key={h.id}>
                    <a href={`/repairs/${h.id}`}><strong>{h.number}</strong></a> · {formatDateTime(h.created_at)} · {STATUS[h.status].label}
                    <div className={styles.muted}>{h.reported_issue}</div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>

      {findingOpen && findingOpen !== 'photos' && (
        <FindingDialog kind={findingOpen} order={o} onClose={() => setFindingOpen(null)} onSaved={reload} />
      )}
      {approvalOpen && <ApprovalDialog order={o} onClose={() => setApprovalOpen(false)} onSaved={reload} />}
      {deliverOpen && <DeliverDialog outcome={deliverOpen} order={o} onClose={() => setDeliverOpen(null)} onSaved={() => { reload(); pdf('delivery', 'open'); }} />}
    </main>
  );
}

function AddPhotosButton({ orderId, findingId, onDone }: { orderId: string; findingId: string; onDone: () => void }) {
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  const add = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    let failed = 0;
    for (const file of Array.from(files)) {
      try {
        await uploadPhoto(orderId, findingId, await shrinkPhoto(file));
      } catch (e) {
        failed++;
        toast(message(e, 'No se pudo subir la foto.'), 'error');
      }
    }
    setBusy(false);
    if (failed < files.length) onDone();
  };
  return (
    <label className={styles.checkLine} style={{ fontSize: 'var(--text-xs)' }}>
      <Button size="sm" variant="ghost" loading={busy} onClick={(e) => (e.currentTarget.parentElement?.querySelector('input') as HTMLInputElement | null)?.click()}>
        Agregar fotos
      </Button>
      <input type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
    </label>
  );
}

function FindingDialog({ kind, order, onClose, onSaved }: { kind: 'finding' | 'repair'; order: RepairDetail; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [needsApproval, setNeedsApproval] = useState(kind === 'finding');
  const [photos, setPhotos] = useState<PendingPhoto[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const suggestions = kind === 'finding'
    ? ['Batería inflada', 'Humedad en el pin de carga', 'Placa sulfatada por humedad', 'Golpe interno en la placa', 'Pantalla no original', 'Equipo abierto antes por otra persona', 'Flex dañado']
    : ['Cambio de pantalla', 'Cambio de batería', 'Cambio de pin de carga', 'Limpieza por humedad', 'Actualización de software'];

  const save = async () => {
    setError(null);
    if (!title.trim()) return setError('Escriba qué se encontró o qué se hizo.');
    setSaving('Guardando…');
    try {
      const f = await api.post<{ id: string }>(`/api/repairs/${order.id}/findings`, { kind, title, description, needs_approval: kind === 'finding' && needsApproval });
      for (let i = 0; i < photos.length; i++) {
        setSaving(`Subiendo fotos (${i + 1} de ${photos.length})…`);
        await uploadPhoto(order.id, f.id, await shrinkPhoto(photos[i].file)).catch(() => toast('Una foto no se pudo subir; agréguela de nuevo.', 'error'));
      }
      toast(kind === 'finding' ? 'Hallazgo registrado. Ahora avise al cliente por WhatsApp.' : 'Trabajo registrado.', 'success');
      onSaved();
      onClose();
    } catch (e) {
      setError(message(e, 'No se pudo guardar.'));
      setSaving(null);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      size="wide"
      title={kind === 'finding' ? 'Registrar hallazgo' : 'Registrar trabajo realizado'}
      description={kind === 'finding' ? 'Lo que se encontró al abrir o revisar el equipo. Queda con fecha, hora y fotos, y no se puede modificar después.' : 'Lo que se hizo al equipo. Aparece en el informe y en el acta de entrega.'}
      footer={<><Button variant="secondary" onClick={onClose} disabled={Boolean(saving)}>Cancelar</Button><Button onClick={save} loading={Boolean(saving)}>{saving ?? 'Guardar'}</Button></>}
    >
      <div className={styles.stack}>
        <Field label={kind === 'finding' ? 'Qué se encontró' : 'Qué se hizo'} required>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} list={`sug-${kind}`} autoFocus />
        </Field>
        <datalist id={`sug-${kind}`}>{suggestions.map((s) => <option key={s} value={s} />)}</datalist>
        <Field label="Detalle" hint={kind === 'finding' ? 'Dónde está, cómo afecta y qué fallas puede causar después.' : 'Piezas usadas, pruebas hechas.'}>
          <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Fotos">
          <PhotoPicker photos={photos} onChange={setPhotos} />
        </Field>
        {kind === 'finding' && ['received', 'diagnosing', 'repairing'].includes(order.status) && (
          <label className={styles.checkLine}>
            <input type="checkbox" checked={needsApproval} onChange={(e) => setNeedsApproval(e.target.checked)} />
            Detener la reparación hasta que el cliente apruebe
          </label>
        )}
        {error && <p className={styles.error}>{error}</p>}
      </div>
    </Dialog>
  );
}

function ApprovalDialog({ order, onClose, onSaved }: { order: RepairDetail; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [approved, setApproved] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const [price, setPrice] = useState(order.estimated_price ?? '');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (approved === null || !note.trim()) return toast('Indique la respuesta del cliente y cómo la dio.', 'error');
    setSaving(true);
    try {
      await api.post(`/api/repairs/${order.id}/approval`, { approved, note, estimated_price: price === '' ? null : price });
      onSaved();
      onClose();
    } catch (e) {
      toast(message(e, 'No se pudo guardar.'), 'error');
      setSaving(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title="Respuesta del cliente" description="Queda registrado con fecha y hora. Guarde también la captura del chat si el cliente respondió por WhatsApp."
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button onClick={save} loading={saving}>Guardar</Button></>}>
      <div className={styles.stack}>
        <div className={styles.radioRow}>
          <label><input type="radio" name="ap" checked={approved === true} onChange={() => setApproved(true)} /> Aprobó continuar</label>
          <label><input type="radio" name="ap" checked={approved === false} onChange={() => setApproved(false)} /> No aprobó (se devolverá)</label>
        </div>
        <Field label="Cómo respondió" required hint="Ej. «Aceptó por WhatsApp el 12/12 a las 15:20 el cambio de batería por $35».">
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {approved && (
          <Field label="Nuevo precio estimado ($)">
            <Input type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function DeliverDialog({ outcome, order, onClose, onSaved }: { outcome: 'delivered' | 'returned'; order: RepairDetail; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({
    received_by_name: order.customer?.name ?? '',
    final_price: order.estimated_price ?? '',
    warranty_days: String(order.warranty_days),
    note: '',
  });
  const [saving, setSaving] = useState(false);
  const balance = Math.max(0, Number(form.final_price || 0) - Number(order.advance || 0));
  const save = async () => {
    setSaving(true);
    try {
      await api.post(`/api/repairs/${order.id}/deliver`, { outcome, ...form, final_price: form.final_price === '' ? null : form.final_price, warranty_days: Number(form.warranty_days) });
      toast(outcome === 'delivered' ? 'Equipo entregado. Se abre el acta para imprimir.' : 'Equipo devuelto.', 'success');
      onSaved();
      onClose();
    } catch (e) {
      toast(message(e, 'No se pudo registrar la entrega.'), 'error');
      setSaving(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={outcome === 'delivered' ? 'Entregar equipo reparado' : 'Devolver sin reparar'}
      description={outcome === 'delivered' ? 'Cobre el saldo en la caja. Al guardar se genera el acta de entrega con la garantía para que el cliente la firme.' : 'El equipo se devuelve al cliente sin reparar. Se genera el acta de devolución.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button onClick={save} loading={saving}>Guardar entrega</Button></>}>
      <div className={styles.stack}>
        <Field label="Quién retira" required>
          <Input value={form.received_by_name} onChange={(e) => setForm({ ...form, received_by_name: e.target.value })} />
        </Field>
        <div className={styles.grid2}>
          <Field label={outcome === 'delivered' ? 'Precio final ($)' : 'Cobro por revisión ($)'} required={outcome === 'delivered'}>
            <Input type="number" min={0} step="0.01" value={form.final_price} onChange={(e) => setForm({ ...form, final_price: e.target.value })} />
          </Field>
          {outcome === 'delivered' && (
            <Field label="Días de garantía">
              <Input type="number" min={0} max={365} value={form.warranty_days} onChange={(e) => setForm({ ...form, warranty_days: e.target.value })} />
            </Field>
          )}
        </div>
        <p className={styles.muted}>Anticipo: {formatMoney(order.advance)} · Saldo a cobrar: {formatMoney(balance)}</p>
        <Field label="Observaciones">
          <Textarea rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
        </Field>
      </div>
    </Dialog>
  );
}

function OrderData({ order, canEdit, technicians, onSaved }: { order: RepairDetail; canEdit: boolean; technicians: RepairMeta['technicians']; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ contact_phone: order.contact_phone, technician_id: order.technician_id ?? '', estimated_price: order.estimated_price ?? '', advance: order.advance ?? '0', warranty_days: String(order.warranty_days) });
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await api.patch(`/api/repairs/${order.id}`, { ...form, technician_id: form.technician_id || null, estimated_price: form.estimated_price === '' ? null : form.estimated_price, warranty_days: Number(form.warranty_days) });
      setEditing(false);
      onSaved();
    } catch (e) {
      toast(message(e, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving(false);
    }
  };
  if (editing) {
    return (
      <section className={styles.panel}>
        <h3>Datos de la orden</h3>
        <Field label="WhatsApp"><Input value={form.contact_phone} onChange={(e) => setForm({ ...form, contact_phone: e.target.value })} /></Field>
        <Field label="Técnico">
          <Select value={form.technician_id} onChange={(e) => setForm({ ...form, technician_id: e.target.value })}>
            <option value="">Por asignar</option>
            {technicians.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <Field label="Precio estimado ($)"><Input type="number" min={0} step="0.01" value={form.estimated_price} onChange={(e) => setForm({ ...form, estimated_price: e.target.value })} /></Field>
        <Field label="Anticipo ($)"><Input type="number" min={0} step="0.01" value={form.advance} onChange={(e) => setForm({ ...form, advance: e.target.value })} /></Field>
        <Field label="Días de garantía"><Input type="number" min={0} max={365} value={form.warranty_days} onChange={(e) => setForm({ ...form, warranty_days: e.target.value })} /></Field>
        <div className={styles.actionsRow}>
          <Button size="sm" onClick={save} loading={saving}>Guardar</Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>
        </div>
      </section>
    );
  }
  return (
    <section className={styles.panel}>
      <div className={styles.panelHead}>
        <h3>Datos de la orden</h3>
        {canEdit && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Editar</Button>}
      </div>
      <dl className={styles.dl}>
        <dt>Cliente</dt><dd>{order.customer?.name}{order.customer?.identification_number ? ` · ${order.customer.identification_number}` : ''}</dd>
        <dt>WhatsApp</dt><dd>{order.contact_phone}{!order.whatsapp && <span className={styles.bad}> (no válido)</span>}</dd>
        <dt>Equipo</dt><dd>{order.brand} {order.model}{order.color ? ` · ${order.color}` : ''}</dd>
        <dt>IMEI / serie</dt><dd>{order.imei ?? '—'}</dd>
        <dt>Accesorios</dt><dd>{order.accessories ?? 'Ninguno'}</dd>
        <dt>Técnico</dt><dd>{order.technician_name ?? 'Por asignar'}</dd>
        <dt>Precio estimado</dt><dd>{formatMoney(order.estimated_price)}</dd>
        <dt>Anticipo</dt><dd>{formatMoney(order.advance)}</dd>
        {order.final_price !== null && (<><dt>Precio final</dt><dd>{formatMoney(order.final_price)}</dd></>)}
        <dt>Garantía</dt><dd>{order.warranty_days} días</dd>
        <dt>Firma</dt><dd>{order.has_signature ? `Firmó en pantalla${order.signed_name ? ` (${order.signed_name})` : ''}` : 'En la hoja impresa'}</dd>
        {order.approval_note && (<><dt>Respuesta del cliente</dt><dd>{order.approved_at ? `Aprobó el ${formatDateTime(order.approved_at)}: ` : 'No aprobó: '}{order.approval_note}</dd></>)}
        {order.delivered_at && (<><dt>Entregado</dt><dd>{formatDateTime(order.delivered_at)} a {order.received_by_name}</dd></>)}
      </dl>
    </section>
  );
}
