'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BellRing,
  CheckCircle2,
  ClipboardList,
  Plus,
  RefreshCw,
  Settings2,
  Wrench,
} from 'lucide-react';
import Navbar from '../../../components/Navbar';
import LogisticsModuleNav from '../../../components/LogisticsModuleNav';
import { useAuth } from '../../../components/AuthProvider';

type Row = Record<string, any>;
type Tab = 'overview' | 'incidents' | 'assets' | 'services' | 'automation';
const incidentStatus: Record<string, string> = {
  open: 'Abierta',
  assigned: 'Asignada',
  investigating: 'En investigación',
  corrective_action: 'Acción correctiva',
  resolved: 'Resuelta',
  closed: 'Cerrada',
};
const assetStatus: Record<string, string> = {
  active: 'Operativo',
  maintenance: 'En mantenimiento',
  inactive: 'Inactivo',
  retired: 'Retirado',
};
const serviceStatus: Record<string, string> = {
  requested: 'Solicitado',
  scheduled: 'Programado',
  in_progress: 'En curso',
  completed: 'Completado',
  cancelled: 'Cancelado',
};
const severityLabels: Record<string, string> = {
  low: 'Baja',
  medium: 'Media',
  high: 'Alta',
  critical: 'Crítica',
};
export default function LogisticsControlPage() {
  const { token, user } = useAuth();
  const [tab, setTab] = useState<Tab>('overview');
  const [data, setData] = useState<Row>({
    incidents: [],
    assets: [],
    service_jobs: [],
    rules: [],
    metrics: {},
    service_status: [],
  });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const api = useCallback(
    async (path: string, method = 'GET', body?: Row) => {
      const r = await fetch(path, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const x = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(x.message || 'No se pudo completar la operación.');
      return x;
    },
    [token],
  );
  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      setError('');
      setData(await api('/api/logistics/control/context'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar el centro de control.');
    }
  }, [api, token]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const submit = async (
    e: FormEvent<HTMLFormElement>,
    path: string,
    transform?: (f: FormData) => Row,
  ) => {
    e.preventDefault();
    const form = e.currentTarget;
    const body = transform
      ? transform(new FormData(form))
      : Object.fromEntries(new FormData(form).entries());
    try {
      setBusy(true);
      setError('');
      await api(path, 'POST', body);
      form.reset();
      setNotice('Guardado correctamente.');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  };
  const act = async (path: string, method = 'PATCH', body: Row = {}) => {
    try {
      setBusy(true);
      setError('');
      await api(path, method, body);
      setNotice('Actualización guardada.');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar.');
    } finally {
      setBusy(false);
    }
  };
  const may = (permission: string) =>
    user?.role === 'admin' || Boolean(user?.permissions?.includes(permission));
  const m = data.metrics || {};
  const tabs: [Tab, string, any][] = [
    ['overview', 'Centro de control', BarChart3],
    ['incidents', 'Incidencias', BellRing],
    ['assets', 'Activos', Wrench],
    ['services', 'Servicios', ClipboardList],
    ['automation', 'Automatización', Settings2],
  ];
  const filtered = (rows: Row[]) =>
    rows.filter((r) => JSON.stringify(r).toLowerCase().includes(query.toLowerCase()));
  return (
    <div className="logistics-layout quality-costs-page">
      <Navbar />
      <main className="logistics-content">
        <div className="container">
          <header className="quality-costs-header">
            <div>
              <p className="eyebrow">LOGÍSTICA · CONTROL Y ANÁLISIS</p>
              <h1>Centro de control logístico</h1>
              <p>Incidencias, indicadores, activos y servicios en un solo espacio operativo.</p>
            </div>
            <button className="action-btn" onClick={() => void refresh()}>
              <RefreshCw size={15} />
              Actualizar
            </button>
          </header>
          {error && (
            <div className="storage-alert error" role="alert">
              <AlertTriangle size={15} />
              {error}
              <button onClick={() => setError('')}>Cerrar</button>
            </div>
          )}
          {notice && (
            <div className="storage-alert success">
              <CheckCircle2 size={15} />
              {notice}
            </div>
          )}
          <nav className="control-tabs" aria-label="Secciones de control logístico">
            {tabs.map(([id, label, Icon]) => (
              <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
                <Icon size={16} />
                {label}
              </button>
            ))}
          </nav>
          {tab === 'overview' && (
            <>
              <section className="quality-kpis">
                <article>
                  <span>Recepciones pendientes</span>
                  <strong>{m.open_receipts || 0}</strong>
                  <small>por procesar o cerrar</small>
                </article>
                <article>
                  <span>Pedidos por despachar</span>
                  <strong>{m.open_fulfillments || 0}</strong>
                  <small>preparación abierta</small>
                </article>
                <article>
                  <span>Viajes activos</span>
                  <strong>{m.active_trips || 0}</strong>
                  <small>planificados o en ruta</small>
                </article>
                <article>
                  <span>Excepciones de entrega</span>
                  <strong>{m.delivery_exceptions || 0}</strong>
                  <small>fallidas o reprogramadas</small>
                </article>
                <article>
                  <span>Incidencias abiertas</span>
                  <strong>{m.open_incidents || 0}</strong>
                  <small>{m.overdue_incidents || 0} vencidas</small>
                </article>
                <article>
                  <span>Costos reales</span>
                  <strong>${Number(m.actual_cost || 0).toFixed(2)}</strong>
                  <small>estimado ${Number(m.estimated_cost || 0).toFixed(2)}</small>
                </article>
              </section>
              <p className="quality-empty">
                Indicadores sobre operaciones activas de la empresa. Los costos abarcan los últimos
                30 días; se excluyen operaciones canceladas según el estado de cada módulo.
              </p>
              <div className="quality-work-grid">
                <article className="storage-panel">
                  <h2>Alertas prioritarias</h2>
                  {(data.incidents || [])
                    .filter(
                      (i: Row) =>
                        ['critical', 'high'].includes(i.severity) &&
                        !['resolved', 'closed'].includes(i.status),
                    )
                    .slice(0, 8)
                    .map((i: Row) => (
                      <p key={i.id}>
                        <b>
                          {i.incident_number} · {i.title}
                        </b>
                        <small>
                          {' '}
                          — {incidentStatus[i.status]} · {i.severity}
                        </small>
                      </p>
                    ))}
                  {!(data.incidents || []).some(
                    (i: Row) =>
                      ['critical', 'high'].includes(i.severity) &&
                      !['resolved', 'closed'].includes(i.status),
                  ) && <p className="quality-empty">No hay alertas prioritarias abiertas.</p>}
                </article>
                <article className="storage-panel">
                  <h2>Servicios en curso</h2>
                  {(data.service_jobs || [])
                    .filter((j: Row) =>
                      ['requested', 'scheduled', 'in_progress'].includes(j.status),
                    )
                    .slice(0, 8)
                    .map((j: Row) => (
                      <p key={j.id}>
                        <b>
                          {j.job_number} · {j.service_type}
                        </b>
                        <small>
                          {' '}
                          — {j.customer_name || j.service_address} ·{' '}
                          {serviceStatus[j.status] || j.status}
                        </small>
                      </p>
                    ))}
                  {!m.active_services && (
                    <p className="quality-empty">No hay servicios pendientes.</p>
                  )}
                </article>
              </div>
            </>
          )}
          {tab === 'incidents' && (
            <>
              <section className="storage-panel">
                <header className="quality-panel-heading">
                  <div>
                    <h2>Registrar incidencia</h2>
                    <p>
                      Asigna prioridad y fecha límite. Las reglas activas pueden asignar responsable
                      y plazo automáticamente.
                    </p>
                  </div>
                </header>
                {may('logistics_incidents.manage') && (
                  <form
                    className="quality-form-grid"
                    onSubmit={(e) => void submit(e, '/api/logistics/control/incidents')}
                  >
                    <label>
                      Título
                      <input name="title" required placeholder="Daño, retraso, faltante…" />
                    </label>
                    <label>
                      Tipo
                      <input name="incident_type" defaultValue="other" />
                    </label>
                    <label>
                      Origen
                      <select name="source_type">
                        <option value="other">General</option>
                        <option value="receipt">Recepción</option>
                        <option value="dispatch">Despacho</option>
                        <option value="trip">Viaje</option>
                        <option value="inventory">Inventario</option>
                        <option value="service">Servicio</option>
                      </select>
                    </label>
                    <label>
                      Prioridad
                      <select name="severity">
                        <option value="medium">Media</option>
                        <option value="low">Baja</option>
                        <option value="high">Alta</option>
                        <option value="critical">Crítica</option>
                      </select>
                    </label>
                    <label>
                      Fecha límite
                      <input name="due_at" type="datetime-local" />
                    </label>
                    <label>
                      Identificador de operación
                      <input name="source_id" placeholder="Opcional, UUID de la operación" />
                    </label>
                    <label className="wide">
                      Descripción
                      <textarea
                        name="description"
                        placeholder="Qué ocurrió y qué operación está afectada"
                      />
                    </label>
                    <label>
                      Causa raíz
                      <input name="root_cause" placeholder="Por investigar" />
                    </label>
                    <label>
                      Acción correctiva
                      <input name="corrective_action" placeholder="Medida preventiva/correctiva" />
                    </label>
                    <button className="quality-primary" disabled={busy}>
                      <Plus size={15} />
                      Registrar incidencia
                    </button>
                  </form>
                )}
              </section>
              <section className="storage-panel quality-list-panel">
                <header className="quality-panel-heading">
                  <div>
                    <h2>Seguimiento y resolución</h2>
                    <p>Estados y acciones quedan registrados con usuario y fecha.</p>
                  </div>
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Buscar incidencias"
                  />
                </header>
                <div className="quality-record-list">
                  {filtered(data.incidents || []).map((i: Row) => (
                    <article key={i.id}>
                      <div>
                        <strong>
                          {i.incident_number} · {i.title}
                        </strong>
                        <small>
                          {i.source_type} · {severityLabels[i.severity] || i.severity} ·{' '}
                          {incidentStatus[i.status]}
                          {i.due_at ? ` · vence ${new Date(i.due_at).toLocaleString('es-EC')}` : ''}
                        </small>
                        <small>
                          {i.description || 'Sin descripción'}
                          {i.root_cause ? ` · Causa: ${i.root_cause}` : ''}
                          {i.corrective_action ? ` · Acción: ${i.corrective_action}` : ''}
                        </small>
                        {(data.incident_events || [])
                          .filter((ev: Row) => ev.incident_id === i.id)
                          .slice(0, 3)
                          .map((ev: Row) => (
                            <small key={ev.id}>
                              {new Date(ev.created_at).toLocaleString('es-EC')} · {ev.event_type}{' '}
                              {ev.from_status
                                ? `${incidentStatus[ev.from_status] || ev.from_status} → `
                                : ''}
                              {incidentStatus[ev.to_status] || ''} · {ev.actor_name || 'Sistema'}
                            </small>
                          ))}
                      </div>
                      {may('logistics_incidents.manage') &&
                        !['resolved', 'closed'].includes(i.status) && (
                          <div className="cost-record-actions">
                            <button
                              className="action-btn"
                              disabled={busy}
                              onClick={() =>
                                void act(
                                  `/api/logistics/control/incidents/${i.id}/status`,
                                  'PATCH',
                                  { status: 'investigating' },
                                )
                              }
                            >
                              Investigar
                            </button>
                            <button
                              className="action-btn"
                              disabled={busy}
                              onClick={() => {
                                const resolution = window.prompt(
                                  'Describe la resolución para cerrar la incidencia',
                                );
                                if (resolution?.trim())
                                  void act(
                                    `/api/logistics/control/incidents/${i.id}/status`,
                                    'PATCH',
                                    { status: 'closed', resolution },
                                  );
                              }}
                            >
                              Resolver y cerrar
                            </button>
                          </div>
                        )}
                    </article>
                  ))}
                </div>
              </section>
            </>
          )}
          {tab === 'assets' && (
            <>
              <section className="storage-panel">
                <header className="quality-panel-heading">
                  <div>
                    <h2>Activos y equipos logísticos</h2>
                    <p>Controla equipos, estado y próximos mantenimientos.</p>
                  </div>
                </header>
                {may('logistics_assets.manage') && (
                  <form
                    className="quality-form-grid"
                    onSubmit={(e) => void submit(e, '/api/logistics/control/assets')}
                  >
                    <label>
                      Nombre
                      <input name="name" required placeholder="Montacargas 01" />
                    </label>
                    <label>
                      Tipo
                      <input name="asset_type" required placeholder="montacargas, escáner…" />
                    </label>
                    <label>
                      Serie
                      <input name="serial_number" />
                    </label>
                    <label>
                      Próximo mantenimiento
                      <input name="next_maintenance_at" type="date" />
                    </label>
                    <label>
                      Notas
                      <input name="maintenance_notes" />
                    </label>
                    <button className="quality-primary" disabled={busy}>
                      <Plus size={15} />
                      Registrar activo
                    </button>
                  </form>
                )}
              </section>
              <section className="storage-panel quality-list-panel">
                <header className="quality-panel-heading">
                  <div>
                    <h2>Registro de activos</h2>
                    <p>Próximos mantenimientos y equipos fuera de servicio.</p>
                  </div>
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Buscar activos"
                  />
                </header>
                <div className="quality-record-list">
                  {filtered(data.assets || []).map((a: Row) => (
                    <article key={a.id}>
                      <div>
                        <strong>
                          {a.asset_number} · {a.name}
                        </strong>
                        <small>
                          {a.asset_type} · {a.serial_number || 'Sin serie'} ·{' '}
                          {a.warehouse_name || 'Sin bodega asignada'}
                        </small>
                        <small>
                          Estado: {assetStatus[a.status] || a.status} · Mantenimiento:{' '}
                          {a.next_maintenance_at
                            ? new Date(a.next_maintenance_at).toLocaleDateString('es-EC')
                            : 'Sin programar'}
                        </small>
                      </div>
                      {may('logistics_assets.manage') && a.status === 'active' && (
                        <button
                          className="action-btn"
                          onClick={() =>
                            void act(`/api/logistics/control/assets/${a.id}`, 'PATCH', {
                              status: 'maintenance',
                              last_maintenance_at: new Date().toISOString().slice(0, 10),
                            })
                          }
                        >
                          Enviar a mantenimiento
                        </button>
                      )}
                      {may('logistics_assets.manage') && a.status === 'maintenance' && (
                        <button
                          className="action-btn"
                          onClick={() =>
                            void act(`/api/logistics/control/assets/${a.id}`, 'PATCH', {
                              status: 'active',
                              last_maintenance_at: new Date().toISOString().slice(0, 10),
                            })
                          }
                        >
                          Marcar operativo
                        </button>
                      )}
                    </article>
                  ))}
                </div>
              </section>
            </>
          )}
          {tab === 'services' && (
            <>
              <section className="storage-panel">
                <header className="quality-panel-heading">
                  <div>
                    <h2>Programar servicio</h2>
                    <p>
                      Para instalación, entrega especializada, mantenimiento en sitio u otros
                      negocios sin bodega.
                    </p>
                  </div>
                </header>
                {may('logistics_services.manage') && (
                  <form
                    className="quality-form-grid"
                    onSubmit={(e) => void submit(e, '/api/logistics/control/services')}
                  >
                    <label>
                      Tipo de servicio
                      <input
                        name="service_type"
                        required
                        placeholder="Instalación, mantenimiento…"
                      />
                    </label>
                    <label>
                      Cliente / contacto
                      <input name="customer_name" placeholder="Nombre del contacto" />
                    </label>
                    <label>
                      Teléfono
                      <input name="contact_phone" />
                    </label>
                    <label>
                      Ciudad
                      <input name="service_city" />
                    </label>
                    <label className="wide">
                      Dirección
                      <input name="service_address" required placeholder="Lugar de atención" />
                    </label>
                    <label>
                      Inicio programado
                      <input name="scheduled_start" type="datetime-local" />
                    </label>
                    <label>
                      Fin programado
                      <input name="scheduled_end" type="datetime-local" />
                    </label>
                    <label className="wide">
                      Descripción
                      <input name="description" placeholder="Trabajo requerido" />
                    </label>
                    <button className="quality-primary" disabled={busy}>
                      <Plus size={15} />
                      Programar servicio
                    </button>
                  </form>
                )}
              </section>
              <section className="storage-panel quality-list-panel">
                <header className="quality-panel-heading">
                  <div>
                    <h2>Agenda y ejecución</h2>
                    <p>Las transiciones se validan en el servidor y quedan registradas.</p>
                  </div>
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Buscar servicios"
                  />
                </header>
                <div className="quality-record-list">
                  {filtered(data.service_jobs || []).map((j: Row) => (
                    <article key={j.id}>
                      <div>
                        <strong>
                          {j.job_number} · {j.service_type}
                        </strong>
                        <small>
                          {j.customer_name || 'Cliente'} · {j.service_address} ·{' '}
                          {j.service_city || ''}
                        </small>
                        <small>
                          {j.scheduled_start
                            ? new Date(j.scheduled_start).toLocaleString('es-EC')
                            : 'Sin horario'}{' '}
                          · Estado: {serviceStatus[j.status] || j.status}
                        </small>
                      </div>
                      {may('logistics_services.manage') && j.status === 'scheduled' && (
                        <button
                          className="action-btn"
                          onClick={() =>
                            void act(`/api/logistics/control/services/${j.id}/status`, 'PATCH', {
                              status: 'in_progress',
                            })
                          }
                        >
                          Iniciar
                        </button>
                      )}
                      {may('logistics_services.manage') && j.status === 'in_progress' && (
                        <button
                          className="action-btn"
                          onClick={() => {
                            const completion_notes = window.prompt('Resultado del servicio');
                            if (completion_notes?.trim())
                              void act(`/api/logistics/control/services/${j.id}/status`, 'PATCH', {
                                status: 'completed',
                                completion_notes,
                              });
                          }}
                        >
                          Completar
                        </button>
                      )}
                    </article>
                  ))}
                </div>
              </section>
            </>
          )}
          {tab === 'automation' && (
            <>
              <section className="storage-panel">
                <header className="quality-panel-heading">
                  <div>
                    <h2>Reglas de operación</h2>
                    <p>
                      Define asignación y vencimiento automático de nuevas incidencias. Las reglas
                      tienen disparadores y acciones acotadas.
                    </p>
                  </div>
                </header>
                {may('logistics_automation.manage') && (
                  <form
                    className="quality-form-grid"
                    onSubmit={(e) =>
                      void submit(e, '/api/logistics/control/rules', (f) => ({
                        name: f.get('name'),
                        trigger_key: f.get('trigger_key'),
                        actions: {
                          due_hours: Number(f.get('due_hours') || 24),
                          ...(f.get('owner_id') ? { owner_id: f.get('owner_id') } : {}),
                        },
                      }))
                    }
                  >
                    <label>
                      Nombre
                      <input
                        name="name"
                        required
                        placeholder="Incidencia crítica: vence en 4 horas"
                      />
                    </label>
                    <label>
                      Disparador
                      <select name="trigger_key">
                        <option value="incident_created">Nueva incidencia</option>
                      </select>
                    </label>
                    <label>
                      Horas para vencimiento
                      <input name="due_hours" type="number" min="1" max="720" defaultValue="24" />
                    </label>
                    <label>
                      Responsable automático ID
                      <input name="owner_id" placeholder="ID de usuario opcional" />
                    </label>
                    <button className="quality-primary" disabled={busy}>
                      <Plus size={15} />
                      Crear regla
                    </button>
                  </form>
                )}
              </section>
              <section className="storage-panel quality-list-panel">
                <header className="quality-panel-heading">
                  <div>
                    <h2>Reglas activas y versiones</h2>
                    <p>Las reglas de asignación y vencimiento se aplican al crear incidencias.</p>
                  </div>
                </header>
                <div className="quality-record-list">
                  {(data.rules || []).map((r: Row) => (
                    <article key={r.id}>
                      <div>
                        <strong>{r.name}</strong>
                        <small>
                          {r.trigger_key} · v{r.version} · {r.is_active ? 'Activa' : 'Pausada'}
                        </small>
                        <small>Acciones: {JSON.stringify(r.actions)}</small>
                      </div>
                      {may('logistics_automation.manage') && (
                        <button
                          className="action-btn"
                          onClick={() =>
                            void act(`/api/logistics/control/rules/${r.id}`, 'PATCH', {
                              is_active: !r.is_active,
                            })
                          }
                        >
                          {r.is_active ? 'Pausar' : 'Activar'}
                        </button>
                      )}
                    </article>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
