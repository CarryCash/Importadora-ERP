'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, CheckCircle2, Download, FileSpreadsheet, RotateCcw, Upload } from 'lucide-react';
import { Badge, Button, PageHeader, Pagination, paginate, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney, formatNumber } from '@/lib/format';
import styles from './import.module.css';

/*
 * Carga masiva de productos desde Excel o CSV (2026-12-01).
 * 1) Descargar la plantilla, 2) subir el archivo y revisar fila por fila (no se guarda nada),
 * 3) importar las filas válidas. El archivo se lee en el navegador; el backend valida cada fila
 * igual que la ficha (SKU, código de barras, tarifa IVA del SRI, subpartida, precio).
 */

interface PreviewRow {
  row: number;
  sku: string;
  name: string;
  action: 'create' | 'update' | 'error';
  errors: string[];
  warnings: string[];
  category: string | null;
  category_new: boolean;
  brand: string | null;
  iva_name: string | null;
  price: number | null;
  pvp: number | null;
}
interface Summary { total: number; create: number; update: number; errors: number; new_categories: string[]; new_brands: string[]; created?: number; updated?: number; failed?: number }

/** Columnas de la plantilla: encabezado visible → campo que espera el backend. */
const COLUMNS: Array<{ key: string; header: string; example: string | number; help: string }> = [
  { key: 'sku', header: 'SKU', example: 'BOM-1HP-001', help: 'Obligatorio. Código interno único.' },
  { key: 'name', header: 'Nombre', example: 'Bomba de agua 1 HP', help: 'Obligatorio.' },
  { key: 'barcode', header: 'Código de barras', example: '7861234567890', help: 'EAN-13 de fábrica. Vacío = el sistema genera uno interno (si marcas la opción).' },
  { key: 'category', header: 'Categoría', example: 'Bombas', help: 'Debe existir, o marca «Crear categorías y marcas nuevas».' },
  { key: 'brand', header: 'Marca', example: 'Pedrollo', help: 'Opcional.' },
  { key: 'iva', header: 'IVA', example: '15', help: '15, 5, 0, exento o no objeto. Vacío = el de la categoría (o 15 %).' },
  { key: 'price', header: 'Precio sin IVA', example: 120, help: 'Escribe este o el PVP.' },
  { key: 'pvp', header: 'PVP con IVA', example: '', help: 'Si no hay precio sin IVA, se calcula desde el PVP.' },
  { key: 'cost', header: 'Costo', example: 70, help: 'Opcional, si aún no hay importación.' },
  { key: 'tariff_code', header: 'Subpartida', example: '8413.70.00.00', help: 'Subpartida arancelaria de 10 dígitos.' },
  { key: 'ad_valorem', header: 'Ad valorem %', example: 5, help: 'Opcional.' },
  { key: 'min_stock', header: 'Stock mínimo', example: 5, help: 'Opcional.' },
  { key: 'commercial_name', header: 'Nombre comercial', example: '', help: 'Opcional.' },
  { key: 'description', header: 'Descripción', example: '', help: 'Opcional.' },
];

/** Encabezados aceptados (sin tildes, en minúsculas) para cada campo. */
const ALIASES: Record<string, string[]> = {
  sku: ['sku', 'codigo', 'codigo interno', 'cod'],
  name: ['nombre', 'producto', 'descripcion corta', 'name'],
  barcode: ['codigo de barras', 'cod barras', 'ean', 'barcode', 'ean13'],
  category: ['categoria', 'category', 'linea'],
  brand: ['marca', 'brand'],
  iva: ['iva', 'tarifa iva', 'iva %', 'iva%'],
  price: ['precio sin iva', 'precio', 'precio venta', 'pvp sin iva', 'precio neto'],
  pvp: ['pvp con iva', 'pvp', 'precio con iva'],
  cost: ['costo', 'costo unitario', 'cost'],
  tariff_code: ['subpartida', 'partida', 'subpartida arancelaria', 'arancel', 'hs code'],
  ad_valorem: ['ad valorem %', 'ad valorem', 'advalorem'],
  min_stock: ['stock minimo', 'minimo', 'stock min'],
  commercial_name: ['nombre comercial'],
  description: ['descripcion', 'detalle'],
};
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const fieldFor = (header: string) => Object.entries(ALIASES).find(([, names]) => names.includes(norm(header)))?.[0] ?? null;
const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

type Step = 'upload' | 'review' | 'done';

export default function ProductImportPage() {
  const router = useRouter();
  const { toast } = useFeedback();
  const input = useRef<HTMLInputElement>(null);
  const categories = useApiQuery<Array<{ name: string; is_active: boolean }>>('/api/product-catalog/categories');
  const [step, setStep] = useState<Step>('upload');
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [options, setOptions] = useState({ update_existing: false, create_catalogs: true, generate_barcodes: true });
  const [preview, setPreview] = useState<{ summary: Summary; rows: PreviewRow[] } | null>(null);
  const [result, setResult] = useState<{ summary: Summary; failed: Array<{ row: number; sku: string; error: string }> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<'all' | 'error' | 'ok'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  async function downloadTemplate() {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([COLUMNS.map((c) => c.header), COLUMNS.map((c) => c.example)]);
    sheet['!cols'] = COLUMNS.map((c) => ({ wch: Math.max(14, c.header.length + 4) }));
    XLSX.utils.book_append_sheet(wb, sheet, 'Productos');
    const help = XLSX.utils.aoa_to_sheet([
      ['Columna', 'Cómo llenarla'],
      ...COLUMNS.map((c) => [c.header, c.help]),
      [],
      ['Tarifas de IVA (SRI)', '15 = IVA 15 % · 5 = IVA 5 % · 0 = IVA 0 % · exento · no objeto'],
      ['Categorías existentes', (categories.data ?? []).filter((c) => c.is_active).map((c) => c.name).join(', ') || '—'],
      ['Notas', 'Borra la fila de ejemplo. Máximo 2000 productos por archivo. Los precios van en dólares con punto o coma decimal.'],
    ]);
    help['!cols'] = [{ wch: 24 }, { wch: 100 }];
    XLSX.utils.book_append_sheet(wb, help, 'Instrucciones');
    XLSX.writeFile(wb, 'plantilla_productos.xlsx');
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) return toast('El archivo supera 10 MB.', 'error');
    setBusy(true);
    try {
      const XLSX = await import('xlsx');
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames.includes('Productos') ? 'Productos' : wb.SheetNames[0]];
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' });
      const headers = (matrix[0] ?? []).map((h) => String(h ?? ''));
      const fields = headers.map(fieldFor);
      if (!fields.includes('sku') || !fields.includes('name')) {
        toast('No encontré las columnas «SKU» y «Nombre». Usa la plantilla.', 'error');
        return;
      }
      const parsed = matrix
        .slice(1)
        .map((line, i) => {
          const row: Record<string, unknown> = { __row: i + 2 };
          fields.forEach((f, j) => { if (f) row[f] = String((line as unknown[])[j] ?? '').trim(); });
          return row;
        })
        .filter((r) => Object.entries(r).some(([k, v]) => k !== '__row' && v !== ''));
      if (!parsed.length) {
        toast('El archivo no tiene productos debajo de los encabezados.', 'error');
        return;
      }
      setFileName(file.name);
      setIgnored(headers.filter((h, i) => h.trim() && !fields[i]));
      setRows(parsed);
      await review(parsed);
    } catch {
      toast('No se pudo leer el archivo. Guárdalo como .xlsx o .csv e inténtalo de nuevo.', 'error');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  async function review(data = rows, opts = options) {
    setBusy(true);
    try {
      const res = await api.post<{ summary: Summary; rows: PreviewRow[] }>('/api/product-admin/import', { rows: data, ...opts, commit: false });
      setPreview(res);
      setFilter(res.summary.errors ? 'error' : 'all');
      setPage(1);
      setStep('review');
    } catch (error) {
      toast(message(error, 'No se pudo revisar el archivo.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    setBusy(true);
    try {
      const res = await api.post<{ summary: Summary; failed: Array<{ row: number; sku: string; error: string }> }>('/api/product-admin/import', { rows, ...options, commit: true });
      setResult(res);
      setStep('done');
    } catch (error) {
      toast(message(error, 'No se pudo importar.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function downloadErrors() {
    if (!preview) return;
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const bad = preview.rows.filter((r) => r.action === 'error');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Fila', 'SKU', 'Nombre', 'Errores'], ...bad.map((r) => [r.row, r.sku, r.name, r.errors.join(' | ')])]), 'Errores');
    XLSX.writeFile(wb, 'errores_importacion.xlsx');
  }

  function reset() {
    setStep('upload');
    setRows([]);
    setPreview(null);
    setResult(null);
    setFileName('');
  }

  const visible = useMemo(() => (preview?.rows ?? []).filter((r) => (filter === 'error' ? r.action === 'error' : filter === 'ok' ? r.action !== 'error' : true)), [preview, filter]);
  const s = preview?.summary;
  const valid = s ? s.create + s.update : 0;

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <Link href="/products" className={styles.back}><ArrowLeft size={16} aria-hidden="true" /> Productos</Link>
      <PageHeader
        eyebrow="Productos"
        title="Importar desde Excel"
        description="Carga muchos productos de una vez (por ejemplo, desde la proforma del proveedor). Primero se revisa cada fila; nada se guarda hasta que confirmes."
      />

      <ol className={styles.steps} aria-label="Pasos">
        {(['upload', 'review', 'done'] as Step[]).map((id, i) => (
          <li key={id} className={step === id ? styles.stepActive : (['upload', 'review', 'done'].indexOf(step) > i ? styles.stepDone : undefined)}>
            <span>{i + 1}</span>{['Subir archivo', 'Revisar', 'Listo'][i]}
          </li>
        ))}
      </ol>

      {step === 'upload' && (
        <section className={styles.card}>
          <div className={styles.uploadGrid}>
            <div className={styles.stack}>
              <h2>1. Descarga la plantilla</h2>
              <p className={styles.hint}>Trae las columnas que entiende el ERP y una hoja de instrucciones con las tarifas de IVA del SRI y tus categorías.</p>
              <div><Button variant="secondary" icon={<Download size={16} />} onClick={() => void downloadTemplate()}>Descargar plantilla (.xlsx)</Button></div>
              <ul className={styles.columns}>
                {COLUMNS.slice(0, 10).map((c) => <li key={c.key}><strong>{c.header}</strong> — {c.help}</li>)}
              </ul>
            </div>
            <div className={styles.stack}>
              <h2>2. Sube tu archivo</h2>
              <div
                className={styles.drop}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void readFile(e.dataTransfer.files?.[0]);
                }}
              >
                <FileSpreadsheet size={32} aria-hidden="true" />
                <strong>Arrastra el Excel aquí</strong>
                <span>o</span>
                <Button icon={<Upload size={16} />} loading={busy} onClick={() => input.current?.click()}>Elegir archivo</Button>
                <small>.xlsx, .xls o .csv · hasta 2000 productos</small>
                <input ref={input} type="file" hidden accept=".xlsx,.xls,.csv" onChange={(e) => void readFile(e.target.files?.[0])} />
              </div>
              <label className={styles.check}>
                <input type="checkbox" checked={options.create_catalogs} onChange={(e) => setOptions({ ...options, create_catalogs: e.target.checked })} />
                Crear categorías y marcas nuevas si no existen
              </label>
              <label className={styles.check}>
                <input type="checkbox" checked={options.update_existing} onChange={(e) => setOptions({ ...options, update_existing: e.target.checked })} />
                Actualizar los productos que ya existen (mismo SKU)
              </label>
              <label className={styles.check}>
                <input type="checkbox" checked={options.generate_barcodes} onChange={(e) => setOptions({ ...options, generate_barcodes: e.target.checked })} />
                Generar código de barras interno a los productos nuevos que no traigan uno
              </label>
            </div>
          </div>
        </section>
      )}

      {step === 'review' && s && (
        <>
          <section className={styles.summary}>
            <div><span>Filas en «{fileName}»</span><strong>{formatNumber(s.total)}</strong></div>
            <div className={styles.good}><span>Nuevos</span><strong>{formatNumber(s.create)}</strong></div>
            <div className={styles.info}><span>Se actualizan</span><strong>{formatNumber(s.update)}</strong></div>
            <div className={s.errors ? styles.bad : undefined}><span>Con error (se saltan)</span><strong>{formatNumber(s.errors)}</strong></div>
          </section>

          {(s.new_categories.length > 0 || s.new_brands.length > 0 || ignored.length > 0) && (
            <div className={styles.notes}>
              {s.new_categories.length > 0 && <p>Se crearán las categorías: <strong>{s.new_categories.join(', ')}</strong>.</p>}
              {s.new_brands.length > 0 && <p>Se crearán las marcas: <strong>{s.new_brands.join(', ')}</strong>.</p>}
              {ignored.length > 0 && <p>Columnas que no se usan: {ignored.join(', ')}.</p>}
            </div>
          )}

          <div className={styles.toolbar}>
            <div className={styles.filters} role="group" aria-label="Filtrar filas">
              {([['all', `Todas (${s.total})`], ['error', `Con error (${s.errors})`], ['ok', `Válidas (${valid})`]] as const).map(([id, label]) => (
                <button key={id} type="button" className={filter === id ? styles.filterActive : undefined} onClick={() => { setFilter(id); setPage(1); }}>{label}</button>
              ))}
            </div>
            <label className={styles.check}>
              <input type="checkbox" checked={options.update_existing} onChange={(e) => { const o = { ...options, update_existing: e.target.checked }; setOptions(o); void review(rows, o); }} />
              Actualizar existentes
            </label>
            <label className={styles.check}>
              <input type="checkbox" checked={options.create_catalogs} onChange={(e) => { const o = { ...options, create_catalogs: e.target.checked }; setOptions(o); void review(rows, o); }} />
              Crear categorías y marcas
            </label>
            {s.errors > 0 && <Button variant="ghost" size="sm" icon={<Download size={14} />} onClick={() => void downloadErrors()}>Descargar errores</Button>}
          </div>

          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr><th>Fila</th><th>Estado</th><th>SKU</th><th>Producto</th><th>Categoría</th><th>IVA</th><th className={styles.num}>Precio sin IVA</th><th className={styles.num}>PVP</th><th>Observaciones</th></tr>
              </thead>
              <tbody>
                {paginate(visible, page, pageSize).map((r) => (
                  <tr key={r.row} className={r.action === 'error' ? styles.rowError : undefined}>
                    <td className={styles.num}>{r.row}</td>
                    <td>{r.action === 'error' ? <Badge tone="danger">Error</Badge> : r.action === 'update' ? <Badge tone="info">Actualiza</Badge> : <Badge tone="success">Nuevo</Badge>}</td>
                    <td className={styles.mono}>{r.sku || '—'}</td>
                    <td>{r.name || '—'}{r.brand && <span className={styles.muted}>{r.brand}</span>}</td>
                    <td>{r.category ?? '—'}{r.category_new && <span className={styles.muted}>nueva</span>}</td>
                    <td>{r.iva_name ?? '—'}</td>
                    <td className={styles.num}>{r.price !== null ? formatMoney(r.price) : '—'}</td>
                    <td className={styles.num}>{r.pvp !== null ? formatMoney(r.pvp) : '—'}</td>
                    <td>
                      {r.errors.map((e) => <span key={e} className={styles.err}>{e}</span>)}
                      {r.warnings.map((w) => <span key={w} className={styles.warn}>{w}</span>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {visible.length === 0 && <p className={styles.empty}>No hay filas con este filtro.</p>}
          </div>
          <Pagination page={page} pageSize={pageSize} total={visible.length} noun="filas" sizes={[25, 50, 100]} onPage={setPage} onPageSize={setPageSize} />

          <div className={styles.actions}>
            <Button variant="ghost" icon={<RotateCcw size={16} />} onClick={reset} disabled={busy}>Elegir otro archivo</Button>
            <Button loading={busy} disabled={valid === 0} onClick={() => void commit()}>
              Importar {formatNumber(valid)} producto{valid === 1 ? '' : 's'}{s.errors ? ` (se saltan ${formatNumber(s.errors)})` : ''}
            </Button>
          </div>
        </>
      )}

      {step === 'done' && result && (
        <section className={`${styles.card} ${styles.done}`}>
          <CheckCircle2 size={40} aria-hidden="true" className={styles.doneIcon} />
          <h2>Importación terminada</h2>
          <p>
            <strong>{formatNumber(result.summary.created ?? 0)}</strong> productos creados · <strong>{formatNumber(result.summary.updated ?? 0)}</strong> actualizados
            {result.summary.errors ? ` · ${formatNumber(result.summary.errors)} filas con error se saltaron` : ''}
          </p>
          {result.failed.length > 0 && (
            <div className={styles.notes}>
              <p>No se pudieron guardar {result.failed.length} filas:</p>
              <ul>{result.failed.slice(0, 20).map((f) => <li key={f.row}>Fila {f.row} ({f.sku}): {f.error}</li>)}</ul>
            </div>
          )}
          <div className={styles.actions}>
            <Button variant="secondary" icon={<Upload size={16} />} onClick={reset}>Importar otro archivo</Button>
            <Button onClick={() => router.push('/products')}>Ver productos</Button>
          </div>
        </section>
      )}
    </main>
  );
}
