'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../components/AuthProvider';
import Navbar from '../../components/Navbar';
import LogisticsModuleNav from '../../components/LogisticsModuleNav';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  CalendarDays,
  FilePlus2,
  PackagePlus,
  Plus,
  RefreshCw,
  Search,
  Ship,
  Wallet,
} from 'lucide-react';

type Row = Record<string, any>;
type ActionKind = 'events' | 'costs' | 'documents' | 'packages';
const labels: Record<string, string> = {
  planned: 'Planificado',
  booked: 'Reservado',
  in_transit: 'En tránsito',
  at_port: 'En puerto',
  customs: 'Aduana',
  released: 'Liberado',
  delivered: 'Entregado',
  incident: 'Incidencia',
  cancelled: 'Cancelado',
  requested: 'Solicitado',
  scheduled: 'Programado',
  ready: 'Listo',
  picked_up: 'Retirado',
  departed: 'Salió',
};

export default function ExpeditionsPage({ direction }: { direction: 'import' | 'export' }) {
  const { token, isLoading } = useAuth();
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>([]);
  const [imports, setImports] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [show, setShow] = useState(false);
  const [query, setQuery] = useState('');
  const [actionDialog, setActionDialog] = useState<{ kind: ActionKind; id: string } | null>(null);
  const importing = direction === 'import';
  const endpoint = importing
    ? '/api/logistics/import-expeditions'
    : '/api/logistics/export-shipments';
  const api = useCallback(
    async (url: string, method = 'GET', body?: any) => {
      const r = await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = await r.json().catch(() => ({}));
      if (r.status === 401) {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.location.assign('/login');
        throw new Error('Tu sesión venció. Inicia sesión nuevamente.');
      }
      if (!r.ok) throw new Error(data.message || 'No se pudo completar la operación.');
      return data;
    },
    [token],
  );
  useEffect(() => {
    if (!isLoading && !token) router.replace('/login');
  }, [isLoading, token, router]);
  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      setError('');
      const [data, base] = await Promise.all([
        api(endpoint),
        importing ? api('/api/logistics/import-expeditions/sources') : Promise.resolve([]),
      ]);
      setRows(data);
      setImports(base);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error de conexión');
    }
  }, [api, endpoint, importing, token]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const post = async (url: string, body: any) => {
    try {
      setBusy(true);
      await api(url, 'POST', body);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  };
  const setStatus = async (id: string, status: string) => {
    try {
      setBusy(true);
      await api(`${endpoint}/${id}`, 'PATCH', { status });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo actualizar el estado.');
    } finally {
      setBusy(false);
    }
  };
  const submitAction = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!actionDialog) return;
    const values = new FormData(e.currentTarget);
    const text = (key: string) => String(values.get(key) || '').trim();
    let body: any = {};
    if (actionDialog.kind === 'events') {
      const title = text('title');
      body = {
        title,
        description: text('description'),
        location: text('location'),
        event_type: values.get('is_incident') === 'on' ? 'incident' : 'milestone',
        is_incident: values.get('is_incident') === 'on',
      };
    }
    if (actionDialog.kind === 'costs') {
      const reference = text('finance_reference');
      body = {
        description: text('description'),
        category: text('category'),
        estimated_amount: Number(values.get('estimated_amount') || 0),
        actual_amount: Number(values.get('actual_amount') || 0),
        finance_reference: reference,
        finance_allocated: Boolean(reference),
      };
    }
    if (actionDialog.kind === 'documents')
      body = {
        document_type: text('document_type'),
        document_number: text('document_number'),
        file_name: text('file_name'),
        file_url: text('file_url'),
        notes: text('notes'),
      };
    if (actionDialog.kind === 'packages')
      body = {
        package_number: text('package_number'),
        package_type: text('package_type'),
        seal_number: text('seal_number'),
        weight_kg: Number(values.get('weight_kg') || 0),
        volume_m3: Number(values.get('volume_m3') || 0),
        cargo_reference: text('cargo_reference'),
      };
    const kind = actionDialog.kind;
    await post(`${endpoint}/${actionDialog.id}/${kind}`, body);
    setActionDialog(null);
  };
  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    if (importing) {
      const id = String(form.get('import_id'));
      const fields = [
        'mode',
        'foreign_supplier_name',
        'freight_forwarder',
        'customs_broker',
        'container_number',
        'seal_number',
        'cargo_type',
        'transport_document_type',
        'transport_document_number',
        'origin_port',
        'transshipment_ports',
        'destination_port',
        'etd',
        'eta',
        'temporary_depot',
        'domestic_carrier',
        'estimated_logistics_cost',
        'actual_logistics_cost',
        'notes',
      ];
      const body: any = {};
      fields.forEach((k) => {
        const v = form.get(k);
        if (v !== null && v !== '') body[k] = v;
      });
      await post(`/api/logistics/import-expeditions/${id}`, body);
    } else {
      const items = [
        {
          description: String(form.get('description') || 'Mercancía'),
          quantity: Number(form.get('quantity') || 1),
          packages: Number(form.get('packages') || 0),
          weight_kg: Number(form.get('weight_kg') || 0),
          volume_m3: Number(form.get('volume_m3') || 0),
          packaging: String(form.get('packaging') || ''),
        },
      ];
      const body: any = {};
      [
        'destination_country',
        'destination_address',
        'mode',
        'carrier',
        'freight_forwarder',
        'booking_reference',
        'origin_port',
        'destination_port',
        'cargo_cutoff',
        'planned_pickup',
        'etd',
        'eta',
        'notes',
      ].forEach((k) => {
        const v = form.get(k);
        if (v !== null && v !== '') body[k] = v;
      });
      body.items = items;
      await post(endpoint, body);
    }
    setShow(false);
  };
  const action = (label: string, icon: any, type: ActionKind, id: string) => (
    <button
      type="button"
      className="action-btn expedition-action"
      disabled={busy}
      onClick={() => setActionDialog({ kind: type, id })}
    >
      {icon}
      {label}
    </button>
  );
  const filteredRows = rows.filter((r) =>
    `${r.shipment_number || ''} ${r.bl_number || ''} ${r.tracking_number || ''} ${r.supplier_name || ''} ${r.destination_country || ''} ${r.container_number || ''}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  return (
    <div className="logistics-layout expedition-layout">
      <Navbar />
      <main className="logistics-content">
        <div className="container">
          <header className="page-header expedition-page-header">
            <div>
              <span className="eyebrow">
                {importing ? 'IMPORTACIONES · LOGÍSTICA' : 'LOGÍSTICA · EXPORTACIONES'}
              </span>
              <h1>{importing ? 'Expedientes de importación' : 'Expedientes de exportación'}</h1>
              <p>
                {importing
                  ? 'Consolida el seguimiento internacional de cada importación.'
                  : 'Programa despachos, coordina carga y sigue cada entrega al operador.'}
              </p>
            </div>
            <button className="primary-btn" onClick={() => setShow(true)}>
              <Plus size={16} />
              {importing ? 'Crear expediente' : 'Programar exportación'}
            </button>
          </header>
          {error && (
            <div className="error-banner">
              <AlertCircle size={16} />
              {error}
            </div>
          )}
          {show && (
            <form className="card expedition-form" onSubmit={(e) => void create(e)}>
              <div className="form-heading">
                <div>
                  <span className="eyebrow">NUEVO REGISTRO</span>
                  <h2>
                    {importing ? 'Expediente logístico de importación' : 'Solicitud de exportación'}
                  </h2>
                </div>
                <button type="button" className="action-btn" onClick={() => setShow(false)}>
                  Cancelar
                </button>
              </div>
              <div className="form-grid">
                {importing ? (
                  <>
                    <label>
                      Importación existente
                      <select required name="import_id">
                        <option value="">Seleccionar…</option>
                        {imports.map((i) => (
                          <option key={i.id} value={i.id}>
                            {i.bl_number || i.tracking_number || i.id.slice(0, 8)} ·{' '}
                            {i.supplier_name} · {i.country}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Medio
                      <select name="mode">
                        <option value="sea">Marítimo</option>
                        <option value="air">Aéreo</option>
                        <option value="land">Terrestre</option>
                        <option value="courier">Courier</option>
                      </select>
                    </label>
                    <label>
                      Proveedor extranjero
                      <input name="foreign_supplier_name" />
                    </label>
                    <label>
                      Agente de carga
                      <input name="freight_forwarder" />
                    </label>
                    <label>
                      Agente de aduana
                      <input name="customs_broker" />
                    </label>
                    <label>
                      Contenedor / sello
                      <input name="container_number" placeholder="Contenedor" />
                      <input name="seal_number" placeholder="Sello" />
                    </label>
                    <label>
                      Tipo de carga
                      <input name="cargo_type" placeholder="Consolidada / completa" />
                    </label>
                    <label>
                      Documento
                      <select name="transport_document_type">
                        <option value="bl">Bill of Lading</option>
                        <option value="awb">Air Waybill</option>
                        <option value="cmr">Carta de porte</option>
                        <option value="other">Otro</option>
                      </select>
                      <input name="transport_document_number" placeholder="Número"></input>
                    </label>
                    <label>
                      Origen / destino
                      <input name="origin_port" placeholder="Puerto/aeropuerto de origen" />
                      <input name="destination_port" placeholder="Destino" />
                    </label>
                    <label>
                      Transbordos
                      <input name="transshipment_ports" placeholder="Puntos intermedios" />
                    </label>
                    <label>
                      ETD / ETA
                      <input name="etd" type="date" />
                      <input name="eta" type="date" />
                    </label>
                    <label>
                      Depósito temporal
                      <input name="temporary_depot" placeholder="Depósito" />
                    </label>
                    <label>
                      Transporte nacional
                      <input name="domestic_carrier" placeholder="Transportista" />
                    </label>
                    <label>
                      Costos estimado / real USD
                      <input name="estimated_logistics_cost" type="number" min="0" step="0.01" />
                      <input name="actual_logistics_cost" type="number" min="0" step="0.01" />
                    </label>
                    <label>
                      Notas
                      <textarea name="notes" />
                    </label>
                  </>
                ) : (
                  <>
                    <label>
                      País de destino
                      <input required name="destination_country" />
                    </label>
                    <label>
                      Dirección de entrega
                      <input name="destination_address" />
                    </label>
                    <label>
                      Modo
                      <select name="mode">
                        <option value="sea">Marítimo</option>
                        <option value="air">Aéreo</option>
                        <option value="land">Terrestre</option>
                        <option value="courier">Courier</option>
                      </select>
                    </label>
                    <label>
                      Transportista / agente
                      <input name="carrier" placeholder="Transportista" />
                      <input name="freight_forwarder" placeholder="Agente de carga" />
                    </label>
                    <label>
                      Reserva / origen / destino
                      <input name="booking_reference" placeholder="Reserva" />
                      <input name="origin_port" placeholder="Origen" />
                      <input name="destination_port" placeholder="Destino" />
                    </label>
                    <label>
                      Fechas de corte, retiro, ETD, ETA
                      <input name="cargo_cutoff" type="date" />
                      <input name="planned_pickup" type="date" />
                      <input name="etd" type="date" />
                      <input name="eta" type="date" />
                    </label>
                    <label>
                      Mercancía / cantidad
                      <input required name="description" placeholder="Descripción" />
                      <input
                        required
                        name="quantity"
                        type="number"
                        min="0.001"
                        step="0.001"
                        defaultValue="1"
                      />
                    </label>
                    <label>
                      Bultos / peso kg / volumen m³
                      <input name="packages" type="number" min="0" placeholder="Bultos" />
                      <input
                        name="weight_kg"
                        type="number"
                        min="0"
                        step="0.001"
                        placeholder="Peso kg"
                      />
                      <input
                        name="volume_m3"
                        type="number"
                        min="0"
                        step="0.001"
                        placeholder="Volumen m³"
                      />
                    </label>
                    <label>
                      Empaque
                      <input name="packaging" placeholder="Cajas, pallets…" />
                    </label>
                    <label>
                      Notas
                      <textarea name="notes" />
                    </label>
                  </>
                )}
              </div>
              <button className="primary-btn" disabled={busy} type="submit">
                <FilePlus2 size={16} />
                Guardar expediente
              </button>
            </form>
          )}
          {actionDialog && (
            <div
              className="expedition-modal-backdrop"
              role="presentation"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setActionDialog(null);
              }}
            >
              <form className="card expedition-modal" onSubmit={(e) => void submitAction(e)}>
                <div className="form-heading">
                  <div>
                    <span className="eyebrow">
                      EXPEDIENTE · {importing ? 'IMPORTACIÓN' : 'EXPORTACIÓN'}
                    </span>
                    <h2>
                      {actionDialog.kind === 'events'
                        ? 'Registrar hito'
                        : actionDialog.kind === 'costs'
                          ? 'Registrar costo'
                          : actionDialog.kind === 'documents'
                            ? 'Agregar documento'
                            : 'Registrar bulto'}
                    </h2>
                  </div>
                  <button
                    type="button"
                    className="modal-close"
                    onClick={() => setActionDialog(null)}
                    aria-label="Cerrar"
                  >
                    ×
                  </button>
                </div>
                <div className="form-grid modal-fields">
                  {actionDialog.kind === 'events' && (
                    <>
                      <label>
                        Hito o incidencia
                        <input required name="title" placeholder="Llegada a puerto, transbordo…" />
                      </label>
                      <label>
                        Ubicación
                        <input name="location" placeholder="Puerto, depósito o ciudad" />
                      </label>
                      <label className="field-wide">
                        Detalle
                        <textarea name="description" placeholder="Notas de seguimiento" />
                      </label>
                      <label className="check-field">
                        <input name="is_incident" type="checkbox" />
                        Marcar como incidencia
                      </label>
                    </>
                  )}
                  {actionDialog.kind === 'costs' && (
                    <>
                      <label>
                        Concepto
                        <input
                          required
                          name="description"
                          placeholder="Flete, seguro, almacenaje…"
                        />
                      </label>
                      <label>
                        Categoría
                        <select name="category">
                          <option value="freight">Flete</option>
                          <option value="insurance">Seguro</option>
                          <option value="handling">Manipulación</option>
                          <option value="storage">Almacenaje</option>
                          <option value="domestic_transport">Transporte nacional</option>
                          <option value="customs">Aduana</option>
                          <option value="other">Otro</option>
                        </select>
                      </label>
                      <label>
                        Estimado (USD)
                        <input
                          name="estimated_amount"
                          type="number"
                          min="0"
                          step="0.01"
                          defaultValue="0"
                        />
                      </label>
                      <label>
                        Real (USD)
                        <input
                          name="actual_amount"
                          type="number"
                          min="0"
                          step="0.01"
                          defaultValue="0"
                        />
                      </label>
                      <label className="field-wide">
                        Referencia de Finanzas
                        <input name="finance_reference" placeholder="Opcional" />
                      </label>
                    </>
                  )}
                  {actionDialog.kind === 'documents' && (
                    <>
                      <label>
                        Tipo de documento
                        <input required name="document_type" placeholder="BL, AWB, packing list…" />
                      </label>
                      <label>
                        Número
                        <input name="document_number" />
                      </label>
                      <label>
                        Nombre del archivo
                        <input required name="file_name" placeholder="Nombre del documento" />
                      </label>
                      <label>
                        Ruta o URL
                        <input name="file_url" placeholder="Ubicación digital (opcional)" />
                      </label>
                      <label className="field-wide">
                        Notas
                        <textarea name="notes" />
                      </label>
                    </>
                  )}
                  {actionDialog.kind === 'packages' && (
                    <>
                      <label>
                        Número / etiqueta
                        <input required name="package_number" />
                      </label>
                      <label>
                        Tipo
                        <select name="package_type">
                          <option>Caja</option>
                          <option>Bulto</option>
                          <option>Pallet</option>
                          <option>Contenedor</option>
                          <option>Consolidado</option>
                        </select>
                      </label>
                      <label>
                        Sello
                        <input name="seal_number" />
                      </label>
                      <label>
                        Peso (kg)
                        <input
                          name="weight_kg"
                          type="number"
                          min="0"
                          step="0.001"
                          defaultValue="0"
                        />
                      </label>
                      <label>
                        Volumen (m³)
                        <input
                          name="volume_m3"
                          type="number"
                          min="0"
                          step="0.001"
                          defaultValue="0"
                        />
                      </label>
                      <label>
                        Referencia de carga
                        <input name="cargo_reference" placeholder="Guía o consolidado" />
                      </label>
                    </>
                  )}
                </div>
                <div className="modal-footer">
                  <button
                    type="button"
                    className="action-btn"
                    onClick={() => setActionDialog(null)}
                  >
                    Cancelar
                  </button>
                  <button type="submit" className="primary-btn" disabled={busy}>
                    {busy ? 'Guardando…' : 'Guardar registro'}
                  </button>
                </div>
              </form>
            </div>
          )}
          <section className="expedition-metrics">
            <article>
              <span>Expedientes</span>
              <strong>{rows.length}</strong>
              <small>registrados en el sistema</small>
            </article>
            <article>
              <span>En tránsito</span>
              <strong>
                {
                  rows.filter((r) => ['in_transit', 'picked_up', 'departed'].includes(r.status))
                    .length
                }
              </strong>
              <small>cargas activas</small>
            </article>
            <article className={rows.some((r) => r.delay_alert) ? 'metric-alert' : ''}>
              <span>Alertas de ETA</span>
              <strong>{rows.filter((r) => r.delay_alert).length}</strong>
              <small>fecha prevista vencida</small>
            </article>
            <article>
              <span>Incidencias abiertas</span>
              <strong>
                {rows.filter((r) => r.events?.some((ev: Row) => ev.is_incident)).length}
              </strong>
              <small>requieren seguimiento</small>
            </article>
          </section>
          <section className="expedition-toolbar">
            <label className="expedition-search">
              <Search size={16} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar por proveedor, BL, destino o contenedor"
              />
            </label>
            <span>{filteredRows.length} expedientes</span>
            <button className="action-btn" onClick={() => void refresh()}>
              <RefreshCw size={15} />
              Actualizar
            </button>
          </section>
          {!filteredRows.length ? (
            <div className="card empty-state">
              <Ship size={24} />
              <h2>{rows.length ? 'No hay coincidencias' : 'Sin expedientes'}</h2>
              <p>
                {importing
                  ? 'Vincula un expediente con una importación para registrar su itinerario y costos.'
                  : 'Programa el primer despacho para comenzar el seguimiento.'}
              </p>
            </div>
          ) : (
            <div className="expedition-grid">
              {filteredRows.map((r) => (
                <article className="card expedition-card" key={r.id}>
                  <div className="expedition-title">
                    <div>
                      <strong>
                        {importing
                          ? r.bl_number || r.tracking_number || r.supplier_name
                          : r.shipment_number}
                      </strong>
                      <small>
                        {importing
                          ? `${r.supplier_name} · ${r.country}`
                          : `Destino: ${r.destination_country} · ${r.carrier || r.freight_forwarder || 'Transportista pendiente'}`}
                      </small>
                    </div>
                    <select
                      aria-label="Estado del embarque"
                      className="status-select"
                      value={r.status}
                      disabled={busy}
                      onChange={(e) => void setStatus(r.id, e.target.value)}
                    >
                      {(importing
                        ? [
                            'planned',
                            'booked',
                            'in_transit',
                            'at_port',
                            'customs',
                            'released',
                            'delivered',
                            'incident',
                            'cancelled',
                          ]
                        : [
                            'requested',
                            'scheduled',
                            'booked',
                            'ready',
                            'picked_up',
                            'in_transit',
                            'departed',
                            'delivered',
                            'incident',
                            'cancelled',
                          ]
                      ).map((s) => (
                        <option value={s} key={s}>
                          {labels[s] || s}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="expedition-facts">
                    {r.delay_alert && (
                      <span className="incident-mark">
                        <AlertCircle size={14} />
                        ETA vencida · retraso por atender
                      </span>
                    )}
                    <span>
                      <Ship size={14} />
                      {r.mode === 'sea'
                        ? 'Marítimo'
                        : r.mode === 'air'
                          ? 'Aéreo'
                          : r.mode === 'land'
                            ? 'Terrestre'
                            : 'Courier'}
                    </span>
                    <span>
                      <CalendarDays size={14} />
                      ETA {r.eta ? new Date(r.eta).toLocaleDateString() : 'Por definir'}
                    </span>
                    <span>
                      <Wallet size={14} />
                      Estimado $
                      {Number(
                        r.estimated_logistics_cost ||
                          r.costs?.reduce(
                            (a: any, c: any) => a + Number(c.estimated_amount || 0),
                            0,
                          ) ||
                          0,
                      ).toFixed(2)}{' '}
                      · real $
                      {Number(
                        r.actual_logistics_cost ||
                          r.costs?.reduce(
                            (a: any, c: any) => a + Number(c.actual_amount || 0),
                            0,
                          ) ||
                          0,
                      ).toFixed(2)}
                    </span>
                  </div>
                  <div className="expedition-action-row">
                    {action('Hito / incidencia', <CalendarDays size={14} />, 'events', r.id)}
                    {action('Costo', <Wallet size={14} />, 'costs', r.id)}
                    {action('Documento', <FilePlus2 size={14} />, 'documents', r.id)}
                    {action('Bulto', <PackagePlus size={14} />, 'packages', r.id)}
                  </div>
                  <div className="expedition-lists">
                    <span>
                      {r.events?.length || 0} hitos · {r.documents?.length || 0} documentos ·{' '}
                      {r.packages?.length || 0} bultos
                    </span>
                    {r.events?.some((x: Row) => x.is_incident) && (
                      <span className="incident-mark">
                        <AlertCircle size={13} />
                        Incidencia
                      </span>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
          <style jsx>{`
            .expedition-page-header {
              background: linear-gradient(115deg, #102b45, #125b66);
              border-radius: 20px;
              padding: 30px 32px;
              color: #fff;
              margin: 12px 0 24px;
              box-shadow: 0 14px 36px #0f34431c;
            }
            .expedition-page-header p {
              color: #d4e4ee;
              margin: 8px 0 0;
            }
            .expedition-page-header .eyebrow {
              color: #91d9c9;
            }
            .expedition-page-header :global(.primary-btn) {
              background: var(--action-color, var(--primary));
              border-color: var(--action-color, var(--primary));
              color: var(--primary-foreground);
            }
            .expedition-form,
            .expedition-card {
              padding: 22px;
              border: 1px solid var(--border-color, #e5eaf0);
              border-radius: 16px;
              box-shadow: 0 8px 24px #152b4410;
            }
            .form-heading,
            .expedition-toolbar,
            .expedition-title,
            .expedition-action-row,
            .expedition-lists {
              display: flex;
              align-items: center;
              justify-content: space-between;
              gap: 10px;
            }
            .form-heading {
              margin-bottom: 18px;
            }
            .form-heading h2 {
              margin: 4px 0 0;
            }
            .form-grid {
              display: grid;
              grid-template-columns: repeat(3, minmax(0, 1fr));
              gap: 14px;
              margin-bottom: 18px;
            }
            .form-grid label {
              display: grid;
              gap: 7px;
              font-size: 13px;
              font-weight: 600;
              color: var(--text-secondary, #64748b);
            }
            .form-grid input,
            .form-grid select,
            .form-grid textarea,
            .status-select {
              width: 100%;
              min-height: 42px;
              border: 1px solid var(--border-color, #dbe3ed);
              border-radius: 10px;
              padding: 10px 12px;
              background: var(--surface, #fff);
              color: var(--text-primary, #172033);
              font: inherit;
            }
            .status-select {
              width: auto;
              max-width: 190px;
              font-size: 12px;
            }
            .form-grid textarea {
              min-height: 78px;
            }
            .form-grid label input + input,
            .form-grid label select + input {
              margin-top: 3px;
            }
            .expedition-metrics {
              display: grid;
              grid-template-columns: repeat(4, minmax(0, 1fr));
              gap: 13px;
              margin: 0 0 20px;
            }
            .expedition-metrics article {
              display: grid;
              gap: 5px;
              padding: 16px 18px;
              border-radius: 14px;
              background: var(--surface, #fff);
              border: 1px solid var(--border-color, #e5eaf0);
              box-shadow: 0 6px 18px #152b4408;
            }
            .expedition-metrics span,
            .expedition-metrics small {
              font-size: 12px;
              color: var(--text-secondary, #64748b);
            }
            .expedition-metrics strong {
              font-size: 25px;
              color: var(--text-primary, #172033);
            }
            .expedition-metrics .metric-alert strong {
              color: #b91c1c;
            }
            .expedition-toolbar {
              margin: 20px 0;
              color: var(--text-secondary, #64748b);
              font-size: 13px;
            }
            .expedition-search {
              display: flex;
              align-items: center;
              gap: 8px;
              max-width: 440px;
              flex: 1;
              border: 1px solid var(--border-color, #dbe3ed);
              border-radius: 10px;
              padding: 0 12px;
              background: var(--surface, #fff);
            }
            .expedition-search input {
              width: 100%;
              height: 40px;
              border: 0;
              outline: 0;
              background: transparent;
              color: var(--text-primary, #172033);
            }
            .expedition-grid {
              display: grid;
              grid-template-columns: repeat(2, minmax(0, 1fr));
              gap: 18px;
            }
            .expedition-card {
              transition:
                transform 0.18s ease,
                box-shadow 0.18s ease;
            }
            .expedition-card:hover {
              transform: translateY(-2px);
              box-shadow: 0 14px 32px #152b4417;
            }
            .expedition-title strong,
            .expedition-title small {
              display: block;
            }
            .expedition-title strong {
              font-size: 17px;
              color: var(--text-primary, #172033);
            }
            .expedition-title small {
              margin-top: 5px;
              color: var(--text-secondary, #64748b);
            }
            .expedition-facts {
              display: grid;
              gap: 10px;
              margin: 20px 0;
              color: var(--text-secondary, #64748b);
              font-size: 13px;
            }
            .expedition-facts span,
            .incident-mark {
              display: flex;
              align-items: center;
              gap: 8px;
            }
            .expedition-action-row {
              justify-content: flex-start;
              flex-wrap: wrap;
              border-top: 1px solid var(--border-color, #e5eaf0);
              padding-top: 14px;
            }
            .expedition-action {
              font-size: 12px;
            }
            .expedition-lists {
              margin-top: 14px;
              color: var(--text-secondary, #64748b);
              font-size: 12px;
            }
            .incident-mark {
              color: #b91c1c;
              font-weight: 600;
            }
            .empty-state {
              text-align: center;
              padding: 52px 20px;
              color: var(--text-secondary, #64748b);
              border: 1px dashed #cbd5e1;
              border-radius: 16px;
            }
            .empty-state h2 {
              color: var(--text-primary, #172033);
            }
            .error-banner {
              margin: 14px 0;
              padding: 12px;
              border-radius: 10px;
              background: #fef2f2;
              color: #b91c1c;
              display: flex;
              gap: 8px;
              align-items: center;
            }
            .expedition-modal-backdrop {
              position: fixed;
              inset: 0;
              z-index: 1000;
              background: #0f172a88;
              display: grid;
              place-items: center;
              padding: 18px;
              backdrop-filter: blur(3px);
            }
            .expedition-modal {
              width: min(720px, 100%);
              max-height: min(90vh, 900px);
              overflow: auto;
              padding: 26px;
              border-radius: 20px;
              background: var(--surface, #fff);
              box-shadow: 0 24px 80px #0003;
            }
            .modal-close {
              border: 0;
              background: transparent;
              font-size: 28px;
              line-height: 1;
              color: var(--text-secondary, #64748b);
              cursor: pointer;
            }
            .modal-fields {
              grid-template-columns: repeat(2, minmax(0, 1fr));
              margin-top: 22px;
            }
            .field-wide {
              grid-column: 1/-1;
            }
            .check-field {
              display: flex !important;
              align-items: center;
            }
            .check-field input {
              width: 17px !important;
              min-height: 17px !important;
            }
            .modal-footer {
              display: flex;
              justify-content: flex-end;
              gap: 10px;
              padding-top: 18px;
              border-top: 1px solid var(--border-color, #e5eaf0);
            }
            @media (max-width: 900px) {
              .form-grid,
              .expedition-grid {
                grid-template-columns: repeat(2, minmax(0, 1fr));
              }
              .expedition-metrics {
                grid-template-columns: repeat(2, minmax(0, 1fr));
              }
            }
            @media (max-width: 620px) {
              .form-grid,
              .expedition-grid,
              .modal-fields {
                grid-template-columns: 1fr;
              }
              .field-wide {
                grid-column: auto;
              }
              .expedition-form,
              .expedition-card,
              .expedition-modal {
                padding: 16px;
              }
              .expedition-title {
                align-items: flex-start;
                flex-direction: column;
              }
              .page-header {
                gap: 12px;
                align-items: flex-start;
                flex-direction: column;
              }
              .expedition-page-header {
                padding: 22px;
              }
              .status-select {
                max-width: 100%;
              }
              .expedition-metrics {
                grid-template-columns: repeat(2, minmax(0, 1fr));
              }
              .expedition-toolbar {
                flex-wrap: wrap;
              }
              .expedition-search {
                min-width: 100%;
                max-width: none;
                order: -1;
              }
            }
          `}</style>
        </div>
      </main>
    </div>
  );
}
