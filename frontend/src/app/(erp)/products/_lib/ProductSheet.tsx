'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ImagePlus, Pencil, Settings2, Star, Trash2, X } from 'lucide-react';
import { Badge, Button, Field, Input, KpiCard, Select, Skeleton, Tabs, useFeedback } from '@/components/ui';
import { ProductPhoto, forgetPhoto } from '@/components/ProductPhoto';
import { useAuth } from '@/components/AuthProvider';
import { api, apiRequest, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { QuickProductDialog } from './QuickProductDialog';
import type { Category, IvaTariff, ProductList, ProductRow } from './products';
import styles from './sheet.module.css';

/* Ficha del producto conectada al ERP: GET /api/product-hub/products/:id */

interface Sheet {
  product: {
    id: string; name: string; commercial_name: string | null; sku: string | null; barcode: string | null; description: string | null;
    category_id: string | null; category_name: string | null; category_target_margin: number | null; brand_name: string | null; manufacturer_name: string | null;
    iva_code: string | null; iva_rate: number; iva_name: string | null; iva_active: boolean; tariff_code: string | null; ad_valorem_rate: number;
    base_price: number; pvp: number; cost_price: number | null; last_cost: number | null; margin_percent: number | null; min_stock: number | null;
    available: number; stock_value: number; is_active: boolean; archived_at: string | null; primary_photo_id: string | null; created_at: string; updated_at: string;
  };
  photos: Array<{ id: string; is_primary: boolean; original_filename: string; file_size: number; created_at: string }>;
  stock: Array<{ id: string; warehouse: string; code: string; branch: string | null; available: number; blocked: number; value: number }>;
  lots: Array<{ id: string; batch_number: string; expiration_date: string | null; unit_cost: number | null; quantity: number }>;
  kardex: Array<{ id: string; at: string; movement_type: string; quantity_change: number; notes: string | null; warehouse: string | null; batch_number: string; actor: string | null }>;
  imports: Array<{ id: string; import_id: string; import_date: string | null; bl_number: string | null; status: string; liquidation_method: string; supplier: string; expected_quantity: number; received_quantity: number; fob_unit_price: number | null; ad_valorem_rate: number | null; unit_cost: number | null; iva_amount: number | null }>;
  suppliers: Array<{ id: string; supplier_id: string; supplier: string; supplier_type: string; supplier_product_code: string | null; quoted_unit_cost: number | null; currency: string | null; minimum_order_quantity: number | null; lead_time_days: number | null; origin_country: string | null; is_preferred: boolean }>;
  price_lists: Array<{ id: string; list_id: string; list_name: string; is_active: boolean; approval_status: string; min_quantity: number; unit_price: number; discount_percent: number }>;
  price_history: Array<{ id: string; at: string; list_name: string | null; previous_values: Record<string, unknown> | null; new_values: Record<string, unknown> | null; actor: string | null }>;
  sales: Array<{ id: string; sale_number: string; sale_date: string; status: string; customer: string; quantity: number; unit_price: number; total: number }>;
  monthly: Array<{ month: string; units: number; total: number }>;
  top_customers: Array<{ id: string; name: string; units: number; total: number }>;
  relations: Array<{ id: string; relation_type: 'kit_component' | 'substitute' | 'related'; quantity: number; product_id: string; name: string; sku: string | null }>;
  tags: Array<{ id: string; name: string }>;
}

const MOVEMENT: Record<string, string> = { sale: 'Venta', purchase: 'Ingreso', return: 'Devolución', adjustment: 'Ajuste', transfer_in: 'Transferencia (entra)', transfer_out: 'Transferencia (sale)' };
const RELATION: Record<string, string> = { kit_component: 'Componente del kit', substitute: 'Sustituto', related: 'Relacionado' };
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

export function ProductSheet({ productId }: { productId: string }) {
  const router = useRouter();
  const { user } = useAuth();
  const canWrite = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) || Boolean(user?.permissions?.includes('products.write'));
  const sheet = useApiQuery<Sheet>(`/api/product-hub/products/${productId}`, { staleTime: 0 });
  const tariffs = useApiQuery<IvaTariff[]>('/api/product-admin/iva-tariffs');
  const categories = useApiQuery<Category[]>('/api/product-catalog/categories');
  const [tab, setTab] = useState('summary');
  const [editing, setEditing] = useState(false);
  const s = sheet.data;

  if (sheet.loading) return <main className={`dashboard-content ${styles.page}`}><Skeleton height={480} /></main>;
  if (sheet.error || !s) return <main className={`dashboard-content ${styles.page}`}><p className={styles.error}>{sheet.error?.message ?? 'Producto no encontrado.'}</p></main>;
  const p = s.product;

  const row: ProductRow = {
    id: p.id, name: p.name, commercial_name: p.commercial_name, sku: p.sku, barcode: p.barcode, category_id: p.category_id, category_name: p.category_name,
    iva_code: p.iva_code, iva_rate: p.iva_rate, iva_name: p.iva_name, iva_active: p.iva_active, tariff_code: p.tariff_code, ad_valorem_rate: p.ad_valorem_rate,
    sale_price: p.base_price, cost_price: p.cost_price, last_cost: p.last_cost, min_stock: p.min_stock, available: p.available, pvp: p.pvp,
    margin_percent: p.margin_percent, is_active: p.is_active, archived_at: p.archived_at,
  };

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <Button variant="ghost" size="sm" icon={<ArrowLeft size={16} />} onClick={() => router.push('/products')}>Productos</Button>

      <header className={styles.hero}>
        <ProductPhoto photoId={p.primary_photo_id} alt={p.name} size={112} rounded={14} />
        <div className={styles.heroText}>
          <div className={styles.badges}>
            {p.category_name && <Badge tone="neutral">{p.category_name}</Badge>}
            <Badge tone={p.iva_active ? 'info' : 'danger'}>{p.iva_name ?? `IVA ${p.iva_rate} %`}{!p.iva_active ? ' · no vigente' : ''}</Badge>
            {!p.is_active && <Badge tone="neutral">Inactivo</Badge>}
            {p.archived_at && <Badge tone="danger">Archivado</Badge>}
            {s.tags.map((t) => <Badge key={t.id} tone="neutral">#{t.name}</Badge>)}
          </div>
          <h1 className={styles.title}>{p.name}</h1>
          <p className={styles.sub}>
            {[p.sku && `SKU ${p.sku}`, p.barcode && `EAN ${p.barcode}`, p.brand_name, p.tariff_code && `Subpartida ${p.tariff_code}`].filter(Boolean).join(' · ')}
          </p>
        </div>
        <div className={styles.heroActions}>
          {canWrite && <Button icon={<Pencil size={16} />} onClick={() => setEditing(true)}>Editar</Button>}
          <Button variant="secondary" icon={<Settings2 size={16} />} onClick={() => router.push(`/products/${p.id}/avanzado`)}>Avanzado</Button>
        </div>
      </header>

      <section className={styles.kpis}>
        <KpiCard label="PVP con IVA" value={formatMoney(p.pvp)} hint={`${formatMoney(p.base_price)} sin IVA`} />
        <KpiCard label="Costo real" value={p.last_cost !== null ? formatMoney(p.last_cost) : '—'} hint={p.last_cost !== null ? 'Última importación o lote' : 'Sin costo registrado'} />
        <KpiCard label="Margen" value={p.margin_percent !== null ? `${formatNumber(p.margin_percent)} %` : '—'} hint={p.category_target_margin ? `Objetivo de la categoría: ${formatNumber(p.category_target_margin)} %` : 'Sobre el precio sin IVA'} />
        <KpiCard label="Stock disponible" value={formatNumber(p.available)} hint={p.min_stock ? `Mínimo ${formatNumber(p.min_stock)}` : 'Sin mínimo definido'} />
        <KpiCard label="Inventario a costo" value={formatMoney(p.stock_value)} hint={`${s.lots.length} lotes`} />
      </section>

      <Tabs
        value={tab}
        onChange={setTab}
        label="Secciones del producto"
        items={[
          { id: 'summary', label: 'Resumen' },
          { id: 'photos', label: `Fotos (${s.photos.length})` },
          { id: 'prices', label: 'Precios' },
          { id: 'inventory', label: 'Inventario' },
          { id: 'imports', label: `Importación (${s.imports.length})` },
          { id: 'suppliers', label: `Proveedores (${s.suppliers.length})` },
          { id: 'sales', label: 'Ventas' },
          { id: 'related', label: `Relacionados (${s.relations.length})` },
        ]}
      >
        <div className={styles.tabBody}>
          {tab === 'summary' && <Summary s={s} />}
          {tab === 'photos' && <Photos s={s} canWrite={canWrite} onChanged={() => void sheet.refresh()} />}
          {tab === 'prices' && <Prices s={s} />}
          {tab === 'inventory' && <Inventory s={s} />}
          {tab === 'imports' && <Imports s={s} />}
          {tab === 'suppliers' && <Suppliers s={s} />}
          {tab === 'sales' && <Sales s={s} />}
          {tab === 'related' && <Related s={s} canWrite={canWrite} onChanged={() => void sheet.refresh()} />}
        </div>
      </Tabs>

      {editing && tariffs.data && (
        <QuickProductDialog
          product={row}
          tariffs={tariffs.data}
          categories={categories.data ?? []}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void sheet.refresh();
          }}
        />
      )}
    </main>
  );
}

function Table({ head, children, empty }: { head: string[]; children: React.ReactNode; empty?: string | false }) {
  if (empty) return <p className={styles.empty}>{empty}</p>;
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>{head.map((h) => <th key={h} className={h.startsWith('$') || h.startsWith('#') ? styles.num : undefined}>{h.replace(/^[$#]/, '')}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Summary({ s }: { s: Sheet }) {
  const p = s.product;
  const rows: Array<[string, React.ReactNode]> = [
    ['Nombre comercial', p.commercial_name || '—'],
    ['Código (SKU)', p.sku || '—'],
    ['Código de barras', p.barcode || '—'],
    ['Categoría', p.category_name || '—'],
    ['Marca / fabricante', [p.brand_name, p.manufacturer_name].filter(Boolean).join(' · ') || '—'],
    ['Tarifa IVA (SRI)', `${p.iva_name ?? '—'} (código ${p.iva_code ?? '—'})`],
    ['Subpartida arancelaria', p.tariff_code || '—'],
    ['Ad valorem habitual', `${formatNumber(p.ad_valorem_rate)} %`],
    ['Precio sin IVA / PVP', `${formatMoney(p.base_price)} / ${formatMoney(p.pvp)}`],
    ['Stock mínimo', p.min_stock !== null ? formatNumber(p.min_stock) : '—'],
    ['Creado / actualizado', `${formatDate(p.created_at)} · ${formatDateTime(p.updated_at)}`],
  ];
  return (
    <div className={styles.summary}>
      <dl className={styles.dl}>
        {rows.map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
      {p.description && <p className={styles.description}>{p.description}</p>}
    </div>
  );
}

function Photos({ s, canWrite, onChanged }: { s: Sheet; canWrite: boolean; onChanged: () => void }) {
  const { toast, confirm } = useFeedback();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    let ok = 0;
    for (const file of Array.from(files)) {
      if (file.size > 5 * 1024 * 1024) { toast(`${file.name}: supera 5 MB.`, 'error'); continue; }
      const form = new FormData();
      form.append('file', file);
      try {
        await apiRequest(`/api/product-hub/products/${s.product.id}/photos`, { method: 'POST', body: form });
        ok++;
      } catch (error) {
        toast(message(error, `No se pudo subir ${file.name}.`), 'error');
      }
    }
    setUploading(false);
    if (ok) toast(`${ok} foto${ok > 1 ? 's' : ''} guardada${ok > 1 ? 's' : ''} en la base de datos.`, 'success');
    if (input.current) input.current.value = '';
    onChanged();
  }

  async function primary(id: string) {
    try {
      await api.patch(`/api/product-hub/photos/${id}/primary`);
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar la foto principal.'), 'error');
    }
  }

  async function remove(id: string) {
    if (!(await confirm({ title: 'Eliminar foto', message: 'La foto deja de mostrarse en el ERP y en el POS.', confirmLabel: 'Eliminar', danger: true }))) return;
    try {
      await api.delete(`/api/product-hub/photos/${id}`);
      forgetPhoto(id);
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo eliminar la foto.'), 'error');
    }
  }

  return (
    <div className={styles.stack}>
      {canWrite && (
        <div className={styles.uploadBar}>
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" multiple hidden onChange={(e) => void upload(e.target.files)} />
          <Button icon={<ImagePlus size={16} />} loading={uploading} onClick={() => input.current?.click()}>Subir fotos</Button>
          <span className={styles.muted}>JPG, PNG o WEBP de hasta 5 MB · máximo 12 · se guardan en la base de datos. La principal aparece en la lista y en el POS.</span>
        </div>
      )}
      {s.photos.length === 0 ? (
        <p className={styles.empty}>Aún no hay fotos.</p>
      ) : (
        <div className={styles.gallery}>
          {s.photos.map((ph) => (
            <figure key={ph.id} className={[styles.photo, ph.is_primary && styles.photoPrimary].filter(Boolean).join(' ')}>
              <ProductPhoto photoId={ph.id} alt={ph.original_filename} size="100%" rounded={10} className={styles.photoImg} />
              <figcaption>
                {ph.is_primary ? <Badge tone="success">Principal</Badge> : <span className={styles.muted}>{formatNumber(Math.round(ph.file_size / 1024))} KB</span>}
                {canWrite && (
                  <span className={styles.photoActions}>
                    {!ph.is_primary && <Button variant="ghost" size="sm" icon={<Star size={14} />} onClick={() => void primary(ph.id)}>Principal</Button>}
                    <Button variant="ghost" size="sm" aria-label="Eliminar foto" icon={<Trash2 size={14} />} onClick={() => void remove(ph.id)} />
                  </span>
                )}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
    </div>
  );
}

function Prices({ s }: { s: Sheet }) {
  const p = s.product;
  return (
    <div className={styles.stack}>
      <div className={styles.priceBox}>
        <div><span>Precio base sin IVA</span><strong>{formatMoney(p.base_price)}</strong></div>
        <div><span>IVA ({formatNumber(p.iva_rate)} %)</span><strong>{formatMoney(p.pvp - p.base_price)}</strong></div>
        <div><span>PVP</span><strong>{formatMoney(p.pvp)}</strong></div>
        <div><span>Costo real</span><strong>{p.last_cost !== null ? formatMoney(p.last_cost) : '—'}</strong></div>
        <div><span>Margen</span><strong>{p.margin_percent !== null ? `${formatNumber(p.margin_percent)} %` : '—'}</strong></div>
      </div>
      <h3 className={styles.h3}>En listas de precios</h3>
      <Table head={['Lista', 'Desde (cant.)', '$Precio sin IVA', '$Con IVA', 'Estado']} empty={!s.price_lists.length && 'Este producto no está en ninguna lista. Agrégalo desde Productos → Listas de precios.'}>
        {s.price_lists.map((l) => (
          <tr key={l.id}>
            <td><Link href="/products/pricing">{l.list_name}</Link></td>
            <td>{formatNumber(l.min_quantity)}</td>
            <td className={styles.num}>{formatMoney(l.unit_price)}</td>
            <td className={styles.num}>{formatMoney(l.unit_price * (1 + p.iva_rate / 100))}</td>
            <td>{l.is_active && l.approval_status === 'approved' ? <Badge tone="success">Vigente</Badge> : <Badge tone="neutral">{l.approval_status === 'approved' ? 'Inactiva' : 'Por aprobar'}</Badge>}</td>
          </tr>
        ))}
      </Table>
      {s.price_history.length > 0 && (
        <>
          <h3 className={styles.h3}>Historial de precios</h3>
          <Table head={['Fecha', 'Lista', 'Antes', 'Después', 'Quién']}>
            {s.price_history.map((h) => (
              <tr key={h.id}>
                <td>{formatDateTime(h.at)}</td>
                <td>{h.list_name ?? '—'}</td>
                <td>{h.previous_values?.unit_price !== undefined ? formatMoney(h.previous_values.unit_price) : '—'}</td>
                <td>{h.new_values?.unit_price !== undefined ? formatMoney(h.new_values.unit_price) : '—'}</td>
                <td>{h.actor ?? '—'}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
    </div>
  );
}

function Inventory({ s }: { s: Sheet }) {
  return (
    <div className={styles.stack}>
      <h3 className={styles.h3}>Stock por bodega</h3>
      <Table head={['Bodega', 'Sucursal', '#Disponible', '#Bloqueado', '$Valor a costo']} empty={!s.stock.length && 'Sin existencias. Entran al recibir una importación o compra.'}>
        {s.stock.map((w) => (
          <tr key={w.id}>
            <td>{w.warehouse} <span className={styles.muted}>{w.code}</span></td>
            <td>{w.branch ?? '—'}</td>
            <td className={styles.num}>{formatNumber(w.available)}</td>
            <td className={styles.num}>{formatNumber(w.blocked)}</td>
            <td className={styles.num}>{formatMoney(w.value)}</td>
          </tr>
        ))}
      </Table>
      <h3 className={styles.h3}>Lotes</h3>
      <Table head={['Lote', 'Vence', '#Cantidad', '$Costo unitario']} empty={!s.lots.length && 'Sin lotes con existencias.'}>
        {s.lots.map((l) => (
          <tr key={l.id}>
            <td>{l.batch_number}</td>
            <td>{l.expiration_date && l.expiration_date < '2099-01-01' ? formatDate(l.expiration_date) : 'No vence'}</td>
            <td className={styles.num}>{formatNumber(l.quantity)}</td>
            <td className={styles.num}>{l.unit_cost !== null ? formatMoney(l.unit_cost) : '—'}</td>
          </tr>
        ))}
      </Table>
      <h3 className={styles.h3}>Kardex (últimos movimientos)</h3>
      <Table head={['Fecha', 'Movimiento', '#Cantidad', 'Bodega / lote', 'Detalle', 'Quién']} empty={!s.kardex.length && 'Sin movimientos.'}>
        {s.kardex.map((k) => (
          <tr key={k.id}>
            <td>{formatDateTime(k.at)}</td>
            <td>{MOVEMENT[k.movement_type] ?? k.movement_type}</td>
            <td className={`${styles.num} ${k.quantity_change < 0 ? styles.negative : styles.positive}`}>{k.quantity_change > 0 ? '+' : ''}{formatNumber(k.quantity_change)}</td>
            <td>{k.warehouse ?? '—'} · {k.batch_number}</td>
            <td>{k.notes ?? '—'}</td>
            <td>{k.actor ?? '—'}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

function Imports({ s }: { s: Sheet }) {
  const p = s.product;
  return (
    <div className={styles.stack}>
      <div className={styles.priceBox}>
        <div><span>Subpartida</span><strong>{p.tariff_code ?? '—'}</strong></div>
        <div><span>Ad valorem habitual</span><strong>{formatNumber(p.ad_valorem_rate)} %</strong></div>
        <div><span>Último costo real</span><strong>{p.last_cost !== null ? formatMoney(p.last_cost) : '—'}</strong></div>
      </div>
      <h3 className={styles.h3}>Historial de importaciones</h3>
      <Table head={['Fecha', 'Proveedor', 'BL', '#Cantidad', '$FOB unit.', 'Ad valorem', '$Costo real unit.', '$IVA (crédito)']} empty={!s.imports.length && 'Este producto aún no se ha importado.'}>
        {s.imports.map((i) => (
          <tr key={i.id}>
            <td>{i.import_date ? formatDate(i.import_date) : '—'}</td>
            <td><Link href={`/imports/${i.import_id}`}>{i.supplier}</Link></td>
            <td>{i.bl_number ?? '—'}</td>
            <td className={styles.num}>{formatNumber(i.received_quantity)} / {formatNumber(i.expected_quantity)}</td>
            <td className={styles.num}>{i.fob_unit_price ? formatMoney(i.fob_unit_price) : '—'}</td>
            <td>{i.ad_valorem_rate !== null ? `${formatNumber(i.ad_valorem_rate)} %` : '—'}</td>
            <td className={styles.num}><strong>{i.unit_cost !== null ? formatMoney(i.unit_cost) : '—'}</strong>{i.liquidation_method !== 'fob_prorata' && <span className={styles.muted}>reparto por unidad</span>}</td>
            <td className={styles.num}>{i.iva_amount ? formatMoney(i.iva_amount) : '—'}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

function Suppliers({ s }: { s: Sheet }) {
  return (
    <Table head={['Proveedor', 'Código del proveedor', '$Costo cotizado', 'Mín. pedido', 'Entrega', 'Origen']} empty={!s.suppliers.length && 'Sin proveedores asociados. Se agregan en Avanzado → Proveedores.'}>
      {s.suppliers.map((x) => (
        <tr key={x.id}>
          <td>{x.supplier} {x.is_preferred && <Badge tone="success">Preferido</Badge>}<span className={styles.muted}>{x.supplier_type === 'international' ? 'Del exterior' : 'Nacional'}</span></td>
          <td>{x.supplier_product_code ?? '—'}</td>
          <td className={styles.num}>{x.quoted_unit_cost !== null ? `${formatNumber(x.quoted_unit_cost)} ${x.currency ?? ''}` : '—'}</td>
          <td>{x.minimum_order_quantity ?? '—'}</td>
          <td>{x.lead_time_days ? `${x.lead_time_days} días` : '—'}</td>
          <td>{x.origin_country ?? '—'}</td>
        </tr>
      ))}
    </Table>
  );
}

function Sales({ s }: { s: Sheet }) {
  const max = Math.max(1, ...s.monthly.map((m) => m.units));
  return (
    <div className={styles.stack}>
      <h3 className={styles.h3}>Unidades vendidas por mes (12 meses)</h3>
      {s.monthly.length === 0 ? (
        <p className={styles.empty}>Sin ventas en los últimos 12 meses.</p>
      ) : (
        <div className={styles.months}>
          {s.monthly.map((m) => (
            <div key={m.month} className={styles.monthCol} title={`${m.month}: ${m.units} u. · ${formatMoney(m.total)}`}>
              <span className={styles.muted}>{formatNumber(m.units)}</span>
              <div className={styles.monthBar} style={{ height: `${Math.max(4, (m.units / max) * 100)}%` }} />
              <span className={styles.muted}>{m.month.slice(5)}/{m.month.slice(2, 4)}</span>
            </div>
          ))}
        </div>
      )}
      {s.top_customers.length > 0 && (
        <>
          <h3 className={styles.h3}>Mejores clientes</h3>
          <Table head={['Cliente', '#Unidades', '$Total']}>
            {s.top_customers.map((c) => (
              <tr key={c.id}><td>{c.name}</td><td className={styles.num}>{formatNumber(c.units)}</td><td className={styles.num}>{formatMoney(c.total)}</td></tr>
            ))}
          </Table>
        </>
      )}
      <h3 className={styles.h3}>Últimas ventas</h3>
      <Table head={['Venta', 'Fecha', 'Cliente', '#Cantidad', '$Precio', '$Total']} empty={!s.sales.length && 'Aún no se ha vendido.'}>
        {s.sales.map((v) => (
          <tr key={v.id} className={v.status === 'cancelled' ? styles.voided : undefined}>
            <td>{v.sale_number}{v.status === 'cancelled' && <> <Badge tone="danger">Anulada</Badge></>}</td>
            <td>{formatDate(v.sale_date)}</td>
            <td>{v.customer}</td>
            <td className={styles.num}>{formatNumber(v.quantity)}</td>
            <td className={styles.num}>{formatMoney(v.unit_price)}</td>
            <td className={styles.num}>{formatMoney(v.total)}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

function Related({ s, canWrite, onChanged }: { s: Sheet; canWrite: boolean; onChanged: () => void }) {
  const { toast } = useFeedback();
  const [type, setType] = useState<'substitute' | 'related' | 'kit_component'>('substitute');
  const [search, setSearch] = useState('');
  const [qty, setQty] = useState('1');
  const [tagText, setTagText] = useState(s.tags.map((t) => t.name).join(', '));
  const results = useApiQuery<ProductList>(search.trim().length >= 2 ? `/api/product-admin/products${toQuery({ search: search.trim(), pageSize: 10 })}` : null);

  async function add(productId: string) {
    try {
      await api.post(`/api/product-hub/products/${s.product.id}/relations`, { relation_type: type, related_product_id: productId, quantity: Number(qty) || 1 });
      setSearch('');
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo agregar.'), 'error');
    }
  }

  async function remove(id: string) {
    try {
      await api.delete(`/api/product-hub/relations/${id}`);
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo quitar.'), 'error');
    }
  }

  async function saveTags() {
    try {
      await api.patch(`/api/product-hub/products/${s.product.id}/tags`, { tags: tagText.split(',').map((t) => t.trim()).filter(Boolean) });
      toast('Etiquetas guardadas.', 'success');
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudieron guardar las etiquetas.'), 'error');
    }
  }

  return (
    <div className={styles.stack}>
      <p className={styles.muted}>Sustitutos: qué ofrecer si este se agota. Relacionados: qué ofrecer junto con este. Componentes: qué productos forman este kit.</p>
      <Table head={['Tipo', 'Producto', '#Cantidad', '']} empty={!s.relations.length && 'Sin productos relacionados.'}>
        {s.relations.map((r) => (
          <tr key={r.id}>
            <td>{RELATION[r.relation_type]}</td>
            <td><Link href={`/products/${r.product_id}`}>{r.name}</Link> <span className={styles.muted}>{r.sku}</span></td>
            <td className={styles.num}>{r.relation_type === 'kit_component' ? formatNumber(r.quantity) : '—'}</td>
            <td>{canWrite && <Button variant="ghost" size="sm" aria-label="Quitar" icon={<X size={14} />} onClick={() => void remove(r.id)} />}</td>
          </tr>
        ))}
      </Table>
      {canWrite && (
        <div className={styles.relationForm}>
          <Field label="Tipo">
            <Select value={type} onChange={(e) => setType(e.target.value as typeof type)}>
              <option value="substitute">Sustituto</option>
              <option value="related">Relacionado</option>
              <option value="kit_component">Componente del kit</option>
            </Select>
          </Field>
          {type === 'kit_component' && (
            <Field label="Cantidad"><Input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
          )}
          <Field label="Buscar producto">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nombre o SKU" />
          </Field>
          {(results.data?.items ?? []).filter((r) => r.id !== s.product.id).length > 0 && (
            <ul className={styles.results}>
              {(results.data?.items ?? []).filter((r) => r.id !== s.product.id).map((r) => (
                <li key={r.id}><button type="button" onClick={() => void add(r.id)}>{r.name} <span className={styles.muted}>{r.sku}</span></button></li>
              ))}
            </ul>
          )}
        </div>
      )}
      <h3 className={styles.h3}>Etiquetas</h3>
      <div className={styles.relationForm}>
        <Field label="Separadas por coma" hint="Para agrupar y buscar: temporada, importado, promoción…">
          <Input value={tagText} disabled={!canWrite} onChange={(e) => setTagText(e.target.value)} />
        </Field>
        {canWrite && <Button variant="secondary" onClick={() => void saveTags()}>Guardar etiquetas</Button>}
      </div>
    </div>
  );
}
