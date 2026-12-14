'use client';

import { Suspense, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, CheckCircle2, FileDown, MessageCircle, PackageCheck, PencilLine, Plus, Printer, XCircle } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';
import { Badge, Button, Dialog, Field, Input, PageHeader, Select, Skeleton, Textarea, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { invalidate, useApiQuery } from '@/lib/api/query';
import { formatDateTime, formatMoney } from '@/lib/format';
import {
  APPROVAL_CHANNELS,
  NOTICE_METHODS,
  openPdf,
  openSentDocument,
  openWhatsapp,
  PDF_NAMES,
  pdfFileName,
  readCheck,
  shrinkPhoto,
  STATUS,
  uploadPhoto,
  containsUnlockCode,
  type CheckEntry,
  type NoticeMethod,
  type RepairDetail,
  type RepairFinding,
  type RepairMeta,
  type RepairNotice,
  type RepairPdf,
  type RepairStatus,
} from '../_lib/repairs';
import { PhotoPicker, SavedPhoto, type PendingPhoto } from '../_lib/RepairWidgets';
import { ChecklistActions, ChecklistTable, missingMethod } from '../_lib/ChecklistTable';
import styles from '../_lib/repairs.module.css';

/* Servicio técnico (D87) → detalle de la orden. D88: avisos con constancia, correcciones y aprobación con evidencia. */

const KIND_LABEL: Record<RepairFinding['kind'], string> = {
  intake: 'Estado al recibir',
  finding: 'Hallazgo',
  repair: 'Trabajo realizado',
  delivery: 'Entrega',
  approval: 'Respuesta del cliente',
  correction: 'Corrección',
};

const TOPIC_LABEL: Record<string, string> = {
  intake: 'Orden de recepción',
  finding: 'Hallazgo',
  approval: 'Aprobación',
  ready: 'Equipo listo',
  delivery: 'Entrega',
  other: 'Otro',
};

interface NoticeDraft {
  topic: string;
  text: string;
  document: RepairPdf | null;
  findingId?: string;
}

const EVENT_LABEL: Record<string, string> = {
  created: 'Orden creada',
  updated: 'Datos actualizados',
  finding: 'Registro agregado',
  photo: 'Foto agregada',
  notified: 'Aviso registrado',
  notice_confirmed: 'El cliente confirmó que recibió el aviso',
  correction: 'Corrección agregada',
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
  const [notice, setNotice] = useState<NoticeDraft | null>(null);
  const [confirming, setConfirming] = useState<RepairNotice | null>(null);
  const [correcting, setCorrecting] = useState<RepairFinding | null>(null);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [deliverOpen, setDeliverOpen] = useState<null | 'delivered' | 'returned'>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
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

  const findingText = (f: RepairFinding) =>
    `Hola ${firstName}, le escribimos por su ${device} (orden ${o.number}). Al revisarlo encontramos: ${f.title}${f.description ? ` — ${f.description.trim().replace(/[.\s]+$/, '')}` : ''}. Le enviamos el informe con las fotos. Por favor confirme si desea que continuemos con la reparación.`;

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
        if (notify) setNotice({ topic: 'ready', document: null, text: `Hola ${firstName}, su ${device} (orden ${o.number}) ya está listo para retirar. ¡Le esperamos!` });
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

  const findingsShown = o.findings.filter((f) => (f.kind !== 'delivery' || !open) && f.kind !== 'correction');
  const correctionsOf = (fid: string) => o.findings.filter((c) => c.kind === 'correction' && c.corrects_id === fid);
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
          Orden guardada. Imprímala o envíela al cliente y pegue el QR en el equipo (el QR solo abre la orden dentro del ERP).{' '}
          <Button size="sm" icon={<Printer size={14} />} onClick={() => pdf('intake', 'open')}>Imprimir orden de recepción</Button>
        </p>
      )}

      {o.intake_source === 'pos' && !o.intake_reviewed_at && Object.keys(o.intake_checklist ?? {}).length === 0 && (
        <div className={`${styles.notice} ${styles.noticeAction}`}>
          <span>
            Recibido en la Caja por <strong>{o.created_by_name ?? '—'}</strong>: solo tiene los datos del papelito. Revise el equipo y complete la revisión al recibir (cómo llegó, IMEI, cargador usado y fotos).
          </span>
          {canManage && open && <Button size="sm" onClick={() => setReviewOpen(true)}>Completar revisión al recibir</Button>}
        </div>
      )}

      {o.status === 'waiting_approval' && (
        <p className={styles.notice}>
          Se encontró algo al revisar el equipo. Avise al cliente con el informe y registre su respuesta (medio, precio autorizado y captura) antes de continuar.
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
                          {checklist.filter((c) => readCheck(o.intake_checklist[c.key])).map((c, i) => {
                            const v = readCheck(o.intake_checklist[c.key])!;
                            return (
                              <span key={c.key}>
                                {i > 0 && ' · '}
                                {c.label}: <span className={v.r === 'falla' ? styles.bad : v.r === 'ok' ? styles.ok : styles.muted}>{meta.data?.check_results?.[v.r] ?? v.r}{v.m ? ` (${meta.data?.check_methods?.[v.m]?.toLowerCase() ?? v.m})` : ''}</span>
                              </span>
                            );
                          })}
                        </p>
                      )}
                      {o.intake_source === 'pos' && <p className={styles.small}>Recibido en la Caja{o.intake_reviewed_at ? ` · revisión completada el ${formatDateTime(o.intake_reviewed_at)}${o.intake_reviewed_by_name ? ` por ${o.intake_reviewed_by_name}` : ''}` : ' · revisión pendiente del técnico'}</p>}
                      {o.test_accessories && <p className={styles.small}>Probado con: {o.test_accessories}</p>}
                    </>
                  )}
                  {f.description && <p>{f.description}</p>}
                  {f.photos.length > 0 && (
                    <div className={styles.photos}>
                      {f.photos.map((p, i) => <SavedPhoto key={p.id} id={p.id} photo={p} label={`${KIND_LABEL[f.kind]} — foto ${i + 1} (${formatDateTime(p.created_at)})`} />)}
                    </div>
                  )}
                  {correctionsOf(f.id).map((c) => (
                    <div key={c.id} className={styles.correction}>
                      <strong>Corrección: {c.title}</strong> <span className={styles.muted}>{formatDateTime(c.created_at)}{c.created_by_name ? ` · ${c.created_by_name}` : ''}</span>
                      {c.description && <p>{c.description}</p>}
                      {c.photos.length > 0 && (
                        <div className={styles.photos}>
                          {c.photos.map((p, i) => <SavedPhoto key={p.id} id={p.id} photo={p} label={`Corrección — foto ${i + 1}`} />)}
                        </div>
                      )}
                    </div>
                  ))}
                  <div className={styles.actionsRow}>
                    {f.kind === 'finding' && (() => {
                      const sent = o.notices.filter((n) => n.finding_id === f.id);
                      const confirmed = sent.some((n) => n.confirmations.length > 0);
                      if (sent.length) return <Badge tone={confirmed ? 'success' : 'info'}>{confirmed ? 'Recepción confirmada' : `Aviso registrado el ${formatDateTime(sent[0].created_at)}`}</Badge>;
                      if (f.notified_at) return <Badge tone="info">Aviso registrado el {formatDateTime(f.notified_at)}</Badge>;
                      return canManage ? (
                        <Button size="sm" icon={<MessageCircle size={14} />} onClick={() => setNotice({ topic: 'finding', document: 'report', findingId: f.id, text: findingText(f) })}>
                          Avisar al cliente
                        </Button>
                      ) : <Badge tone="warning">Sin avisar</Badge>;
                    })()}
                    {canManage && (open || f.kind === 'approval') && f.photos.length < 12 && f.kind !== 'delivery' && (
                      <AddPhotosButton orderId={o.id} findingId={f.id} onDone={reload} />
                    )}
                    {canManage && (
                      <Button size="sm" variant="ghost" icon={<PencilLine size={14} />} onClick={() => setCorrecting(f)}>Corregir</Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {!o.findings.some((f) => f.kind === 'finding') && <p className={styles.muted}>Si al abrir el equipo encuentra algo (batería inflada, humedad, placa dañada), regístrelo con fotos antes de seguir: es la prueba ante un reclamo.</p>}
            <p className={styles.muted}>Los registros no se modifican ni se borran. Si algo quedó mal, use «Corregir»: la corrección se agrega como un registro nuevo y el original se conserva.</p>
          </section>

          <section className={styles.panel}>
            <div className={styles.panelHead}>
              <h2>Avisos al cliente</h2>
              {canManage && (
                <Button size="sm" variant="secondary" icon={<MessageCircle size={14} />} onClick={() => setNotice({ topic: 'other', document: null, text: `Hola ${firstName}, le escribimos por su ${device} (orden ${o.number}).` })}>
                  Registrar aviso
                </Button>
              )}
            </div>
            {o.notices.length === 0 && <p className={styles.muted}>Aún no se registran avisos. «Aviso registrado» dice quién avisó, cuándo, a qué número y con qué documento; «Recepción confirmada» es cuando el cliente responde que lo recibió.</p>}
            {o.notices.map((n) => (
              <div key={n.id} className={styles.noticeCard}>
                <div className={styles.noticeHead}>
                  <strong>{TOPIC_LABEL[n.topic] ?? n.topic} · {NOTICE_METHODS[n.method]}{n.destination ? ` al ${n.destination}` : ''}</strong>
                  <Badge tone={n.confirmations.length ? 'success' : 'info'}>{n.confirmations.length ? 'Recepción confirmada' : 'Aviso registrado'}</Badge>
                </div>
                <span className={styles.muted}>{formatDateTime(n.created_at)} · registró {n.created_by_name ?? '—'}{n.note ? ` · ${n.note}` : ''}</span>
                {n.document_id && n.document_kind && (
                  <span className={styles.small}>
                    Documento enviado: {PDF_NAMES[n.document_kind]} versión {n.document_version}{' '}
                    <Button size="sm" variant="ghost" icon={<FileDown size={14} />} onClick={() => openSentDocument(n.document_id!, pdfFileName(o.number, n.document_kind!, n.document_version), 'open').catch((e) => toast(message(e, 'No se pudo abrir.'), 'error'))}>Ver</Button>
                    <br /><span className={styles.hash}>SHA-256 {n.document_sha256}</span>
                  </span>
                )}
                {n.confirmations.map((c) => (
                  <span key={c.id} className={styles.small}>
                    <span className={styles.ok}>Confirmado el {formatDateTime(c.created_at)} ({NOTICE_METHODS[c.method]})</span>{c.note ? `: ${c.note}` : ''}{c.created_by_name ? ` · registró ${c.created_by_name}` : ''}
                  </span>
                ))}
                {n.photos.length > 0 && (
                  <div className={styles.photos}>
                    {n.photos.map((p, i) => <SavedPhoto key={p.id} id={p.id} photo={p} label={`Evidencia del aviso — ${i + 1}`} />)}
                  </div>
                )}
                {canManage && (
                  <div className={styles.actionsRow}>
                    {!n.confirmations.length && <Button size="sm" variant="secondary" icon={<CheckCircle2 size={14} />} onClick={() => setConfirming(n)}>El cliente confirmó que lo recibió</Button>}
                    {n.photos.length < 12 && <AddPhotosButton orderId={o.id} findingId={n.id} owner="notices" label="Agregar captura" onDone={reload} />}
                  </div>
                )}
              </div>
            ))}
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
              {canManage && (
                <Button size="sm" variant="ghost" block icon={<MessageCircle size={14} />} onClick={() => setNotice({ topic: open ? 'intake' : 'delivery', document: open ? 'intake' : 'delivery', text: open ? `Hola ${firstName}, le enviamos la orden de recepción de su ${device} (orden ${o.number}).` : `Hola ${firstName}, le enviamos el acta de entrega de su ${device} (orden ${o.number}) con la garantía.` })}>
                  Enviar documento al cliente
                </Button>
              )}
            </div>
            {o.documents.length > 0 && (
              <>
                <h3 className={styles.subhead}>Enviados al cliente</h3>
                <ul className={styles.events}>
                  {o.documents.map((d) => (
                    <li key={d.id}>
                      <button type="button" className={styles.linkButton} onClick={() => openSentDocument(d.id, pdfFileName(o.number, d.kind, d.version), 'open').catch((e) => toast(message(e, 'No se pudo abrir.'), 'error'))}>
                        {PDF_NAMES[d.kind]} v{d.version}
                      </button>
                      <div className={styles.muted}>{formatDateTime(d.created_at)} · {d.created_by_name ?? '—'}</div>
                    </li>
                  ))}
                </ul>
              </>
            )}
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
      {notice && <NoticeDialog order={o} draft={notice} onClose={() => setNotice(null)} onSaved={reload} />}
      {confirming && <ConfirmNoticeDialog order={o} notice={confirming} onClose={() => setConfirming(null)} onSaved={reload} />}
      {correcting && <CorrectionDialog order={o} target={correcting} onClose={() => setCorrecting(null)} onSaved={reload} />}
      {reviewOpen && <ReviewDialog order={o} meta={meta.data} onClose={() => setReviewOpen(false)} onSaved={reload} />}
      {deliverOpen && <DeliverDialog outcome={deliverOpen} order={o} onClose={() => setDeliverOpen(null)} onSaved={() => { reload(); pdf('delivery', 'open'); }} />}
    </main>
  );
}

function AddPhotosButton({ orderId, findingId, onDone, owner = 'findings', label = 'Agregar fotos' }: { orderId: string; findingId: string; onDone: () => void; owner?: 'findings' | 'notices'; label?: string }) {
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  const add = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    let failed = 0;
    for (const file of Array.from(files)) {
      try {
        await uploadPhoto(orderId, findingId, await shrinkPhoto(file), owner);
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
        {label}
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
  const [channel, setChannel] = useState('whatsapp');
  const [note, setNote] = useState('');
  const [price, setPrice] = useState(order.estimated_price ?? '');
  const [photos, setPhotos] = useState<PendingPhoto[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const save = async () => {
    if (approved === null || !note.trim()) return toast('Indique la respuesta del cliente y qué dijo.', 'error');
    if (approved && price === '') return toast('Indique el precio que autorizó el cliente.', 'error');
    setSaving('Guardando…');
    try {
      const r = await api.post<{ finding_id: string }>(`/api/repairs/${order.id}/approval`, { approved, channel, note, approved_price: price === '' ? null : price });
      for (let i = 0; i < photos.length; i++) {
        setSaving(`Subiendo capturas (${i + 1} de ${photos.length})…`);
        await uploadPhoto(order.id, r.finding_id, await shrinkPhoto(photos[i].file)).catch(() => toast('Una captura no se pudo subir; agréguela desde el registro.', 'error'));
      }
      onSaved();
      onClose();
    } catch (e) {
      toast(message(e, 'No se pudo guardar.'), 'error');
      setSaving(null);
    }
  };
  return (
    <Dialog open onClose={onClose} dismissible={!saving} size="wide" title="Respuesta del cliente" description="Queda como un registro con fecha, hora y quién lo anotó. No se puede modificar después."
      footer={<><Button variant="secondary" onClick={onClose} disabled={Boolean(saving)}>Cancelar</Button><Button onClick={save} loading={Boolean(saving)}>{saving ?? 'Guardar'}</Button></>}>
      <div className={styles.stack}>
        <div className={styles.radioRow}>
          <label><input type="radio" name="ap" checked={approved === true} onChange={() => setApproved(true)} /> Aprobó continuar</label>
          <label><input type="radio" name="ap" checked={approved === false} onChange={() => setApproved(false)} /> No aprobó (se devolverá)</label>
        </div>
        <div className={styles.grid2}>
          <Field label="Medio de respuesta" required>
            <Select value={channel} onChange={(e) => setChannel(e.target.value)}>
              {Object.entries(APPROVAL_CHANNELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          {approved && (
            <Field label="Precio autorizado ($)" required>
              <Input type="number" min={0} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} />
            </Field>
          )}
        </div>
        <Field label="Qué respondió el cliente" required hint="Ej. «Acepta el cambio de batería por $35, que se haga hoy».">
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Field label="Evidencia de la conversación" hint="Captura del chat de WhatsApp, si existe. Se guarda con su huella.">
          <PhotoPicker photos={photos} onChange={setPhotos} />
        </Field>
      </div>
    </Dialog>
  );
}

/**
 * Aviso al cliente: el servidor guarda el PDF exacto (versión y huella), el número y quién avisó.
 * Con WhatsApp se descarga ese mismo PDF y se abre el chat; queda «Aviso registrado» hasta que el
 * cliente confirme que lo recibió.
 */
function NoticeDialog({ order, draft, onClose, onSaved }: { order: RepairDetail; draft: NoticeDraft; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [method, setMethod] = useState<NoticeMethod>(order.whatsapp ? 'whatsapp' : 'llamada');
  const [doc, setDoc] = useState<RepairPdf | ''>(draft.document ?? '');
  const [text, setText] = useState(draft.text);
  const [said, setSaid] = useState(draft.text);
  const [saving, setSaving] = useState(false);
  const closed = ['delivered', 'returned'].includes(order.status);
  const save = async () => {
    setSaving(true);
    try {
      const r = await api.post<{ id: string; document_id: string | null; document_version: number | null; destination: string | null }>(`/api/repairs/${order.id}/notices`, {
        method,
        topic: draft.topic,
        finding_id: draft.findingId,
        document: doc || null,
        note: method === 'whatsapp' ? null : said,
      });
      if (method === 'whatsapp' && r.destination) {
        if (r.document_id && doc) await openSentDocument(r.document_id, pdfFileName(order.number, doc, r.document_version), 'download');
        openWhatsapp(r.destination, text);
      }
      toast(method === 'whatsapp' && r.document_id ? 'Aviso registrado. Adjunte en el chat el PDF que se descargó y, cuando el cliente responda, márquelo como confirmado.' : 'Aviso registrado.', 'success');
      onSaved();
      onClose();
    } catch (e) {
      toast(message(e, 'No se pudo registrar el aviso.'), 'error');
      setSaving(false);
    }
  };
  return (
    <Dialog open onClose={onClose} dismissible={!saving} size="wide" title="Avisar al cliente"
      description="Se registra quién avisó, cuándo, a qué número y el documento exacto que se envió. Esto no prueba que el cliente lo leyó: eso se marca aparte cuando responda."
      footer={<><Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button><Button onClick={save} loading={saving}>{method === 'whatsapp' ? 'Registrar y abrir WhatsApp' : 'Registrar aviso'}</Button></>}>
      <div className={styles.stack}>
        <div className={styles.grid2}>
          <Field label="Medio">
            <Select value={method} onChange={(e) => setMethod(e.target.value as NoticeMethod)}>
              {Object.entries(NOTICE_METHODS).map(([k, l]) => <option key={k} value={k} disabled={k === 'whatsapp' && !order.whatsapp}>{l}</option>)}
            </Select>
          </Field>
          <Field label="Documento que se envía o entrega">
            <Select value={doc} onChange={(e) => setDoc(e.target.value as RepairPdf | '')}>
              <option value="">Ninguno</option>
              <option value="intake">{PDF_NAMES.intake}</option>
              <option value="report">{PDF_NAMES.report}</option>
              {closed && <option value="delivery">{PDF_NAMES.delivery}</option>}
            </Select>
          </Field>
        </div>
        <p className={styles.muted}>Destino: {method === 'whatsapp' ? `WhatsApp ${order.whatsapp ?? '(no válido)'}` : method === 'llamada' ? `Teléfono ${order.contact_phone}` : 'En el local'}</p>
        {method === 'whatsapp' ? (
          <Field label="Mensaje">
            <Textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
        ) : (
          <Field label="Qué se le dijo" hint="Queda en el registro del aviso.">
            <Textarea rows={3} value={said} onChange={(e) => setSaid(e.target.value)} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function ConfirmNoticeDialog({ order, notice, onClose, onSaved }: { order: RepairDetail; notice: RepairNotice; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [method, setMethod] = useState<NoticeMethod>(notice.method);
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<PendingPhoto[]>([]);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!note.trim()) return toast('Indique cómo confirmó el cliente.', 'error');
    setSaving(true);
    try {
      await api.post(`/api/repairs/${order.id}/notices/${notice.id}/confirm`, { method, note });
      for (const p of photos) await uploadPhoto(order.id, notice.id, await shrinkPhoto(p.file), 'notices').catch(() => toast('Una captura no se pudo subir.', 'error'));
      onSaved();
      onClose();
    } catch (e) {
      toast(message(e, 'No se pudo guardar.'), 'error');
      setSaving(false);
    }
  };
  return (
    <Dialog open onClose={onClose} dismissible={!saving} size="wide" title="Recepción confirmada" description="El cliente respondió, llamó o dijo en persona que recibió el aviso."
      footer={<><Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button><Button onClick={save} loading={saving}>Guardar</Button></>}>
      <div className={styles.stack}>
        <Field label="Cómo confirmó">
          <Select value={method} onChange={(e) => setMethod(e.target.value as NoticeMethod)}>
            {Object.entries(NOTICE_METHODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
        </Field>
        <Field label="Detalle" required hint="Ej. «Respondió “recibido, gracias” a las 16:05».">
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Field label="Captura (opcional)">
          <PhotoPicker photos={photos} onChange={setPhotos} />
        </Field>
      </div>
    </Dialog>
  );
}

function CorrectionDialog({ order, target, onClose, onSaved }: { order: RepairDetail; target: RepairFinding; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [photos, setPhotos] = useState<PendingPhoto[]>([]);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!title.trim() || !description.trim()) return toast('Escriba qué se corrige y por qué.', 'error');
    setSaving(true);
    try {
      const f = await api.post<{ id: string }>(`/api/repairs/${order.id}/findings`, { kind: 'correction', corrects_id: target.id, title, description });
      for (const p of photos) await uploadPhoto(order.id, f.id, await shrinkPhoto(p.file)).catch(() => toast('Una foto no se pudo subir.', 'error'));
      onSaved();
      onClose();
    } catch (e) {
      toast(message(e, 'No se pudo guardar.'), 'error');
      setSaving(false);
    }
  };
  return (
    <Dialog open onClose={onClose} dismissible={!saving} size="wide" title={`Corregir «${target.kind === 'intake' ? 'Estado al recibir' : target.title}»`}
      description="El registro original no cambia: la corrección se agrega como un registro nuevo, con su fecha, hora y quién la hizo."
      footer={<><Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button><Button onClick={save} loading={saving}>Agregar corrección</Button></>}>
      <div className={styles.stack}>
        <Field label="Qué se corrige" required>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ej. El rayón está en el borde izquierdo, no en el derecho" autoFocus />
        </Field>
        <Field label="Por qué" required>
          <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Fotos (opcional)">
          <PhotoPicker photos={photos} onChange={setPhotos} />
        </Field>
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
  const balance = Math.max(0, Number(form.final_price || 0) - Number(order.paid ?? order.advance ?? 0));
  const [openedAt] = useState(() => Date.now());
  const days = Number(form.warranty_days || 0);
  const expires = days > 0 ? new Date(openedAt + days * 86400000).toLocaleDateString('es-EC') : null;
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
      description={outcome === 'delivered' ? 'Cobre el saldo en la caja. Al guardar se genera el acta de entrega con la garantía y la constancia de quién retiró, quién entregó y cuándo.' : 'El equipo se devuelve al cliente sin reparar. Se genera el acta de devolución.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button onClick={save} loading={saving}>Guardar entrega</Button></>}>
      <div className={styles.stack}>
        {order.intake_source === 'pos' && <p className={styles.notice}>Este equipo se recibió en la Caja: entréguelo desde la Caja (Más → Servicio técnico) para que el saldo se cobre y cuadre en el cierre.</p>}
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
        <p className={styles.muted}>
          Pagado: {formatMoney(order.paid ?? order.advance)} · Saldo a cobrar: {formatMoney(balance)}
          {outcome === 'delivered' && expires && <> · La garantía corre desde hoy y vence el {expires}</>}
        </p>
        <Field label="Observaciones">
          <Textarea rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
        </Field>
      </div>
    </Dialog>
  );
}

/** Revisión al recibir de un equipo que llegó por la Caja (D89): se guarda una vez; luego se corrige. */
function ReviewDialog({ order, meta, onClose, onSaved }: { order: RepairDetail; meta: RepairMeta | undefined; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [checklist, setChecklist] = useState<Record<string, CheckEntry>>({});
  const [form, setForm] = useState({ imei: order.imei ?? '', color: order.color ?? '', accessories: order.accessories ?? '', test_accessories: '', notes: '' });
  const [photos, setPhotos] = useState<PendingPhoto[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    if (!Object.keys(checklist).length) return setError('Marque al menos un punto de la revisión.');
    const missing = missingMethod(meta, checklist);
    if (missing) return setError(`Indique si «${missing.label}» se revisó a la vista o con una prueba.`);
    if (Object.values(form).some(containsUnlockCode)) return setError('No registre el PIN, patrón ni contraseña del cliente.');
    setSaving('Guardando la revisión…');
    try {
      const r = await api.post<{ finding_id: string }>(`/api/repairs/${order.id}/intake-review`, { ...form, intake_checklist: checklist });
      let failed = 0;
      for (let i = 0; i < photos.length; i++) {
        setSaving(`Subiendo fotos (${i + 1} de ${photos.length})…`);
        try {
          await uploadPhoto(order.id, r.finding_id, await shrinkPhoto(photos[i].file));
        } catch {
          failed++;
        }
      }
      toast(failed ? `Revisión guardada, pero ${failed} foto(s) no se subieron.` : 'Revisión guardada.', failed ? 'error' : 'success');
      onSaved();
      onClose();
    } catch (e) {
      setError(message(e, 'No se pudo guardar la revisión.'));
      setSaving(null);
    }
  };
  return (
    <Dialog open size="wide" onClose={onClose} dismissible={!saving} title={`Revisión al recibir · ${order.number}`}
      description="Cómo llegó el equipo, antes de abrirlo. Queda con fecha, hora y su usuario; después solo se corrige con «Corregir»."
      footer={<><Button variant="secondary" onClick={onClose} disabled={Boolean(saving)}>Cancelar</Button><Button onClick={save} loading={Boolean(saving)}>{saving ?? 'Guardar revisión'}</Button></>}>
      <div className={styles.stack}>
        <p className={styles.small}><strong>Trabajo anotado en caja:</strong> {order.reported_issue}</p>
        <ChecklistActions meta={meta} onChange={setChecklist} />
        <ChecklistTable meta={meta} value={checklist} onChange={setChecklist} />
        <div className={styles.grid2}>
          <Field label="IMEI o serie" hint="Marque *#06# en el celular."><Input value={form.imei} onChange={(e) => setForm({ ...form, imei: e.target.value })} /></Field>
          <Field label="Color"><Input value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} /></Field>
          <Field label="Accesorios que dejó"><Input value={form.accessories} onChange={(e) => setForm({ ...form, accessories: e.target.value })} /></Field>
          <Field label="Cargador o cable usado en las pruebas"><Input value={form.test_accessories} onChange={(e) => setForm({ ...form, test_accessories: e.target.value })} /></Field>
        </div>
        <Field label="Observaciones del estado" hint="Rayones, golpes, tornillos faltantes, si ya fue abierto…">
          <Textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        </Field>
        <PhotoPicker photos={photos} onChange={setPhotos} />
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

function OrderData({ order, canEdit, technicians, onSaved }: { order: RepairDetail; canEdit: boolean; technicians: RepairMeta['technicians']; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ contact_phone: order.contact_phone ?? '', pending_work: order.pending_work ?? '', technician_id: order.technician_id ?? '', estimated_price: order.estimated_price ?? '', advance: order.advance ?? '0', warranty_days: String(order.warranty_days) });
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const { advance, ...rest } = form;
      await api.patch(`/api/repairs/${order.id}`, { ...rest, ...(order.payments.length || order.sales.length ? {} : { advance }), technician_id: form.technician_id || null, estimated_price: form.estimated_price === '' ? null : form.estimated_price, warranty_days: Number(form.warranty_days) });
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
        <Field label="WhatsApp" hint="Opcional."><Input value={form.contact_phone} onChange={(e) => setForm({ ...form, contact_phone: e.target.value })} /></Field>
        <Field label="Queda por hacer" hint="Lo ve la cajera cuando el cliente pregunta. Ej.: «Llega la pantalla el jueves».">
          <Textarea rows={2} value={form.pending_work} onChange={(e) => setForm({ ...form, pending_work: e.target.value })} />
        </Field>
        <Field label="Técnico">
          <Select value={form.technician_id} onChange={(e) => setForm({ ...form, technician_id: e.target.value })}>
            <option value="">Por asignar</option>
            {technicians.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <Field label="Precio estimado ($)"><Input type="number" min={0} step="0.01" value={form.estimated_price} onChange={(e) => setForm({ ...form, estimated_price: e.target.value })} /></Field>
        {order.payments.length === 0 && order.sales.length === 0 && <Field label="Anticipo ($)"><Input type="number" min={0} step="0.01" value={form.advance} onChange={(e) => setForm({ ...form, advance: e.target.value })} /></Field>}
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
        <dt>WhatsApp</dt><dd>{order.contact_phone ? <>{order.contact_phone}{!order.whatsapp && <span className={styles.bad}> (no válido)</span>}</> : <span className={styles.muted}>No dejó número</span>}</dd>
        {order.intake_source === 'pos' && (<><dt>Recibido</dt><dd>En la Caja por {order.created_by_name ?? '—'}</dd></>)}
        <dt>Queda por hacer</dt><dd>{order.pending_work ?? <span className={styles.muted}>—</span>}</dd>
        <dt>Equipo</dt><dd>{order.brand} {order.model}{order.color ? ` · ${order.color}` : ''}</dd>
        <dt>IMEI / serie</dt><dd>{order.imei ?? '—'}</dd>
        <dt>Accesorios</dt><dd>{order.accessories ?? 'Ninguno'}</dd>
        <dt>Técnico</dt><dd>{order.technician_name ?? 'Por asignar'}</dd>
        <dt>Precio estimado</dt><dd>{formatMoney(order.estimated_price)}</dd>
        {order.sales.length > 0 && (
          <>
            <dt>Ventas de la Caja</dt>
            <dd>
              {order.sales.map((s) => (
                <div key={s.id} className={s.voided ? styles.muted : undefined}>
                  {formatMoney(s.amount)} · {s.kind === 'intake' ? 'al recibir' : 'saldo'} · venta {s.sri_document_number ?? s.sale_number} · {formatDateTime(s.created_at)}
                  {s.created_by_name ? ` · ${s.created_by_name}` : ''}{s.voided ? ' · anulada, no cuenta' : ''}
                </div>
              ))}
              <div><strong>Pagado: {formatMoney(order.paid)}</strong></div>
            </dd>
          </>
        )}
        {order.payments.length === 0 ? (
          order.sales.length === 0 && <><dt>Anticipo</dt><dd>{formatMoney(order.advance)}</dd></>
        ) : (
          <>
            <dt>Pagos en caja</dt>
            <dd>
              {order.payments.map((p) => (
                <div key={p.id}>{formatMoney(p.amount)} · {p.kind === 'advance' ? 'abono' : 'saldo'} · {p.method_name ?? p.method} · {formatDateTime(p.created_at)}{p.created_by_name ? ` · ${p.created_by_name}` : ''}</div>
              ))}
            </dd>
          </>
        )}
        {order.final_price !== null && (<><dt>Precio final</dt><dd>{formatMoney(order.final_price)}</dd></>)}
        <dt>Garantía</dt><dd>{order.warranty_days} días desde la entrega{order.warranty_expires_on ? ` · vence el ${order.warranty_expires_on.slice(0, 10).split('-').reverse().join('/')}` : ''}</dd>
        <dt>Privacidad</dt><dd>{order.privacy_informed ? `Aviso informado${order.privacy_notice_version ? ` (versión ${order.privacy_notice_version})` : ''}` : 'No se registró el aviso'}</dd>
        {order.approval_note && (<><dt>Respuesta del cliente</dt><dd>{order.approved_at ? `Aprobó el ${formatDateTime(order.approved_at)}${order.approval_channel ? ` por ${APPROVAL_CHANNELS[order.approval_channel]?.toLowerCase()}` : ''}${order.approved_price ? ` · ${formatMoney(order.approved_price)}` : ''}: ` : 'No aprobó: '}{order.approval_note}</dd></>)}
        {order.delivered_at && (<><dt>Entregado</dt><dd>{formatDateTime(order.delivered_at)} a {order.received_by_name}{order.delivered_by_name ? ` · entregó ${order.delivered_by_name}` : ''}</dd></>)}
      </dl>
    </section>
  );
}
