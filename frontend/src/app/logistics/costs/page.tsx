'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BadgeDollarSign,
  CheckCircle2,
  FileCheck2,
  Plus,
  RefreshCw,
  Scale,
  Truck,
} from 'lucide-react';
import { useAuth } from '../../../components/AuthProvider';
import Navbar from '../../../components/Navbar';
import LogisticsModuleNav from '../../../components/LogisticsModuleNav';
import { getIdempotencyRequest } from '../../../lib/idempotency';

type Row = Record<string, any>;
const stages: Record<string, string> = {
  receipt: 'Recepción',
  picking: 'Preparación',
  storage: 'Almacenamiento',
  delivery: 'Entrega',
  trip: 'Viaje',
  import: 'Importación',
  export: 'Exportación',
  order: 'Pedido',
  other: 'Operación',
};
const statuses: Record<string, string> = {
  pending: 'Pendiente',
  pending_approval: 'Requiere autorización',
  approved: 'Aprobado',
  reconciled: 'Conciliado con Finanzas',
  cancelled: 'Cancelado',
};
export default function LogisticsCostsPage() {
  const { token, user } = useAuth();
  const [data, setData] = useState<Row>({
    costs: [],
    centers: [],
    tariffs: [],
    carriers: [],
    imports: [],
  });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const api = useCallback(
    async (path: string, method = 'GET', body?: any) => {
      const serialized = body ? JSON.stringify(body) : undefined;
      const idem = getIdempotencyRequest(path, method, serialized);
      const r = await fetch(path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(idem ? { 'Idempotency-Key': idem.key } : {}),
        },
        ...(serialized ? { body: serialized } : {}),
      });
      const x = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(x.message || 'No se pudo completar la operación.');
      idem?.complete();
      return x;
    },
    [token],
  );
  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      setError('');
      setData(await api('/api/logistics/costs/context'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron cargar los costos.');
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
  const action = async (path: string, method = 'POST', body: any = {}) => {
    try {
      setBusy(true);
      setError('');
      await api(path, method, body);
      setNotice('Operación completada.');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar la operación.');
    } finally {
      setBusy(false);
    }
  };
  const can = (permission: string) =>
    user?.role === 'admin' || Boolean(user?.permissions?.includes(permission));
  const costs = data.costs || [],
    centers = data.centers || [],
    tariffs = data.tariffs || [],
    carriers = data.carriers || [],
    imports = data.imports || [];
  const estimated = costs.reduce((n: number, c: Row) => n + Number(c.estimated_amount || 0), 0),
    actual = costs.reduce((n: number, c: Row) => n + Number(c.actual_amount || 0), 0);
  return (
    <div className="logistics-layout quality-costs-page">
      <Navbar />
      <main className="logistics-content">
        <div className="container">
          <header className="quality-costs-header">
            <div>
              <p className="eyebrow">LOGÍSTICA · FINANZAS OPERATIVAS</p>
              <h1>Costos y liquidaciones</h1>
              <p>
                Presupuestos y gastos reales por operación, tarifas, centros de costo y
                conciliación.
              </p>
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
              <span>Presupuestado</span>
              <strong>${estimated.toFixed(2)}</strong>
              <small>total de operaciones</small>
            </article>
            <article>
              <span>Real registrado</span>
              <strong>${actual.toFixed(2)}</strong>
              <small>gastos informados</small>
            </article>
            <article>
              <span>Por aprobar</span>
              <strong>{costs.filter((c: Row) => c.ap_status === 'pending_approval').length}</strong>
              <small>sobrecostos &gt; 10%</small>
            </article>
            <article>
              <span>Por conciliar</span>
              <strong>
                {costs.filter((c: Row) => ['pending', 'approved'].includes(c.ap_status)).length}
              </strong>
              <small>pendientes de Finanzas</small>
            </article>
          </section>
          <section className="cost-entry-grid">
            <article className="storage-panel">
              <header className="quality-panel-heading">
                <span className="quality-icon">
                  <BadgeDollarSign size={17} />
                </span>
                <div>
                  <h2>Registrar presupuesto o gasto</h2>
                  <p>Asocia el costo a una etapa, pedido, viaje o embarque.</p>
                </div>
              </header>
              <form
                className="quality-form-grid"
                onSubmit={(e) =>
                  void submit(e, '/api/logistics/costs', (f) => ({
                    source_type: f.get('source_type'),
                    stage: f.get('stage'),
                    description: f.get('description'),
                    source_id: f.get('source_id') || null,
                    carrier_id: f.get('carrier_id') || null,
                    tariff_id: f.get('tariff_id') || null,
                    cost_center_id: f.get('cost_center_id') || null,
                    estimated_amount: Number(f.get('estimated_amount') || 0),
                    actual_amount: Number(f.get('actual_amount') || 0),
                    vendor_invoice_number: f.get('vendor_invoice_number') || null,
                    vendor_invoice_date: f.get('vendor_invoice_date') || null,
                    notes: f.get('notes'),
                  }))
                }
              >
                <label>
                  Etapa
                  <select name="source_type">
                    {Object.entries(stages).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Referencia de operación (ID opcional)
                  <input name="source_id" placeholder="Pedido / viaje / embarque" />
                </label>
                <label>
                  Concepto
                  <input
                    required
                    name="description"
                    placeholder="Flete, recepción, almacenamiento…"
                  />
                </label>
                <label>
                  Centro de costo
                  <select name="cost_center_id">
                    <option value="">Sin centro asignado</option>
                    {centers.map((c: Row) => (
                      <option key={c.id} value={c.id}>
                        {c.code} · {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Transportista
                  <select name="carrier_id">
                    <option value="">Sin asignar</option>
                    {carriers.map((c: Row) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Tarifa contractual
                  <select name="tariff_id">
                    <option value="">Sin tarifa</option>
                    {tariffs.map((t: Row) => (
                      <option key={t.id} value={t.id}>
                        {t.name} · {t.carrier_name || 'General'}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Estimado (USD)
                  <input
                    name="estimated_amount"
                    type="number"
                    min="0"
                    step=".01"
                    defaultValue="0"
                  />
                </label>
                <label>
                  Real (USD)
                  <input name="actual_amount" type="number" min="0" step=".01" defaultValue="0" />
                </label>
                <label>
                  Número de factura
                  <input name="vendor_invoice_number" />
                </label>
                <label>
                  Fecha factura
                  <input name="vendor_invoice_date" type="date" />
                </label>
                <label className="wide">
                  Notas
                  <input name="notes" placeholder="Alcance y respaldo" />
                </label>
                {can('logistics_costs.manage') && (
                  <button className="quality-primary" disabled={busy}>
                    <Plus size={15} />
                    Guardar costo
                  </button>
                )}
              </form>
            </article>
            <div className="cost-side-stack">
              <article className="storage-panel">
                <header className="quality-panel-heading">
                  <span className="quality-icon">
                    <Scale size={17} />
                  </span>
                  <div>
                    <h2>Centros de costo</h2>
                    <p>Clasifica gastos por área operativa.</p>
                  </div>
                </header>
                <form
                  className="quality-inline-form cost-center-form"
                  onSubmit={(e) => void submit(e, '/api/logistics/costs/centers')}
                >
                  <input name="code" required placeholder="Código" />
                  <input name="name" required placeholder="Nombre del centro" />
                  <button className="quality-primary" disabled={busy}>
                    <Plus size={14} />
                    Crear
                  </button>
                </form>
                <div className="quality-chip-list">
                  {centers.map((c: Row) => (
                    <span key={c.id}>
                      {c.code} · {c.name}
                    </span>
                  ))}
                </div>
              </article>
              <article className="storage-panel">
                <header className="quality-panel-heading">
                  <span className="quality-icon">
                    <Truck size={17} />
                  </span>
                  <div>
                    <h2>Tarifas y contratos</h2>
                    <p>Vigencias y tarifas quedan en historial al actualizarse.</p>
                  </div>
                </header>
                <form
                  className="quality-form-grid tariff-form"
                  onSubmit={(e) =>
                    void submit(e, '/api/logistics/costs/tariffs', (f) => ({
                      name: f.get('name'),
                      carrier_id: f.get('carrier_id') || null,
                      contract_number: f.get('contract_number') || null,
                      service_type: f.get('service_type'),
                      zone: f.get('zone') || null,
                      effective_from: f.get('effective_from') || null,
                      effective_until: f.get('effective_until') || null,
                      base_amount: Number(f.get('base_amount') || 0),
                      per_km: Number(f.get('per_km') || 0),
                      per_kg: Number(f.get('per_kg') || 0),
                      per_package: Number(f.get('per_package') || 0),
                      minimum_amount: Number(f.get('minimum_amount') || 0),
                      contract_notes: f.get('contract_notes') || null,
                    }))
                  }
                >
                  <label>
                    Contrato / tarifa
                    <input required name="name" placeholder="Nombre de tarifa" />
                  </label>
                  <label>
                    Transportista
                    <select name="carrier_id">
                      <option value="">General</option>
                      {carriers.map((c: Row) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Número de contrato
                    <input name="contract_number" />
                  </label>
                  <label>
                    Servicio / zona
                    <input name="service_type" defaultValue="distribution" />
                    <input name="zone" placeholder="Zona" />
                  </label>
                  <label>
                    Vigencia desde
                    <input name="effective_from" type="date" />
                  </label>
                  <label>
                    Vigencia hasta
                    <input name="effective_until" type="date" />
                  </label>
                  <label>
                    Base / por km / por kg
                    <input name="base_amount" type="number" min="0" step=".01" placeholder="Base" />
                    <input name="per_km" type="number" min="0" step=".001" placeholder="Por km" />
                    <input name="per_kg" type="number" min="0" step=".001" placeholder="Por kg" />
                  </label>
                  <label>
                    Por bulto / mínimo
                    <input
                      name="per_package"
                      type="number"
                      min="0"
                      step=".01"
                      placeholder="Por bulto"
                    />
                    <input
                      name="minimum_amount"
                      type="number"
                      min="0"
                      step=".01"
                      placeholder="Mínimo"
                    />
                  </label>
                  <button className="quality-primary" disabled={busy}>
                    Guardar tarifa
                  </button>
                </form>
                <div className="quality-chip-list">
                  {tariffs.map((t: Row) => (
                    <span key={t.id}>
                      {t.name}
                      {t.contract_number ? ` · ${t.contract_number}` : ''} ·{' '}
                      {t.carrier_name || 'General'}
                    </span>
                  ))}
                </div>
              </article>
            </div>
          </section>
          <section className="storage-panel quality-list-panel">
            <header className="quality-panel-heading">
              <span className="quality-icon">
                <FileCheck2 size={17} />
              </span>
              <div>
                <h2>Gastos y conciliaciones</h2>
                <p>Factura pendiente, autorización de sobrecosto y asiento de gasto a Finanzas.</p>
              </div>
            </header>
            {!costs.length ? (
              <p className="quality-empty">Aún no hay costos registrados.</p>
            ) : (
              <div className="quality-record-list cost-record-list">
                {costs.map((c: Row) => (
                  <article key={c.id}>
                    <div className="cost-record-main">
                      <strong>
                        {c.cost_number} · {c.description}
                      </strong>
                      <small>
                        {stages[c.source_type] || c.source_type} ·{' '}
                        {c.cost_center_name || 'Sin centro'} ·{' '}
                        {c.carrier_name || 'Sin transportista'}
                      </small>
                      <small>
                        {c.vendor_invoice_number
                          ? `Factura ${c.vendor_invoice_number}`
                          : 'Factura pendiente'}{' '}
                        · Creado por {c.created_by_name || 'usuario'}
                      </small>
                    </div>
                    <div className="cost-record-values">
                      <span>
                        Estimado <b>${Number(c.estimated_amount).toFixed(2)}</b>
                      </span>
                      <span>
                        Real <b>${Number(c.actual_amount).toFixed(2)}</b>
                      </span>
                      <span className={`quality-status ${c.ap_status}`}>
                        {statuses[c.ap_status] || c.ap_status}
                      </span>
                    </div>
                    <div className="cost-record-actions">
                      {c.ap_status === 'pending_approval' && can('logistics_costs.approve') && (
                        <button
                          className="quality-primary small"
                          disabled={busy}
                          onClick={() =>
                            void action(`/api/logistics/costs/${c.id}/approve`, 'PATCH', {
                              notes: 'Sobrecosto autorizado',
                            })
                          }
                        >
                          Autorizar sobrecosto
                        </button>
                      )}
                      {['pending', 'approved'].includes(c.ap_status) &&
                        can('logistics_costs.reconcile') && (
                          <button
                            className="action-btn"
                            disabled={busy}
                            onClick={() => void action(`/api/logistics/costs/${c.id}/reconcile`)}
                          >
                            <CheckCircle2 size={14} />
                            Conciliar en Finanzas
                          </button>
                        )}
                      {c.source_type === 'import' &&
                        !c.allocation_import_id &&
                        can('logistics_costs.manage') && (
                          <form
                            className="cost-allocation-form"
                            onSubmit={(e) =>
                              void submit(
                                e,
                                `/api/logistics/costs/${c.id}/allocate-import`,
                                (f) => ({ import_id: f.get('import_id'), policy: f.get('policy') }),
                              )
                            }
                          >
                            <select name="import_id" required defaultValue="">
                              <option value="" disabled>
                                Importación
                              </option>
                              {imports.map((i: Row) => (
                                <option key={i.id} value={i.id}>
                                  {i.bl_number || i.id.slice(0, 8)} · {i.supplier_name}
                                </option>
                              ))}
                            </select>
                            <select name="policy">
                              <option value="value">Por valor</option>
                              <option value="quantity">Por unidades</option>
                              <option value="weight">Por peso</option>
                              <option value="equal">Partes iguales</option>
                            </select>
                            <button className="action-btn" disabled={busy}>
                              Prorratear
                            </button>
                          </form>
                        )}
                      {c.allocation_import_id && (
                        <small>Distribuido por {c.allocation_policy} en importación</small>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
