'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowRightLeft,
  Boxes,
  Check,
  ClipboardList,
  Lock,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  Unlock,
  Warehouse,
} from 'lucide-react';
import Navbar from '../../components/Navbar';
import { useAuth } from '../../components/AuthProvider';

type Row = Record<string, any>;
type Tab = 'locations' | 'moves' | 'replenishment' | 'rules';
const types: Record<string, string> = {
  receiving: 'Recepción',
  picking: 'Picking',
  storage: 'Almacenamiento',
  quarantine: 'Cuarentena',
  cross_dock: 'Cross-docking',
  temporary: 'Temporal',
  transit: 'Tránsito',
  dispatch: 'Despacho',
};
const statuses: Record<string, string> = {
  available: 'Disponible',
  quarantine: 'Cuarentena',
  damaged: 'Dañado',
  reserved: 'Reservado',
};

export default function StoragePage() {
  const { token, user } = useAuth();
  const canWrite = user?.role === 'admin' || Boolean(user?.permissions?.includes('storage.write'));
  const [tab, setTab] = useState<Tab>('locations');
  const [warehouses, setWarehouses] = useState<Row[]>([]);
  const [warehouseId, setWarehouseId] = useState('');
  const [locations, setLocations] = useState<Row[]>([]);
  const [inventory, setInventory] = useState<Row[]>([]);
  const [replenishment, setReplenishment] = useState<Row[]>([]);
  const [rules, setRules] = useState<Row[]>([]);
  const [products, setProducts] = useState<Row[]>([]);
  const [movements, setMovements] = useState<Row[]>([]);
  const [selected, setSelected] = useState<Row | null>(null);
  const [suggestions, setSuggestions] = useState<Row[]>([]);
  const [targetId, setTargetId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [targetStatus, setTargetStatus] = useState('available');
  const [movementType, setMovementType] = useState('relocation');
  const [notes, setNotes] = useState('');
  const [showLocation, setShowLocation] = useState(false);
  const [editingLocationId, setEditingLocationId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [locForm, setLocForm] = useState<Row>({
    warehouse_id: '',
    code: '',
    name: '',
    zone: '',
    aisle: '',
    rack: '',
    level: '',
    position: '',
    location_type: 'storage',
    capacity_units: 0,
    capacity_weight_kg: 0,
    capacity_volume_m3: 0,
    capacity_pallets: 0,
    pick_minimum: 0,
    pick_maximum: 0,
    allow_mixed_products: true,
    allows_hazardous: false,
    compatible_categories: '',
    allowed_hazard_classes_text: '',
    is_default: false,
  });
  const [ruleForm, setRuleForm] = useState<Row>({
    name: '',
    product_id: '',
    category: '',
    required_location_type: '',
    preferred_location_id: '',
    incompatible_categories: '',
    priority: 100,
  });
  const [profile, setProfile] = useState<Row>({
    product_id: '',
    weight_kg: 0,
    volume_m3: 0,
    units_per_pallet: 1,
    is_hazardous: false,
    hazard_class: '',
  });
  const request = useCallback(
    async (path: string, init?: RequestInit) => {
      const response = await fetch(path, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(init?.headers || {}),
        },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'No se pudo completar la operación.');
      return data;
    },
    [token],
  );
  const refresh = useCallback(async () => {
    if (!token) return;
    setError('');
    try {
      const [wh, loc, stock, repl, rule, prod, history] = await Promise.all([
        request('/api/inventory/warehouses'),
        request(`/api/storage/locations${warehouseId ? `?warehouseId=${warehouseId}` : ''}`),
        request(`/api/storage/inventory${warehouseId ? `?warehouseId=${warehouseId}` : ''}`),
        request(`/api/storage/replenishment${warehouseId ? `?warehouseId=${warehouseId}` : ''}`),
        request('/api/storage/rules'),
        request('/api/products'),
        request(`/api/storage/movements${warehouseId ? `?warehouseId=${warehouseId}` : ''}`),
      ]);
      setWarehouses(wh);
      setLocations(loc);
      setInventory(stock);
      setReplenishment(repl);
      setRules(rule);
      setProducts(prod);
      setMovements(history);
      if (!locForm.warehouse_id && wh[0])
        setLocForm((f: Row) => ({ ...f, warehouse_id: wh[0].id }));
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'No se pudieron cargar los datos de almacenamiento.',
      );
    }
  }, [request, token, warehouseId, locForm.warehouse_id]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!selected) return;
    request(
      `/api/storage/suggestions?inventoryId=${selected.inventory_id}&quantity=${quantity}&status=${targetStatus}`,
    )
      .then(setSuggestions)
      .catch((e) => setError(e.message));
  }, [selected, quantity, targetStatus, request]);
  useEffect(() => {
    if (selected) {
      setQuantity(1);
      setTargetId('');
      setTargetStatus('available');
      setMovementType(selected.location_type === 'receiving' ? 'putaway' : 'relocation');
    }
  }, [selected]);
  useEffect(() => {
    const product = products.find((x) => x.id === profile.product_id);
    if (product)
      setProfile((p: Row) => ({
        ...p,
        weight_kg: product.weight_kg || 0,
        volume_m3: product.volume_m3 || 0,
        units_per_pallet: product.units_per_pallet || 1,
        is_hazardous: product.is_hazardous || false,
        hazard_class: product.hazard_class || '',
      }));
  }, [profile.product_id, products]);
  const notify = (message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(''), 3500);
  };
  const submitLocation = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await request(
        editingLocationId
          ? `/api/storage/locations/${editingLocationId}`
          : '/api/storage/locations',
        {
          method: editingLocationId ? 'PATCH' : 'POST',
          body: JSON.stringify({
            ...locForm,
            compatible_categories: String(locForm.compatible_categories || '')
              .split(',')
              .map((x: string) => x.trim())
              .filter(Boolean),
            allowed_hazard_classes: String(locForm.allowed_hazard_classes_text || '')
              .split(',')
              .map((x: string) => x.trim())
              .filter(Boolean),
          }),
        },
      );
      setShowLocation(false);
      setEditingLocationId('');
      notify(editingLocationId ? 'Ubicación actualizada.' : 'Ubicación creada.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la ubicación.');
    } finally {
      setBusy(false);
    }
  };
  const editLocation = (location: Row) => {
    setEditingLocationId(location.id);
    setLocForm({
      ...location,
      compatible_categories: (location.compatible_categories || []).join(', '),
      allowed_hazard_classes_text: (location.allowed_hazard_classes || []).join(', '),
    });
    setShowLocation(true);
  };
  const changeLocationStatus = async (location: Row) => {
    try {
      await request(`/api/storage/locations/${location.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: location.status === 'active' ? 'blocked' : 'active' }),
      });
      notify(location.status === 'active' ? 'Ubicación bloqueada.' : 'Ubicación habilitada.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar la ubicación.');
    }
  };
  const executeMove = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected || !targetId) return;
    setBusy(true);
    setError('');
    try {
      await request('/api/storage/moves', {
        method: 'POST',
        body: JSON.stringify({
          inventory_id: selected.inventory_id,
          target_location_id: targetId,
          quantity: Number(quantity),
          target_status: targetStatus,
          movement_type: targetStatus !== 'available' ? 'status_change' : movementType,
          notes,
        }),
      });
      setSelected(null);
      setNotes('');
      notify('Movimiento registrado; se actualizó el inventario.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo completar el movimiento.');
    } finally {
      setBusy(false);
    }
  };
  const executeReplenishment = async (row: Row) => {
    try {
      await request('/api/storage/moves', {
        method: 'POST',
        body: JSON.stringify({
          inventory_id: row.source_inventory_id,
          target_location_id: row.picking_location_id,
          quantity: Number(row.suggested_quantity),
          movement_type: 'replenishment',
          notes: 'Reposición sugerida de picking',
        }),
      });
      notify(`Picking ${row.picking_code} repuesto.`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo ejecutar la reposición.');
    }
  };
  const saveRule = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await request('/api/storage/rules', {
        method: 'POST',
        body: JSON.stringify({
          ...ruleForm,
          product_id: ruleForm.product_id || null,
          category: ruleForm.category || null,
          required_location_type: ruleForm.required_location_type || null,
          preferred_location_id: ruleForm.preferred_location_id || null,
          incompatible_categories: String(ruleForm.incompatible_categories || '')
            .split(',')
            .map((x: string) => x.trim())
            .filter(Boolean),
        }),
      });
      setRuleForm({
        name: '',
        product_id: '',
        category: '',
        required_location_type: '',
        preferred_location_id: '',
        incompatible_categories: '',
        priority: 100,
      });
      notify('Regla guardada.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la regla.');
    }
  };
  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await request(`/api/storage/products/${profile.product_id}/profile`, {
        method: 'PATCH',
        body: JSON.stringify(profile),
      });
      notify('Ficha logística actualizada.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el producto.');
    }
  };
  const filteredStock = useMemo(
    () =>
      inventory.filter(
        (r) =>
          !search ||
          `${r.product_name} ${r.sku} ${r.batch_number} ${r.location_code}`
            .toLowerCase()
            .includes(search.toLowerCase()),
      ),
    [inventory, search],
  );
  const tabs: [Tab, string, any][] = [
    ['locations', 'Ubicaciones', MapPin],
    ['moves', 'Movimientos', ArrowRightLeft],
    ['replenishment', 'Reposición', ArrowDownToLine],
    ['rules', 'Reglas y productos', ShieldAlert],
  ];
  return (
    <div className="logistics-layout storage-page">
      <Navbar />
      <main className="logistics-content">
        <div className="container">
          <div className="header-section">
            <div>
              <p className="eyebrow">LOGÍSTICA · ALMACENAMIENTO</p>
              <h1 className="title">Almacenamiento y organización</h1>
              <p className="subtitle">
                Ubicaciones físicas, ocupación y flujo de mercancía en bodega.
              </p>
            </div>
            <div className="header-stats">
              <label className="storage-warehouse-filter">
                <Warehouse size={17} />
                <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                  <option value="">Todas las bodegas</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          <div className="storage-tabs" role="tablist">
            {tabs.map(([id, label, Icon]) => (
              <button
                key={id}
                className={tab === id ? 'active' : ''}
                onClick={() => setTab(id)}
                role="tab"
                aria-selected={tab === id}
              >
                <Icon size={17} />
                {label}
              </button>
            ))}
          </div>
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

          {tab === 'locations' && (
            <section className="storage-panel">
              <div className="storage-panel-heading">
                <div>
                  <h2>
                    <MapPin size={20} /> Mapa de ubicaciones
                  </h2>
                  <p>Capacidad, ocupación, estructura jerárquica y bloqueos.</p>
                </div>
                {canWrite && (
                  <button
                    className="action-btn"
                    onClick={() => {
                      setEditingLocationId('');
                      setLocForm({
                        ...locForm,
                        warehouse_id: warehouseId || warehouses[0]?.id || '',
                      });
                      setShowLocation(true);
                    }}
                  >
                    <Plus size={16} /> Nueva ubicación
                  </button>
                )}
              </div>
              {locations.length === 0 ? (
                <div className="storage-empty">
                  <Boxes size={30} />
                  <strong>No hay ubicaciones para mostrar</strong>
                  <span>
                    Crea ubicaciones o verifica que la base tenga aplicada la migración WMS.
                  </span>
                </div>
              ) : (
                <div className="storage-location-grid">
                  {locations.map((loc) => (
                    <article
                      className={
                        'storage-location-card ' + (loc.status === 'blocked' ? 'blocked' : '')
                      }
                      key={loc.id}
                    >
                      <div className="storage-location-top">
                        <div>
                          <span className="storage-location-code">{loc.code}</span>
                          <h3>{loc.name}</h3>
                        </div>
                        <span className={'storage-status ' + loc.status}>
                          {loc.status === 'active' ? 'Activa' : 'Bloqueada'}
                        </span>
                      </div>
                      <p className="storage-location-path">
                        {[
                          loc.warehouse_name,
                          loc.zone,
                          loc.aisle && `Pasillo ${loc.aisle}`,
                          loc.rack && `Estante ${loc.rack}`,
                          loc.level && `Nivel ${loc.level}`,
                          loc.position && `Posición ${loc.position}`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      <div className="storage-location-meta">
                        <span>{types[loc.location_type] || loc.location_type}</span>
                        <span>{loc.product_count} productos</span>
                      </div>
                      <div className="storage-capacity">
                        <div>
                          <span>Unidades</span>
                          <strong>
                            {Number(loc.occupied_units).toLocaleString()} /{' '}
                            {Number(loc.capacity_units) || '∞'}
                          </strong>
                        </div>
                        <div className="storage-meter">
                          <i
                            style={{
                              width: `${Math.min(100, Number(loc.units_occupancy_percent) || 0)}%`,
                            }}
                          />
                        </div>
                      </div>
                      <div className="storage-capacity-grid">
                        <span>
                          Peso
                          <strong>
                            {Number(loc.occupied_weight_kg).toFixed(1)} /{' '}
                            {Number(loc.capacity_weight_kg) || '∞'} kg
                          </strong>
                        </span>
                        <span>
                          Volumen
                          <strong>
                            {Number(loc.occupied_volume_m3).toFixed(2)} /{' '}
                            {Number(loc.capacity_volume_m3) || '∞'} m³
                          </strong>
                        </span>
                        <span>
                          Pallets
                          <strong>
                            {Number(loc.occupied_pallets).toFixed(1)} /{' '}
                            {Number(loc.capacity_pallets) || '∞'}
                          </strong>
                        </span>
                      </div>
                      {canWrite && (
                        <div className="storage-location-actions">
                          <button
                            type="button"
                            className="storage-action-button"
                            onClick={() => editLocation(loc)}
                            title="Editar ubicación"
                          >
                            <Pencil size={15} />
                            <span>Editar</span>
                          </button>
                          <button
                            type="button"
                            className={
                              'storage-action-button ' + (loc.status === 'active' ? 'warning' : '')
                            }
                            onClick={() => changeLocationStatus(loc)}
                            title={
                              loc.status === 'active' ? 'Bloquear ubicación' : 'Habilitar ubicación'
                            }
                          >
                            {loc.status === 'active' ? <Lock size={15} /> : <Unlock size={15} />}
                            <span>{loc.status === 'active' ? 'Bloquear' : 'Habilitar'}</span>
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}

          {tab === 'moves' && (
            <section className="storage-panel">
              <div className="storage-panel-heading">
                <div>
                  <h2>
                    <ArrowRightLeft size={20} /> Acomodo y movimientos internos
                  </h2>
                  <p>Reubica, separa o consolida stock por ubicación y estado.</p>
                </div>
                <label className="storage-search">
                  <input
                    placeholder="Buscar producto, lote o ubicación…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
              </div>
              <div className="storage-table-wrap">
                <table className="storage-table">
                  <thead>
                    <tr>
                      <th>Producto / lote</th>
                      <th>Bodega y ubicación</th>
                      <th>Estado</th>
                      <th>Existencia</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStock.map((r) => (
                      <tr key={r.inventory_id}>
                        <td>
                          <strong>{r.product_name}</strong>
                          <small>
                            {r.sku} · {r.batch_number}
                          </small>
                        </td>
                        <td>
                          {r.warehouse_name}
                          <small>
                            {r.location_code} · {types[r.location_type] || r.location_type}
                          </small>
                        </td>
                        <td>
                          <span className={'storage-stock-state ' + r.stock_status}>
                            {statuses[r.stock_status]}
                          </span>
                        </td>
                        <td>{Number(r.quantity).toLocaleString()}</td>
                        <td>
                          <button
                            className="storage-text-button"
                            disabled={!canWrite || Number(r.quantity) <= 0}
                            onClick={() => setSelected(r)}
                          >
                            Mover
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {selected && (
                <form className="storage-move-form" onSubmit={executeMove}>
                  <div className="storage-panel-heading">
                    <div>
                      <h3>Movimiento: {selected.product_name}</h3>
                      <p>
                        Origen {selected.location_code} · disponible {selected.quantity}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="storage-text-button"
                      onClick={() => setSelected(null)}
                    >
                      Cancelar
                    </button>
                  </div>
                  <div className="storage-form-grid">
                    <label>
                      Cantidad
                      <input
                        type="number"
                        min="1"
                        max={selected.quantity}
                        step="1"
                        value={quantity}
                        onChange={(e) => setQuantity(Number(e.target.value))}
                        required
                      />
                    </label>
                    <label>
                      Tipo de movimiento
                      <select
                        value={movementType}
                        onChange={(e) => setMovementType(e.target.value)}
                      >
                        <option value="putaway">Acomodo de recepción</option>
                        <option value="relocation">Reubicación</option>
                        <option value="consolidation">Consolidación</option>
                        <option value="split">Separación parcial</option>
                        <option value="cross_dock">Cross-docking</option>
                      </select>
                    </label>
                    <label>
                      Estado destino
                      <select
                        value={targetStatus}
                        onChange={(e) => setTargetStatus(e.target.value)}
                      >
                        {Object.entries(statuses).map(([id, name]) => (
                          <option key={id} value={id}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="wide">
                      Ubicación sugerida
                      <select
                        value={targetId}
                        onChange={(e) => setTargetId(e.target.value)}
                        required
                      >
                        <option value="">Selecciona destino…</option>
                        {suggestions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.code} · {types[s.location_type]} · espacio{' '}
                            {s.capacity_units ? Number(s.available_units).toFixed(0) : 'sin límite'}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="wide">
                      Motivo / referencia
                      <input
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Reubicación, daño, cuarentena…"
                      />
                    </label>
                  </div>
                  <button className="action-btn" disabled={busy || !canWrite}>
                    {busy ? 'Guardando…' : 'Confirmar movimiento'}
                  </button>
                </form>
              )}
              <div className="storage-history">
                <h3>Historial reciente</h3>
                {movements.length === 0 ? (
                  <p className="storage-empty-inline">Aún no hay movimientos registrados.</p>
                ) : (
                  <div className="storage-table-wrap">
                    <table className="storage-table">
                      <thead>
                        <tr>
                          <th>Fecha</th>
                          <th>Producto</th>
                          <th>Movimiento</th>
                          <th>Ruta</th>
                          <th>Cantidad</th>
                          <th>Responsable</th>
                        </tr>
                      </thead>
                      <tbody>
                        {movements.map((m) => (
                          <tr key={m.id}>
                            <td>{new Date(m.created_at).toLocaleString('es-EC')}</td>
                            <td>
                              {m.product_name}
                              <small>{m.batch_number}</small>
                            </td>
                            <td>{m.movement_type}</td>
                            <td>
                              {m.from_location_code || 'Ingreso'} → {m.to_location_code || 'Salida'}
                            </td>
                            <td>{m.quantity}</td>
                            <td>{m.created_by_name || 'Sistema'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          )}

          {tab === 'replenishment' && (
            <section className="storage-panel">
              <div className="storage-panel-heading">
                <div>
                  <h2>
                    <ArrowDownToLine size={20} /> Reposición de ubicaciones de picking
                  </h2>
                  <p>
                    Propuestas calculadas desde mínimo/máximo y stock disponible de almacenamiento.
                  </p>
                </div>
                <button
                  className="storage-icon-button"
                  onClick={() => void refresh()}
                  aria-label="Actualizar"
                >
                  <RefreshCw size={17} />
                </button>
              </div>
              {replenishment.length === 0 ? (
                <div className="storage-empty">
                  <Check size={30} />
                  <strong>Picking abastecido</strong>
                  <span>
                    No hay ubicaciones por debajo de su mínimo con stock de reserva disponible.
                  </span>
                </div>
              ) : (
                <div className="storage-table-wrap">
                  <table className="storage-table">
                    <thead>
                      <tr>
                        <th>Producto / lote</th>
                        <th>Ubicación picking</th>
                        <th>Stock actual</th>
                        <th>Origen</th>
                        <th>Sugerido</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {replenishment.map((r) => (
                        <tr key={`${r.picking_location_id}-${r.batch_id}`}>
                          <td>
                            <strong>{r.product_name}</strong>
                            <small>
                              {r.sku} · {r.batch_number}
                            </small>
                          </td>
                          <td>
                            {r.picking_code}
                            <small>{r.warehouse_name}</small>
                          </td>
                          <td>
                            {r.picking_quantity} / mínimo {r.pick_minimum}
                          </td>
                          <td>
                            {r.source_code}
                            <small>{r.source_quantity} disponibles</small>
                          </td>
                          <td>{r.suggested_quantity}</td>
                          <td>
                            <button
                              className="storage-text-button"
                              disabled={!canWrite || Number(r.suggested_quantity) <= 0}
                              onClick={() => executeReplenishment(r)}
                            >
                              Ejecutar
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {tab === 'rules' && (
            <div className="storage-two-column">
              <section className="storage-panel">
                <div className="storage-panel-heading">
                  <div>
                    <h2>
                      <ClipboardList size={20} /> Reglas de almacenamiento
                    </h2>
                    <p>Restricciones por producto/categoría y compatibilidad.</p>
                  </div>
                </div>
                <form className="storage-form-grid" onSubmit={saveRule}>
                  <label>
                    Nombre
                    <input
                      value={ruleForm.name}
                      onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })}
                      required
                    />
                  </label>
                  <label>
                    Producto (opcional)
                    <select
                      value={ruleForm.product_id}
                      onChange={(e) => setRuleForm({ ...ruleForm, product_id: e.target.value })}
                    >
                      <option value="">Por categoría</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Categoría
                    <input
                      value={ruleForm.category}
                      onChange={(e) => setRuleForm({ ...ruleForm, category: e.target.value })}
                      placeholder="Ej. Cosmética"
                    />
                  </label>
                  <label>
                    Tipo requerido
                    <select
                      value={ruleForm.required_location_type}
                      onChange={(e) =>
                        setRuleForm({ ...ruleForm, required_location_type: e.target.value })
                      }
                    >
                      <option value="">Sin restricción</option>
                      {Object.entries(types).map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Ubicación sugerida
                    <select
                      value={ruleForm.preferred_location_id}
                      onChange={(e) =>
                        setRuleForm({ ...ruleForm, preferred_location_id: e.target.value })
                      }
                    >
                      <option value="">Sin preferencia</option>
                      {locations
                        .filter((l) => l.location_type === 'picking')
                        .map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.code} · {l.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="wide">
                    Categorías incompatibles
                    <input
                      value={ruleForm.incompatible_categories}
                      onChange={(e) =>
                        setRuleForm({ ...ruleForm, incompatible_categories: e.target.value })
                      }
                      placeholder="Separar por coma"
                    />
                  </label>
                  <button className="action-btn" disabled={!canWrite}>
                    Guardar regla
                  </button>
                </form>
                <div className="storage-rule-list">
                  {rules.map((r) => (
                    <article key={r.id}>
                      <strong>{r.name}</strong>
                      <span>
                        {r.product_name || r.category} ·{' '}
                        {r.required_location_type
                          ? types[r.required_location_type]
                          : 'Sin tipo requerido'}
                      </span>
                      {r.incompatible_categories?.length > 0 && (
                        <small>Incompatible con: {r.incompatible_categories.join(', ')}</small>
                      )}
                    </article>
                  ))}
                </div>
              </section>
              <section className="storage-panel">
                <div className="storage-panel-heading">
                  <div>
                    <h2>
                      <ShieldAlert size={20} /> Ficha logística de producto
                    </h2>
                    <p>Peso, volumen, pallets y mercancía peligrosa.</p>
                  </div>
                </div>
                <form className="storage-form-grid" onSubmit={saveProfile}>
                  <label className="wide">
                    Producto
                    <select
                      value={profile.product_id}
                      onChange={(e) => setProfile({ ...profile, product_id: e.target.value })}
                      required
                    >
                      <option value="">Selecciona producto…</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.sku}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Peso por unidad (kg)
                    <input
                      type="number"
                      min="0"
                      step="0.001"
                      value={profile.weight_kg}
                      onChange={(e) =>
                        setProfile({ ...profile, weight_kg: Number(e.target.value) })
                      }
                    />
                  </label>
                  <label>
                    Volumen por unidad (m³)
                    <input
                      type="number"
                      min="0"
                      step="0.0001"
                      value={profile.volume_m3}
                      onChange={(e) =>
                        setProfile({ ...profile, volume_m3: Number(e.target.value) })
                      }
                    />
                  </label>
                  <label>
                    Unidades por pallet
                    <input
                      type="number"
                      min="0.001"
                      step="0.001"
                      value={profile.units_per_pallet}
                      onChange={(e) =>
                        setProfile({ ...profile, units_per_pallet: Number(e.target.value) })
                      }
                    />
                  </label>
                  <label>
                    Clase de peligro
                    <input
                      value={profile.hazard_class}
                      onChange={(e) => setProfile({ ...profile, hazard_class: e.target.value })}
                      placeholder="Ej. aerosoles"
                    />
                  </label>
                  <label className="storage-check wide">
                    <input
                      type="checkbox"
                      checked={profile.is_hazardous}
                      onChange={(e) => setProfile({ ...profile, is_hazardous: e.target.checked })}
                    />{' '}
                    Producto peligroso
                  </label>
                  <button className="action-btn" disabled={!canWrite || !profile.product_id}>
                    Guardar ficha logística
                  </button>
                </form>
              </section>
            </div>
          )}
          {showLocation && (
            <div
              className="storage-modal-backdrop"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setShowLocation(false);
              }}
            >
              <form className="storage-modal" onSubmit={submitLocation}>
                <div className="storage-panel-heading">
                  <div>
                    <h2>{editingLocationId ? 'Editar ubicación' : 'Nueva ubicación'}</h2>
                    <p>Define su jerarquía, capacidad y reglas físicas.</p>
                  </div>
                  <button
                    type="button"
                    className="storage-text-button"
                    onClick={() => setShowLocation(false)}
                  >
                    Cerrar
                  </button>
                </div>
                <div className="storage-form-grid">
                  <label>
                    Bodega
                    <select
                      value={locForm.warehouse_id}
                      onChange={(e) => setLocForm({ ...locForm, warehouse_id: e.target.value })}
                      disabled={Boolean(editingLocationId)}
                      required
                    >
                      {warehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Tipo
                    <select
                      value={locForm.location_type}
                      onChange={(e) => setLocForm({ ...locForm, location_type: e.target.value })}
                    >
                      {Object.entries(types).map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Código
                    <input
                      value={locForm.code}
                      onChange={(e) => setLocForm({ ...locForm, code: e.target.value })}
                      disabled={Boolean(editingLocationId)}
                      required
                    />
                  </label>
                  <label>
                    Nombre
                    <input
                      value={locForm.name}
                      onChange={(e) => setLocForm({ ...locForm, name: e.target.value })}
                      required
                    />
                  </label>
                  {(['zone', 'aisle', 'rack', 'level', 'position'] as const).map((field) => (
                    <label key={field}>
                      {
                        (
                          {
                            zone: 'Zona',
                            aisle: 'Pasillo',
                            rack: 'Estante',
                            level: 'Nivel',
                            position: 'Posición',
                          } as any
                        )[field]
                      }
                      <input
                        value={locForm[field]}
                        onChange={(e) => setLocForm({ ...locForm, [field]: e.target.value })}
                      />
                    </label>
                  ))}
                  {(
                    [
                      'capacity_units',
                      'capacity_weight_kg',
                      'capacity_volume_m3',
                      'capacity_pallets',
                    ] as const
                  ).map((field) => (
                    <label key={field}>
                      {
                        (
                          {
                            capacity_units: 'Capacidad unidades',
                            capacity_weight_kg: 'Capacidad kg',
                            capacity_volume_m3: 'Capacidad m³',
                            capacity_pallets: 'Capacidad pallets',
                          } as any
                        )[field]
                      }
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={locForm[field]}
                        onChange={(e) =>
                          setLocForm({ ...locForm, [field]: Number(e.target.value) })
                        }
                      />
                    </label>
                  ))}
                  <label>
                    Mínimo picking
                    <input
                      type="number"
                      min="0"
                      value={locForm.pick_minimum}
                      onChange={(e) =>
                        setLocForm({ ...locForm, pick_minimum: Number(e.target.value) })
                      }
                    />
                  </label>
                  <label>
                    Máximo picking
                    <input
                      type="number"
                      min="0"
                      value={locForm.pick_maximum}
                      onChange={(e) =>
                        setLocForm({ ...locForm, pick_maximum: Number(e.target.value) })
                      }
                    />
                  </label>
                  <label className="storage-check">
                    <input
                      type="checkbox"
                      checked={locForm.allow_mixed_products}
                      onChange={(e) =>
                        setLocForm({ ...locForm, allow_mixed_products: e.target.checked })
                      }
                    />{' '}
                    Permitir mezcla
                  </label>
                  <label className="storage-check">
                    <input
                      type="checkbox"
                      checked={locForm.allows_hazardous}
                      onChange={(e) =>
                        setLocForm({ ...locForm, allows_hazardous: e.target.checked })
                      }
                    />{' '}
                    Admite peligrosos
                  </label>
                  <label>
                    Categorías compatibles
                    <input
                      value={locForm.compatible_categories}
                      onChange={(e) =>
                        setLocForm({ ...locForm, compatible_categories: e.target.value })
                      }
                      placeholder="Separar por coma"
                    />
                  </label>
                  <label>
                    Clases peligrosas permitidas
                    <input
                      value={locForm.allowed_hazard_classes_text}
                      onChange={(e) =>
                        setLocForm({ ...locForm, allowed_hazard_classes_text: e.target.value })
                      }
                      placeholder="Aerosoles, inflamables…"
                    />
                  </label>
                  <label className="storage-check wide">
                    <input
                      type="checkbox"
                      checked={locForm.is_default}
                      onChange={(e) => setLocForm({ ...locForm, is_default: e.target.checked })}
                    />{' '}
                    Ubicación predeterminada
                  </label>
                </div>
                <button className="action-btn" disabled={busy || !canWrite}>
                  {busy ? 'Guardando…' : editingLocationId ? 'Guardar cambios' : 'Crear ubicación'}
                </button>
              </form>
            </div>
          )}
          <p className="storage-footnote">
            Los cambios de ubicación quedan en el historial de movimientos. Productos en cuarentena,
            dañados o reservados se mantienen fuera de las sugerencias de venta.
          </p>
        </div>
      </main>
    </div>
  );
}
