'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, Minus, Plus, Printer, Search, X } from 'lucide-react';
import { Button, Field, Input, PageHeader, Select, useFeedback } from '@/components/ui';
import { Barcode } from '@/components/Barcode';
import { api, ApiError, toQuery } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney } from '@/lib/format';
import type { ProductList } from '../_lib/products';
import styles from './labels.module.css';

/*
 * Etiquetas con código de barras para pegar en la mercadería (2026-12-01).
 * Nombre, PVP con IVA incluido y el código que lee el POS: el código de barras del producto
 * (EAN-13 si es válido, si no Code 128) o, si no tiene, su SKU en Code 128.
 * Formatos: rollo de impresora térmica (una etiqueta por página) u hojas A4 adhesivas.
 */

interface LabelProduct { id: string; name: string; commercial_name: string | null; sku: string | null; barcode: string | null; net: number; pvp: number; iva_rate: number; iva_name: string | null; company: string | null }

const FORMATS = {
  'roll-50x25': { label: 'Rollo térmico 50 × 25 mm', w: 50, h: 25, sheet: null },
  'roll-40x30': { label: 'Rollo térmico 40 × 30 mm', w: 40, h: 30, sheet: null },
  'roll-60x40': { label: 'Rollo térmico 60 × 40 mm', w: 60, h: 40, sheet: null },
  'a4-2x10': { label: 'Hoja A4 · 20 etiquetas (105 × 29,7 mm, 2 × 10)', w: 105, h: 29.7, sheet: { cols: 2, rows: 10, mx: 0, my: 0, gx: 0, gy: 0 } },
  'a4-4x5': { label: 'Hoja A4 · 20 etiquetas (52,5 × 59,4 mm, 4 × 5)', w: 52.5, h: 59.4, sheet: { cols: 4, rows: 5, mx: 0, my: 0, gx: 0, gy: 0 } },
  'a4-3x8': { label: 'Hoja A4 · 24 etiquetas (63,5 × 33,9 mm)', w: 63.5, h: 33.9, sheet: { cols: 3, rows: 8, mx: 7.2, my: 13.1, gx: 2.5, gy: 0 } },
  'a4-4x10': { label: 'Hoja A4 · 40 etiquetas (48,5 × 25,4 mm)', w: 48.5, h: 25.4, sheet: { cols: 4, rows: 10, mx: 8, my: 21.5, gx: 0, gy: 0 } },
} as const;
type FormatId = keyof typeof FORMATS;
const MAX_LABELS = 2000;

export default function LabelsPage() {
  return (
    <Suspense fallback={null}>
      <Labels />
    </Suspense>
  );
}

function Labels() {
  const params = useSearchParams();
  const { toast } = useFeedback();
  const initialIds = useMemo(() => (params.get('ids') ?? '').split(',').filter(Boolean), [params]);
  const [copies, setCopies] = useState<Record<string, number>>(() => Object.fromEntries(initialIds.map((id) => [id, 1])));
  const [products, setProducts] = useState<LabelProduct[]>([]);
  const [loading, setLoading] = useState(initialIds.length > 0);
  const [format, setFormat] = useState<FormatId>('a4-2x10');
  const [options, setOptions] = useState({ company: true, sku: true, price: true });
  const [search, setSearch] = useState('');
  const [reload, setReload] = useState(0);
  const [generating, setGenerating] = useState(false);
  const ids = Object.keys(copies);
  const idsKey = ids.join(',');
  const results = useApiQuery<ProductList>(search.trim().length >= 2 ? `/api/product-admin/products${toQuery({ search: search.trim(), pageSize: 10 })}` : null);

  // Carga los datos de las etiquetas cuando cambia la lista de productos.
  useEffect(() => {
    if (!idsKey) return;
    let alive = true;
    api
      .post<LabelProduct[]>('/api/product-admin/labels', { ids: idsKey.split(',') })
      .then((rows) => alive && setProducts(rows))
      .catch((error) => alive && toast(error instanceof ApiError ? error.message : 'No se pudieron cargar los productos.', 'error'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [idsKey, toast, reload]);

  const shown = products.filter((p) => copies[p.id]);
  const labels = shown.flatMap((p) => Array.from({ length: copies[p.id] ?? 0 }, (_, i) => ({ p, key: `${p.id}-${i}` }))).slice(0, MAX_LABELS);
  const total = shown.reduce((t, p) => t + (copies[p.id] ?? 0), 0);
  const f = FORMATS[format];
  const sheet = f.sheet;
  const perSheet = sheet ? sheet.cols * sheet.rows : 1;
  const pages = sheet ? Math.ceil(labels.length / perSheet) : labels.length;
  const withoutBarcode = shown.filter((p) => !p.barcode).length;

  /** Asigna un EAN-13 interno a los productos de la lista que no tienen código de barras. */
  async function generateMissing() {
    setGenerating(true);
    try {
      const res = await api.post<{ assigned: number }>('/api/product-admin/barcodes/assign', { product_ids: shown.filter((p) => !p.barcode).map((p) => p.id) });
      toast(`${res.assigned} código${res.assigned === 1 ? '' : 's'} de barras generado${res.assigned === 1 ? '' : 's'}.`, 'success');
      setReload((n) => n + 1);
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudieron generar los códigos.', 'error');
    } finally {
      setGenerating(false);
    }
  }

  const setCount = (id: string, n: number) => setCopies((c) => ({ ...c, [id]: Math.max(0, Math.min(500, n)) }));
  const add = (id: string) => {
    if (copies[id] === undefined) setLoading(true);
    setCopies((c) => ({ ...c, [id]: (c[id] ?? 0) + 1 }));
    setSearch('');
  };
  const remove = (id: string) =>
    setCopies((c) => {
      const next = { ...c };
      delete next[id];
      return next;
    });

  // Reglas de página para imprimir: tamaño de la etiqueta (rollo) o A4 con márgenes de la hoja.
  const pageCss = sheet
    ? `@page { size: 210mm 297mm; margin: 0; }`
    : `@page { size: ${f.w}mm ${f.h}mm; margin: 0; }`;

  return (
    <main className={`dashboard-content ${styles.page}`}>
      <style>{`@media print { ${pageCss} }`}</style>
      <Link href="/products" className={`${styles.back} ${styles.noPrint}`}><ArrowLeft size={16} aria-hidden="true" /> Productos</Link>
      <div className={styles.noPrint}>
        <PageHeader
          eyebrow="Productos"
          title="Etiquetas con código de barras"
          description="Nombre, PVP con IVA incluido y el código que lee el escáner del POS. Imprime en rollo térmico o en hojas A4 adhesivas."
          actions={<Button icon={<Printer size={16} />} disabled={!labels.length} onClick={() => window.print()}>Imprimir {total} etiqueta{total === 1 ? '' : 's'}</Button>}
        />
      </div>

      <div className={`${styles.layout} ${styles.noPrint}`}>
        <section className={styles.panel}>
          <h2>Productos</h2>
          <Field label="Agregar producto">
            <div className={styles.searchBox}>
              <Search size={16} aria-hidden="true" />
              <Input value={search} placeholder="Nombre, SKU o código de barras" onChange={(e) => setSearch(e.target.value)} />
            </div>
          </Field>
          {search.trim().length >= 2 && (
            <ul className={styles.results}>
              {(results.data?.items ?? []).map((r) => (
                <li key={r.id}><button type="button" onClick={() => add(r.id)}>{r.name}<span>{r.sku}{r.barcode ? ` · ${r.barcode}` : ''}</span></button></li>
              ))}
              {results.data && results.data.items.length === 0 && <li className={styles.muted}>Sin resultados.</li>}
            </ul>
          )}
          {ids.length === 0 ? (
            <p className={styles.muted}>Busca productos aquí, o selecciónalos en la lista de Productos y pulsa «Imprimir etiquetas».</p>
          ) : (
            <ul className={styles.items}>
              {shown.map((p) => (
                <li key={p.id}>
                  <span className={styles.itemName}>{p.commercial_name || p.name}<small>{p.barcode ?? `SKU ${p.sku ?? '—'}`} · {formatMoney(p.pvp)}</small></span>
                  <span className={styles.counter}>
                    <button type="button" aria-label="Una menos" onClick={() => setCount(p.id, (copies[p.id] ?? 0) - 1)}><Minus size={14} /></button>
                    <input aria-label={`Copias de ${p.name}`} inputMode="numeric" value={copies[p.id] ?? 0} onChange={(e) => setCount(p.id, Number(e.target.value.replace(/\D/g, '')) || 0)} />
                    <button type="button" aria-label="Una más" onClick={() => setCount(p.id, (copies[p.id] ?? 0) + 1)}><Plus size={14} /></button>
                  </span>
                  <button type="button" className={styles.removeBtn} aria-label={`Quitar ${p.name}`} onClick={() => remove(p.id)}><X size={14} /></button>
                </li>
              ))}
              {loading && <li className={styles.muted}>Cargando…</li>}
            </ul>
          )}
          {withoutBarcode > 0 && (
            <div className={styles.note}>
              <span>{withoutBarcode} producto{withoutBarcode === 1 ? '' : 's'} sin código de barras: se imprimiría su SKU. Mejor genera un EAN-13 interno único para cada uno.</span>
              <Button size="sm" variant="secondary" loading={generating} onClick={() => void generateMissing()}>Generar códigos</Button>
            </div>
          )}
        </section>

        <section className={styles.panel}>
          <h2>Formato</h2>
          <Field label="Tamaño">
            <Select value={format} onChange={(e) => setFormat(e.target.value as FormatId)}>
              {Object.entries(FORMATS).map(([id, x]) => <option key={id} value={id}>{x.label}</option>)}
            </Select>
          </Field>
          <label className={styles.check}><input type="checkbox" checked={options.price} onChange={(e) => setOptions({ ...options, price: e.target.checked })} /> PVP con IVA incluido</label>
          <label className={styles.check}><input type="checkbox" checked={options.sku} onChange={(e) => setOptions({ ...options, sku: e.target.checked })} /> SKU</label>
          <label className={styles.check}><input type="checkbox" checked={options.company} onChange={(e) => setOptions({ ...options, company: e.target.checked })} /> Nombre de la empresa</label>
          <p className={styles.muted}>
            {total} etiqueta{total === 1 ? '' : 's'} · {sheet ? `${pages} hoja${pages === 1 ? '' : 's'} A4` : `${pages} en el rollo`}
            {total > MAX_LABELS ? ` · se imprimen las primeras ${MAX_LABELS}` : ''}
          </p>
          <p className={styles.note}>
            Al imprimir, elige la impresora de etiquetas, tamaño de papel {sheet ? 'A4' : `${f.w} × ${f.h} mm`}, márgenes «Ninguno» y escala 100 %.
          </p>
        </section>
      </div>

      <h2 className={`${styles.previewTitle} ${styles.noPrint}`}>Vista previa</h2>
      {labels.length === 0 ? (
        <p className={`${styles.muted} ${styles.noPrint}`}>Agrega productos para ver las etiquetas.</p>
      ) : (
        <div className={`${styles.printArea} ${sheet ? styles.sheetMode : styles.rollMode}`}>
          {sheet
            ? Array.from({ length: pages }, (_, page) => (
                <div
                  key={page}
                  className={styles.sheet}
                  style={{
                    paddingTop: `${sheet.my}mm`,
                    paddingLeft: `${sheet.mx}mm`,
                    gridTemplateColumns: `repeat(${sheet.cols}, ${f.w}mm)`,
                    gridAutoRows: `${f.h}mm`,
                    columnGap: `${sheet.gx}mm`,
                    rowGap: `${sheet.gy}mm`,
                  }}
                >
                  {labels.slice(page * perSheet, (page + 1) * perSheet).map(({ p, key }) => <Label key={key} p={p} w={f.w} h={f.h} options={options} />)}
                </div>
              ))
            : labels.map(({ p, key }) => <Label key={key} p={p} w={f.w} h={f.h} options={options} roll />)}
        </div>
      )}
    </main>
  );
}

function Label({ p, w, h, options, roll }: { p: LabelProduct; w: number; h: number; options: { company: boolean; sku: boolean; price: boolean }; roll?: boolean }) {
  const code = p.barcode?.trim() || p.sku?.trim() || '';
  const small = h < 28;
  return (
    <div className={`${styles.label} ${roll ? styles.rollLabel : ''} ${w / h > 2.5 ? styles.labelWide : ''}`} style={{ width: `${w}mm`, height: `${h}mm` }}>
      {options.company && p.company && <span className={styles.company}>{p.company}</span>}
      <span className={styles.name} style={{ WebkitLineClamp: small ? 1 : 2 }}>{p.commercial_name || p.name}</span>
      <div className={styles.row}>
        {options.price && (
          <span className={styles.price}>
            {formatMoney(p.pvp)}
            <small>{p.iva_rate > 0 ? 'IVA incluido' : 'Sin IVA'}</small>
          </span>
        )}
        {options.sku && p.sku && p.barcode && <span className={styles.sku}>{p.sku}</span>}
      </div>
      {code ? <Barcode value={code} className={styles.barcode} /> : <span className={styles.muted}>Sin código</span>}
    </div>
  );
}
