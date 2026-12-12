'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowRightLeft, Lock, Pencil, Plus, Printer, Tag, Unlock } from 'lucide-react';
import { Barcode } from '@/components/Barcode';
import { Badge, Button, Dialog, Field, Input, PageHeader, Pagination, Select, useFeedback } from '@/components/ui';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney, formatNumber } from '@/lib/format';
import { WAREHOUSE_TYPE } from '../inventory/_lib/inventory';
import styles from '../_bodega/bodega.module.css';
import { useOnChange } from '@/lib/use-on-change';

/*
 * Bodegas y ubicaciones (Bodega, 2026-12-01): datos de cada bodega (tipo, sucursal y dirección,
 * que es el punto de partida de la guía de remisión), sus ubicaciones (zona, pasillo, estante, nivel)
 * y la reubicación de mercadería dentro de la bodega. Las ubicaciones operativas (general,
 * despacho, tránsito y cuarentena) se crean solas.
 */

interface Warehouse { id: string; name: string; code: string; operating_type: string | null; address: string | null; is_active: boolean; branch_id: string | null; branch: string | null; branch_address: string | null; locations: number; units: number; value: number }
interface Location { id: string; code: string; name: string; zone: string | null; aisle: string | null; rack: string | null; level: string | null; location_type: string; status: string; is_default: boolean; units: number }
interface StockLine { inventory_id: string; product: string; sku: string | null; batch_number: string; quantity: number; stock_status: string; location_id: string; location: string; location_type: string }
interface Branch { id: string; name: string; establishment_code: string | null }

const LOCATION_TYPE: Record<string, string> = { storage: 'Almacenamiento', dispatch: 'Despacho', transit: 'Tránsito', quarantine: 'Cuarentena', receiving: 'Recepción', picking: 'Picking', temporary: 'Temporal', cross_dock: 'Cross-dock' };
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

export default function WarehousesPage() {
  return (
    <Suspense fallback={null}>
      <WarehousesView />
    </Suspense>
  );
}

function WarehousesView() {
  const list = useApiQuery<Warehouse[]>('/api/bodega/warehouses', { staleTime: 0 });
  // Enlace del buscador (D66): /warehouses?open=<id> selecciona esa bodega.
  const openParam = useSearchParams().get('open');
  const validOpen = openParam && /^[0-9a-f-]{36}$/i.test(openParam) ? openParam : null;
  const [selected, setSelected] = useState<string | null>(validOpen);
  useOnChange(validOpen, (id) => {
    if (id) setSelected(id);
  });
  const [editing, setEditing] = useState<Partial<Warehouse> | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const rows = (list.data ?? []).filter((w) => showInactive || w.is_active);
  const current = (list.data ?? []).find((w) => w.id === (selected ?? rows[0]?.id));

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <PageHeader
        eyebrow="Bodega"
        title="Bodegas y ubicaciones"
        description="Dónde se guarda la mercadería. La dirección de cada bodega es el punto de partida de sus guías de remisión."
        actions={<Button icon={<Plus size={16} />} onClick={() => setEditing({ operating_type: 'principal', is_active: true })}>Nueva bodega</Button>}
      />
      <div className={styles.filters}>
        <label className={styles.muted} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Mostrar bodegas desactivadas
        </label>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr><th>Bodega</th><th>Tipo</th><th>Sucursal y dirección</th><th className={styles.num}>Ubicaciones</th><th className={styles.num}>Unidades</th><th className={styles.num}>Valor a costo</th><th /></tr></thead>
          <tbody>
            {rows.map((w) => (
              <tr key={w.id} onClick={() => setSelected(w.id)} style={{ cursor: 'pointer', background: current?.id === w.id ? 'var(--surface-sunken)' : undefined }}>
                <td><strong>{w.name}</strong><span className={styles.muted}>{w.code}{!w.is_active ? ' · desactivada' : ''}</span></td>
                <td>{WAREHOUSE_TYPE[w.operating_type ?? ''] ?? w.operating_type ?? '—'}</td>
                <td>{w.branch ?? '—'}<span className={styles.muted}>{w.address || w.branch_address || 'Sin dirección'}</span></td>
                <td className={styles.num}>{formatNumber(w.locations)}</td>
                <td className={styles.num}>{formatNumber(w.units)}</td>
                <td className={styles.num}>{formatMoney(w.value)}</td>
                <td className={styles.num}><Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={(e) => { e.stopPropagation(); setEditing(w); }}>Editar</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.loading && rows.length === 0 && <p className={styles.emptyRow}>Sin bodegas.</p>}
      </div>
      {current && <WarehouseDetail key={current.id} warehouse={current} onChanged={() => void list.refresh()} />}
      {editing && <WarehouseDialog row={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void list.refresh(); }} />}
    </main>
  );
}

function WarehouseDialog({ row, onClose, onSaved }: { row: Partial<Warehouse>; onClose: () => void; onSaved: () => void }) {
  const { toast } = useFeedback();
  const branches = useApiQuery<Branch[]>('/api/company/branches');
  const editing = Boolean(row.id);
  const [form, setForm] = useState({ name: row.name ?? '', code: row.code ?? '', operating_type: row.operating_type ?? 'principal', branch_id: row.branch_id ?? '', address: row.address ?? '', is_active: row.is_active ?? true });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((c) => ({ ...c, ...patch }));
  async function save() {
    setSaving(true);
    try {
      const body = { ...form, branch_id: form.branch_id || undefined };
      if (editing) await api.patch(`/api/bodega/warehouses/${row.id}`, body);
      else await api.post('/api/bodega/warehouses', body);
      toast(editing ? 'Bodega actualizada.' : 'Bodega creada con sus ubicaciones operativas.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar.'), 'error');
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={editing ? `Editar ${row.name}` : 'Nueva bodega'}
      footer={<><Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button><Button loading={saving} disabled={form.name.trim().length < 2 || (!editing && form.code.trim().length < 2)} onClick={() => void save()}>Guardar</Button></>}
    >
      <div className={styles.form}>
        <div className={styles.grid2}>
          <Field label="Nombre" required><Input value={form.name} onChange={(e) => set({ name: e.target.value })} data-autofocus /></Field>
          <Field label="Código" required hint="Ej.: WH-NORTE"><Input value={form.code} disabled={editing} onChange={(e) => set({ code: e.target.value.toUpperCase() })} /></Field>
          <Field label="Tipo">
            <Select value={form.operating_type} onChange={(e) => set({ operating_type: e.target.value })}>
              {Object.entries(WAREHOUSE_TYPE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </Field>
          <Field label="Sucursal" hint="Define el establecimiento de sus guías.">
            <Select value={form.branch_id} onChange={(e) => set({ branch_id: e.target.value })}>
              <option value="">{editing ? 'Sin cambio' : 'Principal'}</option>
              {(branches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}{b.establishment_code ? ` (${b.establishment_code})` : ''}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Dirección" hint="Punto de partida de la guía de remisión."><Input value={form.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        {['transito', 'cuarentena', 'danada', 'devoluciones'].includes(form.operating_type) && <p className={styles.note}>El stock de este tipo de bodega no cuenta como disponible para vender.</p>}
        {editing && (
          <label className={styles.muted} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={form.is_active} onChange={(e) => set({ is_active: e.target.checked })} /> Bodega activa (solo se desactiva sin stock)
          </label>
        )}
      </div>
    </Dialog>
  );
}

function WarehouseDetail({ warehouse, onChanged }: { warehouse: Warehouse; onChanged: () => void }) {
  const { toast } = useFeedback();
  const locations = useApiQuery<Location[]>(`/api/bodega/warehouses/${warehouse.id}/locations`, { staleTime: 0 });
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const stock = useApiQuery<{ items: StockLine[]; total: number }>(`/api/bodega/warehouses/${warehouse.id}/stock${toQuery({ search: search.trim(), page, pageSize: 25 })}`, { staleTime: 0 });
  const [newLoc, setNewLoc] = useState({ code: '', zone: '', aisle: '', rack: '', level: '' });
  const [moving, setMoving] = useState<StockLine | null>(null);
  // Etiquetas de ubicación (D39): código de barras del código de cada estante.
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [printing, setPrinting] = useState(false);
  const labelable = (locations.data ?? []).filter((l) => l.location_type === 'storage');
  const chosen = labelable.filter((l) => picked[l.id]);
  const storage = (locations.data ?? []).filter((l) => l.location_type === 'storage' && l.status === 'active');

  async function addLocation() {
    try {
      await api.post(`/api/bodega/warehouses/${warehouse.id}/locations`, newLoc);
      setNewLoc({ code: '', zone: '', aisle: '', rack: '', level: '' });
      void locations.refresh();
      onChanged();
    } catch (error) {
      toast(message(error, 'No se pudo crear la ubicación.'), 'error');
    }
  }

  async function toggle(l: Location) {
    try {
      await api.patch(`/api/bodega/warehouses/${warehouse.id}/locations/${l.id}`, { status: l.status === 'active' ? 'blocked' : 'active' });
      void locations.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo cambiar.'), 'error');
    }
  }

  return (
    <div className={styles.twoCols}>
      {printing && <LocationLabels warehouse={warehouse.name} locations={chosen} onClose={() => setPrinting(false)} />}
      <section className={styles.card}>
        <h3>Ubicaciones de {warehouse.name}</h3>
        <div className={styles.filters}>
          <Button variant="secondary" size="sm" icon={<Tag size={14} />} disabled={!labelable.length} onClick={() => setPicked(chosen.length === labelable.length ? {} : Object.fromEntries(labelable.map((l) => [l.id, true])))}>
            {chosen.length === labelable.length && labelable.length ? 'Quitar selección' : 'Elegir todas'}
          </Button>
          <Button size="sm" icon={<Printer size={14} />} disabled={!chosen.length} onClick={() => setPrinting(true)}>Imprimir etiquetas ({chosen.length})</Button>
        </div>
        <table className={styles.table}>
          <thead><tr><th aria-label="Elegir" /><th>Código</th><th>Tipo</th><th>Zona / pasillo / estante / nivel</th><th className={styles.num}>Unidades</th><th /></tr></thead>
          <tbody>
            {(locations.data ?? []).map((l) => (
              <tr key={l.id}>
                <td>{l.location_type === 'storage' && <input type="checkbox" aria-label={`Etiqueta de ${l.code}`} checked={Boolean(picked[l.id])} onChange={(e) => setPicked((c) => ({ ...c, [l.id]: e.target.checked }))} />}</td>
                <td className={styles.mono}>{l.code}{l.is_default && <Badge tone="info">Por defecto</Badge>}</td>
                <td>{LOCATION_TYPE[l.location_type] ?? l.location_type}{l.status !== 'active' && <> <Badge tone="danger">Bloqueada</Badge></>}</td>
                <td>{[l.zone, l.aisle, l.rack, l.level].filter(Boolean).join(' · ') || '—'}</td>
                <td className={styles.num}>{formatNumber(l.units)}</td>
                <td className={styles.num}>{l.location_type === 'storage' && !l.is_default && <Button variant="ghost" size="sm" icon={l.status === 'active' ? <Lock size={14} /> : <Unlock size={14} />} onClick={() => void toggle(l)}>{l.status === 'active' ? 'Bloquear' : 'Activar'}</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className={styles.filters}>
          <Field label="Nueva ubicación"><Input value={newLoc.code} placeholder="A-01-02" onChange={(e) => setNewLoc({ ...newLoc, code: e.target.value.toUpperCase() })} /></Field>
          <Field label="Zona"><Input value={newLoc.zone} onChange={(e) => setNewLoc({ ...newLoc, zone: e.target.value })} /></Field>
          <Field label="Pasillo"><Input value={newLoc.aisle} onChange={(e) => setNewLoc({ ...newLoc, aisle: e.target.value })} /></Field>
          <Field label="Estante"><Input value={newLoc.rack} onChange={(e) => setNewLoc({ ...newLoc, rack: e.target.value })} /></Field>
          <Button variant="secondary" icon={<Plus size={14} />} disabled={!newLoc.code.trim()} onClick={() => void addLocation()}>Agregar</Button>
        </div>
      </section>

      <section className={styles.card}>
        <h3>Mercadería en {warehouse.name}</h3>
        <Field label="Buscar"><Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Producto, SKU o ubicación" /></Field>
        <table className={styles.table}>
          <thead><tr><th>Producto</th><th>Ubicación</th><th className={styles.num}>Unidades</th><th /></tr></thead>
          <tbody>
            {(stock.data?.items ?? []).map((s) => (
              <tr key={s.inventory_id}>
                <td><strong>{s.product}</strong><span className={styles.muted}>{s.sku} · lote {s.batch_number}</span></td>
                <td className={styles.mono}>{s.location}{s.stock_status !== 'available' && <span className={styles.muted}>{s.stock_status}</span>}</td>
                <td className={styles.num}>{formatNumber(s.quantity)}</td>
                <td className={styles.num}>{s.stock_status === 'available' && storage.length > 1 && <Button variant="ghost" size="sm" icon={<ArrowRightLeft size={14} />} onClick={() => setMoving(s)}>Mover</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!stock.loading && !(stock.data?.items ?? []).length && <p className={styles.emptyRow}>Sin mercadería.</p>}
        <Pagination page={page} pageSize={25} total={stock.data?.total ?? 0} noun="líneas" onPage={setPage} />
      </section>

      {moving && <MoveDialog line={moving} locations={storage.filter((l) => l.id !== moving.location_id)} onClose={() => setMoving(null)} onDone={() => { setMoving(null); void stock.refresh(); void locations.refresh(); }} />}
    </div>
  );
}

function MoveDialog({ line, locations, onClose, onDone }: { line: StockLine; locations: Location[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const [target, setTarget] = useState(locations[0]?.id ?? '');
  const [qty, setQty] = useState(String(line.quantity));
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title={`Mover ${line.product}`}
      description={`Desde ${line.location} (lote ${line.batch_number}, ${line.quantity} u.).`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button
            loading={saving}
            disabled={!target || !(Number(qty) > 0) || Number(qty) > line.quantity}
            onClick={async () => {
              setSaving(true);
              try {
                await api.post('/api/bodega/moves', { inventory_id: line.inventory_id, target_location_id: target, quantity: Number(qty) });
                toast('Mercadería reubicada.', 'success');
                onDone();
              } catch (error) {
                toast(message(error, 'No se pudo mover.'), 'error');
                setSaving(false);
              }
            }}
          >
            Mover
          </Button>
        </>
      }
    >
      <div className={styles.grid2}>
        <Field label="A la ubicación">
          <Select value={target} onChange={(e) => setTarget(e.target.value)}>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.code}{l.zone ? ` · zona ${l.zone}` : ''}</option>)}
          </Select>
        </Field>
        <Field label="Unidades"><Input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} /></Field>
      </div>
    </Dialog>
  );
}

/** Etiquetas de ubicación para pegar en cada estante: código de barras del código, bodega y detalle. */
function LocationLabels({ warehouse, locations, onClose }: { warehouse: string; locations: Location[]; onClose: () => void }) {
  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title={`Etiquetas de ubicación · ${warehouse}`}
      description="Hojas A4 de 10 etiquetas (2 × 5) para pegar en cada estante: el código grande se ve de lejos y el código de barras se puede leer con el lector."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cerrar</Button>
          <Button icon={<Printer size={16} />} onClick={() => window.print()}>Imprimir</Button>
        </>
      }
    >
      <div className={styles.guidePrint}>
        <div className={styles.locationSheet}>
          {locations.map((l) => (
            <div key={l.id} className={styles.locationLabel}>
              <div className={styles.locationHead}>
                <strong>{l.code}</strong>
                <span>{warehouse}</span>
              </div>
              <span className={styles.locationDetail}>{[l.zone && `Zona ${l.zone}`, l.aisle && `Pasillo ${l.aisle}`, l.rack && `Estante ${l.rack}`, l.level && `Nivel ${l.level}`].filter(Boolean).join(' · ') || l.name}</span>
              <Barcode value={l.code} className={styles.locationBarcode} />
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
