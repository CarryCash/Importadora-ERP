'use client';

import { useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select } from '@/components/ui';
import { ProductPhoto } from '@/components/ProductPhoto';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney, formatNumber } from '@/lib/format';
import { posApi, type Authorization, type CatalogProduct } from '../pos-api';
import styles from '../register.module.css';

/**
 * Búsqueda avanzada (Ctrl+F, D49): texto en nombre, marca, categoría, referencia y códigos,
 * con filtros por marca y categoría, solo con stock e inactivos (marcados; venderlos pide supervisor).
 * ↑↓ eligen, Enter agrega a la venta.
 */
export function AdvancedSearchDialog({ onPick, onClose }: { onPick: (product: CatalogProduct) => void; onClose: () => void }) {
  const filters = useApiQuery<{ brands: string[]; categories: string[] }>('/api/pos/catalog/filters');
  const [form, setForm] = useState({ q: '', brand: '', category: '', in_stock: false, inactive: false });
  const [items, setItems] = useState<CatalogProduct[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abort = useRef<AbortController | null>(null);

  async function load(next: typeof form, nextPage: number) {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setLoading(true);
    setError(null);
    try {
      const r = await posApi.advanced({ ...next, page: nextPage }, controller.signal);
      setItems((current) => (nextPage === 1 ? r.items : [...current, ...r.items]));
      setMore(r.has_more);
      setPage(nextPage);
      if (nextPage === 1) setActive(0);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof ApiError ? err.message : 'No se pudo buscar.');
    } finally {
      setLoading(false);
    }
  }

  function change(patch: Partial<typeof form>) {
    const next = { ...form, ...patch };
    setForm(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(next, 1), patch.q !== undefined ? 250 : 0);
  }

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    abort.current?.abort();
  }, []);

  function onKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => Math.min(Math.max(i + step, 0), Math.max(items.length - 1, 0)));
    } else if (event.key === 'Enter' && items[active]) {
      event.preventDefault();
      onPick(items[active]);
    }
  }

  const searched = form.q.trim() || form.brand || form.category || form.in_stock || form.inactive;
  return (
    <Dialog open size="wide" onClose={onClose} title="Búsqueda avanzada" description="Nombre, marca, categoría, referencia del fabricante o cualquier código del producto.">
      <div className={styles.stack}>
        <div className={styles.advancedFilters}>
          <Field label="Buscar">
            <Input value={form.q} onChange={(e) => change({ q: e.target.value })} onKeyDown={onKey} placeholder="Ej.: cargador tipo C" data-autofocus />
          </Field>
          <Field label="Marca">
            <Select value={form.brand} onChange={(e) => change({ brand: e.target.value })}>
              <option value="">Todas</option>
              {(filters.data?.brands ?? []).map((b) => <option key={b} value={b}>{b}</option>)}
            </Select>
          </Field>
          <Field label="Categoría">
            <Select value={form.category} onChange={(e) => change({ category: e.target.value })}>
              <option value="">Todas</option>
              {(filters.data?.categories ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
          <label className={styles.check}><input type="checkbox" checked={form.in_stock} onChange={(e) => change({ in_stock: e.target.checked })} /> Solo con stock</label>
          <label className={styles.check}><input type="checkbox" checked={form.inactive} onChange={(e) => change({ inactive: e.target.checked })} /> Incluir inactivos</label>
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {!searched ? (
          <p className={styles.note}>Escribe o elige un filtro para buscar.</p>
        ) : !loading && !items.length ? (
          <p className={styles.note}>No hay productos con esa búsqueda.</p>
        ) : (
          <table className={styles.table}>
            <thead><tr><th>Producto</th><th>Marca</th><th>Categoría</th><th className={styles.num}>Precio</th><th className={styles.num}>Disponible</th></tr></thead>
            <tbody>
              {items.map((p, i) => (
                <tr key={p.id} className={i === active ? styles.cartRowSelected : undefined} style={{ cursor: 'pointer' }} onMouseEnter={() => setActive(i)} onClick={() => onPick(p)}>
                  <td>
                    <span className={styles.resultName}>
                      <ProductPhoto photoId={p.photo_id} alt="" size={28} rounded={6} />
                      <span>
                        {p.name}
                        {p.variant_label && <span className={styles.lineMeta}> · {p.variant_label}</span>}
                        <span className={styles.lineMeta} style={{ display: 'block' }}>{[p.sku, p.reference].filter(Boolean).join(' · ')}</span>
                      </span>
                    </span>
                    {p.is_active === false && <Badge tone="warning">Inactivo</Badge>}{' '}
                    {(p.variant_count ?? 0) > 0 && <Badge tone="info">{p.variant_count} variantes</Badge>}
                  </td>
                  <td>{p.brand ?? '—'}</td>
                  <td>{p.category ?? '—'}</td>
                  <td className={styles.num}>{formatMoney(p.sale_price)}</td>
                  <td className={styles.num}>{p.available > 0 ? formatNumber(p.available) : <span className={styles.bad}>agotado</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {more && <Button variant="ghost" size="sm" loading={loading} onClick={() => void load(form, page + 1)}>Ver más</Button>}
      </div>
    </Dialog>
  );
}

/** Clave de un supervisor para vender productos inactivos (D49) o bajo costo (D51). */
export function InactiveAuthDialog({
  names,
  onAuthorized,
  onClose,
  action = 'inactive',
}: {
  names: string[];
  onAuthorized: (auth: Authorization) => void;
  onClose: () => void;
  action?: 'inactive' | 'below_cost';
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    if (!username.trim() || !password) return;
    setBusy(true);
    setError(null);
    try {
      onAuthorized(await posApi.authorize({ username: username.trim(), password, action }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo autorizar.');
      setPassword('');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!busy}
      title={action === 'below_cost' ? 'Venta bajo costo o bajo el margen mínimo' : 'Productos inactivos'}
      description={
        action === 'below_cost'
          ? `Con el descuento o el precio que pusiste, ${names.join(', ')} ${names.length === 1 ? 'queda' : 'quedan'} bajo el costo o bajo el margen mínimo. Para venderlo así autoriza quien tenga el permiso «Vender bajo costo»; si no, quita o baja el descuento.`
          : `${names.join(', ')} ${names.length === 1 ? 'está inactivo' : 'están inactivos'}: para venderlos autoriza un supervisor.`
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button icon={<ShieldCheck size={16} />} loading={busy} disabled={!username.trim() || !password} onClick={() => void submit()}>Autorizar</Button>
        </>
      }
    >
      <form className={styles.stack} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Usuario del supervisor"><Input value={username} autoComplete="off" onChange={(e) => setUsername(e.target.value)} data-autofocus /></Field>
        <Field label="Clave"><Input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {error && <p className={styles.error} role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}
