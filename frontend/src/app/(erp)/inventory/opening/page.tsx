'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, CheckCircle2, Download, FileSpreadsheet, Plus, Search, Trash2, Upload } from 'lucide-react';
import { Badge, Button, Field, Input, PageHeader, Pagination, paginate, useFeedback } from '@/components/ui';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney, formatNumber } from '@/lib/format';
import type { ProductList } from '../../products/_lib/products';
import { downloadXlsx, todayEc, type Warehouse } from '../_lib/inventory';
import styles from '../_lib/inventory.module.css';

/*
 * Saldo inicial de inventario: lo que ya hay en bodega al empezar a usar el ERP.
 * A mano (pocos productos) o desde Excel (muchos). Se revisa fila por fila antes de guardar y
 * se registra como lote con su costo: entra al kardex, a la valoración, al POS y a la ficha.
 */

interface Row { key: string; product_id?: string; sku?: string; name?: string; warehouse_id?: string; warehouse?: string; quantity: string; unit_cost: string; batch_number: string; expiration_date: string; has_expiry?: boolean; __row?: number }
interface Checked { row: number; sku: string; product: string | null; has_expiry?: boolean | null; warehouse: string | null; quantity: number | null; unit_cost: number | null; value: number | null; batch_number: string | null; expiration_date: string | null; action: 'ok' | 'error'; errors: string[]; warnings: string[] }
interface Summary { total: number; valid: number; errors: number; units: number; value: number }

const ALIASES: Record<string, string[]> = {
  sku: ['sku', 'codigo', 'codigo interno', 'cod'],
  warehouse: ['bodega', 'almacen', 'codigo bodega'],
  quantity: ['cantidad', 'stock', 'unidades', 'existencia'],
  unit_cost: ['costo unitario', 'costo', 'costo unit', 'costo sin iva'],
  batch_number: ['lote', 'numero de lote', 'batch'],
  expiration_date: ['vencimiento', 'fecha de vencimiento', 'vence', 'caducidad'],
};
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const fieldFor = (h: string) => Object.entries(ALIASES).find(([, names]) => names.includes(norm(h)))?.[0] ?? null;
let seq = 0;
const newRow = (warehouse_id = ''): Row => ({ key: `r${++seq}`, warehouse_id, quantity: '', unit_cost: '', batch_number: '', expiration_date: '' });

export default function OpeningStockPage() {
  const router = useRouter();
  const { toast } = useFeedback();
  const input = useRef<HTMLInputElement>(null);
  const warehouses = useApiQuery<Warehouse[]>('/api/inventory-admin/warehouses');
  const sellable = (warehouses.data ?? []).filter((w) => w.default_location_id);
  const defaultWh = sellable.find((w) => w.operating_type === 'principal')?.id ?? sellable[0]?.id ?? '';
  const [mode, setMode] = useState<'manual' | 'excel'>('manual');
  const [rows, setRows] = useState<Row[]>([]);
  const [search, setSearch] = useState('');
  const [notes, setNotes] = useState(`Inventario inicial al ${todayEc().split('-').reverse().join('/')}`);
  const [checked, setChecked] = useState<{ summary: Summary; rows: Checked[] } | null>(null);
  const [done, setDone] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const results = useApiQuery<ProductList>(search.trim().length >= 2 ? `/api/product-admin/products${toQuery({ search: search.trim(), pageSize: 8 })}` : null);

  const update = (key: string, patch: Partial<Row>) => {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setChecked(null);
  };
  const addProduct = (p: { id: string; name: string; sku: string | null; cost_price?: number | null; has_expiry?: boolean }) => {
    setRows((rs) => [...rs, { ...newRow(defaultWh), product_id: p.id, sku: p.sku ?? '', name: p.name, unit_cost: p.cost_price ? String(p.cost_price) : '', has_expiry: Boolean(p.has_expiry) }]);
    setSearch('');
    setChecked(null);
  };

  async function template() {
    await downloadXlsx('plantilla_saldo_inicial.xlsx', [
      { name: 'Saldo inicial', rows: [['SKU', 'Bodega', 'Cantidad', 'Costo unitario', 'Lote', 'Vencimiento'], ['BOM-1HP-001', sellable.find((w) => w.id === defaultWh)?.code ?? 'WH-MAIN', 12, 70.5, '', '']] },
      {
        name: 'Instrucciones',
        rows: [
          ['Columna', 'Cómo llenarla'],
          ['SKU', 'Obligatorio. El producto debe existir (créalo antes o usa Productos → Importar desde Excel).'],
          ['Bodega', 'Código o nombre de la bodega. Vacío = bodega principal.'],
          ['Cantidad', 'Unidades enteras que hay físicamente.'],
          ['Costo unitario', 'Costo por unidad sin IVA (el de la última compra o importación). Es la base de la valoración.'],
          ['Lote', 'Opcional. Si lo dejas vacío se genera uno (INI-fecha-SKU).'],
          ['Vencimiento', 'Opcional: AAAA-MM-DD o DD/MM/AAAA.'],
          [],
          ['Bodegas', sellable.map((w) => `${w.code} = ${w.name}`).join(' · ')],
        ],
      },
    ]);
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const XLSX = await import('xlsx');
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames.includes('Saldo inicial') ? 'Saldo inicial' : wb.SheetNames[0]];
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' });
      const fields = (matrix[0] ?? []).map((h) => fieldFor(String(h ?? '')));
      if (!fields.includes('sku') || !fields.includes('quantity')) {
        toast('No encontré las columnas «SKU» y «Cantidad». Usa la plantilla.', 'error');
        return;
      }
      const parsed: Row[] = matrix
        .slice(1)
        .map((line, i) => {
          const r: Row = { ...newRow(), __row: i + 2 };
          fields.forEach((f, j) => {
            if (f) (r as unknown as Record<string, string>)[f] = String((line as unknown[])[j] ?? '').trim();
          });
          return r;
        })
        .filter((r) => r.sku || r.quantity);
      if (!parsed.length) return toast('El archivo no tiene filas debajo de los encabezados.', 'error');
      setRows(parsed);
      await check(parsed);
    } catch {
      toast('No se pudo leer el archivo.', 'error');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  const payload = (data: Row[]) =>
    data.map((r, i) => ({
      __row: r.__row ?? i + 1,
      product_id: r.product_id,
      sku: r.sku,
      warehouse_id: r.warehouse_id || undefined,
      warehouse: r.warehouse_id ? undefined : r.warehouse,
      quantity: r.quantity,
      unit_cost: r.unit_cost,
      batch_number: r.batch_number,
      expiration_date: r.expiration_date,
    }));

  async function check(data = rows) {
    if (!data.length) return toast('Agrega al menos un producto.', 'error');
    setBusy(true);
    try {
      const res = await api.post<{ summary: Summary; rows: Checked[] }>('/api/inventory-admin/entries', { rows: payload(data), notes });
      setChecked(res);
      setPage(1);
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo revisar.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    setBusy(true);
    try {
      const res = await api.post<{ summary: Summary }>('/api/inventory-admin/entries', { rows: payload(rows), notes, commit: true });
      setDone(res.summary);
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo registrar.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const byRow = useMemo(() => new Map((checked?.rows ?? []).map((c) => [c.row, c])), [checked]);
  const s = checked?.summary;

  if (done) {
    return (
      <main className={`dashboard-content ${styles.page}`}>
        <section className={styles.card} style={{ justifyItems: 'center', textAlign: 'center' }}>
          <CheckCircle2 size={40} className={styles.good} aria-hidden="true" />
          <h3>Saldo inicial registrado</h3>
          <p className={styles.muted}>{formatNumber(done.valid)} líneas · {formatNumber(done.units)} unidades · {formatMoney(done.value)} a costo{done.errors ? ` · ${done.errors} filas con error se saltaron` : ''}</p>
          <div className={styles.actions}>
            <Button variant="secondary" onClick={() => { setDone(null); setRows([]); setChecked(null); }}>Cargar más</Button>
            <Button onClick={() => router.push('/inventory')}>Ver inventario</Button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <Link href="/inventory" className={styles.muted} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--text-sm)' }}><ArrowLeft size={16} aria-hidden="true" /> Inventario</Link>
      <PageHeader
        eyebrow="Inventario"
        title="Cargar saldo inicial"
        description="Registra lo que ya tienes en bodega, con su costo, para empezar a trabajar con el ERP. Primero se revisa; nada se guarda hasta que confirmes."
      />

      <div className={styles.filters} role="group" aria-label="Cómo cargar">
        <Button variant={mode === 'manual' ? 'primary' : 'secondary'} icon={<Plus size={16} />} onClick={() => setMode('manual')}>A mano</Button>
        <Button variant={mode === 'excel' ? 'primary' : 'secondary'} icon={<FileSpreadsheet size={16} />} onClick={() => setMode('excel')}>Desde Excel</Button>
        <Field label="Referencia (queda en el kardex)">
          <Input value={notes} maxLength={300} onChange={(e) => { setNotes(e.target.value); setChecked(null); }} />
        </Field>
      </div>

      {mode === 'excel' && (
        <section className={styles.card}>
          <h3>Desde Excel</h3>
          <p className={styles.muted}>Columnas: SKU, Bodega, Cantidad, Costo unitario, Lote y Vencimiento. Los productos deben existir antes (puedes crearlos con Productos → Importar desde Excel).</p>
          <div className={styles.filters}>
            <Button variant="secondary" icon={<Download size={16} />} onClick={() => void template()}>Descargar plantilla</Button>
            <Button icon={<Upload size={16} />} loading={busy} onClick={() => input.current?.click()}>Subir archivo</Button>
            <input ref={input} type="file" hidden accept=".xlsx,.xls,.csv" onChange={(e) => void readFile(e.target.files?.[0])} />
          </div>
        </section>
      )}

      {mode === 'manual' && (
        <section className={styles.card}>
          <h3>Agregar productos</h3>
          <div className={styles.searchBox}>
            <Search size={16} aria-hidden="true" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Busca por nombre, SKU o código de barras y elige el producto" />
          </div>
          {search.trim().length >= 2 && (
            <ul className={styles.results}>
              {(results.data?.items ?? []).map((p) => (
                <li key={p.id}><button type="button" onClick={() => addProduct(p)}>{p.name}<span>{p.sku}{p.available ? ` · ya tiene ${formatNumber(p.available)} u.` : ''}</span></button></li>
              ))}
              {results.data?.items.length === 0 && <li className={styles.muted}>Sin resultados.</li>}
            </ul>
          )}
        </section>
      )}

      {rows.length > 0 && (
        <>
          {s && (
            <div className={styles.reviewBox}>
              <span><b>{formatNumber(s.valid)}</b> listas</span>
              {s.errors > 0 && <span className={styles.bad}><b>{formatNumber(s.errors)}</b> con error (se saltan)</span>}
              <span><b>{formatNumber(s.units)}</b> unidades</span>
              <span>Valor a costo <b>{formatMoney(s.value)}</b></span>
            </div>
          )}
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Producto</th><th>Bodega</th><th className={styles.num}>Cantidad</th><th className={styles.num}>Costo unit. (sin IVA)</th><th>Lote</th><th>Vencimiento</th><th>Revisión</th><th /></tr></thead>
              <tbody>
                {paginate(rows, page, 50).map((r, i) => {
                  const c = byRow.get(r.__row ?? (page - 1) * 50 + i + 1);
                  // Lote y vencimiento solo para productos que vencen (D45); si aún no se sabe, se muestran.
                  const expires = r.has_expiry ?? c?.has_expiry ?? true;
                  return (
                    <tr key={r.key}>
                      <td>{r.name ?? c?.product ?? r.sku}<span className={styles.muted}>{r.sku}</span></td>
                      <td>
                        {mode === 'manual' || r.warehouse_id ? (
                          <select className={styles.countInput} style={{ width: 170, textAlign: 'left' }} value={r.warehouse_id ?? ''} onChange={(e) => update(r.key, { warehouse_id: e.target.value })} aria-label="Bodega">
                            {sellable.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                          </select>
                        ) : (
                          c?.warehouse ?? r.warehouse ?? '—'
                        )}
                      </td>
                      <td className={styles.num}><input className={styles.countInput} inputMode="numeric" aria-label="Cantidad" value={r.quantity} onChange={(e) => update(r.key, { quantity: e.target.value.replace(/\D/g, '') })} /></td>
                      <td className={styles.num}><input className={styles.countInput} inputMode="decimal" aria-label="Costo unitario" value={r.unit_cost} onChange={(e) => update(r.key, { unit_cost: e.target.value })} /></td>
                      {!expires ? (
                        <td colSpan={2}><span className={styles.muted}>No vence · lote automático</span></td>
                      ) : (<>
                      <td><input className={styles.countInput} style={{ width: 120, textAlign: 'left' }} aria-label="Lote" placeholder="Opcional" value={r.batch_number} onChange={(e) => update(r.key, { batch_number: e.target.value })} /></td>
                      <td><input className={styles.countInput} style={{ width: 140, textAlign: 'left' }} type="date" aria-label="Vencimiento" value={/^\d{4}-\d{2}-\d{2}$/.test(r.expiration_date) ? r.expiration_date : ''} onChange={(e) => update(r.key, { expiration_date: e.target.value })} /></td>
                      </>)}
                      <td>
                        {!c ? <span className={styles.muted}>Sin revisar</span> : c.action === 'error' ? (
                          <>{c.errors.map((e) => <span key={e} className={`${styles.muted} ${styles.bad}`}>{e}</span>)}</>
                        ) : (
                          <><Badge tone="success">Lista</Badge>{c.value !== null && <span className={styles.muted}>{formatMoney(c.value)}</span>}{c.warnings.map((w) => <span key={w} className={styles.muted}>{w}</span>)}</>
                        )}
                      </td>
                      <td><Button variant="ghost" size="sm" aria-label="Quitar fila" icon={<Trash2 size={14} />} onClick={() => { setRows((rs) => rs.filter((x) => x.key !== r.key)); setChecked(null); }} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination page={page} pageSize={50} total={rows.length} noun="filas" onPage={setPage} />
          <div className={styles.actions}>
            <Button variant="ghost" onClick={() => { setRows([]); setChecked(null); }}>Vaciar</Button>
            <Button variant="secondary" loading={busy && !checked} onClick={() => void check()}>Revisar</Button>
            <Button loading={busy && Boolean(checked)} disabled={!s || !s.valid} onClick={() => void commit()}>
              Registrar {s ? `${formatNumber(s.valid)} línea${s.valid === 1 ? '' : 's'} (${formatMoney(s.value)})` : ''}
            </Button>
          </div>
        </>
      )}
      {!rows.length && sellable.length === 0 && !warehouses.loading && (
        <p className={styles.warnBox}>No hay bodegas con ubicación predeterminada. Configúralas en Bodega → Bodegas y ubicaciones.</p>
      )}
    </main>
  );
}
