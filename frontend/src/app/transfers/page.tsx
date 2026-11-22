'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  Package,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Truck,
  Warehouse,
  X,
} from 'lucide-react';
import Navbar from '../../components/Navbar';
import { useAuth } from '../../components/AuthProvider';
import { getIdempotencyRequest } from '../../lib/idempotency';

type Row = Record<string, any>;
type Status =
  | 'all'
  | 'requested'
  | 'approved'
  | 'partially_shipped'
  | 'in_transit'
  | 'partially_received'
  | 'received'
  | 'cancelled';
const statusLabels: Record<string, string> = {
  requested: 'Pendiente de aprobación',
  approved: 'Aprobada · por despachar',
  partially_shipped: 'Despacho parcial',
  in_transit: 'En tránsito',
  partially_received: 'Recepción parcial',
  received: 'Recibida',
  cancelled: 'Cancelada',
};
const eventLabels: Record<string, string> = {
  requested: 'Solicitud creada',
  approved: 'Solicitud aprobada y stock reservado',
  shipped: 'Mercancía despachada desde origen',
  received: 'Recepción registrada en destino',
  cancelled: 'Solicitud cancelada y reservas liberadas',
};
const statusOptions: Status[] = [
  'all',
  'requested',
  'approved',
  'partially_shipped',
  'in_transit',
  'partially_received',
  'received',
  'cancelled',
];

export default function TransfersPage() {
  const { token, user } = useAuth();
  const canRequest =
    user?.role === 'admin' || Boolean(user?.permissions?.includes('transfers.request'));
  const canApprove =
    user?.role === 'admin' || Boolean(user?.permissions?.includes('transfers.approve'));
  const canShip = user?.role === 'admin' || Boolean(user?.permissions?.includes('transfers.ship'));
  const canReceive =
    user?.role === 'admin' || Boolean(user?.permissions?.includes('transfers.receive'));
  const canCancel =
    user?.role === 'admin' || Boolean(user?.permissions?.includes('transfers.cancel'));
  const [transfers, setTransfers] = useState<Row[]>([]);
  const [warehouses, setWarehouses] = useState<Row[]>([]);
  const [locations, setLocations] = useState<Row[]>([]);
  const [inventory, setInventory] = useState<Row[]>([]);
  const [active, setActive] = useState<Row | null>(null);
  const [filter, setFilter] = useState<Status>('all');
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [approvalNotes, setApprovalNotes] = useState('');
  const [shipNotes, setShipNotes] = useState('');
  const [receiveNotes, setReceiveNotes] = useState('');
  const [shipQuantities, setShipQuantities] = useState<Row>({});
  const [receiveQuantities, setReceiveQuantities] = useState<Row>({});
  const [form, setForm] = useState<Row>({
    from_warehouse_id: '',
    to_warehouse_id: '',
    to_location_id: '',
    reason: '',
    notes: '',
  });
  const [selectedStock, setSelectedStock] = useState<string[]>([]);
  const [lineQuantities, setLineQuantities] = useState<Row>({});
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
      const [context, rows] = await Promise.all([
        request('/api/transfers/context'),
        request('/api/transfers'),
      ]);
      setWarehouses(context.warehouses);
      setLocations(context.locations);
      setInventory(context.inventory);
      setTransfers(rows);
      if (!form.from_warehouse_id && context.warehouses[0])
        setForm((current: Row) => ({
          ...current,
          from_warehouse_id: context.warehouses.find((w: Row) => w.type === 'physical')?.id || '',
          to_warehouse_id:
            context.warehouses.find(
              (w: Row) =>
                w.type === 'physical' &&
                w.id !== context.warehouses.find((x: Row) => x.type === 'physical')?.id,
            )?.id || '',
        }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar las transferencias.');
    }
  }, [request, token, form.from_warehouse_id]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const openTransfer = async (id: string) => {
    try {
      const row = await request(`/api/transfers/${id}`);
      setActive(row);
      setShipQuantities({});
      setReceiveQuantities({});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo abrir la transferencia.');
    }
  };
  const notify = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice(''), 3500);
  };
  const createTransfer = async (e: FormEvent) => {
    e.preventDefault();
    const items = selectedStock
      .map((inventory_id) => ({
        inventory_id,
        quantity: Number(lineQuantities[inventory_id] || 0),
      }))
      .filter((item) => item.quantity > 0);
    if (!items.length) {
      setError('Selecciona inventario disponible e indica cantidades.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await request('/api/transfers', {
        method: 'POST',
        body: JSON.stringify({ ...form, items }),
      });
      setShowCreate(false);
      setSelectedStock([]);
      setLineQuantities({});
      notify(`Solicitud ${created.transfer_number} creada para aprobación.`);
      await refresh();
      await openTransfer(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la solicitud.');
    } finally {
      setBusy(false);
    }
  };
  const approve = async () => {
    if (!active) return;
    setBusy(true);
    setError('');
    try {
      await request(`/api/transfers/${active.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ notes: approvalNotes }),
      });
      setApprovalNotes('');
      notify('Transferencia aprobada y existencias reservadas.');
      await refresh();
      await openTransfer(active.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo aprobar la transferencia.');
    } finally {
      setBusy(false);
    }
  };
  const ship = async (e: FormEvent) => {
    e.preventDefault();
    if (!active) return;
    const items = active.items
      .map((line: Row) => ({
        transfer_item_id: line.id,
        quantity: Number(shipQuantities[line.id] || 0),
      }))
      .filter((line: Row) => line.quantity > 0);
    if (!items.length) {
      setError('Indica al menos una cantidad para despachar.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await request(`/api/transfers/${active.id}/ship`, {
        method: 'POST',
        body: JSON.stringify({ items, notes: shipNotes }),
      });
      setShipNotes('');
      notify('Salida de origen confirmada; el inventario está en tránsito.');
      await refresh();
      await openTransfer(active.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo despachar la transferencia.');
    } finally {
      setBusy(false);
    }
  };
  const receive = async (e: FormEvent) => {
    e.preventDefault();
    if (!active) return;
    const items = active.items
      .map((line: Row) => ({
        transfer_item_id: line.id,
        received_quantity: Number(receiveQuantities[line.id]?.received || 0),
        damaged_quantity: Number(receiveQuantities[line.id]?.damaged || 0),
        lost_quantity: Number(receiveQuantities[line.id]?.lost || 0),
        notes: receiveQuantities[line.id]?.notes || '',
      }))
      .filter(
        (line: Row) => line.received_quantity + line.damaged_quantity + line.lost_quantity > 0,
      );
    if (!items.length) {
      setError('Registra al menos una recepción, diferencia o pérdida.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await request(`/api/transfers/${active.id}/receive`, {
        method: 'POST',
        body: JSON.stringify({ items, notes: receiveNotes }),
      });
      setReceiveNotes('');
      notify(`Recepción ${result.receipt_number} registrada.`);
      await refresh();
      await openTransfer(active.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo registrar la recepción.');
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    if (!active) return;
    setBusy(true);
    setError('');
    try {
      await request(`/api/transfers/${active.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelada desde el panel de transferencias' }),
      });
      notify('Transferencia cancelada; la reserva, si existía, fue liberada.');
      await refresh();
      await openTransfer(active.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cancelar la transferencia.');
    } finally {
      setBusy(false);
    }
  };
  const filtered = useMemo(
    () =>
      transfers.filter((row) => {
        const matchesStatus = filter === 'all' || row.status === filter;
        const matchesSearch =
          !search ||
          `${row.transfer_number} ${row.from_warehouse_name} ${row.to_warehouse_name} ${row.reason}`
            .toLowerCase()
            .includes(search.toLowerCase());
        return matchesStatus && matchesSearch;
      }),
    [transfers, filter, search],
  );
  const physicalWarehouses = warehouses.filter((w) => w.type === 'physical');
  const sourceStock = inventory.filter(
    (item) =>
      item.warehouse_id === form.from_warehouse_id &&
      item.stock_status === 'available' &&
      Number(item.quantity) > 0,
  );
  const availableTargets = locations.filter(
    (location) =>
      location.warehouse_id === form.to_warehouse_id &&
      location.status === 'active' &&
      location.location_type !== 'transit' &&
      location.location_type !== 'dispatch',
  );
  const counts = {
    pending: transfers.filter((row) => row.status === 'requested').length,
    approved: transfers.filter((row) => ['approved', 'partially_shipped'].includes(row.status))
      .length,
    transit: transfers.filter((row) => ['in_transit', 'partially_received'].includes(row.status))
      .length,
    received: transfers.filter((row) => row.status === 'received').length,
  };
  const updateReceipt = (id: string, key: string, value: any) =>
    setReceiveQuantities((current: Row) => ({
      ...current,
      [id]: { ...current[id], [key]: value },
    }));
  return (
    <div className="logistics-layout transfers-page">
      <Navbar />
      <main className="logistics-content">
        <div className="container">
          <header className="transfers-header">
            <div>
              <p className="eyebrow">LOGÍSTICA · MOVIMIENTOS ENTRE SUCURSALES</p>
              <h1>Transferencias</h1>
              <p>
                Solicita, aprueba, despacha y recibe mercancía con saldo reservado y trazabilidad
                por lote.
              </p>
            </div>
            <div className="transfers-header-actions">
              <button
                className="storage-icon-button"
                onClick={() => void refresh()}
                aria-label="Actualizar transferencias"
              >
                <RefreshCw size={17} />
              </button>
              {canRequest && (
                <button
                  className="action-btn"
                  onClick={() => {
                    setError('');
                    setShowCreate(true);
                  }}
                >
                  <Plus size={16} /> Nueva transferencia
                </button>
              )}
            </div>
          </header>
          <section className="transfer-kpis">
            <article>
              <span>Por aprobar</span>
              <strong>{counts.pending}</strong>
              <small>
                <Clock3 size={13} /> Requieren autorización
              </small>
            </article>
            <article>
              <span>Por despachar</span>
              <strong>{counts.approved}</strong>
              <small>
                <Package size={13} /> Aprobadas y reservadas
              </small>
            </article>
            <article>
              <span>En tránsito / recepción</span>
              <strong>{counts.transit}</strong>
              <small>
                <Truck size={13} /> Movimientos abiertos
              </small>
            </article>
            <article>
              <span>Recibidas</span>
              <strong>{counts.received}</strong>
              <small>
                <CheckCircle2 size={13} /> Cerradas con trazabilidad
              </small>
            </article>
          </section>
          {error && (
            <div className="storage-alert error" role="alert">
              {error}
              <button onClick={() => setError('')}>Cerrar</button>
            </div>
          )}
          {notice && (
            <div className="storage-alert success">
              <Check size={16} />
              {notice}
            </div>
          )}
          <section className="storage-panel transfer-list-panel">
            <div className="storage-panel-heading">
              <div>
                <h2>
                  <ArrowLeftRight size={20} /> Flujo de transferencias
                </h2>
                <p>
                  De la solicitud a la recepción destino; los faltantes y daños quedan asentados por
                  separado.
                </p>
              </div>
              <label className="storage-search">
                <input
                  placeholder="Buscar número, bodega o motivo…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
            </div>
            <div className="transfer-filters">
              {statusOptions.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={filter === value ? 'active' : ''}
                  onClick={() => setFilter(value)}
                >
                  {value === 'all' ? 'Todas' : statusLabels[value]}
                </button>
              ))}
            </div>
            {filtered.length === 0 ? (
              <div className="transfer-empty">
                <ArrowLeftRight size={30} />
                <strong>No hay transferencias en esta vista</strong>
                <span>Inicia una solicitud desde una bodega de origen para comenzar el flujo.</span>
              </div>
            ) : (
              <div className="storage-table-wrap">
                <table className="transfer-table">
                  <thead>
                    <tr>
                      <th>Transferencia / motivo</th>
                      <th>Origen</th>
                      <th>Destino</th>
                      <th>Mercancía</th>
                      <th>Estado</th>
                      <th>Solicitó</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <strong>{row.transfer_number}</strong>
                          <small>{row.reason}</small>
                          <small>{new Date(row.created_at).toLocaleString('es-EC')}</small>
                        </td>
                        <td>
                          {row.from_warehouse_name}
                          <small>
                            {row.from_branch_name} · {row.from_warehouse_code}
                          </small>
                        </td>
                        <td>
                          {row.to_warehouse_name}
                          <small>
                            {row.to_branch_name} · {row.to_location_code}
                          </small>
                        </td>
                        <td>
                          {row.line_count} productos
                          <small>
                            {row.resolved_units}/{row.requested_units} unidades recibidas o con
                            diferencia
                          </small>
                        </td>
                        <td>
                          <span className={`transfer-status ${row.status}`}>
                            {statusLabels[row.status]}
                          </span>
                        </td>
                        <td>{row.requested_by_name || 'Usuario'}</td>
                        <td>
                          <button
                            className="storage-text-button"
                            onClick={() => void openTransfer(row.id)}
                          >
                            Ver detalle <ArrowRight size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {active && (
            <section className="transfer-detail storage-panel">
              <div className="transfer-detail-heading">
                <div>
                  <span className="transfer-number">{active.transfer_number}</span>
                  <h2>{active.reason}</h2>
                  <p>
                    <Warehouse size={14} /> {active.from_warehouse_name} ({active.from_branch_name}){' '}
                    <ArrowRight size={14} /> {active.to_warehouse_name} ({active.to_branch_name}) ·{' '}
                    {active.to_location_code}
                  </p>
                </div>
                <div className="transfer-detail-actions">
                  <span className={`transfer-status ${active.status}`}>
                    {statusLabels[active.status]}
                  </span>
                  <button
                    className="storage-icon-button"
                    aria-label="Cerrar detalle"
                    onClick={() => setActive(null)}
                  >
                    <X size={17} />
                  </button>
                </div>
              </div>
              <div className="transfer-lines-wrap">
                <table className="transfer-table">
                  <thead>
                    <tr>
                      <th>Artículo / lote</th>
                      <th>Ubicación de origen</th>
                      <th>Solicitado</th>
                      <th>Despachado</th>
                      <th>Conforme</th>
                      <th>Dañado</th>
                      <th>Perdido</th>
                      <th>Pendiente</th>
                    </tr>
                  </thead>
                  <tbody>
                    {active.items.map((line: Row) => (
                      <tr key={line.id}>
                        <td>
                          <strong>{line.product_name}</strong>
                          <small>
                            {line.sku} · {line.batch_number}
                            {line.expiration_date
                              ? ` · vence ${new Date(line.expiration_date).toLocaleDateString('es-EC')}`
                              : ''}
                          </small>
                        </td>
                        <td>{line.source_location_code}</td>
                        <td>{line.requested_quantity}</td>
                        <td>{line.shipped_quantity}</td>
                        <td>{line.received_quantity}</td>
                        <td>{line.damaged_quantity}</td>
                        <td>{line.lost_quantity}</td>
                        <td>
                          {line.pending_ship_quantity > 0
                            ? `${line.pending_ship_quantity} por despachar`
                            : line.pending_receive_quantity}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="transfer-actions-grid">
                {active.status === 'requested' && canApprove && (
                  <form
                    className="transfer-action-card"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void approve();
                    }}
                  >
                    <div className="transfer-action-title">
                      <ShieldCheck size={18} />
                      <div>
                        <strong>Aprobar solicitud</strong>
                        <small>Valida y reserva el stock en origen.</small>
                      </div>
                    </div>
                    <label>
                      Nota de aprobación
                      <input
                        value={approvalNotes}
                        onChange={(e) => setApprovalNotes(e.target.value)}
                        placeholder="Observación opcional"
                      />
                    </label>
                    <button className="action-btn" disabled={busy}>
                      <Check size={15} /> Aprobar y reservar
                    </button>
                  </form>
                )}
                {['approved', 'partially_shipped', 'partially_received'].includes(active.status) &&
                  canShip && (
                    <form className="transfer-action-card" onSubmit={ship}>
                      <div className="transfer-action-title">
                        <Truck size={18} />
                        <div>
                          <strong>Preparar y despachar origen</strong>
                          <small>Registra la cantidad de cada línea que sale hacia tránsito.</small>
                        </div>
                      </div>
                      <div className="transfer-quantity-list">
                        {active.items
                          .filter((line: Row) => Number(line.pending_ship_quantity) > 0)
                          .map((line: Row) => (
                            <label key={line.id}>
                              <span>
                                {line.product_name}
                                <small>
                                  {line.pending_ship_quantity} unidades reservadas pendientes · lote{' '}
                                  {line.batch_number}
                                </small>
                              </span>
                              <input
                                type="number"
                                min="0"
                                max={line.pending_ship_quantity}
                                value={shipQuantities[line.id] ?? ''}
                                onChange={(e) =>
                                  setShipQuantities({
                                    ...shipQuantities,
                                    [line.id]: e.target.value,
                                  })
                                }
                              />
                            </label>
                          ))}
                      </div>
                      <label>
                        Nota de despacho
                        <input
                          value={shipNotes}
                          onChange={(e) => setShipNotes(e.target.value)}
                          placeholder="Transportista, guía, sello o referencia"
                        />
                      </label>
                      <button className="action-btn" disabled={busy}>
                        <Send size={15} /> Confirmar salida a tránsito
                      </button>
                    </form>
                  )}
                {['in_transit', 'partially_shipped', 'partially_received'].includes(
                  active.status,
                ) &&
                  canReceive && (
                    <form className="transfer-action-card" onSubmit={receive}>
                      <div className="transfer-action-title">
                        <ArrowDownLeft size={18} />
                        <div>
                          <strong>Recibir en destino</strong>
                          <small>
                            Separa recepción conforme, dañada y pérdida; lo pendiente permanece en
                            tránsito.
                          </small>
                        </div>
                      </div>
                      <div className="transfer-quantity-list">
                        {active.items
                          .filter((line: Row) => Number(line.pending_receive_quantity) > 0)
                          .map((line: Row) => (
                            <div className="transfer-receive-line" key={line.id}>
                              <span>
                                {line.product_name}
                                <small>
                                  {line.pending_receive_quantity} unidades pendientes · lote{' '}
                                  {line.batch_number}
                                </small>
                              </span>
                              <label>
                                Conforme
                                <input
                                  type="number"
                                  min="0"
                                  max={line.pending_receive_quantity}
                                  value={receiveQuantities[line.id]?.received ?? ''}
                                  onChange={(e) =>
                                    updateReceipt(line.id, 'received', e.target.value)
                                  }
                                />
                              </label>
                              <label>
                                Dañado
                                <input
                                  type="number"
                                  min="0"
                                  max={line.pending_receive_quantity}
                                  value={receiveQuantities[line.id]?.damaged ?? ''}
                                  onChange={(e) =>
                                    updateReceipt(line.id, 'damaged', e.target.value)
                                  }
                                />
                              </label>
                              <label>
                                Perdido
                                <input
                                  type="number"
                                  min="0"
                                  max={line.pending_receive_quantity}
                                  value={receiveQuantities[line.id]?.lost ?? ''}
                                  onChange={(e) => updateReceipt(line.id, 'lost', e.target.value)}
                                />
                              </label>
                              <label className="transfer-difference-note">
                                Nota de diferencia
                                <input
                                  value={receiveQuantities[line.id]?.notes || ''}
                                  onChange={(e) => updateReceipt(line.id, 'notes', e.target.value)}
                                  placeholder="Acta, evidencia o detalle"
                                />
                              </label>
                            </div>
                          ))}
                      </div>
                      <label>
                        Nota general de recepción
                        <input
                          value={receiveNotes}
                          onChange={(e) => setReceiveNotes(e.target.value)}
                          placeholder="Número de acta o responsable de entrega"
                        />
                      </label>
                      <button className="action-btn" disabled={busy}>
                        <ClipboardCheck size={15} /> Registrar recepción / diferencias
                      </button>
                    </form>
                  )}
                {['requested', 'approved'].includes(active.status) && canCancel && (
                  <div className="transfer-action-card transfer-cancel-card">
                    <div className="transfer-action-title">
                      <X size={18} />
                      <div>
                        <strong>Cancelar antes del despacho</strong>
                        <small>
                          {active.status === 'approved'
                            ? 'La reserva de origen se libera de forma segura.'
                            : 'La solicitud no ha reservado inventario.'}
                        </small>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="storage-text-button danger"
                      disabled={busy}
                      onClick={() => void cancel()}
                    >
                      Cancelar transferencia
                    </button>
                  </div>
                )}
              </div>

              <div className="transfer-history">
                <h3>
                  <Clock3 size={17} /> Trazabilidad completa
                </h3>
                <div className="transfer-timeline">
                  {active.events.map((event: Row) => (
                    <article key={event.id}>
                      <span className={`transfer-timeline-icon ${event.event_type}`}>
                        {event.event_type === 'received' ? (
                          <CheckCircle2 size={15} />
                        ) : event.event_type === 'approved' ? (
                          <ShieldCheck size={15} />
                        ) : event.event_type === 'shipped' ? (
                          <Truck size={15} />
                        ) : (
                          <ArrowLeftRight size={15} />
                        )}
                      </span>
                      <div>
                        <strong>{eventLabels[event.event_type] || event.event_type}</strong>
                        <small>
                          {new Date(event.created_at).toLocaleString('es-EC')} ·{' '}
                          {event.created_by_name || 'Sistema'}
                          {event.notes ? ` · ${event.notes}` : ''}
                        </small>
                        {event.details?.items?.length > 0 && (
                          <small>
                            {event.details.items
                              .map(
                                (line: Row) =>
                                  `${line.quantity ?? `${line.received_quantity || 0} recibidas, ${line.damaged_quantity || 0} dañadas, ${line.lost_quantity || 0} perdidas`}`,
                              )
                              .join(' · ')}
                          </small>
                        )}
                      </div>
                      <span>{statusLabels[event.to_status] || event.to_status}</span>
                    </article>
                  ))}
                </div>
                {active.receipts.map((receipt: Row) => (
                  <div className="transfer-receipt-card" key={receipt.id}>
                    <strong>
                      {receipt.receipt_number} ·{' '}
                      {new Date(receipt.received_at).toLocaleString('es-EC')}
                    </strong>
                    <small>
                      Recibió: {receipt.received_by_name || 'Usuario'}
                      {receipt.notes ? ` · ${receipt.notes}` : ''}
                    </small>
                    <p>
                      {receipt.items
                        .map(
                          (line: Row) =>
                            `${line.product_name} (${line.batch_number}): ${line.received_quantity} conformes, ${line.damaged_quantity} dañadas, ${line.lost_quantity} perdidas`,
                        )
                        .join(' · ')}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {showCreate && (
            <div
              className="storage-modal-backdrop"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setShowCreate(false);
              }}
            >
              <form className="storage-modal transfer-create-modal" onSubmit={createTransfer}>
                <div className="storage-panel-heading">
                  <div>
                    <p className="eyebrow">NUEVA SOLICITUD</p>
                    <h2>Transferencia de inventario</h2>
                    <p>La solicitud requiere aprobación antes de reservar mercancía.</p>
                  </div>
                  <button
                    type="button"
                    className="storage-icon-button"
                    aria-label="Cerrar"
                    onClick={() => setShowCreate(false)}
                  >
                    <X size={17} />
                  </button>
                </div>
                <div className="storage-form-grid">
                  <label>
                    Bodega de origen
                    <select
                      required
                      value={form.from_warehouse_id}
                      onChange={(e) => {
                        setForm({ ...form, from_warehouse_id: e.target.value });
                        setSelectedStock([]);
                      }}
                    >
                      <option value="">Selecciona origen…</option>
                      {physicalWarehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name} · {w.branch_name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Bodega destino
                    <select
                      required
                      value={form.to_warehouse_id}
                      onChange={(e) =>
                        setForm({ ...form, to_warehouse_id: e.target.value, to_location_id: '' })
                      }
                    >
                      <option value="">Selecciona destino…</option>
                      {physicalWarehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name} · {w.branch_name}
                          {w.id === form.from_warehouse_id ? ' · misma bodega' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="wide">
                    Ubicación destino
                    <select
                      required
                      value={form.to_location_id}
                      onChange={(e) => setForm({ ...form, to_location_id: e.target.value })}
                    >
                      <option value="">Selecciona ubicación…</option>
                      {availableTargets.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.code} · {l.name} · {l.warehouse_name} ·{' '}
                          {l.location_type === 'quarantine' ? 'Cuarentena' : l.location_type}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="wide">
                    Motivo de la transferencia
                    <input
                      required
                      value={form.reason}
                      onChange={(e) => setForm({ ...form, reason: e.target.value })}
                      placeholder="Reposición de sucursal, reubicación, pedido interno…"
                    />
                  </label>
                  <label className="wide">
                    Notas
                    <input
                      value={form.notes}
                      onChange={(e) => setForm({ ...form, notes: e.target.value })}
                      placeholder="Referencia u observaciones"
                    />
                  </label>
                </div>
                <div className="transfer-stock-picker">
                  <div>
                    <h3>Inventario de origen</h3>
                    <p>
                      Selecciona artículos disponibles y cantidades a solicitar. Se reservarán al
                      aprobar.
                    </p>
                  </div>
                  {sourceStock.length === 0 ? (
                    <div className="transfer-empty compact">
                      No hay saldo disponible en la bodega seleccionada.
                    </div>
                  ) : (
                    <div className="storage-table-wrap">
                      <table className="transfer-table">
                        <thead>
                          <tr>
                            <th></th>
                            <th>Producto / lote</th>
                            <th>Ubicación</th>
                            <th>Disponible</th>
                            <th>Cantidad solicitada</th>
                          </tr>
                        </thead>
                        <tbody>
                          {sourceStock.map((row) => (
                            <tr key={row.inventory_id}>
                              <td>
                                <input
                                  type="checkbox"
                                  checked={selectedStock.includes(row.inventory_id)}
                                  onChange={(e) =>
                                    setSelectedStock((current) =>
                                      e.target.checked
                                        ? [...current, row.inventory_id]
                                        : current.filter((id) => id !== row.inventory_id),
                                    )
                                  }
                                />
                              </td>
                              <td>
                                <strong>{row.product_name}</strong>
                                <small>
                                  {row.sku} · {row.batch_number}
                                </small>
                              </td>
                              <td>{row.location_code}</td>
                              <td>{row.quantity}</td>
                              <td>
                                <input
                                  className="transfer-quantity-input"
                                  type="number"
                                  min="1"
                                  max={row.quantity}
                                  value={lineQuantities[row.inventory_id] ?? ''}
                                  onChange={(e) => {
                                    setLineQuantities({
                                      ...lineQuantities,
                                      [row.inventory_id]: e.target.value,
                                    });
                                    if (!selectedStock.includes(row.inventory_id))
                                      setSelectedStock([...selectedStock, row.inventory_id]);
                                  }}
                                  disabled={!selectedStock.includes(row.inventory_id)}
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
                <div className="transfer-create-actions">
                  <button
                    type="button"
                    className="storage-text-button"
                    onClick={() => setShowCreate(false)}
                  >
                    Volver
                  </button>
                  <button
                    className="action-btn"
                    disabled={busy || !canRequest || !selectedStock.length}
                  >
                    <Plus size={15} /> Crear solicitud para aprobación
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
