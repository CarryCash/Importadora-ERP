'use client';

import { useState } from 'react';
import { Copy, KeyRound, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, Skeleton, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime } from '@/lib/format';
import styles from './privacy.module.css';

/*
 * Configuración → Integraciones (D81). El ERP avisa a otros sistemas (tienda en línea, CRM, WhatsApp,
 * contador) cuando pasa algo, enviando los datos firmados a la dirección que se configure. No ejecuta
 * código de terceros. Guía técnica para quien programa el receptor: docs/integraciones/webhooks.md.
 */

interface Endpoint {
  id: string;
  name: string;
  url: string;
  events: string[];
  is_active: boolean;
  consecutive_failures: number;
  disabled_reason: string | null;
  last_success_at: string | null;
  last_failure_at: string | null;
  pending: number;
  failed_7d: number;
}

interface Delivery {
  id: string;
  endpoint_id: string;
  endpoint_name: string;
  event: string;
  event_id: string;
  status: 'pending' | 'success' | 'failed';
  attempts: number;
  next_attempt_at: string;
  last_status_code: number | null;
  last_error: string | null;
  last_response: string | null;
  last_duration_ms: number | null;
  delivered_at: string | null;
  created_at: string;
  payload?: unknown;
}

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const STATUS: Record<Delivery['status'], { label: string; tone: 'success' | 'warning' | 'danger' }> = {
  success: { label: 'Entregado', tone: 'success' },
  pending: { label: 'Por reintentar', tone: 'warning' },
  failed: { label: 'Fallido', tone: 'danger' },
};

export function IntegrationsSettings() {
  const { toast, confirm } = useFeedback();
  const data = useApiQuery<{ endpoints: Endpoint[]; events: Array<{ key: string; label: string }> }>('/api/webhooks', { staleTime: 0 });
  const [editing, setEditing] = useState<Endpoint | 'new' | null>(null);
  const [secret, setSecret] = useState<{ name: string; secret: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [logKey, setLogKey] = useState(0);
  const events = data.data?.events ?? [];
  const label = (key: string) => events.find((e) => e.key === key)?.label ?? key;

  async function test(e: Endpoint) {
    setBusy(e.id);
    try {
      const d = await api.post<Delivery>(`/api/webhooks/${e.id}/test`);
      if (d.status === 'success') toast(`Prueba entregada a ${e.name} (${d.last_status_code}, ${d.last_duration_ms} ms).`, 'success');
      else toast(`La prueba no llegó: ${d.last_error ?? 'sin respuesta'}.`, 'error');
      setLogKey((k) => k + 1);
      await data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo probar.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function rotate(e: Endpoint) {
    if (!(await confirm({ title: 'Renovar el secreto', message: `El secreto actual de ${e.name} deja de servir en el acto. El otro sistema debe usar el nuevo.`, confirmLabel: 'Renovar' }))) return;
    try {
      const res = await api.post<{ secret: string }>(`/api/webhooks/${e.id}/secret`);
      setSecret({ name: e.name, secret: res.secret });
    } catch (error) {
      toast(message(error, 'No se pudo renovar.'), 'error');
    }
  }

  async function remove(e: Endpoint) {
    if (!(await confirm({ title: 'Eliminar destino', message: `Se elimina ${e.name} y su historial de envíos.`, confirmLabel: 'Eliminar', danger: true }))) return;
    try {
      await api.delete(`/api/webhooks/${e.id}`);
      toast('Destino eliminado.', 'success');
      await data.refresh();
      setLogKey((k) => k + 1);
    } catch (error) {
      toast(message(error, 'No se pudo eliminar.'), 'error');
    }
  }

  return (
    <div className={styles.stack}>
      <section className={styles.panel}>
        <h3>Avisos a otros sistemas (webhooks)</h3>
        <p className={styles.muted}>
          Cuando pasa algo en el ERP (una venta, una factura autorizada, un cliente nuevo…) se envían los datos a la dirección que indiques, firmados con un secreto
          para que el otro sistema compruebe que vienen de aquí. Si no responde, se reintenta solo durante unas 7 horas. El ERP no ejecuta programas de terceros.
        </p>
        <div className={styles.filters}>
          <span />
          <Button icon={<Plus size={16} />} onClick={() => setEditing('new')}>
            Nuevo destino
          </Button>
        </div>
        {data.loading && <Skeleton height={120} />}
        {data.error && <p className={styles.error}>{data.error.message}</p>}
        {data.data && (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Destino</th>
                <th>Eventos</th>
                <th>Estado</th>
                <th>Último envío</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.data.endpoints.length === 0 && (
                <tr>
                  <td colSpan={5} className={styles.muted}>Aún no hay destinos.</td>
                </tr>
              )}
              {data.data.endpoints.map((e) => (
                <tr key={e.id}>
                  <td>
                    <strong>{e.name}</strong>
                    <br />
                    <span className={styles.muted}>{e.url}</span>
                  </td>
                  <td>{e.events.map(label).join(', ')}</td>
                  <td>
                    {e.is_active ? <Badge tone="success">Activo</Badge> : <Badge tone="neutral">Apagado</Badge>}
                    {e.disabled_reason && <><br /><span className={styles.muted}>{e.disabled_reason}</span></>}
                    {e.pending > 0 && <><br /><Badge tone="warning">{e.pending} por reintentar</Badge></>}
                    {e.failed_7d > 0 && <><br /><Badge tone="danger">{e.failed_7d} fallidos (7 días)</Badge></>}
                  </td>
                  <td>
                    {e.last_success_at ? `Bien: ${formatDateTime(e.last_success_at)}` : 'Sin entregas'}
                    {e.last_failure_at && <><br /><span className={styles.muted}>Falló: {formatDateTime(e.last_failure_at)}</span></>}
                  </td>
                  <td className={styles.actions}>
                    <Button size="sm" variant="secondary" icon={<Send size={14} />} loading={busy === e.id} onClick={() => void test(e)}>Probar</Button>
                    <Button size="sm" variant="ghost" icon={<Pencil size={14} />} aria-label={`Editar ${e.name}`} onClick={() => setEditing(e)} />
                    <Button size="sm" variant="ghost" icon={<KeyRound size={14} />} aria-label={`Renovar secreto de ${e.name}`} onClick={() => void rotate(e)} />
                    <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Eliminar ${e.name}`} onClick={() => void remove(e)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <DeliveryLog key={logKey} endpoints={data.data?.endpoints ?? []} label={label} />

      {editing && (
        <EndpointDialog
          endpoint={editing === 'new' ? null : editing}
          events={events}
          onClose={() => setEditing(null)}
          onSaved={(created) => {
            setEditing(null);
            if (created) setSecret(created);
            void data.refresh();
          }}
        />
      )}
      {secret && <SecretDialog {...secret} onClose={() => setSecret(null)} />}
    </div>
  );
}

function EndpointDialog({
  endpoint,
  events,
  onClose,
  onSaved,
}: {
  endpoint: Endpoint | null;
  events: Array<{ key: string; label: string }>;
  onClose: () => void;
  onSaved: (created: { name: string; secret: string } | null) => void;
}) {
  const { toast } = useFeedback();
  const [name, setName] = useState(endpoint?.name ?? '');
  const [url, setUrl] = useState(endpoint?.url ?? 'https://');
  const [chosen, setChosen] = useState<string[]>(endpoint?.events ?? ['sale.created']);
  const [active, setActive] = useState(endpoint?.is_active ?? true);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const body = { name: name.trim(), url: url.trim(), events: chosen, is_active: active };
      if (endpoint) {
        await api.patch(`/api/webhooks/${endpoint.id}`, body);
        toast('Destino guardado.', 'success');
        onSaved(null);
      } else {
        const res = await api.post<{ name: string; secret: string }>('/api/webhooks', body);
        onSaved({ name: res.name, secret: res.secret });
      }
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
      title={endpoint ? `Editar ${endpoint.name}` : 'Nuevo destino'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!chosen.length || name.trim().length < 2} onClick={() => void save()}>Guardar</Button>
        </>
      }
    >
      <Field label="Nombre" required>
        <Input value={name} placeholder="Tienda en línea" onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Dirección que recibe los avisos" required hint="La entrega quien programa el otro sistema. Debe empezar con https://.">
        <Input value={url} onChange={(e) => setUrl(e.target.value)} />
      </Field>
      <fieldset className={styles.panel}>
        <legend>Eventos que se avisan</legend>
        {events.map((ev) => (
          <label key={ev.key} className={styles.check}>
            <input
              type="checkbox"
              checked={chosen.includes(ev.key)}
              onChange={(e) => setChosen((c) => (e.target.checked ? [...c, ev.key] : c.filter((k) => k !== ev.key)))}
            />{' '}
            {ev.label} <code>{ev.key}</code>
          </label>
        ))}
      </fieldset>
      {endpoint && (
        <label className={styles.check}>
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Activo
        </label>
      )}
    </Dialog>
  );
}

function SecretDialog({ name, secret, onClose }: { name: string; secret: string; onClose: () => void }) {
  const { toast } = useFeedback();
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Secreto de ${name}`}
      description="Se muestra una sola vez. Cópialo y entrégalo a quien programa el otro sistema."
      footer={<Button onClick={onClose}>Ya lo copié</Button>}
    >
      <div className={styles.filters}>
        <Input value={secret} readOnly onFocus={(e) => e.target.select()} />
        <Button
          variant="secondary"
          icon={<Copy size={16} />}
          onClick={() => void navigator.clipboard.writeText(secret).then(() => toast('Secreto copiado.', 'success'))}
        >
          Copiar
        </Button>
      </div>
      <p className={styles.muted}>Si se pierde, usa «Renovar secreto»: el anterior deja de servir.</p>
    </Dialog>
  );
}

function DeliveryLog({ endpoints, label }: { endpoints: Endpoint[]; label: (key: string) => string }) {
  const { toast } = useFeedback();
  const [endpoint, setEndpoint] = useState('');
  const [status, setStatus] = useState('');
  const params = new URLSearchParams();
  if (endpoint) params.set('endpoint_id', endpoint);
  if (status) params.set('status', status);
  const list = useApiQuery<Delivery[]>(`/api/webhooks/deliveries${params.size ? `?${params}` : ''}`, { staleTime: 0 });
  const [detail, setDetail] = useState<Delivery | null>(null);

  async function retry(d: Delivery) {
    try {
      const res = await api.post<Delivery>(`/api/webhooks/deliveries/${d.id}/retry`);
      toast(res.status === 'success' ? 'Entregado.' : `Sigue fallando: ${res.last_error ?? ''}`, res.status === 'success' ? 'success' : 'error');
      await list.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo reintentar.'), 'error');
    }
  }

  async function open(d: Delivery) {
    try {
      setDetail(await api.get<Delivery>(`/api/webhooks/deliveries/${d.id}`));
    } catch (error) {
      toast(message(error, 'No se pudo abrir.'), 'error');
    }
  }

  return (
    <section className={styles.panel}>
      <h3>Envíos</h3>
      <div className={styles.filters}>
        <Field label="Destino">
          <Select value={endpoint} onChange={(e) => setEndpoint(e.target.value)}>
            <option value="">Todos</option>
            {endpoints.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </Select>
        </Field>
        <Field label="Estado">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Todos</option>
            <option value="success">Entregados</option>
            <option value="pending">Por reintentar</option>
            <option value="failed">Fallidos</option>
          </Select>
        </Field>
        <Button variant="secondary" onClick={() => void list.refresh()}>Actualizar</Button>
      </div>
      {list.loading && <Skeleton height={120} />}
      {list.error && <p className={styles.error}>{list.error.message}</p>}
      {list.data && (
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Destino</th>
              <th>Evento</th>
              <th>Estado</th>
              <th>Respuesta</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data.length === 0 && (
              <tr>
                <td colSpan={6} className={styles.muted}>Sin envíos.</td>
              </tr>
            )}
            {list.data.map((d) => (
              <tr key={d.id}>
                <td>{formatDateTime(d.created_at)}</td>
                <td>{d.endpoint_name}</td>
                <td>{d.event === 'ping' ? 'Prueba' : label(d.event)}</td>
                <td>
                  <Badge tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>
                  <br />
                  <span className={styles.muted}>
                    {d.attempts} intento{d.attempts === 1 ? '' : 's'}
                    {d.status === 'pending' ? ` · próximo ${formatDateTime(d.next_attempt_at)}` : ''}
                  </span>
                </td>
                <td>
                  {d.last_status_code ?? '—'} {d.last_duration_ms !== null ? `· ${d.last_duration_ms} ms` : ''}
                  {d.last_error && <><br /><span className={styles.muted}>{d.last_error}</span></>}
                </td>
                <td className={styles.actions}>
                  <Button size="sm" variant="ghost" onClick={() => void open(d)}>Ver</Button>
                  {d.status !== 'success' && <Button size="sm" variant="secondary" onClick={() => void retry(d)}>Reintentar</Button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {detail && (
        <Dialog open size="wide" onClose={() => setDetail(null)} title={`Envío · ${detail.event}`} description={`Id del evento ${detail.event_id}`} footer={<Button onClick={() => setDetail(null)}>Cerrar</Button>}>
          <h4>Datos enviados</h4>
          <pre className={styles.code}>{JSON.stringify(detail.payload, null, 2)}</pre>
          {detail.last_response && (
            <>
              <h4>Respuesta del destino</h4>
              <pre className={styles.code}>{detail.last_response}</pre>
            </>
          )}
        </Dialog>
      )}
    </section>
  );
}
