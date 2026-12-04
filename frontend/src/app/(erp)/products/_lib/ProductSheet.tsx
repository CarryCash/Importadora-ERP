'use client';

import { useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  ArrowLeft, Barcode, Boxes, PackagePlus, CheckCircle2, Circle, Copy, DollarSign, ImagePlus, Landmark, Package, Pencil, Ship, Star, Trash2, TrendingUp, X,
} from 'lucide-react';
import { Badge, Button, Field, Input, Pagination, Select, Skeleton, Tabs, paginate, useFeedback, type Tone } from '@/components/ui';
import { ProductPhoto, forgetPhoto } from '@/components/ProductPhoto';
import { useAuth } from '@/components/AuthProvider';
import { api, apiRequest, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { ProductFormDialog } from './ProductFormDialog';
import { Classifications, Documents, HistoryTab, StatusActions, SupplierManager, UnitsLogistics, Variants } from './SheetExtras';
import type { IvaTariff, ProductList, ProductRow } from './products';
import styles from './sheet.module.css';

/* Ficha del producto conectada al ERP: GET /api/product-hub/products/:id (+ historiales paginados) */

interface Sheet {
  product: {
    id: string; name: string; commercial_name: string | null; sku: string | null; barcode: string | null; description: string | null;
    category_id: string | null; category_name: string | null; category_target_margin: number | null; brand_name: string | null; manufacturer_name: string | null;
    iva_code: string | null; iva_rate: number; iva_name: string | null; iva_active: boolean; tariff_code: string | null; ad_valorem_rate: number;
    base_price: number; pvp: number; cost_price: number | null; last_cost: number | null; margin_percent: number | null; min_stock: number | null;
    available: number; stock_value: number; is_active: boolean; archived_at: string | null; primary_photo_id: string | null; created_at: string; updated_at: string;
    model_name: string | null; family_name: string | null; product_type: string | null; reference: string | null; short_description: string | null; parent_product_id: string | null;
  };
  photos: Array<{ id: string; is_primary: boolean; original_filename: string; file_size: number; created_at: string }>;
  stock: Array<{ id: string; warehouse: string; code: string; branch: string | null; available: number; blocked: number; value: number }>;
  lots: Array<{ id: string; batch_number: string; expiration_date: string | null; unit_cost: number | null; quantity: number }>;
  imports: Array<ImportRow>;
  suppliers: Array<{ id: string; supplier_id: string; supplier: string; supplier_type: string; supplier_product_code: string | null; quoted_unit_cost: number | null; currency: string | null; minimum_order_quantity: number | null; lead_time_days: number | null; origin_country: string | null; is_preferred: boolean }>;
  price_lists: Array<{ id: string; list_id: string; list_name: string; is_active: boolean; approval_status: string; min_quantity: number; unit_price: number; discount_percent: number }>;
  monthly: Array<{ month: string; units: number; total: number }>;
  top_customers: Array<{ id: string; name: string; units: number; total: number }>;
  relations: Array<{ id: string; relation_type: 'kit_component' | 'substitute' | 'related'; quantity: number; product_id: string; name: string; sku: string | null }>;
  tags: Array<{ id: string; name: string }>;
}

interface ImportRow { id: string; import_id: string; import_date: string | null; bl_number: string | null; status: string; liquidation_method: string; supplier: string; expected_quantity: number; received_quantity: number; fob_unit_price: number | null; ad_valorem_rate: number | null; unit_cost: number | null; iva_amount: number | null }
interface KardexRow { id: string; at: string; movement_type: string; quantity_change: number; notes: string | null; warehouse: string | null; batch_number: string; actor: string | null }
interface SaleRow { id: string; sale_number: string; sale_date: string; status: string; customer: string; quantity: number; unit_price: number; total: number }
interface PriceChange { id: string; at: string; list_name: string | null; previous_values: Record<string, unknown> | null; new_values: Record<string, unknown> | null; actor: string | null }
interface Paged<T> { items: T[]; total: number; page: number; pageSize: number }

type TabId = 'summary' | 'photos' | 'prices' | 'inventory' | 'logistics' | 'imports' | 'suppliers' | 'sales' | 'variants' | 'related' | 'history';

const MOVEMENT: Record<string, string> = { sale: 'Venta', purchase: 'Ingreso', return: 'Devolución', adjustment: 'Ajuste', transfer_in: 'Transferencia (entra)', transfer_out: 'Transferencia (sale)' };
const PRODUCT_TYPE: Record<string, string> = { physical: 'Producto físico', service: 'Servicio', combo: 'Combo / kit', sample: 'Muestra' };
const RELATION: Record<string, string> = { kit_component: 'Componente del kit', substitute: 'Sustituto', related: 'Relacionado' };
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const SMALL_PAGE = 8;
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);
const pct = (v: number | null) => (v === null ? '—' : `${formatNumber(v)} %`);

/** Estado del stock en palabras, con su color. */
function stockState(available: number, min: number | null): { tone: Tone; label: string; text: string } {
  if (available <= 0) return { tone: 'danger', label: 'Agotado', text: 'No hay unidades para vender. Revisa la próxima importación.' };
  if (min && available < min) return { tone: 'warning', label: 'Bajo el mínimo', text: `Quedan ${formatNumber(available)} y el mínimo es ${formatNumber(min)}. Conviene reponer.` };
  return { tone: 'success', label: 'Con stock', text: min ? `Por encima del mínimo (${formatNumber(min)}).` : 'Sin stock mínimo definido.' };
}

/** Estado del margen frente al objetivo de la categoría. */
function marginState(margin: number | null, target: number | null): { tone: Tone; text: string } {
  if (margin === null) return { tone: 'neutral', text: 'Falta el costo real para calcularlo.' };
  if (margin < 0) return { tone: 'danger', text: 'Se vende por debajo del costo: hay pérdida en cada unidad.' };
  if (target && margin < target) return { tone: 'warning', text: `Por debajo del objetivo de la categoría (${formatNumber(target)} %).` };
  return { tone: 'success', text: target ? `Cumple el objetivo de la categoría (${formatNumber(target)} %).` : 'Sobre el precio sin IVA.' };
}

/** Recepción → Compra nacional con este producto cargado y, si tiene, su proveedor nacional preferido. */
function receiveHref(productId: string, suppliers: Sheet['suppliers']) {
  const national = suppliers.filter((x) => x.supplier_type === 'national');
  const supplier = national.find((x) => x.is_preferred) ?? (national.length === 1 ? national[0] : undefined);
  return `/receiving?tab=national&product=${productId}${supplier ? `&supplier=${supplier.supplier_id}` : ''}`;
}

export function ProductSheet({ productId }: { productId: string }) {
  const { user } = useAuth();
  const canWrite = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) || Boolean(user?.permissions?.includes('products.write'));
  const hasRole = (roles: string[]) => user?.role === 'admin' || Boolean(user?.roles?.some((r) => roles.includes(r)));
  const canApproveUnits = hasRole(['admin', 'erp_admin', 'inventory_manager']);
  const canReceive = user?.role === 'admin' || Boolean(user?.roles?.some((r) => ['admin', 'erp_admin'].includes(r))) || Boolean(user?.permissions?.includes('receiving.close'));
  const canReviewCustoms = hasRole(['admin', 'erp_admin', 'imports_manager', 'jefe_importaciones']) || Boolean(user?.permissions?.includes('imports.write'));
  const sheet = useApiQuery<Sheet>(`/api/product-hub/products/${productId}`, { staleTime: 0 });
  const tariffs = useApiQuery<IvaTariff[]>('/api/product-admin/iva-tariffs');
  const [tab, setTab] = useState<TabId>('summary');
  const [editing, setEditing] = useState(false);
  const s = sheet.data;

  if (sheet.loading) {
    return (
      <main className={`dashboard-content ${styles.page}`}>
        <Skeleton height={180} />
        <Skeleton height={110} />
        <Skeleton height={360} />
      </main>
    );
  }
  if (sheet.error || !s) return <main className={`dashboard-content ${styles.page}`}><p className={styles.error}>{sheet.error?.message ?? 'Producto no encontrado.'}</p></main>;
  const p = s.product;

  const row: ProductRow = {
    id: p.id, name: p.name, commercial_name: p.commercial_name, sku: p.sku, barcode: p.barcode, category_id: p.category_id, category_name: p.category_name,
    iva_code: p.iva_code, iva_rate: p.iva_rate, iva_name: p.iva_name, iva_active: p.iva_active, tariff_code: p.tariff_code, ad_valorem_rate: p.ad_valorem_rate,
    sale_price: p.base_price, cost_price: p.cost_price, last_cost: p.last_cost, min_stock: p.min_stock, available: p.available, pvp: p.pvp,
    margin_percent: p.margin_percent, is_active: p.is_active, archived_at: p.archived_at,
  };
  const stock = stockState(p.available, p.min_stock);
  const margin = marginState(p.margin_percent, p.category_target_margin);
  const year = s.monthly.reduce((a, m) => ({ units: a.units + m.units, total: a.total + m.total }), { units: 0, total: 0 });
  const edit = () => setEditing(true);

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <nav className={styles.crumbs} aria-label="Ruta">
        <Link href="/products" className={styles.back}><ArrowLeft size={16} aria-hidden="true" /> Productos</Link>
        {p.category_name && <><span aria-hidden="true">/</span><span>{p.category_name}</span></>}
      </nav>

      {/* ─── Encabezado: foto, identidad y precio ─── */}
      <header className={styles.hero}>
        <button type="button" className={styles.heroPhoto} onClick={() => setTab('photos')} title={s.photos.length ? 'Ver fotos' : 'Agregar fotos'}>
          <ProductPhoto photoId={p.primary_photo_id} alt={p.name} size={136} rounded={16} />
          <span className={styles.photoCount}>{s.photos.length ? `${s.photos.length} foto${s.photos.length > 1 ? 's' : ''}` : 'Sin foto'}</span>
        </button>

        <div className={styles.heroText}>
          <div className={styles.badges}>
            <Badge tone={stock.tone}>{stock.label}</Badge>
            <Badge tone={p.iva_active ? 'info' : 'danger'}>{p.iva_name ?? `IVA ${p.iva_rate} %`}{!p.iva_active ? ' · no vigente' : ''}</Badge>
            {!p.is_active && <Badge tone="neutral">Inactivo</Badge>}
            {p.archived_at && <Badge tone="danger">Archivado</Badge>}
          </div>
          <h1 className={styles.title}>{p.name}</h1>
          {p.commercial_name && p.commercial_name !== p.name && <p className={styles.sub}>{p.commercial_name}</p>}
          <div className={styles.codes}>
            <CodeChip label="SKU" value={p.sku} />
            <CodeChip label="Código de barras" value={p.barcode} icon={<Barcode size={14} />} />
            <CodeChip label="Subpartida" value={p.tariff_code} />
            {p.brand_name && <span className={styles.codeChip}><span>Marca</span>{p.brand_name}</span>}
          </div>
          {s.tags.length > 0 && (
            <div className={styles.tags}>{s.tags.map((t) => <span key={t.id}>#{t.name}</span>)}</div>
          )}
        </div>

        <aside className={styles.pricePanel} aria-label="Precio">
          <span className={styles.priceLabel}>Precio al público (PVP)</span>
          <strong className={styles.priceValue}>{formatMoney(p.pvp)}</strong>
          <span className={styles.priceDetail}>{formatMoney(p.base_price)} + IVA {formatNumber(p.iva_rate)} %</span>
          <div className={styles.heroActions}>
            {canWrite && !p.archived_at && <Button icon={<Pencil size={16} />} onClick={edit}>Editar</Button>}
            {canReceive && p.is_active && !p.archived_at && (
              <Link href={receiveHref(p.id, s.suppliers)} className={styles.labelLink} title="Registrar la compra con la factura del proveedor: suma las unidades al stock">
                <PackagePlus size={16} aria-hidden="true" /> Registrar entrada
              </Link>
            )}
            <Link href={`/products/labels?ids=${p.id}`} className={styles.labelLink}><Barcode size={16} aria-hidden="true" /> Etiquetas</Link>
            {canWrite && <StatusActions productId={p.id} isActive={p.is_active} archived={Boolean(p.archived_at)} onChanged={() => void sheet.refresh()} />}
          </div>
        </aside>
      </header>

      {/* ─── Indicadores con semáforo, explicados en una frase ─── */}
      <section className={styles.health} aria-label="Estado del producto">
        <Health tone={margin.tone} icon={<TrendingUp size={18} />} label="Margen" value={pct(p.margin_percent)} text={margin.text} onClick={() => setTab('prices')} />
        <Health tone={stock.tone} icon={<Boxes size={18} />} label="Stock disponible" value={`${formatNumber(p.available)} u.`} text={stock.text} onClick={() => setTab('inventory')} />
        <Health tone="neutral" icon={<Ship size={18} />} label="Costo real unitario" value={p.last_cost !== null ? formatMoney(p.last_cost) : '—'} text={p.last_cost !== null ? 'Con flete, aranceles, FODINFA, ISD y gastos.' : 'Aparece al liquidar una importación.'} onClick={() => setTab('imports')} />
        <Health tone="neutral" icon={<DollarSign size={18} />} label="Ventas últimos 12 meses" value={formatMoney(year.total)} text={`${formatNumber(year.units)} unidades vendidas.`} onClick={() => setTab('sales')} />
      </section>

      <Tabs
        value={tab}
        onChange={(id) => setTab(id as TabId)}
        label="Secciones del producto"
        items={[
          { id: 'summary', label: 'Resumen' },
          { id: 'photos', label: `Fotos y documentos (${s.photos.length})` },
          { id: 'prices', label: 'Precios' },
          { id: 'inventory', label: 'Inventario' },
          { id: 'logistics', label: 'Unidades y logística' },
          { id: 'imports', label: 'Importaciones' },
          { id: 'suppliers', label: `Proveedores (${s.suppliers.length})` },
          { id: 'sales', label: 'Ventas' },
          { id: 'variants', label: 'Variantes' },
          { id: 'related', label: `Relacionados (${s.relations.length})` },
          { id: 'history', label: 'Historial' },
        ]}
      >
        <div className={styles.tabBody}>
          {tab === 'summary' && <Summary s={s} canWrite={canWrite} onEdit={edit} goTo={setTab} />}
          {tab === 'photos' && (
            <div className={styles.stack}>
              <Photos s={s} canWrite={canWrite} onChanged={() => void sheet.refresh()} />
              <Documents productId={p.id} canWrite={canWrite && !p.archived_at} />
            </div>
          )}
          {tab === 'prices' && <Prices s={s} />}
          {tab === 'inventory' && <Inventory s={s} />}
          {tab === 'logistics' && <UnitsLogistics productId={p.id} canWrite={canWrite && !p.archived_at} canApprove={canApproveUnits} />}
          {tab === 'imports' && <Imports s={s} canWrite={canWrite && !p.archived_at} canReview={canReviewCustoms} onChanged={() => void sheet.refresh()} />}
          {tab === 'suppliers' && <SupplierManager productId={p.id} links={s.suppliers} canWrite={canWrite && !p.archived_at} onChanged={() => void sheet.refresh()} />}
          {tab === 'sales' && <Sales s={s} />}
          {tab === 'variants' && <Variants productId={p.id} canWrite={canWrite && !p.archived_at} isVariant={Boolean(p.parent_product_id)} />}
          {tab === 'related' && <Related s={s} canWrite={canWrite} onChanged={() => void sheet.refresh()} />}
          {tab === 'history' && <HistoryTab productId={p.id} />}
        </div>
      </Tabs>

      {editing && tariffs.data && (
        <ProductFormDialog
          product={row}
          tariffs={tariffs.data}
          photoId={p.primary_photo_id}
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

// ─── Piezas comunes ─────────────────────────────────────────────────────────

function CodeChip({ label, value, icon }: { label: string; value: string | null; icon?: ReactNode }) {
  const { toast } = useFeedback();
  if (!value) return null;
  return (
    <button
      type="button"
      className={styles.codeChip}
      title={`Copiar ${label.toLowerCase()}`}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => toast(`${label} copiado.`, 'success'));
      }}
    >
      <span>{icon ?? label}</span>
      <span className={styles.mono}>{value}</span>
      <Copy size={12} aria-hidden="true" className={styles.copyIcon} />
    </button>
  );
}

function Health({ tone, icon, label, value, text, onClick }: { tone: Tone; icon: ReactNode; label: string; value: string; text: string; onClick: () => void }) {
  return (
    <button type="button" className={`${styles.healthCard} ${styles[`tone_${tone}`]}`} onClick={onClick}>
      <span className={styles.healthHead}>{icon}{label}</span>
      <strong className={styles.healthValue}>{value}</strong>
      <span className={styles.healthText}>{text}</span>
    </button>
  );
}

/** Explicación breve al inicio de cada pestaña: qué muestra y de dónde sale. */
function Intro({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className={styles.intro}>
      <p>{children}</p>
      {action}
    </div>
  );
}

function Section({ title, icon, children, aside }: { title: string; icon?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className={styles.card}>
      <header className={styles.cardHead}>
        <h3>{icon}{title}</h3>
        {aside}
      </header>
      {children}
    </section>
  );
}

function Table({ head, children, empty }: { head: string[]; children: ReactNode; empty?: string | false }) {
  if (empty) return <p className={styles.empty}>{empty}</p>;
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>{head.map((h, i) => <th key={`${h}-${i}`} className={h.startsWith('$') || h.startsWith('#') ? styles.num : undefined}>{h.replace(/^[$#]/, '')}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Tabla corta paginada en el navegador (los datos ya vienen en la ficha). */
function useLocalPage<T>(items: T[], size = SMALL_PAGE) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(page, pages);
  return {
    rows: paginate(items, current, size),
    pager: <Pagination page={current} pageSize={size} total={items.length} onPage={setPage} />,
  };
}

/** Historial paginado en el servidor: GET /api/product-hub/products/:id/history/:kind */
function useHistory<T>(productId: string, kind: 'kardex' | 'sales' | 'imports' | 'prices', extra: Record<string, string> = {}, noun = 'registros') {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const query = useApiQuery<Paged<T>>(`/api/product-hub/products/${productId}/history/${kind}${toQuery({ page, pageSize, ...extra })}`, { staleTime: 0 });
  const total = query.data?.total ?? 0;
  return {
    rows: query.data?.items ?? [],
    total,
    loading: query.loading && !query.data,
    error: query.error,
    reset: () => setPage(1),
    pager: <Pagination page={page} pageSize={pageSize} total={total} noun={noun} sizes={[10, 25, 50]} onPage={setPage} onPageSize={setPageSize} />,
  };
}

// ─── Resumen ────────────────────────────────────────────────────────────────

function Summary({ s, canWrite, onEdit, goTo }: { s: Sheet; canWrite: boolean; onEdit: () => void; goTo: (t: TabId) => void }) {
  const p = s.product;
  const checks: Array<{ ok: boolean; label: string; fix: string; action: () => void }> = [
    { ok: s.photos.length > 0, label: 'Foto del producto', fix: 'Se ve en la lista y en el POS.', action: () => goTo('photos') },
    { ok: p.base_price > 0, label: 'Precio de venta', fix: 'Sin precio no se puede vender.', action: onEdit },
    { ok: Boolean(p.iva_code) && p.iva_active, label: 'Tarifa de IVA vigente', fix: 'Necesaria para facturar al SRI.', action: onEdit },
    { ok: Boolean(p.barcode), label: 'Código de barras', fix: 'Para cobrar con escáner en el POS.', action: onEdit },
    { ok: Boolean(p.category_id), label: 'Categoría', fix: 'Agrupa reportes y propone el margen.', action: onEdit },
    { ok: Boolean(p.tariff_code), label: 'Subpartida arancelaria', fix: 'Para liquidar aranceles al importar.', action: onEdit },
    { ok: p.last_cost !== null, label: 'Costo real', fix: 'Sale de la liquidación de importación.', action: () => goTo('imports') },
    { ok: p.min_stock !== null && p.min_stock > 0, label: 'Stock mínimo', fix: 'Activa el aviso de reposición.', action: onEdit },
    { ok: s.suppliers.length > 0, label: 'Proveedor asociado', fix: 'Para saber a quién volver a comprar.', action: () => goTo('suppliers') },
  ];
  const done = checks.filter((c) => c.ok).length;
  const score = Math.round((done / checks.length) * 100);

  return (
    <div className={styles.summaryGrid}>
      <div className={styles.stack}>
        <Section title="Identificación" icon={<Package size={16} />}>
          <Facts rows={[
            ['Nombre', p.name],
            ['Nombre comercial', p.commercial_name],
            ['Código (SKU)', p.sku],
            ['Código de barras', p.barcode],
            ['Tipo de artículo', PRODUCT_TYPE[p.product_type ?? 'physical'] ?? p.product_type],
            ['Categoría', p.category_name],
            ['Familia', p.family_name],
            ['Marca y modelo', [p.brand_name, p.model_name].filter(Boolean).join(' · ') || null],
            ['Fabricante', p.manufacturer_name],
            ['Referencia', p.reference],
          ]} />
        </Section>
        <Section title="Impuestos SRI y aduana" icon={<Landmark size={16} />}>
          <Facts rows={[
            ['Tarifa de IVA', p.iva_name ? `${p.iva_name} · código SRI ${p.iva_code}` : null],
            ['Subpartida arancelaria', p.tariff_code],
            ['Ad valorem habitual', `${formatNumber(p.ad_valorem_rate)} %`],
          ]} />
        </Section>
        {(p.description || p.short_description) && (
          <Section title="Descripción">
            {p.short_description && <p className={styles.description}><strong>{p.short_description}</strong></p>}
            {p.description && <p className={styles.description}>{p.description}</p>}
          </Section>
        )}
        <p className={styles.footnote}>Creado el {formatDate(p.created_at)} · última modificación {formatDateTime(p.updated_at)}</p>
      </div>

      <div className={styles.stack}>
        <Section title="Cómo se forma el PVP" icon={<DollarSign size={16} />}>
          <PriceBreakdown p={p} />
        </Section>
        <Section
          title="Ficha completa"
          icon={<CheckCircle2 size={16} />}
          aside={<span className={styles.score}>{done} de {checks.length}</span>}
        >
          <div className={styles.progress} role="progressbar" aria-valuenow={score} aria-valuemin={0} aria-valuemax={100} aria-label="Ficha completa">
            <span style={{ width: `${score}%` }} />
          </div>
          <ul className={styles.checklist}>
            {checks.map((c) => (
              <li key={c.label} className={c.ok ? styles.checkOk : undefined}>
                {c.ok ? <CheckCircle2 size={16} aria-hidden="true" /> : <Circle size={16} aria-hidden="true" />}
                <span>
                  <strong>{c.label}</strong>
                  {!c.ok && <small>{c.fix}</small>}
                </span>
                {!c.ok && (canWrite || c.action !== onEdit) && (
                  <button type="button" className={styles.fixLink} onClick={c.action}>Completar</button>
                )}
              </li>
            ))}
          </ul>
        </Section>
      </div>
    </div>
  );
}

function Facts({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className={styles.facts}>
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v === null || v === undefined || v === '' ? <span className={styles.missing}>Sin registrar</span> : v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Barra costo → margen → IVA = PVP, para entender el precio de un vistazo. */
function PriceBreakdown({ p }: { p: Sheet['product'] }) {
  const iva = Math.max(0, p.pvp - p.base_price);
  const cost = p.last_cost;
  const profit = cost !== null ? p.base_price - cost : null;
  const total = Math.max(p.pvp, cost ?? 0, 0.01);
  const parts = cost !== null && profit !== null && profit >= 0
    ? [
        { key: 'cost', label: 'Costo real', value: cost, cls: styles.segCost },
        { key: 'profit', label: 'Ganancia', value: profit, cls: styles.segProfit },
        { key: 'iva', label: `IVA ${formatNumber(p.iva_rate)} %`, value: iva, cls: styles.segIva },
      ]
    : [
        { key: 'net', label: 'Precio sin IVA', value: p.base_price, cls: styles.segCost },
        { key: 'iva', label: `IVA ${formatNumber(p.iva_rate)} %`, value: iva, cls: styles.segIva },
      ];

  return (
    <div className={styles.breakdown}>
      <div className={styles.bar} aria-hidden="true">
        {parts.map((x) => x.value > 0 && <span key={x.key} className={x.cls} style={{ width: `${(x.value / total) * 100}%` }} />)}
      </div>
      <dl className={styles.legend}>
        {parts.map((x) => (
          <div key={x.key}>
            <dt><i className={x.cls} />{x.label}</dt>
            <dd>{formatMoney(x.value)}</dd>
          </div>
        ))}
        <div className={styles.legendTotal}>
          <dt>PVP</dt>
          <dd>{formatMoney(p.pvp)}</dd>
        </div>
      </dl>
      {profit !== null && profit < 0 && <p className={styles.alert}>El precio sin IVA ({formatMoney(p.base_price)}) es menor que el costo real ({formatMoney(cost ?? 0)}): se pierden {formatMoney(-profit)} por unidad.</p>}
      {cost === null && <p className={styles.hint}>Cuando el producto se liquide en una importación verás aquí cuánto es costo y cuánto ganancia.</p>}
    </div>
  );
}

// ─── Fotos ──────────────────────────────────────────────────────────────────

function Photos({ s, canWrite, onChanged }: { s: Sheet; canWrite: boolean; onChanged: () => void }) {
  const { toast, confirm } = useFeedback();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    let ok = 0;
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) { toast(`${file.name}: no es una imagen.`, 'error'); continue; }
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
    if (ok) toast(`${ok} foto${ok > 1 ? 's' : ''} guardada${ok > 1 ? 's' : ''}.`, 'success');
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

  const full = s.photos.length >= 12;
  return (
    <div className={styles.stack}>
      <Intro>La foto principal aparece en la lista de productos y en la pantalla del cajero. Las fotos se guardan en la base de datos del ERP.</Intro>
      {canWrite && !full && (
        <div
          className={`${styles.dropZone} ${dragging ? styles.dropActive : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); void upload(e.dataTransfer.files); }}
        >
          <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" multiple hidden onChange={(e) => void upload(e.target.files)} />
          <ImagePlus size={28} aria-hidden="true" />
          <strong>Arrastra las fotos aquí</strong>
          <span>o</span>
          <Button size="sm" loading={uploading} onClick={() => input.current?.click()}>Elegir archivos</Button>
          <small>JPG, PNG o WEBP · hasta 5 MB cada una · {12 - s.photos.length} espacio{12 - s.photos.length === 1 ? '' : 's'} libre{12 - s.photos.length === 1 ? '' : 's'}</small>
        </div>
      )}
      {full && <p className={styles.hint}>Llegaste al máximo de 12 fotos. Elimina una para subir otra.</p>}
      {s.photos.length === 0 ? (
        !canWrite && <p className={styles.empty}>Aún no hay fotos.</p>
      ) : (
        <div className={styles.gallery}>
          {s.photos.map((ph) => (
            <figure key={ph.id} className={[styles.photo, ph.is_primary && styles.photoPrimary].filter(Boolean).join(' ')}>
              <ProductPhoto photoId={ph.id} alt={ph.original_filename} size="100%" rounded={10} className={styles.photoImg} />
              {ph.is_primary && <span className={styles.primaryTag}><Star size={12} aria-hidden="true" /> Principal</span>}
              <figcaption>
                <span className={styles.muted} title={ph.original_filename}>{formatNumber(Math.round(ph.file_size / 1024))} KB</span>
                {canWrite && (
                  <span className={styles.photoActions}>
                    {!ph.is_primary && <Button variant="ghost" size="sm" icon={<Star size={14} />} onClick={() => void primary(ph.id)}>Hacer principal</Button>}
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

// ─── Precios ────────────────────────────────────────────────────────────────

function Prices({ s }: { s: Sheet }) {
  const p = s.product;
  const lists = useLocalPage(s.price_lists);
  const history = useHistory<PriceChange>(p.id, 'prices', {}, 'cambios');
  return (
    <div className={styles.stack}>
      <Intro>El precio base es el que cobra el POS a consumidor final. Las listas de precios aplican precios especiales por cliente o por cantidad.</Intro>
      <div className={styles.priceBox}>
        <div><span>Precio base sin IVA</span><strong>{formatMoney(p.base_price)}</strong></div>
        <div><span>IVA ({formatNumber(p.iva_rate)} %)</span><strong>{formatMoney(p.pvp - p.base_price)}</strong></div>
        <div><span>PVP</span><strong>{formatMoney(p.pvp)}</strong></div>
        <div><span>Costo real</span><strong>{p.last_cost !== null ? formatMoney(p.last_cost) : '—'}</strong></div>
        <div><span>Margen</span><strong>{pct(p.margin_percent)}</strong></div>
      </div>
      <Section title="En listas de precios" aside={<Link href="/products/pricing" className={styles.headLink}>Administrar listas</Link>}>
        <Table head={['Lista', 'Desde (cant.)', '$Precio sin IVA', '$Con IVA', '$Ahorro vs PVP', 'Estado']} empty={!s.price_lists.length && 'Este producto no está en ninguna lista de precios.'}>
          {lists.rows.map((l) => {
            const gross = l.unit_price * (1 + p.iva_rate / 100);
            return (
              <tr key={l.id}>
                <td><strong>{l.list_name}</strong></td>
                <td>{formatNumber(l.min_quantity)} u.</td>
                <td className={styles.num}>{formatMoney(l.unit_price)}</td>
                <td className={styles.num}>{formatMoney(gross)}</td>
                <td className={styles.num}>{p.pvp > 0 ? `${formatNumber(Math.round((1 - gross / p.pvp) * 1000) / 10)} %` : '—'}</td>
                <td>{l.is_active && l.approval_status === 'approved' ? <Badge tone="success">Vigente</Badge> : <Badge tone="neutral">{l.approval_status === 'approved' ? 'Inactiva' : 'Por aprobar'}</Badge>}</td>
              </tr>
            );
          })}
        </Table>
        {lists.pager}
      </Section>
      <Section title="Historial de cambios de precio">
        <Paged state={history} empty="Aún no hay cambios de precio registrados.">
          <Table head={['Fecha', 'Lista', '$Antes', '$Después', 'Quién']}>
            {history.rows.map((h) => (
              <tr key={h.id}>
                <td>{formatDateTime(h.at)}</td>
                <td>{h.list_name ?? 'Precio base'}</td>
                <td className={styles.num}>{h.previous_values?.unit_price !== undefined ? formatMoney(h.previous_values.unit_price) : '—'}</td>
                <td className={styles.num}>{h.new_values?.unit_price !== undefined ? formatMoney(h.new_values.unit_price) : '—'}</td>
                <td>{h.actor ?? '—'}</td>
              </tr>
            ))}
          </Table>
        </Paged>
      </Section>
    </div>
  );
}

/** Envoltorio de un historial paginado: carga, error, vacío y paginación. */
function Paged({ state, empty, children }: { state: { rows: unknown[]; total: number; loading: boolean; error: Error | null; pager: ReactNode }; empty: string; children: ReactNode }) {
  if (state.loading) return <Skeleton height={160} />;
  if (state.error) return <p className={styles.error}>{state.error.message}</p>;
  if (!state.total) return <p className={styles.empty}>{empty}</p>;
  return <>{children}{state.pager}</>;
}

// ─── Inventario ─────────────────────────────────────────────────────────────

function Inventory({ s }: { s: Sheet }) {
  const p = s.product;
  const [type, setType] = useState('');
  const stock = useLocalPage(s.stock);
  const lots = useLocalPage(s.lots);
  const kardex = useHistory<KardexRow>(p.id, 'kardex', type ? { type } : {}, 'movimientos');
  // Fechas de referencia para marcar lotes vencidos o por vencer (60 días), fijadas al abrir la pestaña.
  const [{ today, soon }] = useState(() => {
    const now = new Date();
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { today: iso(now), soon: iso(new Date(now.getTime() + 60 * 864e5)) };
  });

  return (
    <div className={styles.stack}>
      <Intro>Las existencias entran al recibir una importación o compra y salen con cada venta. El kardex registra cada movimiento.</Intro>
      <div className={styles.priceBox}>
        <div><span>Disponible</span><strong>{formatNumber(p.available)} u.</strong></div>
        <div><span>Stock mínimo</span><strong>{p.min_stock !== null ? formatNumber(p.min_stock) : '—'}</strong></div>
        <div><span>Bodegas con stock</span><strong>{formatNumber(s.stock.length)}</strong></div>
        <div><span>Valor a costo</span><strong>{formatMoney(p.stock_value)}</strong></div>
      </div>
      <div className={styles.twoCols}>
        <Section title="Stock por bodega">
          <Table head={['Bodega', 'Sucursal', '#Disponible', '#Bloqueado', '$Valor']} empty={!s.stock.length && 'Sin existencias.'}>
            {stock.rows.map((w) => (
              <tr key={w.id}>
                <td><strong>{w.warehouse}</strong><span className={styles.muted}>{w.code}</span></td>
                <td>{w.branch ?? '—'}</td>
                <td className={styles.num}>{formatNumber(w.available)}</td>
                <td className={styles.num}>{w.blocked ? formatNumber(w.blocked) : '—'}</td>
                <td className={styles.num}>{formatMoney(w.value)}</td>
              </tr>
            ))}
          </Table>
          {stock.pager}
        </Section>
        <Section title="Lotes con existencias">
          <Table head={['Lote', 'Vence', '#Cantidad', '$Costo unit.']} empty={!s.lots.length && 'Sin lotes con existencias.'}>
            {lots.rows.map((l) => {
              const expires = l.expiration_date && l.expiration_date < '2099-01-01' ? l.expiration_date : null;
              return (
                <tr key={l.id}>
                  <td className={styles.mono}>{l.batch_number}</td>
                  <td>
                    {expires ? formatDate(expires) : 'No vence'}
                    {expires && expires < today && <> <Badge tone="danger">Vencido</Badge></>}
                    {expires && expires >= today && expires <= soon && <> <Badge tone="warning">Por vencer</Badge></>}
                  </td>
                  <td className={styles.num}>{formatNumber(l.quantity)}</td>
                  <td className={styles.num}>{l.unit_cost !== null ? formatMoney(l.unit_cost) : '—'}</td>
                </tr>
              );
            })}
          </Table>
          {lots.pager}
        </Section>
      </div>
      <Section
        title="Kardex"
        aside={
          <Select
            aria-label="Tipo de movimiento"
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              kardex.reset();
            }}
            className={styles.inlineSelect}
          >
            <option value="">Todos los movimientos</option>
            {Object.entries(MOVEMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        }
      >
        <Paged state={kardex} empty={type ? 'No hay movimientos de ese tipo.' : 'Sin movimientos registrados.'}>
          <Table head={['Fecha', 'Movimiento', '#Cantidad', 'Bodega', 'Lote', 'Detalle', 'Usuario']}>
            {kardex.rows.map((k) => (
              <tr key={k.id}>
                <td className={styles.nowrap}>{formatDateTime(k.at)}</td>
                <td>{MOVEMENT[k.movement_type] ?? k.movement_type}</td>
                <td className={`${styles.num} ${k.quantity_change < 0 ? styles.negative : styles.positive}`}>{k.quantity_change > 0 ? '+' : ''}{formatNumber(k.quantity_change)}</td>
                <td>{k.warehouse ?? '—'}</td>
                <td className={styles.mono}>{k.batch_number}</td>
                <td>{k.notes ?? '—'}</td>
                <td>{k.actor ?? '—'}</td>
              </tr>
            ))}
          </Table>
        </Paged>
      </Section>
    </div>
  );
}

// ─── Importaciones ──────────────────────────────────────────────────────────

function Imports({ s, canWrite, canReview, onChanged }: { s: Sheet; canWrite: boolean; canReview: boolean; onChanged: () => void }) {
  const p = s.product;
  const imports = useHistory<ImportRow>(p.id, 'imports', {}, 'importaciones');
  return (
    <div className={styles.stack}>
      <Intro>El costo real por unidad incluye FOB, flete, seguro, ad valorem, FODINFA (0,5 %), ISD (5 %) y gastos locales. El IVA de importación es crédito tributario, no costo.</Intro>
      <div className={styles.priceBox}>
        <div><span>Subpartida arancelaria</span><strong className={styles.mono}>{p.tariff_code ?? '—'}</strong></div>
        <div><span>Ad valorem habitual</span><strong>{formatNumber(p.ad_valorem_rate)} %</strong></div>
        <div><span>Último costo real</span><strong>{p.last_cost !== null ? formatMoney(p.last_cost) : '—'}</strong></div>
      </div>
      <Section title="Historial de importaciones">
        <Paged state={imports} empty="Este producto aún no se ha importado.">
          <Table head={['Fecha', 'Proveedor', 'BL', '#Recibido / esperado', '$FOB unit.', 'Ad valorem', '$Costo real unit.', '$IVA (crédito)']}>
            {imports.rows.map((i) => (
              <tr key={i.id}>
                <td>{i.import_date ? formatDate(i.import_date) : '—'}</td>
                <td><Link href={`/imports/${i.import_id}`}>{i.supplier}</Link></td>
                <td className={styles.mono}>{i.bl_number ?? '—'}</td>
                <td className={styles.num}>{formatNumber(i.received_quantity)} / {formatNumber(i.expected_quantity)}</td>
                <td className={styles.num}>{i.fob_unit_price ? formatMoney(i.fob_unit_price) : '—'}</td>
                <td>{i.ad_valorem_rate !== null ? `${formatNumber(i.ad_valorem_rate)} %` : '—'}</td>
                <td className={styles.num}><strong>{i.unit_cost !== null ? formatMoney(i.unit_cost) : '—'}</strong>{i.liquidation_method !== 'fob_prorata' && <span className={styles.muted}>reparto por unidad</span>}</td>
                <td className={styles.num}>{i.iva_amount ? formatMoney(i.iva_amount) : '—'}</td>
              </tr>
            ))}
          </Table>
        </Paged>
      </Section>
      <Classifications productId={p.id} canWrite={canWrite} canReview={canReview} onChanged={onChanged} />
    </div>
  );
}

// ─── Ventas ─────────────────────────────────────────────────────────────────

function Sales({ s }: { s: Sheet }) {
  const sales = useHistory<SaleRow>(s.product.id, 'sales', {}, 'ventas');
  const max = Math.max(1, ...s.monthly.map((m) => m.units));
  return (
    <div className={styles.stack}>
      <Intro>Ventas del ERP y del POS que incluyen este producto. Las anuladas se muestran tachadas y no suman.</Intro>
      <div className={styles.twoCols}>
        <Section title="Unidades por mes (últimos 12 meses)">
          {s.monthly.length === 0 ? (
            <p className={styles.empty}>Sin ventas en los últimos 12 meses.</p>
          ) : (
            <div className={styles.months}>
              {s.monthly.map((m) => (
                <div key={m.month} className={styles.monthCol} title={`${formatNumber(m.units)} u. · ${formatMoney(m.total)}`}>
                  <span className={styles.monthValue}>{formatNumber(m.units)}</span>
                  <div className={styles.monthBar} style={{ height: `${Math.max(4, (m.units / max) * 100)}%` }} />
                  <span className={styles.monthLabel}>{MONTHS[Number(m.month.slice(5)) - 1]} {m.month.slice(2, 4)}</span>
                </div>
              ))}
            </div>
          )}
        </Section>
        <Section title="Mejores clientes">
          <Table head={['Cliente', '#Unidades', '$Total']} empty={!s.top_customers.length && 'Las ventas a consumidor final no se cuentan aquí.'}>
            {s.top_customers.map((c, i) => (
              <tr key={c.id}><td><span className={styles.rank}>{i + 1}</span>{c.name}</td><td className={styles.num}>{formatNumber(c.units)}</td><td className={styles.num}>{formatMoney(c.total)}</td></tr>
            ))}
          </Table>
        </Section>
      </div>
      <Section title="Ventas">
        <Paged state={sales} empty="Aún no se ha vendido.">
          <Table head={['Venta', 'Fecha', 'Cliente', '#Cantidad', '$Precio unit.', '$Total']}>
            {sales.rows.map((v) => (
              <tr key={v.id} className={v.status === 'cancelled' ? styles.voided : undefined}>
                <td className={styles.mono}>{v.sale_number}{v.status === 'cancelled' && <> <Badge tone="danger">Anulada</Badge></>}</td>
                <td>{formatDate(v.sale_date)}</td>
                <td>{v.customer}</td>
                <td className={styles.num}>{formatNumber(v.quantity)}</td>
                <td className={styles.num}>{formatMoney(v.unit_price)}</td>
                <td className={styles.num}>{formatMoney(v.total)}</td>
              </tr>
            ))}
          </Table>
        </Paged>
      </Section>
    </div>
  );
}

// ─── Relacionados y etiquetas ───────────────────────────────────────────────

function Related({ s, canWrite, onChanged }: { s: Sheet; canWrite: boolean; onChanged: () => void }) {
  const { toast } = useFeedback();
  const [type, setType] = useState<'substitute' | 'related' | 'kit_component'>('substitute');
  const [search, setSearch] = useState('');
  const [qty, setQty] = useState('1');
  const [tagText, setTagText] = useState(s.tags.map((t) => t.name).join(', '));
  const list = useLocalPage(s.relations);
  const results = useApiQuery<ProductList>(search.trim().length >= 2 ? `/api/product-admin/products${toQuery({ search: search.trim(), pageSize: 10 })}` : null);
  const found = (results.data?.items ?? []).filter((r) => r.id !== s.product.id);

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
      <Intro>
        <strong>Sustitutos:</strong> qué ofrecer si este se agota. <strong>Relacionados:</strong> qué ofrecer junto con este. <strong>Componentes:</strong> qué productos forman este kit.
      </Intro>
      <Table head={['Tipo', 'Producto', '#Cantidad', '']} empty={!s.relations.length && 'Sin productos relacionados.'}>
        {list.rows.map((r) => (
          <tr key={r.id}>
            <td><Badge tone={r.relation_type === 'substitute' ? 'warning' : r.relation_type === 'kit_component' ? 'info' : 'neutral'}>{RELATION[r.relation_type]}</Badge></td>
            <td><Link href={`/products/${r.product_id}`}>{r.name}</Link> <span className={styles.muted}>{r.sku}</span></td>
            <td className={styles.num}>{r.relation_type === 'kit_component' ? formatNumber(r.quantity) : '—'}</td>
            <td className={styles.num}>{canWrite && <Button variant="ghost" size="sm" aria-label="Quitar" icon={<X size={14} />} onClick={() => void remove(r.id)} />}</td>
          </tr>
        ))}
      </Table>
      {list.pager}
      {canWrite && (
        <Section title="Agregar producto">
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
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nombre o SKU (mín. 2 letras)" />
            </Field>
            {found.length > 0 && (
              <ul className={styles.results}>
                {found.map((r) => (
                  <li key={r.id}><button type="button" onClick={() => void add(r.id)}>{r.name} <span className={styles.muted}>{r.sku}</span></button></li>
                ))}
              </ul>
            )}
          </div>
        </Section>
      )}
      <Section title="Etiquetas">
        <div className={styles.relationForm}>
          <Field label="Separadas por coma" hint="Para agrupar y buscar: temporada, importado, promoción…">
            <Input value={tagText} disabled={!canWrite} onChange={(e) => setTagText(e.target.value)} />
          </Field>
          {canWrite && <Button variant="secondary" onClick={() => void saveTags()}>Guardar etiquetas</Button>}
        </div>
      </Section>
    </div>
  );
}
