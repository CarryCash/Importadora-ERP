'use client';

import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Check, Clock3, History, Plus, Save, Tag, X } from 'lucide-react';
import { useAuth } from '@/components/AuthProvider';
import { PriceListTools } from './PriceListTools';

type PriceList = {
  id: string;
  name: string;
  list_type: string;
  currency: string;
  rounding_rule: string;
  customer_id?: string | null;
  customer_name?: string;
  customer_segment?: string | null;
  branch_id?: string | null;
  branch_name?: string;
  starts_at?: string;
  ends_at?: string;
  max_discount_percent: number;
  approval_status: string;
  is_active: boolean;
  rule_count: number;
  group_rule_count?: number;
  last_requested_by?: string | null;
};
/** Regla por marca o categoría (D50): % sobre el precio público. */
type GroupRule = {
  id: string;
  brand_id: string | null;
  category_id: string | null;
  brand_name: string | null;
  category_name: string | null;
  min_quantity: number;
  discount_percent: number;
  /** D51: productos de la marca o categoría que quedan bajo su costo con este descuento. */
  below_cost_count?: number;
};
type Group = { id: string; name: string };
const emptyGroupForm = () => ({ kind: 'brand' as 'brand' | 'category', id: '', min_quantity: '1', discount_percent: '' });
const today = () => new Date().toLocaleDateString('en-CA');
/** Estado real de una lista hoy: si la caja la está usando o no. */
function liveState(list: PriceList): { label: string; tone: string } | null {
  if (!list.is_active) return { label: 'Inactiva', tone: 'rejected' };
  if (list.approval_status !== 'approved') return null;
  const d = today();
  if (list.starts_at && list.starts_at.slice(0, 10) > d) return { label: 'Programada', tone: 'pending' };
  if (list.ends_at && list.ends_at.slice(0, 10) < d) return { label: 'Vencida', tone: 'rejected' };
  return { label: 'En vigor', tone: 'approved' };
}
type Rule = {
  id: string;
  product_id: string;
  product_name: string;
  sku?: string;
  min_quantity: number;
  unit_price: number;
  discount_percent: number;
  starts_at?: string;
  ends_at?: string;
  /** D51: costo promedio del stock y si el precio de la regla queda bajo él. */
  unit_cost?: number | null;
  below_cost?: boolean;
};
type Product = { id: string; name: string; sku?: string };
type Customer = { id: string; name: string; customer_type?: string };
type Branch = { id: string; name: string };
const emptyList = () => ({
  name: '',
  list_type: 'retail',
  currency: 'USD',
  rounding_rule: 'cent',
  customer_id: '',
  customer_segment: '',
  branch_id: '',
  starts_at: '',
  ends_at: '',
  max_discount_percent: '0',
});

export default function PricingPage() {
  const { token, user, isLoading } = useAuth();
  const router = useRouter();
  const [lists, setLists] = useState<PriceList[]>([]);
  const [selected, setSelected] = useState<PriceList | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [groups, setGroups] = useState<{ brands: Group[]; categories: Group[] }>({ brands: [], categories: [] });
  const [groupRules, setGroupRules] = useState<GroupRule[]>([]);
  const [groupForm, setGroupForm] = useState(emptyGroupForm());
  const [listForm, setListForm] = useState(emptyList());
  const [ruleForm, setRuleForm] = useState({
    product_id: '',
    min_quantity: '1',
    unit_price: '',
    discount_percent: '0',
    starts_at: '',
    ends_at: '',
  });
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const canWrite = user?.role === 'admin' || user?.permissions?.includes('products.write');
  const canApprove =
    user?.role === 'admin' || user?.roles?.some((role) => ['admin', 'erp_admin'].includes(role));
  const headers = () => ({ Authorization: `Bearer ${token}` });
  useEffect(() => {
    if (!isLoading && !token) router.replace('/login');
  }, [isLoading, token, router]);
  const loadLists = async () => {
    if (!token) return;
    try {
      const [lr, pr, cr, br, gr] = await Promise.all([
        fetch('/api/product-pricing/lists', { headers: headers() }),
        fetch('/api/products', { headers: headers() }),
        fetch('/api/customers', { headers: headers() }),
        fetch('/api/product-pricing/branches', { headers: headers() }),
        fetch('/api/product-pricing/groups', { headers: headers() }),
      ]);
      if (!lr.ok) throw new Error('No se pudieron cargar las listas.');
      const data: PriceList[] = await lr.json();
      setLists(data);
      setProducts(pr.ok ? await pr.json() : []);
      const cd = cr.ok ? await cr.json() : [];
      setCustomers(Array.isArray(cd) ? cd : cd.items || []);
      setBranches(br.ok ? await br.json() : []);
      if (gr.ok) setGroups(await gr.json());
      if (selected) {
        const fresh = data.find((item) => item.id === selected.id) || null;
        setSelected(fresh);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error de conexión.');
    }
  };
  useEffect(() => {
    void loadLists();
  }, [token]);
  const loadDetails = async (list: PriceList) => {
    setSelected(list);
    setListForm({
      name: list.name,
      list_type: list.list_type,
      currency: list.currency,
      rounding_rule: list.rounding_rule,
      customer_id: list.customer_id || '',
      customer_segment: list.customer_segment || '',
      branch_id: list.branch_id || '',
      starts_at: list.starts_at?.slice(0, 10) || '',
      ends_at: list.ends_at?.slice(0, 10) || '',
      max_discount_percent: String(list.max_discount_percent || 0),
    });
    setRuleForm({
      product_id: '',
      min_quantity: '1',
      unit_price: '',
      discount_percent: '0',
      starts_at: '',
      ends_at: '',
    });
    setGroupForm(emptyGroupForm());
    const [rr, hr, er, gr] = await Promise.all([
      fetch(`/api/product-pricing/lists/${list.id}/rules`, { headers: headers() }),
      fetch(`/api/product-pricing/lists/${list.id}/group-rules`, { headers: headers() }),
      fetch(`/api/product-pricing/lists/${list.id}/history`, { headers: headers() }),
      fetch(`/api/product-pricing/lists/${list.id}/events`, { headers: headers() }),
    ]);
    setRules(rr.ok ? await rr.json() : []);
    setGroupRules(gr.ok ? await gr.json() : []);
    setHistory(hr.ok ? await hr.json() : []);
    setEvents(er.ok ? await er.json() : []);
    setEditing(false);
  };
  const saveList = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch(
        selected ? `/api/product-pricing/lists/${selected.id}` : '/api/product-pricing/lists',
        {
          method: selected ? 'PATCH' : 'POST',
          headers: { ...headers(), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...listForm,
            max_discount_percent: Number(listForm.max_discount_percent),
            customer_id: listForm.customer_id || null,
            customer_segment: listForm.customer_segment || null,
            branch_id: listForm.branch_id || null,
            starts_at: listForm.starts_at || null,
            ends_at: listForm.ends_at || null,
          }),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo guardar la lista.');
      setNotice('Lista guardada. Los cambios quedan pendientes de aprobación.');
      await loadLists();
      await loadDetails(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al guardar.');
    } finally {
      setBusy(false);
    }
  };
  const saveRule = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/product-pricing/lists/${selected.id}/rules`, {
        method: 'POST',
        headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...ruleForm,
          min_quantity: Number(ruleForm.min_quantity),
          unit_price: Number(ruleForm.unit_price),
          discount_percent: Number(ruleForm.discount_percent),
          starts_at: ruleForm.starts_at || null,
          ends_at: ruleForm.ends_at || null,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo guardar el precio.');
      setNotice('Precio actualizado. La lista requiere aprobación nuevamente.');
      await loadDetails({ ...selected, approval_status: 'pending' });
      await loadLists();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al guardar precio.');
    } finally {
      setBusy(false);
    }
  };
  const saveGroupRule = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/product-pricing/lists/${selected.id}/group-rules`, {
        method: 'POST',
        headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand_id: groupForm.kind === 'brand' ? groupForm.id : null,
          category_id: groupForm.kind === 'category' ? groupForm.id : null,
          min_quantity: Number(groupForm.min_quantity),
          discount_percent: Number(groupForm.discount_percent),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo guardar el descuento.');
      setNotice('Descuento guardado. La lista requiere aprobación nuevamente.');
      await loadDetails({ ...selected, approval_status: 'pending' });
      await loadLists();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al guardar el descuento.');
    } finally {
      setBusy(false);
    }
  };
  const removeGroupRule = async (rule: GroupRule) => {
    if (!selected) return;
    if (!window.confirm(`¿Quitar el descuento de ${rule.brand_name || rule.category_name}? La lista volverá a pedir aprobación.`)) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/product-pricing/lists/${selected.id}/group-rules/${rule.id}`, { method: 'DELETE', headers: headers() });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo quitar el descuento.');
      await loadDetails({ ...selected, approval_status: 'pending' });
      await loadLists();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al quitar el descuento.');
    } finally {
      setBusy(false);
    }
  };
  const approve = async (decision: 'approved' | 'rejected') => {
    if (!selected) return;
    const reason = decision === 'rejected' ? window.prompt('Motivo del rechazo:') || '' : '';
    if (decision === 'rejected' && !reason.trim()) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/product-pricing/lists/${selected.id}/approval`, {
        method: 'PATCH',
        headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, reason }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo revisar la lista.');
      setNotice(
        decision === 'approved' ? 'Lista aprobada y disponible para ventas.' : 'Lista rechazada.',
      );
      await loadLists();
      await loadDetails(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al aprobar.');
    } finally {
      setBusy(false);
    }
  };
  const toggleList = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/product-pricing/lists/${selected.id}/status`, {
        method: 'PATCH',
        headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: !selected.is_active }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo cambiar el estado.');
      await loadLists();
      await loadDetails(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cambiar el estado.');
    } finally {
      setBusy(false);
    }
  };
  const startNew = () => {
    setSelected(null);
    setRules([]);
    setHistory([]);
    setEvents([]);
    setListForm(emptyList());
    setEditing(true);
    setError('');
  };
  const listTypes: Record<string, string> = {
    retail: 'Minorista',
    wholesale: 'Mayorista',
    distributor: 'Distribuidor',
    special: 'Especial',
    promotion: 'Promoción / campaña',
  };
  return (
    <div className="dashboard-layout">
      <main className="dashboard-content products-page pricing-admin-page">
        <header className="settings-page-heading">
          <div>
            <p className="eyebrow">CATÁLOGO COMERCIAL</p>
            <h1>Listas de precios</h1>
            <p>Define precios por producto, cliente, segmento, sucursal, volumen y promociones.</p>
            <p className="pricing-muted">
              En la caja el precio se elige solo: lista del cliente, de su tipo de cliente o de la sucursal; las promociones
              vigentes aplican a todos y, si coinciden con el precio del cliente, gana el menor.
            </p>
          </div>
          <div className="product-heading-actions">
            <button className="settings-secondary-button" onClick={() => router.push('/products')}>
              <ArrowLeft size={15} />
              Productos
            </button>
            {canWrite && (
              <button className="settings-primary-button" onClick={startNew}>
                <Plus size={16} />
                Nueva lista
              </button>
            )}
          </div>
        </header>
        <div className="pricing-layout">
          <aside className="pricing-list-panel">
            <h2>Listas registradas</h2>
            {lists.length ? (
              lists.map((list) => (
                <button
                  key={list.id}
                  className={`pricing-list-choice ${selected?.id === list.id ? 'selected' : ''}`}
                  onClick={() => void loadDetails(list)}
                >
                  <span className="pricing-list-icon">
                    <Tag size={16} />
                  </span>
                  <span>
                    <strong>{list.name}</strong>
                    <small>
                      {listTypes[list.list_type]} · {list.rule_count + (list.group_rule_count ?? 0)} precios
                      {liveState(list) ? ` · ${liveState(list)!.label}` : ''}
                    </small>
                  </span>
                  <em className={`pricing-approval ${list.approval_status}`}>
                    {list.approval_status === 'approved'
                      ? 'Aprobada'
                      : list.approval_status === 'rejected'
                        ? 'Rechazada'
                        : 'Pendiente'}
                  </em>
                </button>
              ))
            ) : (
              <p className="pricing-muted">Aún no hay listas.</p>
            )}
          </aside>
          <section className="pricing-detail-panel">
            {selected && !editing && (
              <PriceListTools
                listId={selected.id}
                listName={selected.name}
                onChanged={() => {
                  void loadDetails(selected);
                  void loadLists();
                }}
                onDeleted={() => {
                  setSelected(null);
                  void loadLists();
                }}
              />
            )}
            {editing ? (
              <form className="pricing-form" onSubmit={saveList}>
                <header>
                  <h2>{selected ? 'Editar lista' : 'Nueva lista de precios'}</h2>
                  <button
                    type="button"
                    className="settings-text-button"
                    onClick={() => setEditing(false)}
                  >
                    Cancelar
                  </button>
                </header>
                <div className="settings-form-grid">
                  <label className="settings-field">
                    <span>Nombre *</span>
                    <input
                      required
                      value={listForm.name}
                      onChange={(e) => setListForm({ ...listForm, name: e.target.value })}
                      placeholder="Mayorista Sierra"
                    />
                  </label>
                  <label className="settings-field">
                    <span>Tipo de lista</span>
                    <select
                      value={listForm.list_type}
                      onChange={(e) => setListForm({ ...listForm, list_type: e.target.value })}
                    >
                      {Object.entries(listTypes).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="settings-field">
                    <span>Moneda</span>
                    <select
                      value={listForm.currency}
                      onChange={(e) => setListForm({ ...listForm, currency: e.target.value })}
                    >
                      <option>USD</option>
                      <option>EUR</option>
                      <option>GBP</option>
                      <option>COP</option>
                    </select>
                  </label>
                  <label className="settings-field">
                    <span>Redondeo</span>
                    <select
                      value={listForm.rounding_rule}
                      onChange={(e) => setListForm({ ...listForm, rounding_rule: e.target.value })}
                    >
                      <option value="cent">Centavos</option>
                      <option value="whole">Unidad entera</option>
                      <option value="five_cents">Múltiplos de 0,05</option>
                    </select>
                  </label>
                  <label className="settings-field">
                    <span>Cliente específico</span>
                    <select
                      value={listForm.customer_id}
                      onChange={(e) => setListForm({ ...listForm, customer_id: e.target.value })}
                    >
                      <option value="">Cualquier cliente</option>
                      {customers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="settings-field">
                    <span>Segmento de clientes</span>
                    <select
                      value={listForm.customer_segment}
                      onChange={(e) =>
                        setListForm({ ...listForm, customer_segment: e.target.value })
                      }
                    >
                      <option value="">Todos los segmentos</option>
                      {[...new Set(customers.map((c) => c.customer_type).filter(Boolean))].map(
                        (segment) => (
                          <option key={segment} value={segment}>
                            {segment}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                  <label className="settings-field">
                    <span>Sucursal</span>
                    <select
                      value={listForm.branch_id}
                      onChange={(e) => setListForm({ ...listForm, branch_id: e.target.value })}
                    >
                      <option value="">Todas las sucursales</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="settings-field">
                    <span>Descuento máximo autorizado (%)</span>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      value={listForm.max_discount_percent}
                      onChange={(e) =>
                        setListForm({ ...listForm, max_discount_percent: e.target.value })
                      }
                    />
                  </label>
                  <label className="settings-field">
                    <span>Vigente desde</span>
                    <input
                      type="date"
                      value={listForm.starts_at}
                      onChange={(e) => setListForm({ ...listForm, starts_at: e.target.value })}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Vigente hasta</span>
                    <input
                      type="date"
                      value={listForm.ends_at}
                      onChange={(e) => setListForm({ ...listForm, ends_at: e.target.value })}
                    />
                  </label>
                </div>
                <footer>
                  <button className="settings-primary-button" disabled={busy}>
                    <Save size={15} />
                    {busy ? 'Guardando…' : 'Guardar y solicitar aprobación'}
                  </button>
                </footer>
              </form>
            ) : selected ? (
              <>
                <header className="pricing-detail-heading">
                  <div>
                    <p className="eyebrow">
                      {listTypes[selected.list_type]} · {selected.currency}
                    </p>
                    <h2>{selected.name}</h2>
                    <p>
                      {selected.customer_name || selected.customer_segment || 'Todos los clientes'}
                      {selected.branch_name ? ` · ${selected.branch_name}` : ''} · Descuento máximo{' '}
                      {selected.max_discount_percent}%
                    </p>
                  </div>
                  {canWrite && (
                    <div className="product-heading-actions">
                      <button
                        className="settings-secondary-button"
                        onClick={() => void toggleList()}
                      >
                        {selected.is_active ? 'Desactivar' : 'Activar'}
                      </button>
                      <button
                        className="settings-secondary-button"
                        onClick={() => setEditing(true)}
                      >
                        Editar lista
                      </button>
                    </div>
                  )}
                </header>
                <div className="pricing-status-row">
                  <span className={`pricing-approval ${selected.approval_status}`}>
                    {selected.approval_status === 'approved'
                      ? 'Aprobada'
                      : selected.approval_status === 'rejected'
                        ? 'Rechazada'
                        : 'Pendiente de aprobación'}
                  </span>
                  {liveState(selected) && (
                    <span className={`pricing-approval ${liveState(selected)!.tone}`}>{liveState(selected)!.label}</span>
                  )}
                  <span>
                    {selected.starts_at
                      ? `Desde ${selected.starts_at.slice(0, 10)}`
                      : 'Sin fecha inicial'}
                    {selected.ends_at ? ` · Hasta ${selected.ends_at.slice(0, 10)}` : ''}
                  </span>
                  {canApprove && selected.approval_status === 'pending' && (
                    <div>
                      <button
                        className="settings-primary-button"
                        disabled={busy}
                        onClick={() => void approve('approved')}
                      >
                        <Check size={15} />
                        Aprobar
                      </button>
                      <button
                        className="settings-secondary-button"
                        disabled={busy}
                        onClick={() => void approve('rejected')}
                      >
                        Rechazar
                      </button>
                    </div>
                  )}
                </div>
                {canWrite && (
                  <form className="pricing-rule-form" onSubmit={saveRule}>
                    <strong>
                      <Plus size={15} />
                      Agregar precio o tramo
                    </strong>
                    <select
                      required
                      value={ruleForm.product_id}
                      onChange={(e) => setRuleForm({ ...ruleForm, product_id: e.target.value })}
                    >
                      <option value="">Seleccionar producto</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {p.sku ? ` · ${p.sku}` : ''}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label="Cantidad mínima"
                      type="number"
                      min="1"
                      step="0.001"
                      value={ruleForm.min_quantity}
                      onChange={(e) => setRuleForm({ ...ruleForm, min_quantity: e.target.value })}
                    />
                    <input
                      aria-label="Precio unitario"
                      placeholder="Precio"
                      type="number"
                      min="0"
                      step="0.0001"
                      required
                      value={ruleForm.unit_price}
                      onChange={(e) => setRuleForm({ ...ruleForm, unit_price: e.target.value })}
                    />
                    <input
                      aria-label="Descuento porcentual"
                      title="Descuento %"
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      value={ruleForm.discount_percent}
                      onChange={(e) =>
                        setRuleForm({ ...ruleForm, discount_percent: e.target.value })
                      }
                    />
                    <button className="settings-primary-button" disabled={busy}>
                      <Plus size={15} />
                      Añadir
                    </button>
                  </form>
                )}
                <div className="pricing-table-wrap">
                  <table className="pricing-table">
                    <thead>
                      <tr>
                        <th>Producto</th>
                        <th>Cantidad desde</th>
                        <th>Precio</th>
                        <th>Descuento</th>
                        <th>Vigencia</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rules.map((rule) => (
                        <tr key={rule.id}>
                          <td>
                            <strong>{rule.product_name}</strong>
                            <small>{rule.sku || 'Sin SKU'}</small>
                            {rule.below_cost && (
                              <small style={{ color: 'var(--danger-fg)' }}>
                                Bajo el costo{rule.unit_cost ? ` (${new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' }).format(rule.unit_cost)})` : ''}
                              </small>
                            )}
                          </td>
                          <td>{rule.min_quantity}</td>
                          <td>
                            {new Intl.NumberFormat('es-EC', {
                              style: 'currency',
                              currency: selected.currency,
                            }).format(Number(rule.unit_price))}
                          </td>
                          <td>{rule.discount_percent}%</td>
                          <td>
                            {rule.starts_at ? String(rule.starts_at).slice(0, 10) : '—'}
                            {rule.ends_at ? ` · ${String(rule.ends_at).slice(0, 10)}` : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!rules.length && (
                    <p className="pricing-muted">
                      Agrega productos y tramos para completar la lista.
                    </p>
                  )}
                </div>
                {canWrite && (
                  <form className="pricing-rule-form" onSubmit={saveGroupRule}>
                    <strong>
                      <Plus size={15} />
                      Descuento por marca o categoría
                    </strong>
                    <select
                      aria-label="Aplicar a"
                      value={groupForm.kind}
                      onChange={(e) => setGroupForm({ ...groupForm, kind: e.target.value as 'brand' | 'category', id: '' })}
                    >
                      <option value="brand">Marca</option>
                      <option value="category">Categoría</option>
                    </select>
                    <select
                      required
                      value={groupForm.id}
                      onChange={(e) => setGroupForm({ ...groupForm, id: e.target.value })}
                    >
                      <option value="">{groupForm.kind === 'brand' ? 'Seleccionar marca' : 'Seleccionar categoría'}</option>
                      {(groupForm.kind === 'brand' ? groups.brands : groups.categories).map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label="Cantidad mínima"
                      title="Desde cuántas unidades"
                      type="number"
                      min="1"
                      step="0.001"
                      value={groupForm.min_quantity}
                      onChange={(e) => setGroupForm({ ...groupForm, min_quantity: e.target.value })}
                    />
                    <input
                      aria-label="Descuento porcentual"
                      placeholder="Descuento %"
                      type="number"
                      min="0.01"
                      max="100"
                      step="0.01"
                      required
                      value={groupForm.discount_percent}
                      onChange={(e) => setGroupForm({ ...groupForm, discount_percent: e.target.value })}
                    />
                    <button className="settings-primary-button" disabled={busy}>
                      <Plus size={15} />
                      Añadir
                    </button>
                  </form>
                )}
                {groupRules.length > 0 && (
                  <div className="pricing-table-wrap">
                    <table className="pricing-table">
                      <thead>
                        <tr>
                          <th>Marca o categoría</th>
                          <th>Cantidad desde</th>
                          <th>Descuento sobre el precio público</th>
                          {canWrite && <th />}
                        </tr>
                      </thead>
                      <tbody>
                        {groupRules.map((rule) => (
                          <tr key={rule.id}>
                            <td>
                              <strong>{rule.brand_name || rule.category_name}</strong>
                              <small>{rule.brand_id ? 'Marca' : 'Categoría (incluye subcategorías)'}</small>
                              {(rule.below_cost_count ?? 0) > 0 && (
                                <small style={{ color: 'var(--danger-fg)' }}>
                                  {rule.below_cost_count} {rule.below_cost_count === 1 ? 'producto queda' : 'productos quedan'} bajo el costo
                                </small>
                              )}
                            </td>
                            <td>{rule.min_quantity}</td>
                            <td>{rule.discount_percent}%</td>
                            {canWrite && (
                              <td>
                                <button type="button" className="settings-text-button" disabled={busy} onClick={() => void removeGroupRule(rule)}>
                                  Quitar
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="pricing-muted">Si un producto tiene precio propio en esta lista, ese pesa más que el descuento por marca o categoría.</p>
                  </div>
                )}
                <details className="pricing-history">
                  <summary>
                    <History size={15} />
                    Historial de precios ({history.length})
                  </summary>
                  {history.map((h) => (
                    <article key={h.id}>
                      <Clock3 size={14} />
                      <span>
                        {h.product_name} · {new Date(h.changed_at).toLocaleString('es-EC')} ·{' '}
                        {h.changed_by_name || 'Usuario'}
                      </span>
                      <code>
                        {h.previous_values ? `${h.previous_values.unit_price} → ` : ''}
                        {h.new_values.unit_price} {selected.currency}
                      </code>
                    </article>
                  ))}
                </details>
                <details className="pricing-history">
                  <summary>
                    <History size={15} />
                    Bitácora de solicitud y aprobación ({events.length})
                  </summary>
                  {events.map((event) => (
                    <article key={event.id}>
                      <Clock3 size={14} />
                      <span>
                        {event.event_type} · {new Date(event.created_at).toLocaleString('es-EC')} ·{' '}
                        {event.actor_name || 'Usuario'}
                        {event.reason ? ` · ${event.reason}` : ''}
                      </span>
                      <code>{event.new_values?.approval_status || ''}</code>
                    </article>
                  ))}
                </details>
              </>
            ) : (
              <div className="pricing-empty">
                <Tag size={30} />
                <h2>Configura precios por lista</h2>
                <p>
                  Selecciona una lista o crea una nueva para definir precios, descuentos, vigencias
                  y reglas por volumen.
                </p>
                <p>Todo cambio requiere aprobación administrativa antes de aplicarse a ventas.</p>
              </div>
            )}
            {error && <p className="settings-message error">{error}</p>}
            {notice && <p className="settings-message success">{notice}</p>}
          </section>
        </div>
      </main>
    </div>
  );
}
