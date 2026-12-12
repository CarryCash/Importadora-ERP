'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Pencil, Plus, Power, Trash2 } from 'lucide-react';
import { Badge, Button, DataTable, Dialog, Field, Input, PageHeader, Select, Tabs, useFeedback, type Column } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatMoney, formatNumber } from '@/lib/format';
import type { PosCombo, PosCoupon } from '@/app/(pos)/pos/pos-api';
import type { ProductList, ProductRow } from '../_lib/products';
import styles from '../_lib/products.module.css';

/*
 * Cupones y combos de la caja (D60). El administrador los crea aquí; la caja los aplica sola:
 *  - Cupón: código que presenta el cliente; % o monto menos del total, con compra mínima, vigencia,
 *    usos máximos y usos por cliente. No pide clave de supervisor (ya lo aprobó el administrador).
 *  - Combo: varios productos (o varias unidades de uno) por un precio fijo; el ahorro se reparte entre
 *    los productos de la venta.
 * No se eliminan: se desactivan, para que las ventas que los usaron mantengan su historia.
 */

const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

const period = (from: string | null, to: string | null) =>
  !from && !to ? 'Sin fecha' : `${from ? formatDate(from) : 'desde ya'} → ${to ? formatDate(to) : 'sin fin'}`;

export default function PromotionsPage() {
  const router = useRouter();
  const { user } = useAuth();
  const canWrite = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) || Boolean(user?.permissions?.includes('products.write'));
  const [tab, setTab] = useState<'coupons' | 'combos'>('coupons');
  return (
    <main className={`dashboard-content ${styles.page}`}>
      <Button variant="ghost" size="sm" icon={<ArrowLeft size={16} />} onClick={() => router.push('/products')}>Productos</Button>
      <PageHeader
        eyebrow="Productos"
        title="Cupones y combos"
        description="Promociones que la caja aplica sola al cobrar. No piden clave de supervisor: las aprobaste al crearlas."
      />
      <Tabs
        value={tab}
        onChange={(id) => setTab(id as 'coupons' | 'combos')}
        label="Promociones"
        items={[
          { id: 'coupons', label: 'Cupones' },
          { id: 'combos', label: 'Combos' },
        ]}
      >
        {tab === 'coupons' ? <CouponsTab canWrite={canWrite} /> : <CombosTab canWrite={canWrite} />}
      </Tabs>
    </main>
  );
}

// ─── Cupones ──────────────────────────────────────────────────────────────

function CouponsTab({ canWrite }: { canWrite: boolean }) {
  const { toast } = useFeedback();
  const data = useApiQuery<PosCoupon[]>('/api/pos/coupons', { staleTime: 0 });
  const [editing, setEditing] = useState<Partial<PosCoupon> | null>(null);

  async function toggle(c: PosCoupon) {
    try {
      await api.patch(`/api/pos/coupons/${c.id}`, { is_active: !c.is_active });
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar.'), 'error');
    }
  }

  const columns: Column<PosCoupon>[] = [
    {
      key: 'code',
      header: 'Cupón',
      sortValue: (c) => c.code,
      render: (c) => (
        <span>
          <strong className={styles.mono}>{c.code}</strong>
          <span className={styles.muted}>{c.name}</span>
        </span>
      ),
    },
    {
      key: 'value',
      header: 'Descuento',
      render: (c) => (
        <span>
          {c.discount_type === 'percent' ? `${formatNumber(c.value)} %` : formatMoney(c.value)}
          {c.min_purchase > 0 && <span className={styles.muted}>compra mínima {formatMoney(c.min_purchase)}</span>}
        </span>
      ),
    },
    { key: 'period', header: 'Vigencia', render: (c) => period(c.starts_on, c.ends_on) },
    {
      key: 'uses',
      header: 'Usos',
      align: 'right',
      sortValue: (c) => c.uses,
      render: (c) => (
        <span>
          {formatNumber(c.uses)}
          {c.max_uses ? ` de ${formatNumber(c.max_uses)}` : ''}
          {c.max_uses_per_customer ? <span className={styles.muted}>{c.max_uses_per_customer} por cliente</span> : null}
        </span>
      ),
    },
    { key: 'discounted', header: 'Descontado', align: 'right', sortValue: (c) => c.discounted, render: (c) => formatMoney(c.discounted) },
    { key: 'is_active', header: 'Estado', render: (c) => <Badge tone={c.is_active ? 'success' : 'neutral'}>{c.is_active ? 'Activo' : 'Inactivo'}</Badge> },
    ...(canWrite
      ? [
          {
            key: 'actions',
            header: '',
            render: (c: PosCoupon) => (
              <span className={styles.rowActions}>
                <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(c)}>Editar</Button>
                <Button variant="ghost" size="sm" icon={<Power size={14} />} onClick={() => void toggle(c)}>{c.is_active ? 'Desactivar' : 'Activar'}</Button>
              </span>
            ),
          } as Column<PosCoupon>,
        ]
      : []),
  ];

  return (
    <div style={{ display: 'grid', gap: 'var(--space-3)', paddingTop: 'var(--space-4)' }}>
      <p className={styles.hint}>
        El cliente dice o muestra el código y la caja lo escribe en «Lista de precios, descuento y cupón». Un cupón en monto se reparte entre los productos de la venta.
      </p>
      {canWrite && (
        <div className={styles.bulkBar}>
          <Button icon={<Plus size={16} />} onClick={() => setEditing({ discount_type: 'percent', is_active: true })}>Nuevo cupón</Button>
        </div>
      )}
      <DataTable caption="Cupones" columns={columns} rows={data.data ?? []} getRowKey={(c) => c.id} loading={data.loading} emptyTitle="Sin cupones" emptyDescription="Crea uno para una campaña, un cliente frecuente o una fecha especial." />
      {editing && (
        <CouponDialog
          row={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void data.refresh();
          }}
        />
      )}
    </div>
  );
}

function CouponDialog({ row, onClose, onSaved }: { row: Partial<PosCoupon>; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({
    code: row.code ?? '',
    name: row.name ?? '',
    discount_type: row.discount_type ?? 'percent',
    value: row.value !== undefined ? String(row.value) : '',
    min_purchase: row.min_purchase ? String(row.min_purchase) : '',
    starts_on: row.starts_on ?? '',
    ends_on: row.ends_on ?? '',
    max_uses: row.max_uses ? String(row.max_uses) : '',
    max_uses_per_customer: row.max_uses_per_customer ? String(row.max_uses_per_customer) : '',
    is_active: row.is_active ?? true,
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));

  async function save() {
    setSaving(true);
    try {
      const body = {
        code: form.code.trim().toUpperCase(),
        name: form.name.trim(),
        discount_type: form.discount_type,
        value: num(form.value),
        min_purchase: num(form.min_purchase) ?? 0,
        starts_on: form.starts_on || null,
        ends_on: form.ends_on || null,
        max_uses: num(form.max_uses),
        max_uses_per_customer: num(form.max_uses_per_customer),
        is_active: form.is_active,
      };
      if (row.id) await api.patch(`/api/pos/coupons/${row.id}`, body);
      else await api.post('/api/pos/coupons', body);
      toast(`Cupón ${body.code} guardado.`, 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar el cupón.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={row.id ? `Editar cupón ${row.code}` : 'Nuevo cupón'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={form.code.trim().length < 3 || form.name.trim().length < 3 || !form.value} onClick={() => void save()}>Guardar</Button>
        </>
      }
    >
      <div className={styles.form}>
        <div className={styles.grid2}>
          <Field label="Código" required hint="3 a 30 letras, números o guiones. Ej.: NAVIDAD10">
            <Input value={form.code} onChange={(e) => set({ code: e.target.value.toUpperCase().replace(/\s/g, '').slice(0, 30) })} data-autofocus />
          </Field>
          <Field label="Para qué es" required>
            <Input value={form.name} onChange={(e) => set({ name: e.target.value.slice(0, 120) })} placeholder="Campaña de Navidad" />
          </Field>
        </div>
        <div className={styles.grid2}>
          <Field label="Tipo de descuento">
            <Select value={form.discount_type} onChange={(e) => set({ discount_type: e.target.value as 'percent' | 'amount' })}>
              <option value="percent">Porcentaje del total</option>
              <option value="amount">Monto fijo (USD)</option>
            </Select>
          </Field>
          <Field label={form.discount_type === 'percent' ? 'Porcentaje' : 'Monto'} required>
            <Input inputMode="decimal" value={form.value} onChange={(e) => set({ value: e.target.value })} />
          </Field>
        </div>
        <Field label="Compra mínima (USD)" hint="Vacío = sin mínimo. Se compara con el total a pagar.">
          <Input inputMode="decimal" value={form.min_purchase} onChange={(e) => set({ min_purchase: e.target.value })} />
        </Field>
        <div className={styles.grid2}>
          <Field label="Desde">
            <Input type="date" value={form.starts_on} onChange={(e) => set({ starts_on: e.target.value })} />
          </Field>
          <Field label="Hasta">
            <Input type="date" value={form.ends_on} onChange={(e) => set({ ends_on: e.target.value })} />
          </Field>
        </div>
        <div className={styles.grid2}>
          <Field label="Usos en total" hint="Vacío = sin límite. Una venta anulada libera su uso.">
            <Input inputMode="numeric" value={form.max_uses} onChange={(e) => set({ max_uses: e.target.value.replace(/\D/g, '') })} />
          </Field>
          <Field label="Usos por cliente" hint="Con límite, la caja pide identificar al cliente.">
            <Input inputMode="numeric" value={form.max_uses_per_customer} onChange={(e) => set({ max_uses_per_customer: e.target.value.replace(/\D/g, '') })} />
          </Field>
        </div>
        <label className={styles.checkInline}>
          <input type="checkbox" checked={form.is_active} onChange={(e) => set({ is_active: e.target.checked })} /> Activo
        </label>
      </div>
    </Dialog>
  );
}

// ─── Combos ───────────────────────────────────────────────────────────────

function CombosTab({ canWrite }: { canWrite: boolean }) {
  const { toast } = useFeedback();
  const data = useApiQuery<PosCombo[]>('/api/pos/combos/all', { staleTime: 0 });
  const [editing, setEditing] = useState<Partial<PosCombo> | null>(null);

  async function toggle(c: PosCombo) {
    try {
      // El combo se guarda completo (sus productos se reemplazan): se reenvía tal como está.
      await api.patch(`/api/pos/combos/${c.id}`, {
        name: c.name,
        price: c.price,
        starts_on: c.starts_on,
        ends_on: c.ends_on,
        is_active: !c.is_active,
        items: c.items.map((i) => ({ product_id: i.product_id, quantity: i.quantity })),
      });
      void data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar.'), 'error');
    }
  }

  const loose = (c: PosCombo) => c.items.reduce((t, i) => t + i.sale_price * i.quantity, 0);
  const columns: Column<PosCombo>[] = [
    { key: 'name', header: 'Combo', sortValue: (c) => c.name, render: (c) => <strong>{c.name}</strong> },
    {
      key: 'items',
      header: 'Productos',
      render: (c) => <span className={styles.muted} style={{ fontSize: 'var(--text-sm)' }}>{c.items.map((i) => `${formatNumber(i.quantity)} × ${i.name}`).join(' + ')}</span>,
    },
    {
      key: 'price',
      header: 'Precio combo',
      align: 'right',
      sortValue: (c) => c.price,
      render: (c) => (
        <span>
          {formatMoney(c.price)}
          <span className={styles.muted}>suelto {formatMoney(loose(c))} · ahorra {formatMoney(Math.max(loose(c) - c.price, 0))}</span>
        </span>
      ),
    },
    { key: 'period', header: 'Vigencia', render: (c) => period(c.starts_on, c.ends_on) },
    { key: 'sales', header: 'Ventas', align: 'right', sortValue: (c) => c.sales ?? 0, render: (c) => formatNumber(c.sales ?? 0) },
    { key: 'is_active', header: 'Estado', render: (c) => <Badge tone={c.is_active ? 'success' : 'neutral'}>{c.is_active ? 'Activo' : 'Inactivo'}</Badge> },
    ...(canWrite
      ? [
          {
            key: 'actions',
            header: '',
            render: (c: PosCombo) => (
              <span className={styles.rowActions}>
                <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(c)}>Editar</Button>
                <Button variant="ghost" size="sm" icon={<Power size={14} />} onClick={() => void toggle(c)}>{c.is_active ? 'Desactivar' : 'Activar'}</Button>
              </span>
            ),
          } as Column<PosCombo>,
        ]
      : []),
  ];

  return (
    <div style={{ display: 'grid', gap: 'var(--space-3)', paddingTop: 'var(--space-4)' }}>
      <p className={styles.hint}>
        Cuando el carrito tiene todos los productos del combo, la caja cobra el precio del combo (las veces que se arme) y avisa al cajero si falta algo.
      </p>
      {canWrite && (
        <div className={styles.bulkBar}>
          <Button icon={<Plus size={16} />} onClick={() => setEditing({ is_active: true, items: [] })}>Nuevo combo</Button>
        </div>
      )}
      <DataTable caption="Combos" columns={columns} rows={data.data ?? []} getRowKey={(c) => c.id} loading={data.loading} emptyTitle="Sin combos" emptyDescription="Ej.: taladro + juego de brocas a un precio especial." />
      {editing && (
        <ComboDialog
          row={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void data.refresh();
          }}
        />
      )}
    </div>
  );
}

type ComboItem = PosCombo['items'][number];

function ComboDialog({ row, onClose, onSaved }: { row: Partial<PosCombo>; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({
    name: row.name ?? '',
    price: row.price !== undefined ? String(row.price) : '',
    starts_on: row.starts_on ?? '',
    ends_on: row.ends_on ?? '',
    is_active: row.is_active ?? true,
  });
  const [items, setItems] = useState<ComboItem[]>(row.items ?? []);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<ProductRow[]>([]);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  // Búsqueda de productos con una pausa corta mientras se escribe.
  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api
        .get<ProductList>(`/api/product-admin/products${toQuery({ search: q, status: 'active', page: 1, pageSize: 8 })}`, { signal: controller.signal })
        .then((r) => setFound(r.items))
        .catch(() => undefined);
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [search]);

  function add(p: ProductRow) {
    setItems((current) =>
      current.some((i) => i.product_id === p.id)
        ? current.map((i) => (i.product_id === p.id ? { ...i, quantity: i.quantity + 1 } : i))
        : [...current, { product_id: p.id, name: p.name, sku: p.sku, quantity: 1, sale_price: Number(p.sale_price) }],
    );
    setSearch('');
    setFound([]);
  }

  const loose = items.reduce((t, i) => t + i.sale_price * i.quantity, 0);
  const price = Number(form.price.replace(',', '.'));
  const enough = items.length >= 2 || items.some((i) => i.quantity > 1);
  const priceOk = Number.isFinite(price) && price > 0 && price < loose - 0.005;

  async function save() {
    setSaving(true);
    try {
      const body = {
        name: form.name.trim(),
        price,
        starts_on: form.starts_on || null,
        ends_on: form.ends_on || null,
        is_active: form.is_active,
        items: items.map((i) => ({ product_id: i.product_id, quantity: i.quantity })),
      };
      if (row.id) await api.patch(`/api/pos/combos/${row.id}`, body);
      else await api.post('/api/pos/combos', body);
      toast(`Combo ${body.name} guardado.`, 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar el combo.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!saving}
      title={row.id ? `Editar combo ${row.name}` : 'Nuevo combo'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={form.name.trim().length < 3 || !enough || !priceOk} onClick={() => void save()}>Guardar</Button>
        </>
      }
    >
      <div className={styles.form}>
        <div className={styles.grid2}>
          <Field label="Nombre" required>
            <Input value={form.name} onChange={(e) => set({ name: e.target.value.slice(0, 120) })} placeholder="Kit taladro + brocas" data-autofocus />
          </Field>
          <Field label="Precio del combo (sin IVA)" required hint={loose > 0 ? `Sueltos suman ${formatMoney(loose)}` : 'Agrega los productos'}>
            <Input inputMode="decimal" value={form.price} onChange={(e) => set({ price: e.target.value })} />
          </Field>
        </div>
        <Field label="Agregar producto" hint="Busca por nombre, código o SKU.">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar producto…" />
        </Field>
        {search.trim().length >= 2 && found.length > 0 && (
          <div className={styles.rowActions} style={{ flexWrap: 'wrap' }}>
            {found.map((p) => (
              <Button key={p.id} variant="secondary" size="sm" icon={<Plus size={14} />} onClick={() => add(p)}>
                {p.name} · {formatMoney(Number(p.sale_price))}
              </Button>
            ))}
          </div>
        )}
        {items.length > 0 ? (
          <table className={styles.attrTable}>
            <thead>
              <tr>
                <th>Producto</th>
                <th>Cantidad</th>
                <th>Precio suelto</th>
                <th aria-label="Quitar" />
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.product_id}>
                  <td>
                    {i.name}
                    {i.sku && <span className={styles.muted}>{i.sku}</span>}
                  </td>
                  <td style={{ width: 110 }}>
                    <Input
                      inputMode="decimal"
                      aria-label={`Cantidad de ${i.name}`}
                      value={String(i.quantity)}
                      onChange={(e) => {
                        const q = Number(e.target.value.replace(',', '.'));
                        setItems((current) => current.map((x) => (x.product_id === i.product_id ? { ...x, quantity: Number.isFinite(q) && q > 0 ? q : 1 } : x)));
                      }}
                    />
                  </td>
                  <td>{formatMoney(i.sale_price * i.quantity)}</td>
                  <td>
                    <Button variant="ghost" size="sm" aria-label={`Quitar ${i.name}`} icon={<Trash2 size={14} />} onClick={() => setItems((current) => current.filter((x) => x.product_id !== i.product_id))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className={styles.hint}>Agrega al menos dos productos, o uno con más de una unidad (ej.: 3 × 2).</p>
        )}
        {items.length > 0 && !enough && <p className={styles.error}>Un combo necesita dos productos o más de una unidad.</p>}
        {form.price && loose > 0 && !priceOk && <p className={styles.error}>El precio del combo debe ser menor que los productos sueltos ({formatMoney(loose)}).</p>}
        {priceOk && <p className={styles.hint}>El cliente ahorra {formatMoney(loose - price)} por cada combo.</p>}
        <div className={styles.grid2}>
          <Field label="Desde">
            <Input type="date" value={form.starts_on} onChange={(e) => set({ starts_on: e.target.value })} />
          </Field>
          <Field label="Hasta">
            <Input type="date" value={form.ends_on} onChange={(e) => set({ ends_on: e.target.value })} />
          </Field>
        </div>
        <label className={styles.checkInline}>
          <input type="checkbox" checked={form.is_active} onChange={(e) => set({ is_active: e.target.checked })} /> Activo
        </label>
      </div>
    </Dialog>
  );
}
