'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  BadgeCheck,
  Check,
  ClipboardCheck,
  ClipboardList,
  Clock3,
  FileSearch,
  PackageCheck,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Warehouse,
  X,
} from 'lucide-react';
import Navbar from '../../components/Navbar';
import { useAuth } from '../../components/AuthProvider';
import { getIdempotencyRequest } from '../../lib/idempotency';

type Row = Record<string, any>;
const returnStatus: Record<string, string> = {
  pending: 'Pendiente de autorización',
  authorized: 'Autorizada · por recibir',
  received: 'Recibida · por inspeccionar',
  inspected: 'Inspeccionada · por resolver',
  resolved: 'Resuelta',
  rejected: 'Rechazada',
  completed: 'Completada',
};
const dispositions: Record<string, string> = {
  sellable: 'Vendible',
  repair: 'Reparable',
  quarantine: 'Cuarentena',
  scrap: 'Desecho',
};
const conditions: Record<string, string> = {
  sealed: 'Sellado',
  opened: 'Abierto',
  damaged: 'Dañado',
  defective: 'Defectuoso',
  unknown: 'Por inspeccionar',
};

export default function LogisticsOperationsPage({ kind }: { kind: 'returns' | 'inventory' }) {
  const { token, user } = useAuth();
  const [context, setContext] = useState<Row>({
    sales: [],
    receipts: [],
    warehouses: [],
    inventory: [],
    sale_lines: [],
    receipt_lines: [],
    stock: [],
    serials: [],
    counts: [],
  });
  const [rows, setRows] = useState<Row[]>([]);
  const [movements, setMovements] = useState<Row[]>([]);
  const [trace, setTrace] = useState<Row[]>([]);
  const [activeCount, setActiveCount] = useState<Row | null>(null);
  const [countValues, setCountValues] = useState<Row>({});
  const [direction, setDirection] = useState<'customer' | 'supplier'>('customer');
  const [sourceId, setSourceId] = useState('');
  const [selectedLines, setSelectedLines] = useState<string[]>([]);
  const [quantities, setQuantities] = useState<Row>({});
  const [returnWarehouse, setReturnWarehouse] = useState('');
  const [inspection, setInspection] = useState<Row>({});
  const [receivedQuantities, setReceivedQuantities] = useState<Row>({});
  const [resolution, setResolution] = useState('restock');
  const [search, setSearch] = useState('');
  const [traceQuery, setTraceQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showCreate, setShowCreate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const can = user?.role === 'admin';
  const has = (permission: string) => can || Boolean(user?.permissions?.includes(permission));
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
      const result = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(
          Array.isArray(result.message)
            ? result.message.join(', ')
            : result.message || 'No se pudo completar la operación.',
        );
      idem?.complete();
      return result;
    },
    [token],
  );
  const refresh = useCallback(async () => {
    if (!token) return;
    setError('');
    try {
      if (kind === 'returns') {
        const [ctx, list] = await Promise.all([
          request('/api/logistics/returns/context'),
          request('/api/logistics/returns'),
        ]);
        setContext((current) => ({
          ...current,
          ...ctx,
          sales: Array.isArray(ctx.sales) ? ctx.sales : [],
          receipts: Array.isArray(ctx.receipts) ? ctx.receipts : [],
          warehouses: Array.isArray(ctx.warehouses) ? ctx.warehouses : [],
          sale_lines: Array.isArray(ctx.sale_lines) ? ctx.sale_lines : [],
          receipt_lines: Array.isArray(ctx.receipt_lines) ? ctx.receipt_lines : [],
        }));
        setRows(Array.isArray(list) ? list : []);
        if (!returnWarehouse && ctx.warehouses?.[0]) setReturnWarehouse(ctx.warehouses[0].id);
      } else {
        const [ctx, log] = await Promise.all([
          request('/api/logistics/inventory/context'),
          request('/api/logistics/inventory/movements'),
        ]);
        setContext((current) => ({
          ...current,
          ...ctx,
          stock: Array.isArray(ctx.stock) ? ctx.stock : [],
          warehouses: Array.isArray(ctx.warehouses) ? ctx.warehouses : [],
          serials: Array.isArray(ctx.serials) ? ctx.serials : [],
          counts: Array.isArray(ctx.counts) ? ctx.counts : [],
        }));
        setRows(Array.isArray(ctx.counts) ? ctx.counts : []);
        setMovements(Array.isArray(log) ? log : []);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron cargar los datos.');
    }
  }, [kind, request, token, returnWarehouse]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const action = async (path: string, method = 'POST', body: Row = {}) => {
    setBusy(true);
    setError('');
    try {
      await request(path, { method, body: JSON.stringify(body) });
      setNotice('Cambios guardados.');
      window.setTimeout(() => setNotice(''), 3500);
      await refresh();
      if (activeCount?.id && kind === 'inventory') await openCount(activeCount.id);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar la operación.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const sourceLines =
    direction === 'customer'
      ? (Array.isArray(context.sale_lines) ? context.sale_lines : []).filter(
          (line: Row) => line.sale_id === sourceId,
        )
      : (Array.isArray(context.receipt_lines) ? context.receipt_lines : []).filter(
          (line: Row) => line.receipt_id === sourceId,
        );
  const toggleLine = (id: string) =>
    setSelectedLines((current) =>
      current.includes(id) ? current.filter((x) => x !== id) : [...current, id],
    );
  const createReturn = async (e: FormEvent) => {
    e.preventDefault();
    const source = direction === 'customer' ? { sale_id: sourceId } : { receipt_id: sourceId };
    const items = selectedLines
      .map((id) => ({ source_line_id: id, quantity: Number(quantities[id] || 0) }))
      .filter((line) => line.quantity > 0);
    if (!items.length) {
      setError('Selecciona artículos e ingresa cantidades.');
      return;
    }
    const ok = await action('/api/logistics/returns', 'POST', {
      direction,
      ...source,
      reason: (document.getElementById('return-reason') as HTMLInputElement)?.value,
      transport_cost: Number(
        (document.getElementById('return-cost') as HTMLInputElement)?.value || 0,
      ),
      warranty_until:
        (document.getElementById('return-warranty') as HTMLInputElement)?.value || null,
      warehouse_id: returnWarehouse,
      items,
    });
    if (ok) {
      setShowCreate(false);
      setSourceId('');
      setSelectedLines([]);
      setQuantities({});
    }
  };
  const openCount = async (id: string) => {
    try {
      const count = await request(`/api/logistics/inventory/counts/${id}`);
      setActiveCount(count);
      setCountValues(
        Object.fromEntries(count.lines.map((line: Row) => [line.id, line.counted_quantity ?? ''])),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo abrir el conteo.');
    }
  };
  const createCount = async (type: 'cycle' | 'full') => {
    const warehouse = context.warehouses?.[0]?.id;
    if (!warehouse) {
      setError('No hay bodegas habilitadas.');
      return;
    }
    const result = await action('/api/logistics/inventory/counts', 'POST', {
      warehouse_id: warehouse,
      count_type: type,
    });
    if (result) {
      await refresh();
      const created = await request('/api/logistics/inventory/counts');
      if (created[0]) await openCount(created[0].id);
    }
  };
  const saveCount = async () => {
    if (!activeCount) return;
    const lines = activeCount.lines
      .filter((line: Row) => countValues[line.id] !== '' && countValues[line.id] !== null)
      .map((line: Row) => ({
        id: line.id,
        counted_quantity: Number(countValues[line.id]),
        reason: line.reason || '',
      }));
    await action(`/api/logistics/inventory/counts/${activeCount.id}/lines`, 'PATCH', { lines });
  };
  const searchTrace = async (e: FormEvent) => {
    e.preventDefault();
    try {
      setTrace(await request(`/api/logistics/inventory/trace?q=${encodeURIComponent(traceQuery)}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo consultar la trazabilidad.');
    }
  };
  const filteredReturns = useMemo(
    () =>
      rows.filter((row) => {
        const text =
          `${row.return_number} ${row.sale_number} ${row.customer_name} ${row.supplier_name} ${row.reason}`.toLowerCase();
        return (
          (statusFilter === 'all' || row.status === statusFilter) &&
          (!search || text.includes(search.toLowerCase()))
        );
      }),
    [rows, statusFilter, search],
  );
  const filteredStock = useMemo(
    () =>
      (Array.isArray(context.stock) ? context.stock : []).filter(
        (row: Row) =>
          !search ||
          `${row.product_name} ${row.sku} ${row.batch_number} ${row.warehouse_name} ${row.location_code}`
            .toLowerCase()
            .includes(search.toLowerCase()),
      ),
    [context.stock, search],
  );
  const title =
    kind === 'returns'
      ? 'Logística inversa y devoluciones'
      : 'Inventarios y trazabilidad logística';
  return (
    <div
      className={`logistics-layout logistics-ops-page ${kind === 'returns' ? 'returns-ops' : 'inventory-ops'}`}
    >
      <Navbar />
      <main className="logistics-content">
        <div className="container">
          <header className="ops-header">
            <div>
              <p className="eyebrow">
                LOGÍSTICA ·{' '}
                {kind === 'returns' ? 'DEVOLUCIONES Y GARANTÍAS' : 'INVENTARIO Y TRAZABILIDAD'}
              </p>
              <h1>{title}</h1>
              <p>
                {kind === 'returns'
                  ? 'Autoriza, recibe, inspecciona y resuelve cada devolución con trazabilidad al origen.'
                  : 'Consulta existencias por bodega, sigue lotes y registra conteos con conciliación autorizada.'}
              </p>
            </div>
            <div className="ops-header-actions">
              <button
                className="storage-icon-button"
                onClick={() => void refresh()}
                aria-label="Actualizar"
              >
                <RefreshCw size={16} />
              </button>
              {kind === 'returns' && has('returns.manage') && (
                <button
                  className="action-btn"
                  onClick={() => {
                    setError('');
                    setShowCreate(true);
                  }}
                >
                  <Plus size={15} /> Nueva devolución
                </button>
              )}
              {kind === 'inventory' && has('logistics_inventory.count') && (
                <>
                  <button
                    className="action-btn secondary"
                    onClick={() => void createCount('cycle')}
                  >
                    <ClipboardCheck size={15} /> Conteo cíclico
                  </button>
                  <button className="action-btn" onClick={() => void createCount('full')}>
                    <Warehouse size={15} /> Conteo general
                  </button>
                </>
              )}
            </div>
          </header>
          {error && (
            <div className="storage-alert error" role="alert">
              <span>{error}</span>
              <button onClick={() => setError('')}>Cerrar</button>
            </div>
          )}
          {notice && (
            <div className="storage-alert success">
              <Check size={15} />
              {notice}
            </div>
          )}
          {kind === 'returns' ? (
            <>
              <section className="ops-kpis">
                <article>
                  <span>Pendientes autorización</span>
                  <strong>{rows.filter((r) => r.status === 'pending').length}</strong>
                  <small>
                    <Clock3 size={13} /> Revisar motivo y origen
                  </small>
                </article>
                <article>
                  <span>En proceso</span>
                  <strong>
                    {
                      rows.filter((r) => ['authorized', 'received', 'inspected'].includes(r.status))
                        .length
                    }
                  </strong>
                  <small>
                    <RotateCcw size={13} /> Recepción e inspección
                  </small>
                </article>
                <article>
                  <span>Resueltas</span>
                  <strong>{rows.filter((r) => r.status === 'resolved').length}</strong>
                  <small>
                    <BadgeCheck size={13} /> Disposición registrada
                  </small>
                </article>
                <article>
                  <span>Garantías activas</span>
                  <strong>
                    {
                      rows.filter(
                        (r) => r.warranty_until && new Date(r.warranty_until) >= new Date(),
                      ).length
                    }
                  </strong>
                  <small>
                    <ShieldCheck size={13} /> Con fecha de cobertura
                  </small>
                </article>
              </section>
              <section className="storage-panel">
                <div className="storage-panel-heading">
                  <div>
                    <h2>
                      <RotateCcw size={18} /> Devoluciones y reclamos
                    </h2>
                    <p>Flujo de retorno enlazado a la venta o recepción original.</p>
                  </div>
                  <div className="ops-list-tools">
                    <label className="storage-search">
                      <Search size={14} />
                      <input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Buscar devolución, cliente, proveedor…"
                      />
                    </label>
                    <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                      <option value="all">Todos los estados</option>
                      {Object.entries(returnStatus).map(([s, l]) => (
                        <option key={s} value={s}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {filteredReturns.length === 0 ? (
                  <div className="ops-empty">
                    <PackageCheck size={28} />
                    <strong>No hay devoluciones registradas</strong>
                    <span>Registra una devolución para iniciar autorización e inspección.</span>
                  </div>
                ) : (
                  <div className="ops-return-list">
                    {filteredReturns.map((row) => {
                      const items = Array.isArray(row.items) ? row.items : [];
                      const inspectForm = inspection[row.id] || {};
                      return (
                        <article className="ops-return-card" key={row.id}>
                          <div className="ops-return-head">
                            <div>
                              <span className="ops-code">{row.return_number}</span>
                              <h3>
                                {row.direction === 'supplier'
                                  ? 'Devolución a proveedor'
                                  : 'Devolución de cliente'}{' '}
                                · {row.customer_name || row.supplier_name || 'Origen'}
                              </h3>
                              <p>
                                {row.sale_number
                                  ? `Venta ${row.sale_number}${row.fulfillment_number ? ` · Despacho ${row.fulfillment_number}` : ''}`
                                  : row.direction === 'supplier'
                                    ? `Recepción ${row.source_receipt_number || 'de proveedor'}`
                                    : ''}{' '}
                                · {new Date(row.created_at).toLocaleString('es-EC')} · {row.reason}
                              </p>
                            </div>
                            <span className={`ops-state ${row.status}`}>
                              {returnStatus[row.status] || row.status}
                            </span>
                          </div>
                          <div className="ops-return-meta">
                            <span>
                              {row.line_count} líneas · {row.requested_units} unidades solicitadas ·{' '}
                              {row.direction === 'supplier' && row.status === 'resolved'
                                ? `${row.requested_units} enviadas`
                                : `${row.received_units} recibidas`}
                            </span>
                            <span>Bodega: {row.warehouse_name || 'Pendiente'}</span>
                            <span>Retorno: ${Number(row.transport_cost || 0).toFixed(2)}</span>
                            {row.warranty_until && (
                              <span>
                                Garantía hasta{' '}
                                {new Date(row.warranty_until).toLocaleDateString('es-EC')}
                              </span>
                            )}
                          </div>
                          <div className="ops-return-lines">
                            {items.map((line: Row) => (
                              <div key={line.id}>
                                <span>
                                  <strong>{line.product_name}</strong>
                                  <small>
                                    {line.sku} · lote {line.batch_number || '—'}
                                  </small>
                                </span>
                                <span>
                                  {row.direction === 'supplier' && row.status === 'resolved'
                                    ? line.quantity
                                    : line.received_quantity}
                                  /{line.quantity} u.
                                </span>
                                <span className={`ops-disposition ${line.disposition}`}>
                                  {dispositions[line.disposition] ||
                                    conditions[line.condition] ||
                                    'Pendiente'}
                                </span>
                              </div>
                            ))}
                          </div>
                          {row.events?.length > 0 && (
                            <div className="ops-return-events">
                              {row.events.map((event: Row, index: number) => (
                                <small key={`${event.event_type}-${index}`}>
                                  <Clock3 size={12} />
                                  {event.event_type} ·{' '}
                                  {new Date(event.created_at).toLocaleString('es-EC')} ·{' '}
                                  {event.created_by_name || 'Sistema'}
                                  {event.notes ? ` · ${event.notes}` : ''}
                                </small>
                              ))}
                            </div>
                          )}
                          {row.status === 'pending' && has('returns.manage') && (
                            <div className="ops-return-actions">
                              <button
                                className="action-btn"
                                disabled={busy}
                                onClick={() =>
                                  void action(
                                    `/api/logistics/returns/${row.id}/authorize`,
                                    'PATCH',
                                    { notes: '' },
                                  )
                                }
                              >
                                <ShieldCheck size={14} /> Autorizar
                              </button>
                              <button
                                className="storage-text-button danger"
                                disabled={busy}
                                onClick={() => {
                                  const reason = window.prompt('Motivo del rechazo:');
                                  if (reason)
                                    void action(
                                      `/api/logistics/returns/${row.id}/reject`,
                                      'PATCH',
                                      { notes: reason },
                                    );
                                }}
                              >
                                Rechazar
                              </button>
                            </div>
                          )}
                          {row.status === 'authorized' &&
                            row.direction === 'supplier' &&
                            has('returns.resolve') && (
                              <div className="ops-workflow-box">
                                <strong>Despachar devolución al proveedor</strong>
                                <p className="ops-workflow-hint">
                                  Se descontarán las cantidades autorizadas de los lotes disponibles
                                  y se registrará la salida en el kardex.
                                </p>
                                <button
                                  className="action-btn"
                                  disabled={busy}
                                  onClick={() =>
                                    void action(
                                      `/api/logistics/returns/${row.id}/ship-to-supplier`,
                                      'POST',
                                      { notes: 'Despacho al proveedor confirmado' },
                                    )
                                  }
                                >
                                  <ArrowDownToLine size={14} /> Confirmar salida al proveedor
                                </button>
                              </div>
                            )}
                          {row.status === 'authorized' &&
                            row.direction === 'customer' &&
                            has('returns.receive') && (
                              <div className="ops-workflow-box">
                                <strong>Registrar recepción física</strong>
                                <div className="ops-workflow-controls">
                                  <label>
                                    Bodega
                                    <select
                                      value={returnWarehouse}
                                      onChange={(e) => setReturnWarehouse(e.target.value)}
                                    >
                                      {context.warehouses.map((w: Row) => (
                                        <option key={w.id} value={w.id}>
                                          {w.name}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                </div>
                                <div className="ops-receive-list">
                                  {items.map((line: Row) => (
                                    <label key={line.id}>
                                      <span>
                                        {line.product_name}
                                        <small>Autorizadas: {line.quantity}</small>
                                      </span>
                                      <input
                                        type="number"
                                        min="0"
                                        max={line.quantity}
                                        value={
                                          receivedQuantities[`${row.id}:${line.id}`] ??
                                          line.quantity
                                        }
                                        onChange={(e) =>
                                          setReceivedQuantities({
                                            ...receivedQuantities,
                                            [`${row.id}:${line.id}`]: e.target.value,
                                          })
                                        }
                                      />
                                    </label>
                                  ))}
                                </div>
                                <button
                                  className="action-btn"
                                  disabled={busy || !returnWarehouse}
                                  onClick={() =>
                                    void action(
                                      `/api/logistics/returns/${row.id}/receive`,
                                      'PATCH',
                                      {
                                        warehouse_id: returnWarehouse,
                                        notes: 'Recepción física registrada',
                                        items: items.map((line: Row) => ({
                                          id: line.id,
                                          received_quantity: Number(
                                            receivedQuantities[`${row.id}:${line.id}`] ??
                                              line.quantity,
                                          ),
                                        })),
                                      },
                                    )
                                  }
                                >
                                  <ArrowDownToLine size={14} /> Confirmar recepción parcial o
                                  completa
                                </button>
                                <small>
                                  Las unidades se reciben como pendientes de inspección; aún no se
                                  vuelven vendibles.
                                </small>
                              </div>
                            )}
                          {row.status === 'received' && has('returns.receive') && (
                            <div className="ops-workflow-box">
                              <strong>Inspeccionar condición y clasificación</strong>
                              <div className="ops-inspection-list">
                                {items
                                  .filter((line: Row) => Number(line.received_quantity) > 0)
                                  .map((line: Row) => {
                                    const val = inspectForm[line.id] || {
                                      condition: 'unknown',
                                      disposition: 'quarantine',
                                      notes: '',
                                    };
                                    return (
                                      <div key={line.id}>
                                        <span>
                                          {line.product_name} · {line.received_quantity} u.
                                        </span>
                                        <select
                                          value={val.condition}
                                          onChange={(e) =>
                                            setInspection({
                                              ...inspection,
                                              [row.id]: {
                                                ...inspectForm,
                                                [line.id]: { ...val, condition: e.target.value },
                                              },
                                            })
                                          }
                                        >
                                          {Object.entries(conditions).map(([k, v]) => (
                                            <option key={k} value={k}>
                                              {v}
                                            </option>
                                          ))}
                                        </select>
                                        <select
                                          value={val.disposition}
                                          onChange={(e) =>
                                            setInspection({
                                              ...inspection,
                                              [row.id]: {
                                                ...inspectForm,
                                                [line.id]: { ...val, disposition: e.target.value },
                                              },
                                            })
                                          }
                                        >
                                          {Object.entries(dispositions).map(([k, v]) => (
                                            <option key={k} value={k}>
                                              {v}
                                            </option>
                                          ))}
                                        </select>
                                        <input
                                          value={val.notes}
                                          onChange={(e) =>
                                            setInspection({
                                              ...inspection,
                                              [row.id]: {
                                                ...inspectForm,
                                                [line.id]: { ...val, notes: e.target.value },
                                              },
                                            })
                                          }
                                          placeholder="Hallazgo / reclamo"
                                        />
                                      </div>
                                    );
                                  })}
                              </div>
                              <button
                                className="action-btn"
                                disabled={busy}
                                onClick={() =>
                                  void action(`/api/logistics/returns/${row.id}/inspect`, 'PATCH', {
                                    notes: 'Inspección registrada',
                                    items: items
                                      .filter((line: Row) => Number(line.received_quantity) > 0)
                                      .map((line: Row) => ({
                                        id: line.id,
                                        ...(inspectForm[line.id] || {
                                          condition: 'unknown',
                                          disposition: 'quarantine',
                                        }),
                                      })),
                                  })
                                }
                              >
                                <ClipboardCheck size={14} /> Guardar inspección
                              </button>
                            </div>
                          )}
                          {row.status === 'inspected' && has('returns.resolve') && (
                            <div className="ops-workflow-box">
                              <strong>Resolver devolución</strong>
                              <div className="ops-workflow-controls">
                                <label>
                                  Resolución
                                  <select
                                    value={resolution}
                                    onChange={(e) => setResolution(e.target.value)}
                                  >
                                    <option value="restock">
                                      Reingreso vendible según inspección
                                    </option>
                                    <option value="repair">Enviar a reparación</option>
                                    <option value="quarantine">Mantener en cuarentena</option>
                                    <option value="scrap">Desecho / baja</option>
                                    <option value="replacement">Reposición al cliente</option>
                                    <option value="refund">Reembolso</option>
                                    <option value="supplier_credit">
                                      Nota de crédito de proveedor
                                    </option>
                                  </select>
                                </label>
                                <button
                                  className="action-btn"
                                  disabled={busy}
                                  onClick={() =>
                                    void action(
                                      `/api/logistics/returns/${row.id}/resolve`,
                                      'PATCH',
                                      { resolution, notes: 'Resolución final registrada' },
                                    )
                                  }
                                >
                                  <Check size={14} /> Cerrar resolución
                                </button>
                              </div>
                              <small>
                                Solo la clasificación «Vendible» vuelve a existencias disponibles.
                                Cuarentena queda bloqueada; reparación y desecho no se venden.
                              </small>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
              {showCreate && (
                <div
                  className="storage-modal-backdrop"
                  onMouseDown={(e) => {
                    if (e.target === e.currentTarget) setShowCreate(false);
                  }}
                >
                  <form className="storage-modal ops-create-modal" onSubmit={createReturn}>
                    <div className="storage-panel-heading">
                      <div>
                        <p className="eyebrow">NUEVO RETORNO</p>
                        <h2>Registrar solicitud de devolución</h2>
                        <p>
                          Queda pendiente hasta autorización; el inventario no cambia al crearla.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="storage-icon-button"
                        onClick={() => setShowCreate(false)}
                        aria-label="Cerrar"
                      >
                        <X size={16} />
                      </button>
                    </div>
                    <div className="ops-form-grid">
                      <label>
                        Tipo
                        <select
                          value={direction}
                          onChange={(e) => {
                            setDirection(e.target.value as any);
                            setSourceId('');
                            setSelectedLines([]);
                          }}
                        >
                          <option value="customer">Desde cliente</option>
                          <option value="supplier">A proveedor</option>
                        </select>
                      </label>
                      <label>
                        {direction === 'customer' ? 'Venta original' : 'Recepción de proveedor'}
                        <select
                          required
                          value={sourceId}
                          onChange={(e) => {
                            setSourceId(e.target.value);
                            setSelectedLines([]);
                          }}
                        >
                          <option value="">Selecciona…</option>
                          {(direction === 'customer' ? context.sales : context.receipts).map(
                            (source: Row) => (
                              <option key={source.id} value={source.id}>
                                {direction === 'customer'
                                  ? `${source.sale_number} · ${source.customer_name || 'Cliente'}`
                                  : `${source.receipt_number} · ${source.supplier_name}`}
                              </option>
                            ),
                          )}
                        </select>
                      </label>
                      <label>
                        Bodega de recepción
                        <select
                          value={returnWarehouse}
                          onChange={(e) => setReturnWarehouse(e.target.value)}
                        >
                          <option value="">Selecciona…</option>
                          {context.warehouses.map((w: Row) => (
                            <option key={w.id} value={w.id}>
                              {w.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="wide">
                        Motivo
                        <input
                          id="return-reason"
                          required
                          placeholder="Garantía, daño de transporte, error de pedido…"
                        />
                      </label>
                      <label>
                        Costo de transporte de retorno ($)
                        <input id="return-cost" type="number" min="0" step=".01" defaultValue="0" />
                      </label>
                      <label>
                        Garantía hasta
                        <input id="return-warranty" type="date" />
                      </label>
                    </div>
                    <div className="ops-source-lines">
                      <strong>Artículos a devolver</strong>
                      {!sourceId ? (
                        <small>Selecciona primero el documento original.</small>
                      ) : sourceLines.length === 0 ? (
                        <small>No hay unidades disponibles para devolver en este documento.</small>
                      ) : (
                        sourceLines.map((line: Row) => (
                          <label className="ops-source-line" key={line.source_line_id}>
                            <input
                              type="checkbox"
                              checked={selectedLines.includes(line.source_line_id)}
                              onChange={() => toggleLine(line.source_line_id)}
                            />
                            <span>
                              <strong>{line.product_name}</strong>
                              <small>
                                {line.sku} · Lote {line.batch_number || '—'} ·{' '}
                                {line.available_quantity} unidades disponibles
                              </small>
                            </span>
                            <input
                              type="number"
                              min="1"
                              max={line.available_quantity}
                              disabled={!selectedLines.includes(line.source_line_id)}
                              value={quantities[line.source_line_id] || ''}
                              onChange={(e) =>
                                setQuantities({
                                  ...quantities,
                                  [line.source_line_id]: e.target.value,
                                })
                              }
                              placeholder="Cantidad"
                            />
                          </label>
                        ))
                      )}
                    </div>
                    <footer className="ops-modal-actions">
                      <button
                        type="button"
                        className="storage-text-button"
                        onClick={() => setShowCreate(false)}
                      >
                        Cancelar
                      </button>
                      <button
                        className="action-btn"
                        disabled={busy || !sourceId || !selectedLines.length || !returnWarehouse}
                      >
                        <Plus size={14} /> Crear solicitud
                      </button>
                    </footer>
                  </form>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="ops-inventory-layout">
                <section className="storage-panel">
                  <div className="storage-panel-heading">
                    <div>
                      <h2>
                        <Warehouse size={18} /> Existencias por ubicación
                      </h2>
                      <p>
                        Disponible, reservado, en tránsito, lote, vencimiento y estado de calidad.
                      </p>
                    </div>
                    <label className="storage-search">
                      <Search size={14} />
                      <input
                        placeholder="Producto, SKU, lote, bodega…"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                      />
                    </label>
                  </div>
                  <div className="storage-table-wrap">
                    <table className="ops-stock-table">
                      <thead>
                        <tr>
                          <th>Producto / lote</th>
                          <th>Bodega / ubicación</th>
                          <th>Físico</th>
                          <th>Reservado</th>
                          <th>Disponible</th>
                          <th>En tránsito</th>
                          <th>Estado / vence</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredStock.map((item: Row) => (
                          <tr key={item.inventory_id}>
                            <td>
                              <strong>{item.product_name}</strong>
                              <small>
                                {item.sku} · {item.batch_number}
                              </small>
                            </td>
                            <td>
                              {item.warehouse_name}
                              <small>{item.location_code}</small>
                            </td>
                            <td>{item.physical_quantity}</td>
                            <td>{item.reserved_quantity}</td>
                            <td>{item.available_quantity}</td>
                            <td>{item.transit_quantity || 0}</td>
                            <td>
                              <span className={`ops-disposition ${item.stock_status}`}>
                                {item.stock_status === 'available,reserved'
                                  ? 'Disponible / reservado'
                                  : item.stock_status}
                              </span>
                              <small>
                                {item.quarantine_quantity > 0
                                  ? `${item.quarantine_quantity} en cuarentena · `
                                  : ''}
                                {item.damaged_quantity > 0
                                  ? `${item.damaged_quantity} dañadas · `
                                  : ''}
                                {item.expiration_date
                                  ? new Date(item.expiration_date).toLocaleDateString('es-EC')
                                  : 'Sin vencimiento'}
                              </small>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
                <section className="storage-panel">
                  <div className="storage-panel-heading">
                    <div>
                      <h2>
                        <FileSearch size={18} /> Trazabilidad hacia atrás y adelante
                      </h2>
                      <p>Busca por SKU, nombre, lote o número de serie.</p>
                    </div>
                  </div>
                  <form className="ops-trace-search" onSubmit={searchTrace}>
                    <input
                      value={traceQuery}
                      onChange={(e) => setTraceQuery(e.target.value)}
                      placeholder="SKU, lote o serie"
                    />
                    <button className="action-btn">
                      <Search size={14} /> Buscar
                    </button>
                  </form>
                  {trace.length > 0 && (
                    <div className="ops-trace-results">
                      {trace.map((item: Row) => (
                        <article key={item.inventory_id}>
                          <strong>
                            {item.product_name} · {item.batch_number}
                          </strong>
                          <small>
                            {item.sku} · {item.warehouse_name} / {item.location_code} ·{' '}
                            {item.quantity} u. · {item.stock_status}
                          </small>
                          {item.serial_numbers?.length > 0 && (
                            <small>Series: {item.serial_numbers.join(', ')}</small>
                          )}
                          <div>
                            {(item.sales || []).slice(0, 4).map((sale: Row) => (
                              <small key={sale.sale_number}>
                                Venta {sale.sale_number} · {sale.customer || 'Cliente'} ·{' '}
                                {sale.quantity} u. ·{' '}
                                {new Date(sale.date).toLocaleDateString('es-EC')}
                              </small>
                            ))}
                          </div>
                          <div>
                            {(item.returns || []).map((ret: Row) => (
                              <small key={`${ret.return_number}-${ret.date}`}>
                                Devolución {ret.return_number} · {ret.status} · {ret.quantity} u.
                              </small>
                            ))}
                          </div>
                          <div>
                            {(item.movements || []).slice(0, 6).map((m: Row, index: number) => (
                              <small key={`${m.date}-${index}`}>
                                {m.type} {m.quantity > 0 ? '+' : ''}
                                {m.quantity} · {m.reference || '—'} · {m.notes}
                              </small>
                            ))}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              </div>
              <div className="ops-inventory-lower">
                <section className="storage-panel">
                  <div className="storage-panel-heading">
                    <div>
                      <h2>
                        <ClipboardList size={18} /> Conteos cíclicos y generales
                      </h2>
                      <p>Captura cantidades, envía diferencias y reconcilia con autorización.</p>
                    </div>
                  </div>
                  {rows.length === 0 ? (
                    <div className="ops-empty compact">Todavía no hay conteos.</div>
                  ) : (
                    <div className="ops-count-list">
                      {rows.map((count: Row) => (
                        <button
                          key={count.id}
                          className={activeCount?.id === count.id ? 'active' : ''}
                          onClick={() => void openCount(count.id)}
                        >
                          <span>
                            <strong>{count.count_number}</strong>
                            <small>
                              {count.warehouse_name} ·{' '}
                              {count.count_type === 'full' ? 'General' : 'Cíclico'} ·{' '}
                              {count.counted_lines}/{count.line_count} contadas
                            </small>
                          </span>
                          <span className={`ops-state ${count.status}`}>
                            {count.status === 'counting'
                              ? 'En conteo'
                              : count.status === 'submitted'
                                ? 'Por conciliar'
                                : count.status === 'reconciled'
                                  ? 'Conciliado'
                                  : 'Cancelado'}{' '}
                            · {count.variance_lines} dif.
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
                <section className="storage-panel">
                  <div className="storage-panel-heading">
                    <div>
                      <h2>
                        <ArrowLeftRight size={18} /> Historial de movimientos
                      </h2>
                      <p>Kardex con referencia, responsable y fecha.</p>
                    </div>
                  </div>
                  <div className="ops-movement-list">
                    {movements.slice(0, 20).map((m: Row) => (
                      <article key={m.id}>
                        <span>
                          <strong>
                            {m.product_name} · {m.batch_number}
                          </strong>
                          <small>
                            {m.warehouse_name} · {m.movement_type} ·{' '}
                            {m.created_by_name || 'Sistema'} ·{' '}
                            {new Date(m.created_at).toLocaleString('es-EC')}
                          </small>
                          <small>{m.notes || m.reference_id || '—'}</small>
                        </span>
                        <b className={Number(m.quantity_change) >= 0 ? 'positive' : 'negative'}>
                          {Number(m.quantity_change) > 0 ? '+' : ''}
                          {m.quantity_change}
                        </b>
                      </article>
                    ))}
                  </div>
                </section>
              </div>
              {activeCount && (
                <section className="storage-panel ops-count-detail">
                  <div className="storage-panel-heading">
                    <div>
                      <span className="ops-code">{activeCount.count_number}</span>
                      <h2>
                        {activeCount.warehouse_name} ·{' '}
                        {activeCount.count_type === 'full' ? 'Conteo general' : 'Conteo cíclico'}
                      </h2>
                      <p>
                        {activeCount.notes ||
                          'Registra el conteo físico y documenta cada diferencia.'}
                      </p>
                    </div>
                    <button
                      className="storage-icon-button"
                      onClick={() => setActiveCount(null)}
                      aria-label="Cerrar conteo"
                    >
                      <X size={16} />
                    </button>
                  </div>
                  <div className="storage-table-wrap">
                    <table className="ops-stock-table">
                      <thead>
                        <tr>
                          <th>Producto / lote / ubicación</th>
                          <th>Sistema</th>
                          <th>Conteo físico</th>
                          <th>Diferencia</th>
                          <th>Causa</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeCount.lines.map((line: Row) => (
                          <tr key={line.id}>
                            <td>
                              <strong>{line.product_name}</strong>
                              <small>
                                {line.sku} · {line.batch_number} · {line.location_code}
                              </small>
                            </td>
                            <td>{line.expected_quantity}</td>
                            <td>
                              {activeCount.status === 'counting' ? (
                                <input
                                  className="ops-count-input"
                                  type="number"
                                  min="0"
                                  value={countValues[line.id]}
                                  onChange={(e) =>
                                    setCountValues({ ...countValues, [line.id]: e.target.value })
                                  }
                                />
                              ) : (
                                line.counted_quantity
                              )}
                            </td>
                            <td>
                              {line.counted_quantity === null
                                ? 'Pendiente'
                                : Number(line.counted_quantity) - Number(line.expected_quantity)}
                            </td>
                            <td>
                              {activeCount.status === 'counting' ? (
                                <input
                                  className="ops-reason-input"
                                  value={line.reason || ''}
                                  placeholder="Motivo si hay diferencia"
                                  onChange={(e) =>
                                    setActiveCount({
                                      ...activeCount,
                                      lines: activeCount.lines.map((x: Row) =>
                                        x.id === line.id ? { ...x, reason: e.target.value } : x,
                                      ),
                                    })
                                  }
                                />
                              ) : (
                                line.reason || '—'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="ops-count-actions">
                    {activeCount.status === 'counting' && has('logistics_inventory.count') && (
                      <>
                        <button
                          className="tms-outline-button"
                          disabled={busy}
                          onClick={() => void saveCount()}
                        >
                          <Check size={14} /> Guardar conteo
                        </button>
                        <button
                          className="action-btn"
                          disabled={
                            busy || activeCount.lines.some((l: Row) => countValues[l.id] === '')
                          }
                          onClick={() =>
                            void action(
                              `/api/logistics/inventory/counts/${activeCount.id}/submit`,
                              'POST',
                              {},
                            )
                          }
                        >
                          <ClipboardCheck size={14} /> Enviar a conciliación
                        </button>
                      </>
                    )}
                    {activeCount.status === 'submitted' && has('logistics_inventory.reconcile') && (
                      <button
                        className="action-btn"
                        disabled={busy}
                        onClick={() =>
                          void action(
                            `/api/logistics/inventory/counts/${activeCount.id}/reconcile`,
                            'POST',
                            {},
                          )
                        }
                      >
                        <ShieldCheck size={14} /> Aprobar ajustes y conciliar
                      </button>
                    )}
                  </div>
                </section>
              )}
            </>
          )}
          <p className="ops-footnote">
            Los movimientos de inventario se registran en el kardex. Una devolución solo vuelve a
            saldo vendible si la inspección la clasifica como vendible; las diferencias de conteo
            requieren conciliación autorizada.
          </p>
        </div>
      </main>
    </div>
  );
}
