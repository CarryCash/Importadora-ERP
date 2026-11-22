'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  ClipboardCheck,
  Plus,
  RefreshCw,
  ShieldCheck,
  Thermometer,
  X,
} from 'lucide-react';
import { useAuth } from '../../../components/AuthProvider';
import Navbar from '../../../components/Navbar';
import LogisticsModuleNav from '../../../components/LogisticsModuleNav';

type Row = Record<string, any>;
const statusLabels: Record<string, string> = {
  pending: 'Pendiente de liberación',
  quarantine: 'En cuarentena',
  released: 'Liberado',
  rejected: 'Rechazado',
  open: 'Abierto',
  corrective_action: 'Acción correctiva',
  closed: 'Cerrado',
};
export default function LogisticsQualityPage() {
  const { token } = useAuth();
  // Instante fijado al montar la página para calcular los lotes próximos a vencer.
  const [now] = useState(() => Date.now());
  const [data, setData] = useState<Row>({
    plans: [],
    inspections: [],
    readings: [],
    incidents: [],
    stock: [],
    receipts: [],
  });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPlan, setShowPlan] = useState(false);
  const api = useCallback(
    async (path: string, method = 'GET', body?: any) => {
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
      setData(await api('/api/logistics/quality/context'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron cargar los controles.');
    }
  }, [api, token]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const submit = async (
    e: FormEvent<HTMLFormElement>,
    path: string,
    transform?: (f: FormData) => any,
  ) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      setBusy(true);
      setError('');
      await api(path, 'POST', transform ? transform(f) : Object.fromEntries(f.entries()));
      setNotice('Registro guardado.');
      setTimeout(() => setNotice(''), 3000);
      e.currentTarget.reset();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  };
  const action = async (path: string, method = 'PATCH', body: any = {}) => {
    try {
      setBusy(true);
      setError('');
      await api(path, method, body);
      setNotice('Cambios guardados.');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar la acción.');
    } finally {
      setBusy(false);
    }
  };
  const stock = data.stock || [],
    receipts = data.receipts || [],
    plans = data.plans || [],
    inspections = data.inspections || [],
    readings = data.readings || [],
    incidents = data.incidents || [];
  const expiring = stock.filter(
    (s: Row) => s.expiration_date && new Date(s.expiration_date).getTime() < now + 30 * 86400000,
  );
  return (
    <div className="logistics-layout quality-costs-page">
      <Navbar />
      <main className="logistics-content">
        <div className="container">
          <header className="quality-costs-header">
            <div>
              <p className="eyebrow">LOGÍSTICA · CALIDAD Y PRODUCTOS ESPECIALES</p>
              <h1>Control de calidad</h1>
              <p>Inspección, cadena de frío, cuarentena y tratamiento de incidentes.</p>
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
              <BadgeCheck size={15} />
              {notice}
            </div>
          )}
          <section className="quality-kpis">
            <article>
              <span>Inspecciones</span>
              <strong>{inspections.length}</strong>
              <small>muestras registradas</small>
            </article>
            <article>
              <span>En cuarentena</span>
              <strong>{inspections.filter((i: Row) => i.status === 'quarantine').length}</strong>
              <small>pendientes de resolución</small>
            </article>
            <article>
              <span>Excursiones térmicas</span>
              <strong>{readings.filter((r: Row) => r.excursion).length}</strong>
              <small>requieren revisión</small>
            </article>
            <article>
              <span>Vencimiento ≤ 30 días</span>
              <strong>{expiring.length}</strong>
              <small>lotes próximos o vencidos</small>
            </article>
          </section>
          <section className="quality-work-grid">
            <article className="storage-panel">
              <header className="quality-panel-heading">
                <span className="quality-icon">
                  <ClipboardCheck size={17} />
                </span>
                <div>
                  <h2>Inspección</h2>
                  <p>Inspecciona una recepción entrante o una existencia y registra la muestra.</p>
                </div>
              </header>
              <form
                className="quality-form-grid"
                onSubmit={(e) =>
                  void submit(e, '/api/logistics/quality/inspections', (f) => {
                    const ref = String(f.get('source_ref') || '');
                    return {
                      ...(ref.startsWith('receipt:')
                        ? { source_type: 'receipt', source_id: ref.slice(8) }
                        : { source_type: 'inventory', inventory_id: ref || null }),
                      plan_id: f.get('plan_id') || null,
                      stage: f.get('stage'),
                      sample_size: Number(f.get('sample_size') || 1),
                      accepted_quantity: Number(f.get('accepted_quantity') || 0),
                      rejected_quantity: Number(f.get('rejected_quantity') || 0),
                      notes: f.get('notes'),
                    };
                  })
                }
              >
                <label>
                  Existencia o línea de recepción
                  <select name="source_ref">
                    <option value="">Sin existencia vinculada</option>
                    <optgroup label="Recepciones abiertas">
                      {receipts.map((r: Row) => (
                        <option
                          key={`r-${r.receipt_item_id}`}
                          value={`receipt:${r.receipt_item_id}`}
                        >
                          {r.receipt_number} · {r.product_name} · {r.batch_number || 'sin lote'}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Inventario actual">
                      {stock.map((s: Row) => (
                        <option key={`i-${s.inventory_id}`} value={s.inventory_id}>
                          {s.sku} · {s.batch_number} · {s.warehouse_name} · {s.quantity} u.
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>
                <label>
                  Plan
                  <select name="plan_id">
                    <option value="">Sin plan predefinido</option>
                    {plans.map((p: Row) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Etapa
                  <select name="stage">
                    <option value="incoming">Entrada</option>
                    <option value="storage">Almacenamiento</option>
                    <option value="outgoing">Salida</option>
                  </select>
                </label>
                <label>
                  Muestra
                  <input name="sample_size" type="number" min="1" defaultValue="1" />
                </label>
                <label>
                  Aceptadas
                  <input name="accepted_quantity" type="number" min="0" defaultValue="0" />
                </label>
                <label>
                  Rechazadas
                  <input name="rejected_quantity" type="number" min="0" defaultValue="0" />
                </label>
                <label className="wide">
                  Notas de inspección
                  <input name="notes" placeholder="Criterio, resultado, observación" />
                </label>
                <button className="quality-primary" disabled={busy}>
                  <ClipboardCheck size={15} />
                  Registrar inspección
                </button>
              </form>
            </article>
            <article className="storage-panel">
              <header className="quality-panel-heading">
                <span className="quality-icon cold">
                  <Thermometer size={17} />
                </span>
                <div>
                  <h2>Cadena de frío</h2>
                  <p>Registra temperatura y genera alerta al salir del rango.</p>
                </div>
              </header>
              <form
                className="quality-form-grid"
                onSubmit={(e) =>
                  void submit(e, '/api/logistics/quality/temperatures', (f) => ({
                    batch_id: f.get('batch_id') || null,
                    source_type: 'inventory',
                    temperature: Number(f.get('temperature')),
                    min_allowed: Number(f.get('min_allowed')),
                    max_allowed: Number(f.get('max_allowed')),
                    location: f.get('location'),
                    notes: f.get('notes'),
                  }))
                }
              >
                <label>
                  Lote
                  <select name="batch_id">
                    <option value="">Seleccionar lote</option>
                    {stock.map((s: Row) => (
                      <option key={s.inventory_id} value={s.batch_id}>
                        {s.sku} · {s.batch_number} · {s.warehouse_name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Temperatura °C
                  <input name="temperature" type="number" step="0.1" required />
                </label>
                <label>
                  Mínima permitida °C
                  <input name="min_allowed" type="number" step="0.1" required />
                </label>
                <label>
                  Máxima permitida °C
                  <input name="max_allowed" type="number" step="0.1" required />
                </label>
                <label className="wide">
                  Ubicación / equipo
                  <input name="location" placeholder="Cámara, sensor o bodega" />
                </label>
                <label className="wide">
                  Notas
                  <input name="notes" placeholder="Lectura manual o detalle del sensor" />
                </label>
                <button className="quality-primary" disabled={busy}>
                  <Thermometer size={15} />
                  Guardar lectura
                </button>
              </form>
              <div className="quality-record-list quality-temp-list">
                {readings.slice(0, 5).map((r: Row) => (
                  <article key={r.id} className={r.excursion ? 'temperature-excursion' : ''}>
                    <div>
                      <strong>{r.product_name || r.batch_number || 'Lectura'}</strong>
                      <small>
                        {new Date(r.measured_at).toLocaleString('es-EC')} ·{' '}
                        {r.location || 'Ubicación no indicada'}
                      </small>
                    </div>
                    <span>{Number(r.temperature).toFixed(1)}°C</span>
                    {r.excursion && (
                      <span className="quality-status quarantine">Fuera de rango</span>
                    )}
                  </article>
                ))}
              </div>
            </article>
          </section>
          <section className="storage-panel quality-list-panel">
            <header className="quality-panel-heading">
              <span className="quality-icon">
                <ShieldCheck size={17} />
              </span>
              <div>
                <h2>Planes de muestreo</h2>
                <p>Criterios y límites de aceptación por sector, producto o categoría.</p>
              </div>
              <button className="action-btn" onClick={() => setShowPlan((v) => !v)}>
                {showPlan ? <X size={15} /> : <Plus size={15} />}{' '}
                {showPlan ? 'Cerrar' : 'Nuevo plan'}
              </button>
            </header>
            {showPlan && (
              <form
                className="quality-form-grid quality-plan-form"
                onSubmit={(e) => {
                  void submit(e, '/api/logistics/quality/plans', (f) => ({
                    name: f.get('name'),
                    sector: f.get('sector'),
                    product_category: f.get('product_category') || null,
                    sample_size: Number(f.get('sample_size') || 1),
                    acceptance_limit: Number(f.get('acceptance_limit') || 0),
                    criteria: String(f.get('criteria') || '')
                      .split(',')
                      .map((x) => x.trim())
                      .filter(Boolean),
                    requires_temperature: f.get('requires_temperature') === 'on',
                    min_temperature:
                      f.get('min_temperature') === '' ? null : Number(f.get('min_temperature')),
                    max_temperature:
                      f.get('max_temperature') === '' ? null : Number(f.get('max_temperature')),
                    hazardous_class: f.get('hazardous_class') || null,
                  }));
                  setShowPlan(false);
                }}
              >
                <label>
                  Nombre
                  <input required name="name" placeholder="Inspección de recepción general" />
                </label>
                <label>
                  Sector
                  <select name="sector">
                    <option value="general">General</option>
                    <option value="food">Alimentos</option>
                    <option value="pharmaceutical">Farmacéutico</option>
                    <option value="hazardous">Mercancía peligrosa</option>
                    <option value="other">Otro regulado</option>
                  </select>
                </label>
                <label>
                  Categoría
                  <input name="product_category" placeholder="Opcional" />
                </label>
                <label>
                  Tamaño de muestra
                  <input name="sample_size" type="number" min="1" defaultValue="5" />
                </label>
                <label>
                  Rechazos permitidos
                  <input name="acceptance_limit" type="number" min="0" defaultValue="0" />
                </label>
                <label>
                  Criterios separados por coma
                  <input name="criteria" placeholder="Empaque íntegro, etiqueta legible" />
                </label>
                <label>
                  Clase peligrosa
                  <input name="hazardous_class" placeholder="Opcional" />
                </label>
                <label>
                  Temperatura mínima
                  <input name="min_temperature" type="number" step=".1" />
                </label>
                <label>
                  Temperatura máxima
                  <input name="max_temperature" type="number" step=".1" />
                </label>
                <label className="quality-check">
                  <input name="requires_temperature" type="checkbox" />
                  Requiere cadena de frío
                </label>
                <button className="quality-primary" disabled={busy}>
                  Guardar plan
                </button>
              </form>
            )}
            {!plans.length ? (
              <p className="quality-empty">
                Aún no hay planes configurados. Puedes registrar inspecciones sin plan.
              </p>
            ) : (
              <div className="quality-plan-list">
                {plans.map((p: Row) => (
                  <article key={p.id}>
                    <strong>{p.name}</strong>
                    <span>
                      {p.sector} · muestra {p.sample_size} · rechazo permitido {p.acceptance_limit}
                    </span>
                    <small>
                      {p.requires_temperature
                        ? `Rango ${p.min_temperature ?? '—'}° a ${p.max_temperature ?? '—'}°C`
                        : 'Sin requisito de temperatura'}
                    </small>
                  </article>
                ))}
              </div>
            )}
          </section>
          {expiring.length > 0 && (
            <section className="storage-panel quality-expiry-panel">
              <header className="quality-panel-heading">
                <span className="quality-icon">
                  <AlertTriangle size={17} />
                </span>
                <div>
                  <h2>Vencimientos próximos</h2>
                  <p>Lotes vencidos o con vencimiento dentro de los próximos 30 días.</p>
                </div>
              </header>
              <div className="quality-record-list">
                {expiring.map((s: Row) => (
                  <article key={s.inventory_id}>
                    <div>
                      <strong>
                        {s.product_name} · {s.batch_number}
                      </strong>
                      <small>
                        {s.warehouse_name} · {s.quantity} unidades ·{' '}
                        {s.is_hazardous
                          ? `Mercancía peligrosa ${s.hazard_class || ''}`
                          : 'Producto regular'}
                      </small>
                    </div>
                    <span
                      className={`quality-status ${new Date(s.expiration_date) < new Date() ? 'quarantine' : 'pending'}`}
                    >
                      {new Date(s.expiration_date).toLocaleDateString('es-EC')}
                    </span>
                  </article>
                ))}
              </div>
            </section>
          )}
          <section className="quality-lower-grid">
            <article className="storage-panel">
              <header className="quality-panel-heading">
                <div>
                  <h2>Inspecciones recientes</h2>
                  <p>La liberación de cuarentena requiere permiso autorizado.</p>
                </div>
              </header>
              <div className="quality-record-list">
                {!inspections.length ? (
                  <p className="quality-empty">Sin inspecciones registradas.</p>
                ) : (
                  inspections.map((i: Row) => (
                    <article key={i.id}>
                      <div>
                        <strong>
                          {i.inspection_number} · {i.product_name || 'Producto sin vincular'}
                        </strong>
                        <small>
                          {i.batch_number || 'Lote pendiente'} · {i.stage} · {i.sample_size}{' '}
                          unidades de muestra
                        </small>
                      </div>
                      <span className={`quality-status ${i.status}`}>
                        {statusLabels[i.status] || i.status}
                      </span>
                      {i.status === 'quarantine' && (
                        <button
                          className="quality-primary small"
                          disabled={busy}
                          onClick={() =>
                            void action(
                              `/api/logistics/quality/inspections/${i.id}/release`,
                              'PATCH',
                              { notes: 'Liberado tras revisión autorizada' },
                            )
                          }
                        >
                          Liberar
                        </button>
                      )}
                    </article>
                  ))
                )}
              </div>
            </article>
            <article className="storage-panel">
              <header className="quality-panel-heading">
                <div>
                  <h2>Incidentes y acciones correctivas</h2>
                  <p>Excursiones térmicas e incidentes de producto se registran aquí.</p>
                </div>
              </header>
              <form
                className="quality-inline-form quality-incident-form"
                onSubmit={(e) => void submit(e, '/api/logistics/quality/incidents')}
              >
                <select name="incident_type">
                  <option value="other">Otro incidente</option>
                  <option value="damage">Daño</option>
                  <option value="contamination">Contaminación</option>
                  <option value="expiry">Vencimiento</option>
                  <option value="hazardous">Mercancía peligrosa</option>
                  <option value="shortage">Faltante</option>
                </select>
                <select name="severity">
                  <option value="medium">Severidad media</option>
                  <option value="low">Baja</option>
                  <option value="high">Alta</option>
                  <option value="critical">Crítica</option>
                </select>
                <input name="description" required placeholder="Describe el incidente" />
                <input name="corrective_action" placeholder="Acción correctiva propuesta" />
                <input name="owner_name" placeholder="Responsable" />
                <input name="due_date" type="date" aria-label="Fecha límite" />
                <button className="quality-primary" disabled={busy}>
                  <Plus size={14} />
                  Registrar
                </button>
              </form>
              <div className="quality-record-list">
                {incidents.slice(0, 8).map((i: Row) => (
                  <article key={i.id}>
                    <div>
                      <strong>{i.description}</strong>
                      <small>
                        {i.incident_type} · {i.severity} · {statusLabels[i.status]}
                        {i.owner_name ? ` · ${i.owner_name}` : ''}
                        {i.due_date
                          ? ` · vence ${new Date(i.due_date).toLocaleDateString('es-EC')}`
                          : ''}
                      </small>
                      {i.corrective_action && <small>Acción: {i.corrective_action}</small>}
                    </div>
                    {i.status !== 'closed' && (
                      <button
                        className="action-btn"
                        disabled={busy}
                        onClick={() =>
                          void action(`/api/logistics/quality/incidents/${i.id}/close`, 'PATCH', {
                            corrective_action: i.corrective_action || 'Revisión completada',
                          })
                        }
                      >
                        Cerrar
                      </button>
                    )}
                  </article>
                ))}
              </div>
            </article>
          </section>
        </div>
      </main>
    </div>
  );
}
