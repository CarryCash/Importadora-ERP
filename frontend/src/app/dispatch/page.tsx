'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Boxes,
  Check,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  Layers3,
  PackageCheck,
  PackageOpen,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Truck,
  UserRound,
  Weight,
} from 'lucide-react';
import Navbar from '../../components/Navbar';
import { useAuth } from '../../components/AuthProvider';
import { getIdempotencyRequest } from '../../lib/idempotency';

type Row = Record<string, any>;
type Tab = 'orders' | 'waves' | 'order';
const statusName: Record<string, string> = {
  ready: 'Listo para picking',
  picking: 'En preparación',
  picked: 'Picking completo',
  packed: 'Empacado',
  partially_dispatched: 'Despacho parcial',
  dispatched: 'Despachado',
  cancelled: 'Cancelado',
};
const priorityName: Record<string, string> = {
  urgent: 'Urgente',
  high: 'Alta',
  normal: 'Normal',
  low: 'Baja',
};
const checklistIcon: Record<string, any> = {
  items_verified: CheckCircle2,
  packaging_checked: Box,
  labels_applied: PackageCheck,
  documents_checked: FileText,
  vehicle_checked: Truck,
  goods_condition: ShieldCheck,
};

export default function DispatchPage() {
  const { token, user } = useAuth();
  const canManage =
    user?.role === 'admin' || Boolean(user?.permissions?.includes('dispatch.manage'));
  const canPick = user?.role === 'admin' || Boolean(user?.permissions?.includes('dispatch.pick'));
  const canPack = user?.role === 'admin' || Boolean(user?.permissions?.includes('dispatch.pack'));
  const canDispatch =
    user?.role === 'admin' || Boolean(user?.permissions?.includes('dispatch.confirm'));
  const [tab, setTab] = useState<Tab>('orders');
  const [sales, setSales] = useState<Row[]>([]);
  const [orders, setOrders] = useState<Row[]>([]);
  const [waves, setWaves] = useState<Row[]>([]);
  const [activeOrder, setActiveOrder] = useState<Row | null>(null);
  const [activeWave, setActiveWave] = useState<Row | null>(null);
  const [orderSearch, setOrderSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [saleSearch, setSaleSearch] = useState('');
  const [selectedOrders, setSelectedOrders] = useState<string[]>([]);
  const [selectedSale, setSelectedSale] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [orderForm, setOrderForm] = useState<Row>({
    priority: 'normal',
    picking_strategy: 'fefo',
    recipient_name: '',
    shipping_address: '',
    shipping_city: '',
    shipping_phone: '',
    notes: '',
  });
  const [waveStrategy, setWaveStrategy] = useState('fefo');
  const [pickForm, setPickForm] = useState<Row>({});
  const [packageForm, setPackageForm] = useState<Row>({
    package_type: 'box',
    weight_kg: 0,
    volume_m3: 0,
    items: {},
  });
  const [dispatchForm, setDispatchForm] = useState<Row>({
    carrier_name: '',
    driver_name: '',
    vehicle_plate: '',
    tracking_number: '',
    document_reference: '',
    notes: '',
    items: {},
  });
  const [evidenceForm, setEvidenceForm] = useState<Row>({
    evidence_type: 'document',
    file_name: '',
    file_url: '',
    notes: '',
  });
  const request = useCallback(
    async (path: string, init?: RequestInit) => {
      const idem = getIdempotencyRequest(path, init?.method || 'GET', init?.body);
      const response = await fetch(path, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(idem ? { 'Idempotency-Key': idem.key } : {}),
          ...(init?.headers || {}),
        },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(
          Array.isArray(data.message)
            ? data.message.join(', ')
            : data.message || 'No se pudo completar la operación.',
        );
      idem?.complete();
      return data;
    },
    [token],
  );
  const refresh = useCallback(async () => {
    if (!token) return;
    setError('');
    try {
      const [available, orderRows, waveRows] = await Promise.all([
        request('/api/dispatch/sales'),
        request(`/api/dispatch/orders?status=${statusFilter}`),
        request('/api/dispatch/waves'),
      ]);
      setSales(available);
      setOrders(orderRows);
      setWaves(waveRows);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron cargar los pedidos de despacho.');
    }
  }, [request, token, statusFilter]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const openOrder = async (id: string) => {
    try {
      const order = await request(`/api/dispatch/orders/${id}`);
      setActiveOrder(order);
      setTab('order');
      setPackageForm({ package_type: 'box', weight_kg: 0, volume_m3: 0, items: {} });
      setDispatchForm((current: Row) => ({ ...current, items: {} }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo abrir el pedido.');
    }
  };
  const openWave = async (id: string) => {
    try {
      const wave = await request(`/api/dispatch/waves/${id}`);
      setActiveWave(wave);
      setTab('waves');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo abrir la ola.');
    }
  };
  const notify = (message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(''), 3800);
  };
  const createOrder = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedSale) return;
    setBusy(true);
    setError('');
    try {
      const result = await request('/api/dispatch/orders', {
        method: 'POST',
        body: JSON.stringify({ ...orderForm, sale_id: selectedSale.sale_id }),
      });
      setSelectedSale(null);
      notify(`Pedido ${result.fulfillment_number} creado y existencias reservadas.`);
      await refresh();
      await openOrder(result.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la preparación.');
    } finally {
      setBusy(false);
    }
  };
  const createWave = async () => {
    setBusy(true);
    setError('');
    try {
      const wave = await request('/api/dispatch/waves', {
        method: 'POST',
        body: JSON.stringify({ order_ids: selectedOrders, picking_strategy: waveStrategy }),
      });
      setSelectedOrders([]);
      notify(`Ola ${wave.wave_number} creada.`);
      await refresh();
      await openWave(wave.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la ola.');
    } finally {
      setBusy(false);
    }
  };
  const submitPick = async (e: FormEvent, waveItem: Row) => {
    e.preventDefault();
    const waveId = activeWave?.id;
    if (!waveId) return;
    const currentOrderId = activeOrder?.id;
    const values = pickForm[waveItem.wave_item_id] || {};
    setBusy(true);
    setError('');
    try {
      await request(`/api/dispatch/waves/${waveId}/pick`, {
        method: 'POST',
        body: JSON.stringify({
          wave_item_id: waveItem.wave_item_id,
          quantity: Number(values.quantity),
          barcode: values.barcode || '',
        }),
      });
      notify(`${values.quantity} unidades verificadas y llevadas a despacho.`);
      const refreshed = await request(`/api/dispatch/waves/${waveId}`);
      setActiveWave(refreshed);
      await refresh();
      if (currentOrderId === waveItem.fulfillment_order_id && currentOrderId)
        await openOrder(currentOrderId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo confirmar el picking.');
    } finally {
      setBusy(false);
    }
  };
  const createPackage = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeOrder) return;
    const items = activeOrder.items
      .map((item: Row) => ({
        fulfillment_item_id: item.id,
        quantity: Number(packageForm.items[item.id] || 0),
      }))
      .filter((item: Row) => item.quantity > 0);
    if (!items.length) {
      setError('Indica al menos un artículo y su cantidad para este paquete.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await request(`/api/dispatch/orders/${activeOrder.id}/packages`, {
        method: 'POST',
        body: JSON.stringify({ ...packageForm, items }),
      });
      notify(`Etiqueta ${result.label_code} generada.`);
      await openOrder(activeOrder.id);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear el paquete.');
    } finally {
      setBusy(false);
    }
  };
  const updateChecklist = async (key: string, is_complete: boolean) => {
    if (!activeOrder) return;
    try {
      await request(`/api/dispatch/orders/${activeOrder.id}/checklist/${key}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_complete }),
      });
      await openOrder(activeOrder.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el control.');
    }
  };
  const addEvidence = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeOrder) return;
    try {
      await request(`/api/dispatch/orders/${activeOrder.id}/evidence`, {
        method: 'POST',
        body: JSON.stringify(evidenceForm),
      });
      setEvidenceForm({ evidence_type: 'document', file_name: '', file_url: '', notes: '' });
      notify('Evidencia adjuntada al pedido.');
      await openOrder(activeOrder.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo adjuntar el documento.');
    }
  };
  const dispatchOrder = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeOrder) return;
    const items = activeOrder.items
      .map((item: Row) => ({
        fulfillment_item_id: item.id,
        quantity: Number(dispatchForm.items[item.id] || 0),
      }))
      .filter((item: Row) => item.quantity > 0);
    if (!items.length) {
      setError('Indica qué unidades salen en este despacho.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await request(`/api/dispatch/orders/${activeOrder.id}/dispatch`, {
        method: 'POST',
        body: JSON.stringify({ ...dispatchForm, items }),
      });
      notify(`Salida ${result.dispatch_number} confirmada físicamente.`);
      await openOrder(activeOrder.id);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo confirmar la salida.');
    } finally {
      setBusy(false);
    }
  };
  const printLabels = () => window.print();
  const filteredOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          !orderSearch ||
          `${o.fulfillment_number} ${o.sale_number} ${o.customer_name}`
            .toLowerCase()
            .includes(orderSearch.toLowerCase()),
      ),
    [orders, orderSearch],
  );
  const filteredSales = useMemo(
    () =>
      sales.filter(
        (s) =>
          !saleSearch ||
          `${s.sale_number} ${s.customer_name}`.toLowerCase().includes(saleSearch.toLowerCase()),
      ),
    [sales, saleSearch],
  );
  const statusChip = (status: string) => (
    <span className={`dispatch-status ${status}`}>{statusName[status] || status}</span>
  );
  const tabs: [Tab, string, any][] = [
    ['orders', 'Pedidos', PackageOpen],
    ['waves', 'Olas de picking', Layers3],
    ['order', 'Detalle', ClipboardCheck],
  ];
  return (
    <div className="dispatch-page">
      <Navbar />
      <main className="dispatch-content">
        <div className="dispatch-container">
          <header className="dispatch-header">
            <div>
              <span className="dispatch-eyebrow">LOGÍSTICA · PREPARACIÓN Y DESPACHO</span>
              <h1>Preparación y despacho</h1>
              <p>
                Desde la reserva de venta hasta la salida física, con control por lote, paquete y
                responsable.
              </p>
            </div>
            <button
              className="dispatch-refresh"
              onClick={() => void refresh()}
              aria-label="Actualizar pedidos"
            >
              <RefreshCw size={17} />
            </button>
          </header>
          <div className="dispatch-kpis">
            <div>
              <span>Por preparar</span>
              <strong>
                {orders.filter((o) => ['ready', 'picking'].includes(o.status)).length}
              </strong>
            </div>
            <div>
              <span>En picking / empaque</span>
              <strong>
                {orders.filter((o) => ['picking', 'picked', 'packed'].includes(o.status)).length}
              </strong>
            </div>
            <div>
              <span>Despachos parciales</span>
              <strong>{orders.filter((o) => o.status === 'partially_dispatched').length}</strong>
            </div>
            <div>
              <span>Ventas sin preparar</span>
              <strong>{sales.length}</strong>
            </div>
          </div>
          <nav className="dispatch-tabs" aria-label="Ventanas de preparación">
            {tabs.map(([id, label, Icon]) => (
              <button
                type="button"
                key={id}
                className={tab === id ? 'active' : ''}
                onClick={() => setTab(id)}
              >
                <Icon size={17} />
                {label}
                {id === 'waves' && (
                  <span>{waves.filter((w) => ['open', 'picking'].includes(w.status)).length}</span>
                )}
              </button>
            ))}
          </nav>
          {error && (
            <div className="dispatch-alert error" role="alert">
              {error}
              <button onClick={() => setError('')}>Cerrar</button>
            </div>
          )}
          {notice && (
            <div className="dispatch-alert success">
              <Check size={16} />
              {notice}
            </div>
          )}

          {tab === 'orders' && (
            <div className="dispatch-workspace">
              <section className="dispatch-panel">
                <div className="dispatch-panel-heading">
                  <div>
                    <h2>
                      <PackageOpen size={19} /> Pedidos de preparación
                    </h2>
                    <p>Ventas completadas; la venta solo se convierte en preparación una vez.</p>
                  </div>
                  <div className="dispatch-filters">
                    <label className="dispatch-search">
                      <Search size={16} />
                      <input
                        placeholder="Buscar pedido, venta o cliente"
                        value={orderSearch}
                        onChange={(e) => setOrderSearch(e.target.value)}
                      />
                    </label>
                    <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                      <option value="all">Todos los estados</option>
                      {Object.entries(statusName).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {filteredOrders.length === 0 ? (
                  <div className="dispatch-empty">
                    <PackageCheck size={30} />
                    <strong>No hay pedidos con ese filtro</strong>
                    <span>Crea una preparación desde una venta completada a la derecha.</span>
                  </div>
                ) : (
                  <div className="dispatch-table-wrap">
                    <table className="dispatch-table">
                      <thead>
                        <tr>
                          <th>Ola</th>
                          <th>Preparación / venta</th>
                          <th>Cliente / destino</th>
                          <th>Prioridad</th>
                          <th>Artículos</th>
                          <th>Progreso</th>
                          <th>Estado</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredOrders.map((o) => (
                          <tr key={o.id}>
                            <td>
                              <input
                                aria-label={`Seleccionar ${o.fulfillment_number} para una ola`}
                                type="checkbox"
                                checked={selectedOrders.includes(o.id)}
                                disabled={!canManage || !['ready', 'picking'].includes(o.status)}
                                onChange={(e) =>
                                  setSelectedOrders((current) =>
                                    e.target.checked
                                      ? [...new Set([...current, o.id])]
                                      : current.filter((id) => id !== o.id),
                                  )
                                }
                              />
                            </td>
                            <td>
                              <strong>{o.fulfillment_number}</strong>
                              <small>
                                {o.sale_number} ·{' '}
                                {new Date(o.sale_date).toLocaleDateString('es-EC')}
                              </small>
                            </td>
                            <td>
                              {o.customer_name}
                              <small>{o.shipping_city || 'Sin ciudad de destino'}</small>
                            </td>
                            <td>
                              <span className={`dispatch-priority ${o.priority}`}>
                                {priorityName[o.priority]}
                              </span>
                            </td>
                            <td>
                              {o.line_count} líneas · {o.unit_count} u.
                            </td>
                            <td>
                              <div className="dispatch-progress">
                                <i
                                  style={{
                                    width: `${Math.min(100, Math.round((Number(o.dispatched_units) / Math.max(1, Number(o.unit_count))) * 100))}%`,
                                  }}
                                />
                              </div>
                              <small>
                                {o.picked_units} recogidas · {o.packed_units} empacadas ·{' '}
                                {o.dispatched_units} enviadas
                              </small>
                            </td>
                            <td>{statusChip(o.status)}</td>
                            <td>
                              <button
                                className="dispatch-open-button"
                                onClick={() => openOrder(o.id)}
                              >
                                Abrir <ArrowRight size={15} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {selectedOrders.length > 0 && (
                  <div className="dispatch-bulk-bar">
                    <span>{selectedOrders.length} pedidos seleccionados</span>
                    <select value={waveStrategy} onChange={(e) => setWaveStrategy(e.target.value)}>
                      <option value="fefo">FEFO · vence primero</option>
                      <option value="fifo">FIFO · ingresó primero</option>
                    </select>
                    <button
                      className="dispatch-primary"
                      disabled={!canManage || busy}
                      onClick={createWave}
                    >
                      <Layers3 size={16} /> Crear ola de picking
                    </button>
                  </div>
                )}
              </section>
              <aside className="dispatch-panel dispatch-sales-panel">
                <div className="dispatch-panel-heading">
                  <div>
                    <h2>
                      <Plus size={19} /> Iniciar desde venta
                    </h2>
                    <p>La venta existente se transforma en un pedido con existencias reservadas.</p>
                  </div>
                </div>
                <label className="dispatch-search">
                  <Search size={16} />
                  <input
                    placeholder="Buscar venta o cliente"
                    value={saleSearch}
                    onChange={(e) => setSaleSearch(e.target.value)}
                  />
                </label>
                <div className="dispatch-sale-list">
                  {filteredSales.length === 0 ? (
                    <div className="dispatch-empty small">
                      <CheckCircle2 size={23} />
                      <strong>Todo preparado</strong>
                      <span>No hay ventas completadas pendientes.</span>
                    </div>
                  ) : (
                    filteredSales.map((sale) => (
                      <article
                        key={sale.sale_id}
                        className={selectedSale?.sale_id === sale.sale_id ? 'selected' : ''}
                      >
                        <div>
                          <strong>{sale.sale_number}</strong>
                          <small>
                            {sale.customer_name} · {sale.unit_count} unidades
                          </small>
                        </div>
                        <button
                          className="dispatch-icon-button"
                          title="Crear preparación"
                          onClick={() => {
                            setSelectedSale(sale);
                            setOrderForm({ ...orderForm, recipient_name: sale.customer_name });
                          }}
                        >
                          <Plus size={17} />
                        </button>
                      </article>
                    ))
                  )}
                </div>
              </aside>
            </div>
          )}

          {tab === 'waves' && (
            <section className="dispatch-panel">
              <div className="dispatch-panel-heading">
                <div>
                  <h2>
                    <Layers3 size={19} /> Olas de picking
                  </h2>
                  <p>Agrupa varios pedidos para recorrer las ubicaciones en un solo trabajo.</p>
                </div>
                <button className="dispatch-outline-button" onClick={() => void refresh()}>
                  <RefreshCw size={15} /> Actualizar
                </button>
              </div>
              <div className="dispatch-wave-layout">
                <div className="dispatch-wave-list">
                  {waves.map((wave) => (
                    <button
                      key={wave.id}
                      className={`dispatch-wave-card ${activeWave?.id === wave.id ? 'selected' : ''}`}
                      onClick={() => openWave(wave.id)}
                    >
                      <span className="dispatch-wave-icon">
                        <Layers3 size={18} />
                      </span>
                      <span>
                        <strong>{wave.wave_number}</strong>
                        <small>
                          {wave.order_count} pedidos · {wave.picked_units}/{wave.unit_count}{' '}
                          unidades
                        </small>
                      </span>
                      <span className={`dispatch-status ${wave.status}`}>
                        {wave.status === 'completed'
                          ? 'Completa'
                          : wave.status === 'open'
                            ? 'Abierta'
                            : 'En curso'}
                      </span>
                    </button>
                  ))}
                  {waves.length === 0 && (
                    <div className="dispatch-empty small">
                      <Layers3 size={24} />
                      <strong>Sin olas de trabajo</strong>
                      <span>Selecciona pedidos listos y crea una ola desde la lista.</span>
                    </div>
                  )}
                </div>
                {activeWave && (
                  <div className="dispatch-wave-detail">
                    <div className="dispatch-panel-heading">
                      <div>
                        <span className="dispatch-eyebrow">OLA DE TRABAJO</span>
                        <h3>
                          {activeWave.wave_number} · {activeWave.picking_strategy.toUpperCase()}
                        </h3>
                      </div>
                      <span className={`dispatch-status ${activeWave.status}`}>
                        {activeWave.status === 'completed'
                          ? 'Completa'
                          : activeWave.status === 'open'
                            ? 'Abierta'
                            : 'En curso'}
                      </span>
                    </div>
                    <div className="dispatch-table-wrap">
                      <table className="dispatch-table">
                        <thead>
                          <tr>
                            <th>Ubicación</th>
                            <th>Artículo / lote</th>
                            <th>Pedido</th>
                            <th>Pendiente</th>
                            <th>Verificar y recoger</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeWave.items.map((item: Row) => (
                            <tr key={item.wave_item_id}>
                              <td>
                                <strong>{item.location_code}</strong>
                                <small>
                                  {[
                                    item.zone,
                                    item.aisle && `Pasillo ${item.aisle}`,
                                    item.rack && `Estante ${item.rack}`,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </small>
                              </td>
                              <td>
                                <strong>{item.product_name}</strong>
                                <small>
                                  {item.sku} · Lote {item.batch_number} · vence{' '}
                                  {item.expiration_date
                                    ? new Date(item.expiration_date).toLocaleDateString('es-EC')
                                    : '—'}
                                </small>
                              </td>
                              <td>
                                {item.fulfillment_number}
                                <small>{item.customer_name}</small>
                              </td>
                              <td>
                                {item.quantity - item.picked_quantity} / {item.quantity}
                              </td>
                              <td>
                                <form
                                  className="dispatch-pick-form"
                                  onSubmit={(e) => submitPick(e, item)}
                                >
                                  <input
                                    type="number"
                                    min="1"
                                    max={item.quantity - item.picked_quantity}
                                    placeholder="Cant."
                                    value={pickForm[item.wave_item_id]?.quantity || ''}
                                    onChange={(e) =>
                                      setPickForm({
                                        ...pickForm,
                                        [item.wave_item_id]: {
                                          ...pickForm[item.wave_item_id],
                                          quantity: e.target.value,
                                        },
                                      })
                                    }
                                    required
                                  />
                                  <input
                                    placeholder="Escanear SKU / código"
                                    value={pickForm[item.wave_item_id]?.barcode || ''}
                                    onChange={(e) =>
                                      setPickForm({
                                        ...pickForm,
                                        [item.wave_item_id]: {
                                          ...pickForm[item.wave_item_id],
                                          barcode: e.target.value,
                                        },
                                      })
                                    }
                                  />
                                  <button
                                    className="dispatch-icon-button"
                                    disabled={!canPick || busy}
                                    title="Verificar y confirmar"
                                    aria-label="Verificar y confirmar picking"
                                  >
                                    <Check size={16} />
                                  </button>
                                </form>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {tab === 'order' && activeOrder && (
            <div className="dispatch-order-view">
              <button className="dispatch-back-button" onClick={() => setTab('orders')}>
                <ArrowLeft size={16} /> Volver a pedidos
              </button>
              <div className="dispatch-order-header">
                <div>
                  <span className="dispatch-eyebrow">{activeOrder.sale_number}</span>
                  <h2>
                    {activeOrder.fulfillment_number} · {activeOrder.customer_name}
                  </h2>
                  <p>
                    {activeOrder.shipping_address || 'Sin dirección de despacho'}
                    {activeOrder.shipping_city ? `, ${activeOrder.shipping_city}` : ''} ·{' '}
                    {activeOrder.shipping_phone || 'Sin teléfono'}
                  </p>
                </div>
                <div>
                  {statusChip(activeOrder.status)}
                  <button
                    className="dispatch-label-button"
                    onClick={printLabels}
                    disabled={!activeOrder.packages?.length}
                  >
                    <Printer size={16} /> Imprimir etiquetas
                  </button>
                </div>
              </div>
              <div className="dispatch-order-grid">
                <section className="dispatch-panel">
                  <div className="dispatch-panel-heading">
                    <div>
                      <h3>
                        <Boxes size={18} /> Artículos, lotes y cantidades
                      </h3>
                      <p>
                        La asignación conserva lote y ubicación de la venta; el picking verifica el
                        producto.
                      </p>
                    </div>
                  </div>
                  <div className="dispatch-table-wrap">
                    <table className="dispatch-table">
                      <thead>
                        <tr>
                          <th>Artículo</th>
                          <th>Origen / lote</th>
                          <th>Pedido</th>
                          <th>Recogido</th>
                          <th>Empacado</th>
                          <th>Despachado</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeOrder.items.map((item: Row) => (
                          <tr key={item.id}>
                            <td>
                              <strong>{item.product_name}</strong>
                              <small>
                                {item.sku}
                                {item.barcode ? ` · ${item.barcode}` : ''}
                              </small>
                            </td>
                            <td>
                              {item.source_location}
                              <small>
                                {item.batch_number} · vence{' '}
                                {item.expiration_date
                                  ? new Date(item.expiration_date).toLocaleDateString('es-EC')
                                  : '—'}
                              </small>
                            </td>
                            <td>{item.ordered_quantity}</td>
                            <td>{item.picked_quantity}</td>
                            <td>{item.packed_quantity}</td>
                            <td>{item.dispatched_quantity}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
                <section className="dispatch-panel">
                  <div className="dispatch-panel-heading">
                    <div>
                      <h3>
                        <ClipboardCheck size={18} /> Control antes de salida
                      </h3>
                      <p>Completa los controles requeridos para liberar el vehículo.</p>
                    </div>
                  </div>
                  <div className="dispatch-checklist">
                    {activeOrder.checklist.map((check: Row) => {
                      const Icon = checklistIcon[check.check_key] || CheckCircle2;
                      return (
                        <label key={check.id} className={check.is_complete ? 'complete' : ''}>
                          <input
                            type="checkbox"
                            checked={check.is_complete}
                            disabled={!canPack}
                            onChange={(e) => updateChecklist(check.check_key, e.target.checked)}
                          />
                          <Icon size={17} />
                          <span>{check.label}</span>
                          {check.is_complete && <Check size={15} />}
                        </label>
                      );
                    })}
                  </div>
                </section>
                <section className="dispatch-panel">
                  <div className="dispatch-panel-heading">
                    <div>
                      <h3>
                        <Box size={18} /> Empaque y etiquetas
                      </h3>
                      <p>Define caja, bulto, pallet o contenedor y registra su peso y volumen.</p>
                    </div>
                  </div>
                  <form className="dispatch-form-grid" onSubmit={createPackage}>
                    <label>
                      Tipo de empaque
                      <select
                        value={packageForm.package_type}
                        onChange={(e) =>
                          setPackageForm({ ...packageForm, package_type: e.target.value })
                        }
                      >
                        <option value="box">Caja</option>
                        <option value="bundle">Bulto</option>
                        <option value="pallet">Pallet</option>
                        <option value="container">Contenedor</option>
                      </select>
                    </label>
                    <label>
                      Peso total (kg)
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={packageForm.weight_kg}
                        onChange={(e) =>
                          setPackageForm({ ...packageForm, weight_kg: Number(e.target.value) })
                        }
                      />
                    </label>
                    <label>
                      Volumen (m³)
                      <input
                        type="number"
                        min="0"
                        step="0.001"
                        value={packageForm.volume_m3}
                        onChange={(e) =>
                          setPackageForm({ ...packageForm, volume_m3: Number(e.target.value) })
                        }
                      />
                    </label>
                    <div className="dispatch-package-lines wide">
                      {activeOrder.items.map((item: Row) => {
                        const remaining = Math.max(0, item.picked_quantity - item.packed_quantity);
                        return (
                          <label key={item.id}>
                            <span>
                              {item.product_name}
                              <small>{remaining} sin empacar</small>
                            </span>
                            <input
                              type="number"
                              min="0"
                              max={remaining}
                              value={packageForm.items[item.id] ?? ''}
                              onChange={(e) =>
                                setPackageForm({
                                  ...packageForm,
                                  items: { ...packageForm.items, [item.id]: e.target.value },
                                })
                              }
                            />
                          </label>
                        );
                      })}
                    </div>
                    <button className="dispatch-primary" disabled={!canPack || busy}>
                      <PackageCheck size={16} /> Crear paquete y etiqueta
                    </button>
                  </form>
                  <div className="dispatch-package-list">
                    {activeOrder.packages.map((pkg: Row) => (
                      <article key={pkg.id}>
                        <span className="dispatch-package-icon">
                          <Box size={18} />
                        </span>
                        <div>
                          <strong>
                            {pkg.package_number} · {pkg.package_type.toUpperCase()}
                          </strong>
                          <small>
                            {pkg.weight_kg} kg · {pkg.volume_m3} m³ · {pkg.label_code}
                          </small>
                          <small>
                            {pkg.items
                              .map((item: Row) => `${item.product_name} × ${item.quantity}`)
                              .join(' · ')}
                          </small>
                        </div>
                        <button
                          className="dispatch-icon-button"
                          title="Imprimir etiquetas"
                          onClick={printLabels}
                        >
                          <Printer size={15} />
                        </button>
                      </article>
                    ))}
                    {activeOrder.packages.length === 0 && (
                      <p className="dispatch-muted">No hay paquetes etiquetados todavía.</p>
                    )}
                  </div>
                </section>
                <section className="dispatch-panel">
                  <div className="dispatch-panel-heading">
                    <div>
                      <h3>
                        <Send size={18} /> Despacho y entregas parciales
                      </h3>
                      <p>
                        Registra transportista, conductor, placa, guía y cantidades que salen en
                        este viaje.
                      </p>
                    </div>
                  </div>
                  <form className="dispatch-form-grid" onSubmit={dispatchOrder}>
                    <label>
                      Transportista
                      <input
                        value={dispatchForm.carrier_name}
                        onChange={(e) =>
                          setDispatchForm({ ...dispatchForm, carrier_name: e.target.value })
                        }
                        placeholder="Empresa de transporte"
                      />
                    </label>
                    <label>
                      Conductor
                      <input
                        value={dispatchForm.driver_name}
                        onChange={(e) =>
                          setDispatchForm({ ...dispatchForm, driver_name: e.target.value })
                        }
                        placeholder="Nombre del responsable"
                      />
                    </label>
                    <label>
                      Placa
                      <input
                        value={dispatchForm.vehicle_plate}
                        onChange={(e) =>
                          setDispatchForm({ ...dispatchForm, vehicle_plate: e.target.value })
                        }
                        placeholder="ABC-1234"
                      />
                    </label>
                    <label>
                      Guía / tracking
                      <input
                        value={dispatchForm.tracking_number}
                        onChange={(e) =>
                          setDispatchForm({ ...dispatchForm, tracking_number: e.target.value })
                        }
                      />
                    </label>
                    <label className="wide">
                      Documento de salida
                      <input
                        value={dispatchForm.document_reference}
                        onChange={(e) =>
                          setDispatchForm({ ...dispatchForm, document_reference: e.target.value })
                        }
                        placeholder="Número de guía de remisión u otro documento"
                      />
                    </label>
                    <div className="dispatch-package-lines wide">
                      {activeOrder.items.map((item: Row) => {
                        const remaining = Math.max(
                          0,
                          item.packed_quantity - item.dispatched_quantity,
                        );
                        return (
                          <label key={item.id}>
                            <span>
                              {item.product_name}
                              <small>{remaining} empacadas disponibles para salida</small>
                            </span>
                            <input
                              type="number"
                              min="0"
                              max={remaining}
                              value={dispatchForm.items[item.id] ?? ''}
                              onChange={(e) =>
                                setDispatchForm({
                                  ...dispatchForm,
                                  items: { ...dispatchForm.items, [item.id]: e.target.value },
                                })
                              }
                            />
                          </label>
                        );
                      })}
                    </div>
                    <button
                      className="dispatch-primary"
                      disabled={
                        !canDispatch ||
                        busy ||
                        activeOrder.checklist.some(
                          (check: Row) => check.is_required && !check.is_complete,
                        )
                      }
                    >
                      <Truck size={16} /> Confirmar salida física
                    </button>
                  </form>
                  <div className="dispatch-event-list">
                    {activeOrder.dispatch_events.map((event: Row) => (
                      <article key={event.id}>
                        <div>
                          <strong>{event.dispatch_number}</strong>
                          <small>
                            {new Date(event.dispatched_at).toLocaleString('es-EC')} ·{' '}
                            {event.carrier_name || 'Sin transportista'} ·{' '}
                            {event.vehicle_plate || 'Sin placa'}
                          </small>
                          <small>
                            {event.items
                              .map((item: Row) => `${item.product_name} × ${item.quantity}`)
                              .join(' · ')}
                          </small>
                        </div>
                        <span>{event.dispatched_by_name || 'Operador'}</span>
                      </article>
                    ))}
                  </div>
                </section>
                <section className="dispatch-panel">
                  <div className="dispatch-panel-heading">
                    <div>
                      <h3>
                        <FileText size={18} /> Documentación y evidencias
                      </h3>
                      <p>Adjunta referencia o enlace de actas, fotos, guía y evidencia firmada.</p>
                    </div>
                  </div>
                  <form className="dispatch-form-grid evidence-form" onSubmit={addEvidence}>
                    <label>
                      Tipo
                      <select
                        value={evidenceForm.evidence_type}
                        onChange={(e) =>
                          setEvidenceForm({ ...evidenceForm, evidence_type: e.target.value })
                        }
                      >
                        <option value="document">Documento</option>
                        <option value="photo">Fotografía</option>
                        <option value="signed_delivery">Entrega firmada</option>
                        <option value="other">Otro</option>
                      </select>
                    </label>
                    <label>
                      Nombre
                      <input
                        value={evidenceForm.file_name}
                        onChange={(e) =>
                          setEvidenceForm({ ...evidenceForm, file_name: e.target.value })
                        }
                        required
                      />
                    </label>
                    <label className="wide">
                      Enlace / referencia
                      <input
                        value={evidenceForm.file_url}
                        onChange={(e) =>
                          setEvidenceForm({ ...evidenceForm, file_url: e.target.value })
                        }
                        placeholder="https://… o código del documento"
                      />
                    </label>
                    <label className="wide">
                      Notas
                      <input
                        value={evidenceForm.notes}
                        onChange={(e) =>
                          setEvidenceForm({ ...evidenceForm, notes: e.target.value })
                        }
                      />
                    </label>
                    <button className="dispatch-outline-button" disabled={!canPack}>
                      <Plus size={15} /> Adjuntar evidencia
                    </button>
                  </form>
                  <div className="dispatch-evidence-list">
                    {activeOrder.evidence.map((ev: Row) => (
                      <article key={ev.id}>
                        <FileText size={16} />
                        <div>
                          <strong>{ev.file_name}</strong>
                          <small>
                            {ev.evidence_type} · {ev.notes || ev.file_url || 'Sin detalle'}
                          </small>
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              </div>
              <div className="dispatch-label-sheet">
                {activeOrder.packages.map((pkg: Row) => (
                  <article key={pkg.id}>
                    <strong>
                      {activeOrder.fulfillment_number} · {activeOrder.sale_number}
                    </strong>
                    <h2>{activeOrder.recipient_name}</h2>
                    <p>
                      {activeOrder.shipping_address}
                      {activeOrder.shipping_city ? `, ${activeOrder.shipping_city}` : ''}
                    </p>
                    <b>
                      {pkg.package_number} / {activeOrder.packages.length}
                    </b>
                    <div className="dispatch-label-code">{pkg.label_code}</div>
                    <small>
                      {pkg.weight_kg} kg · {pkg.volume_m3} m³
                    </small>
                  </article>
                ))}
              </div>
            </div>
          )}

          {selectedSale && (
            <div
              className="dispatch-modal-backdrop"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setSelectedSale(null);
              }}
            >
              <form className="dispatch-modal" onSubmit={createOrder}>
                <div className="dispatch-panel-heading">
                  <div>
                    <span className="dispatch-eyebrow">VENTA {selectedSale.sale_number}</span>
                    <h2>Iniciar preparación</h2>
                    <p>
                      {selectedSale.customer_name} · {selectedSale.unit_count} unidades
                    </p>
                  </div>
                  <button
                    type="button"
                    className="dispatch-back-button"
                    onClick={() => setSelectedSale(null)}
                  >
                    Cerrar
                  </button>
                </div>
                <div className="dispatch-form-grid">
                  <label>
                    Prioridad
                    <select
                      value={orderForm.priority}
                      onChange={(e) => setOrderForm({ ...orderForm, priority: e.target.value })}
                    >
                      {Object.entries(priorityName).map(([key, value]) => (
                        <option key={key} value={key}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Estrategia de picking
                    <select
                      value={orderForm.picking_strategy}
                      onChange={(e) =>
                        setOrderForm({ ...orderForm, picking_strategy: e.target.value })
                      }
                    >
                      <option value="fefo">FEFO · vence primero</option>
                      <option value="fifo">FIFO · ingresó primero</option>
                    </select>
                  </label>
                  <label>
                    Destinatario
                    <input
                      value={orderForm.recipient_name}
                      onChange={(e) =>
                        setOrderForm({ ...orderForm, recipient_name: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Teléfono
                    <input
                      value={orderForm.shipping_phone}
                      onChange={(e) =>
                        setOrderForm({ ...orderForm, shipping_phone: e.target.value })
                      }
                    />
                  </label>
                  <label className="wide">
                    Dirección de entrega
                    <input
                      value={orderForm.shipping_address}
                      onChange={(e) =>
                        setOrderForm({ ...orderForm, shipping_address: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Ciudad
                    <input
                      value={orderForm.shipping_city}
                      onChange={(e) =>
                        setOrderForm({ ...orderForm, shipping_city: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Notas
                    <input
                      value={orderForm.notes}
                      onChange={(e) => setOrderForm({ ...orderForm, notes: e.target.value })}
                    />
                  </label>
                </div>
                <button className="dispatch-primary" disabled={!canManage || busy}>
                  <PackageOpen size={16} /> Reservar y crear pedido
                </button>
              </form>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
