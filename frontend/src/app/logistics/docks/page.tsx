'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2, Plus, RefreshCw, Truck } from 'lucide-react';
import Navbar from '../../../components/Navbar';
import LogisticsModuleNav from '../../../components/LogisticsModuleNav';
import { useAuth } from '../../../components/AuthProvider';
type Row = Record<string, any>;
const labels: Record<string, string> = {
  scheduled: 'Programada',
  arrived: 'Llegó',
  unloading: 'En atención',
  completed: 'Completada',
  cancelled: 'Cancelada',
  no_show: 'No se presentó',
};
export default function LogisticsDocksPage() {
  const { token, user } = useAuth();
  const [data, setData] = useState<Row>({
    docks: [],
    appointments: [],
    warehouses: [],
    sources: {},
    suppliers: [],
  });
  const [sourceType, setSourceType] = useState('other');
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
      setData(await api('/api/logistics/docks/context'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar la agenda.');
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
    const f = new FormData(e.currentTarget);
    try {
      setBusy(true);
      setError('');
      await api(path, 'POST', transform ? transform(f) : Object.fromEntries(f.entries()));
      e.currentTarget.reset();
      setNotice('Guardado correctamente.');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  };
  const act = async (id: string, status: string) => {
    try {
      setBusy(true);
      setError('');
      await api(`/api/logistics/docks/appointments/${id}/status`, 'PATCH', { status });
      setNotice('Estado actualizado.');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo actualizar.');
    } finally {
      setBusy(false);
    }
  };
  const can =
    user?.role === 'admin' || Boolean(user?.permissions?.includes('logistics_docks.manage'));
  const docks = data.docks || [],
    appointments = data.appointments || [],
    warehouses = data.warehouses || [];
  const filtered = appointments.filter((a: Row) =>
    JSON.stringify(a).toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <div className="logistics-layout quality-costs-page">
      <Navbar />
      <main className="logistics-content">
        <div className="container">
          <header className="quality-costs-header">
            <div>
              <p className="eyebrow">LOGÍSTICA · AGENDA DE RECEPCIÓN Y DESPACHO</p>
              <h1>Citas y muelles</h1>
              <p>Reserva ventanas, controla capacidad y registra llegada, atención y salida.</p>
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
          <section className="quality-kpis">
            <article>
              <span>Muelles habilitados</span>
              <strong>{docks.length}</strong>
              <small>por bodega</small>
            </article>
            <article>
              <span>Citas del periodo</span>
              <strong>{appointments.length}</strong>
              <small>agenda cargada</small>
            </article>
            <article>
              <span>En atención</span>
              <strong>
                {
                  appointments.filter((a: Row) => ['arrived', 'unloading'].includes(a.status))
                    .length
                }
              </strong>
              <small>vehículos en sitio</small>
            </article>
            <article>
              <span>Sin presentación</span>
              <strong>{appointments.filter((a: Row) => a.status === 'no_show').length}</strong>
              <small>requieren seguimiento</small>
            </article>
          </section>
          <section className="quality-work-grid">
            <article className="storage-panel">
              <header className="quality-panel-heading">
                <span className="quality-icon">
                  <Truck size={17} />
                </span>
                <div>
                  <h2>Registrar muelle</h2>
                  <p>Define a qué bodega pertenece y qué operaciones puede atender.</p>
                </div>
              </header>
              {can && (
                <form
                  className="quality-form-grid"
                  onSubmit={(e) => void submit(e, '/api/logistics/docks')}
                >
                  <label>
                    Bodega
                    <select name="warehouse_id" required defaultValue="">
                      <option value="" disabled>
                        Seleccionar bodega
                      </option>
                      {warehouses.map((w: Row) => (
                        <option key={w.id} value={w.id}>
                          {w.code} · {w.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Código
                    <input name="code" required placeholder="M-01" />
                  </label>
                  <label>
                    Nombre
                    <input name="name" required placeholder="Muelle norte" />
                  </label>
                  <label>
                    Tipo
                    <select name="direction">
                      <option value="both">Recepción y despacho</option>
                      <option value="inbound">Solo recepción</option>
                      <option value="outbound">Solo despacho</option>
                    </select>
                  </label>
                  <label>
                    Vehículos simultáneos
                    <input name="capacity_vehicles" type="number" min="1" defaultValue="1" />
                  </label>
                  <button className="quality-primary" disabled={busy}>
                    <Plus size={15} />
                    Crear muelle
                  </button>
                </form>
              )}
            </article>
            <article className="storage-panel">
              <header className="quality-panel-heading">
                <span className="quality-icon cold">
                  <CalendarClock size={17} />
                </span>
                <div>
                  <h2>Agendar ventana</h2>
                  <p>El sistema bloquea solapamientos cuando el muelle llega a su capacidad.</p>
                </div>
              </header>
              {can && (
                <form
                  className="quality-form-grid"
                  onSubmit={(e) =>
                    void submit(e, '/api/logistics/docks/appointments', (f) => ({
                      dock_id: f.get('dock_id'),
                      direction: f.get('direction'),
                      source_type: f.get('source_type'),
                      source_id: f.get('source_id') || null,
                      supplier_id: f.get('supplier_id') || null,
                      carrier_name: f.get('carrier_name'),
                      vehicle_plate: f.get('vehicle_plate'),
                      driver_name: f.get('driver_name'),
                      starts_at: new Date(String(f.get('starts_at'))).toISOString(),
                      ends_at: new Date(String(f.get('ends_at'))).toISOString(),
                      expected_pallets: Number(f.get('expected_pallets') || 0),
                      notes: f.get('notes'),
                    }))
                  }
                >
                  <label>
                    Muelle
                    <select name="dock_id" required defaultValue="">
                      <option value="" disabled>
                        Seleccionar muelle
                      </option>
                      {docks
                        .filter((d: Row) => d.is_active)
                        .map((d: Row) => (
                          <option key={d.id} value={d.id}>
                            {d.warehouse_name} · {d.code} · {d.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Operación
                    <select name="direction">
                      <option value="inbound">Recepción</option>
                      <option value="outbound">Despacho</option>
                    </select>
                  </label>
                  <label>
                    Tipo de documento
                    <select
                      name="source_type"
                      value={sourceType}
                      onChange={(e) => setSourceType(e.target.value)}
                    >
                      <option value="other">Otro</option>
                      <option value="purchase_order">Orden de compra</option>
                      <option value="import">Importación</option>
                      <option value="transfer">Transferencia</option>
                      <option value="dispatch">Despacho</option>
                    </select>
                  </label>
                  <label>
                    Documento de origen
                    <select name="source_id" defaultValue="" disabled={sourceType === 'other'}>
                      <option value="">Sin vincular</option>
                      {((data.sources || {})[sourceType] || []).map((s: Row) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                          {s.supplier_name ? ` · ${s.supplier_name}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Proveedor
                    <select name="supplier_id" defaultValue="">
                      <option value="">Sin asignar</option>
                      {(data.suppliers || []).map((s: Row) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Transportista
                    <input name="carrier_name" />
                  </label>
                  <label>
                    Placa
                    <input name="vehicle_plate" />
                  </label>
                  <label>
                    Conductor
                    <input name="driver_name" />
                  </label>
                  <label>
                    Inicio
                    <input name="starts_at" type="datetime-local" required />
                  </label>
                  <label>
                    Fin
                    <input name="ends_at" type="datetime-local" required />
                  </label>
                  <label>
                    Palets previstos
                    <input
                      name="expected_pallets"
                      type="number"
                      min="0"
                      step=".1"
                      defaultValue="0"
                    />
                  </label>
                  <label className="wide">
                    Notas
                    <input name="notes" />
                  </label>
                  <button className="quality-primary" disabled={busy}>
                    <CalendarClock size={15} />
                    Reservar ventana
                  </button>
                </form>
              )}
            </article>
          </section>
          <section className="storage-panel quality-list-panel">
            <header className="quality-panel-heading">
              <div>
                <h2>Agenda operativa</h2>
                <p>Los tiempos de espera se calculan con llegada, inicio de atención y salida.</p>
              </div>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar cita, proveedor, muelle o placa"
              />
            </header>
            <div className="quality-record-list">
              {filtered.map((a: Row) => (
                <article key={a.id}>
                  <div>
                    <strong>
                      {a.appointment_number} · {a.warehouse_name} / {a.dock_code} ·{' '}
                      {a.direction === 'inbound' ? 'Recepción' : 'Despacho'}
                    </strong>
                    <small>
                      {new Date(a.starts_at).toLocaleString('es-EC')} –{' '}
                      {new Date(a.ends_at).toLocaleTimeString('es-EC', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}{' '}
                      · {labels[a.status] || a.status}
                    </small>
                    <small>
                      {a.supplier_name || a.carrier_name || 'Proveedor/transportista pendiente'} ·{' '}
                      {a.vehicle_plate || 'Placa pendiente'} ·{' '}
                      {a.driver_name || 'Conductor pendiente'}
                    </small>
                    <small>
                      {a.expected_pallets} palets · {a.notes || 'Sin notas'}
                    </small>
                  </div>
                  {can && a.status === 'scheduled' && (
                    <div className="cost-record-actions">
                      <button
                        className="action-btn"
                        disabled={busy}
                        onClick={() => void act(a.id, 'arrived')}
                      >
                        Registrar llegada
                      </button>
                      <button
                        className="action-btn"
                        disabled={busy}
                        onClick={() => void act(a.id, 'no_show')}
                      >
                        No se presentó
                      </button>
                    </div>
                  )}
                  {can && a.status === 'arrived' && (
                    <button
                      className="action-btn"
                      disabled={busy}
                      onClick={() => void act(a.id, 'unloading')}
                    >
                      Iniciar atención
                    </button>
                  )}
                  {can && a.status === 'unloading' && (
                    <button
                      className="action-btn"
                      disabled={busy}
                      onClick={() => void act(a.id, 'completed')}
                    >
                      Cerrar atención
                    </button>
                  )}
                </article>
              ))}
              {!filtered.length && (
                <p className="quality-empty">
                  No hay citas para mostrar. Registra los muelles y reserva una ventana.
                </p>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
