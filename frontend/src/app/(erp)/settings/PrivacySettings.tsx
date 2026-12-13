'use client';

import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, Skeleton, Textarea, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime } from '@/lib/format';
import { CHANNEL_LABELS, REQUEST_LABELS } from '../customers/_lib/PrivacyTab';
import styles from './privacy.module.css';

/*
 * Configuración → Protección de datos (LOPDP, D80). Aviso de privacidad que ve el cajero al registrar a
 * alguien, responsable y plazo de respuesta, y registro de solicitudes de los titulares con su vencimiento.
 * Exportar y anonimizar se hacen desde la ficha del cliente.
 */

interface Settings {
  notice_text: string | null;
  notice_version: number;
  contact_email: string | null;
  contact_name: string | null;
  response_days: number;
  updated_at: string | null;
}

interface Request {
  id: string;
  customer_id: string | null;
  customer_code: string | null;
  customer_name: string | null;
  requester_name: string;
  requester_identification: string | null;
  requester_contact: string | null;
  kind: string;
  channel: string;
  details: string | null;
  status: 'open' | 'done' | 'rejected';
  received_at: string;
  due_at: string;
  resolution: string | null;
  resolved_at: string | null;
  resolved_by_name: string | null;
  overdue: boolean;
}

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const STATUS: Record<string, { label: string; tone: 'warning' | 'success' | 'neutral' | 'danger' }> = {
  open: { label: 'Abierta', tone: 'warning' },
  done: { label: 'Atendida', tone: 'success' },
  rejected: { label: 'Rechazada', tone: 'neutral' },
};

export function PrivacySettings() {
  const settings = useApiQuery<Settings>('/api/privacy/settings', { staleTime: 0 });
  return (
    <div className={styles.stack}>
      {settings.loading && <Skeleton height={200} />}
      {settings.error && <p className={styles.error}>{settings.error.message}</p>}
      {settings.data && <NoticeForm key={settings.data.updated_at ?? 'new'} initial={settings.data} onSaved={() => void settings.refresh()} />}
      <Requests days={settings.data?.response_days ?? 15} />
    </div>
  );
}

function NoticeForm({ initial, onSaved }: { initial: Settings; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({
    notice_text: initial.notice_text ?? '',
    contact_name: initial.contact_name ?? '',
    contact_email: initial.contact_email ?? '',
    response_days: String(initial.response_days),
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  async function save() {
    setSaving(true);
    try {
      await api.put('/api/privacy/settings', { ...form, response_days: Number(form.response_days) });
      toast('Protección de datos guardada.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={styles.panel}>
      <h3>Aviso de privacidad y responsable</h3>
      <p className={styles.muted}>
        El cajero y Clientes muestran este aviso al registrar a alguien. Cambiar el texto crea una versión nueva (hoy: versión {initial.notice_version}); cada cliente
        guarda la versión que se le informó.
      </p>
      <Field label="Texto del aviso" hint="Quién trata los datos, para qué (facturación, entregas, crédito, promociones si acepta), cuánto tiempo y cómo pedir acceso, corrección o eliminación.">
        <Textarea rows={8} value={form.notice_text} onChange={(e) => set({ notice_text: e.target.value })} />
      </Field>
      <div className={styles.filters}>
        <Field label="Responsable o delegado de datos">
          <Input value={form.contact_name} onChange={(e) => set({ contact_name: e.target.value })} />
        </Field>
        <Field label="Correo para solicitudes">
          <Input type="email" value={form.contact_email} onChange={(e) => set({ contact_email: e.target.value })} />
        </Field>
        <Field label="Plazo de respuesta (días)" hint="15 días es el plazo de referencia; confírmalo con tu asesor.">
          <Input inputMode="numeric" value={form.response_days} onChange={(e) => set({ response_days: e.target.value.replace(/\D/g, '') })} />
        </Field>
        <Button loading={saving} onClick={() => void save()}>
          Guardar
        </Button>
      </div>
    </section>
  );
}

function Requests({ days }: { days: number }) {
  const [status, setStatus] = useState('open');
  const list = useApiQuery<Request[]>(`/api/privacy/requests${status ? `?status=${status}` : ''}`, { staleTime: 0 });
  const [creating, setCreating] = useState(false);
  const [resolving, setResolving] = useState<Request | null>(null);

  return (
    <section className={styles.panel}>
      <h3>Solicitudes de los titulares</h3>
      <p className={styles.muted}>
        Registra cada pedido de acceso, corrección, eliminación, oposición, portabilidad o retiro del consentimiento. Vence a los {days} días de recibido. Para entregar o
        borrar los datos, abre al cliente en Clientes → Protección de datos.
      </p>
      <div className={styles.filters}>
        <Field label="Estado">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="open">Abiertas</option>
            <option value="done">Atendidas</option>
            <option value="rejected">Rechazadas</option>
            <option value="">Todas</option>
          </Select>
        </Field>
        <Button icon={<Plus size={16} />} onClick={() => setCreating(true)}>
          Nueva solicitud
        </Button>
      </div>
      {list.loading && <Skeleton height={120} />}
      {list.error && <p className={styles.error}>{list.error.message}</p>}
      {list.data && (
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Recibida</th>
              <th>Titular</th>
              <th>Cliente</th>
              <th>Tipo</th>
              <th>Vence</th>
              <th>Estado</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data.length === 0 && (
              <tr>
                <td colSpan={7} className={styles.muted}>Sin solicitudes.</td>
              </tr>
            )}
            {list.data.map((r) => (
              <tr key={r.id}>
                <td>{formatDateTime(r.received_at)}<br /><span className={styles.muted}>{CHANNEL_LABELS[r.channel] ?? r.channel}</span></td>
                <td>{r.requester_name}{r.requester_contact ? <><br /><span className={styles.muted}>{r.requester_contact}</span></> : null}</td>
                <td>{r.customer_code ? `${r.customer_code} · ${r.customer_name}` : '—'}</td>
                <td>{REQUEST_LABELS[r.kind] ?? r.kind}</td>
                <td>{r.overdue ? <Badge tone="danger">Vencida · {formatDateTime(r.due_at)}</Badge> : formatDateTime(r.due_at)}</td>
                <td>
                  <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
                  {r.resolution && <><br /><span className={styles.muted}>{r.resolution}{r.resolved_by_name ? ` · ${r.resolved_by_name}` : ''}</span></>}
                </td>
                <td>{r.status === 'open' && <Button size="sm" variant="secondary" onClick={() => setResolving(r)}>Responder</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {creating && <NewRequestDialog onClose={() => setCreating(false)} onSaved={() => { setCreating(false); void list.refresh(); }} />}
      {resolving && <ResolveDialog request={resolving} onClose={() => setResolving(null)} onSaved={() => { setResolving(null); void list.refresh(); }} />}
    </section>
  );
}

function NewRequestDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({ kind: 'access', channel: 'email', requester_name: '', requester_identification: '', requester_contact: '', details: '', customer_id: '' });
  const [search, setSearch] = useState('');
  const found = useApiQuery<{ items: Array<{ id: string; code: string; name: string; business_name: string | null; identification_number: string | null }> }>(
    search.trim().length >= 3 ? `/api/customers?search=${encodeURIComponent(search.trim())}&page=1` : null,
  );
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));

  async function save() {
    setSaving(true);
    try {
      await api.post('/api/privacy/requests', { ...form, customer_id: form.customer_id || null });
      toast('Solicitud registrada.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo registrar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title="Nueva solicitud de datos"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={form.requester_name.trim().length < 3} onClick={() => void save()}>Registrar</Button>
        </>
      }
    >
      <div className={styles.filters}>
        <Field label="Tipo">
          <Select value={form.kind} onChange={(e) => set({ kind: e.target.value })}>
            {Object.entries(REQUEST_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Llegó por">
          <Select value={form.channel} onChange={(e) => set({ channel: e.target.value })}>
            {Object.entries(CHANNEL_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
      </div>
      <Field label="Nombre del titular" required>
        <Input value={form.requester_name} onChange={(e) => set({ requester_name: e.target.value })} />
      </Field>
      <div className={styles.filters}>
        <Field label="Identificación">
          <Input value={form.requester_identification} onChange={(e) => set({ requester_identification: e.target.value })} />
        </Field>
        <Field label="Correo o teléfono para responder">
          <Input value={form.requester_contact} onChange={(e) => set({ requester_contact: e.target.value })} />
        </Field>
      </div>
      <Field label="Cliente del sistema" hint={form.kind === 'withdrawal' ? 'El retiro del consentimiento se aplica en el acto a las promociones.' : undefined}>
        <Input value={search} placeholder="Busca por nombre, código o identificación" onChange={(e) => setSearch(e.target.value)} />
      </Field>
      {found.data?.items?.length ? (
        <Select value={form.customer_id} onChange={(e) => set({ customer_id: e.target.value })}>
          <option value="">Sin cliente</option>
          {found.data.items.map((c) => (
            <option key={c.id} value={c.id}>{c.code} · {c.business_name || c.name} {c.identification_number ?? ''}</option>
          ))}
        </Select>
      ) : null}
      <Field label="Detalle">
        <Textarea rows={3} value={form.details} onChange={(e) => set({ details: e.target.value })} />
      </Field>
    </Dialog>
  );
}

function ResolveDialog({ request, onClose, onSaved }: { request: Request; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [status, setStatus] = useState<'done' | 'rejected'>('done');
  const [resolution, setResolution] = useState('');
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await api.patch(`/api/privacy/requests/${request.id}`, { status, resolution: resolution.trim() });
      toast('Solicitud respondida.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={`${REQUEST_LABELS[request.kind] ?? request.kind} · ${request.requester_name}`}
      description={`Recibida ${formatDateTime(request.received_at)} · vence ${formatDateTime(request.due_at)}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={resolution.trim().length < 5} onClick={() => void save()}>Guardar respuesta</Button>
        </>
      }
    >
      {request.details && <p className={styles.muted}>{request.details}</p>}
      <Field label="Resultado">
        <Select value={status} onChange={(e) => setStatus(e.target.value as 'done' | 'rejected')}>
          <option value="done">Atendida</option>
          <option value="rejected">Rechazada (con motivo legal)</option>
        </Select>
      </Field>
      <Field label="Qué se respondió o hizo" required>
        <Textarea rows={4} value={resolution} onChange={(e) => setResolution(e.target.value)} placeholder="Por ejemplo: se envió por correo el Excel con sus datos el 13/12." />
      </Field>
    </Dialog>
  );
}
