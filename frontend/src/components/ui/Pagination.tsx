'use client';

import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import styles from './Pagination.module.css';

/** Números de página a mostrar: primera, última y las vecinas de la actual, con «…» en los huecos. */
function pageWindow(page: number, pages: number): Array<number | '…'> {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const set = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages));
  const sorted = [...set].sort((a, b) => a - b);
  const out: Array<number | '…'> = [];
  sorted.forEach((p, i) => {
    if (i && p - sorted[i - 1] > 1) out.push('…');
    out.push(p);
  });
  return out;
}

/**
 * Paginación común del ERP: «Mostrando 11–20 de 57», saltos a primera/última página,
 * números de página y, opcionalmente, cuántas filas ver por página.
 * Con selector de tamaño se muestra siempre que haya registros; sin él, solo si hay más de una página.
 */
export function Pagination({
  page,
  pageSize,
  total,
  onPage,
  onPageSize,
  sizes = [10, 25, 50, 100],
  noun = 'registros',
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
  onPageSize?: (size: number) => void;
  sizes?: number[];
  noun?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  // Las listas principales (con selector de tamaño) siempre muestran la barra; las tablas cortas, solo si hace falta.
  if (total === 0 || (!onPageSize && total <= pageSize)) return null;
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  const go = (p: number) => onPage(Math.min(pages, Math.max(1, p)));

  return (
    <nav className={styles.bar} aria-label="Paginación">
      <span className={styles.info}>
        Mostrando <strong>{from}–{to}</strong> de <strong>{total.toLocaleString('es-EC')}</strong> {noun}
      </span>
      <div className={styles.controls}>
        <button type="button" className={styles.btn} disabled={page <= 1} onClick={() => go(1)} aria-label="Primera página"><ChevronsLeft size={16} /></button>
        <button type="button" className={styles.btn} disabled={page <= 1} onClick={() => go(page - 1)} aria-label="Página anterior"><ChevronLeft size={16} /></button>
        {pageWindow(page, pages).map((p, i) =>
          p === '…' ? (
            <span key={`gap-${i}`} className={styles.gap}>…</span>
          ) : (
            <button
              key={p}
              type="button"
              className={`${styles.btn} ${p === page ? styles.current : ''}`}
              aria-current={p === page ? 'page' : undefined}
              onClick={() => go(p)}
            >
              {p}
            </button>
          ),
        )}
        <button type="button" className={styles.btn} disabled={page >= pages} onClick={() => go(page + 1)} aria-label="Página siguiente"><ChevronRight size={16} /></button>
        <button type="button" className={styles.btn} disabled={page >= pages} onClick={() => go(pages)} aria-label="Última página"><ChevronsRight size={16} /></button>
      </div>
      {onPageSize && (
        <label className={styles.size}>
          Ver
          <select
            value={pageSize}
            onChange={(e) => {
              onPageSize(Number(e.target.value));
              onPage(1);
            }}
          >
            {sizes.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          por página
        </label>
      )}
    </nav>
  );
}

/** Pagina una lista que ya está en memoria (tablas cortas de la ficha). */
export function paginate<T>(items: T[], page: number, pageSize: number): T[] {
  return items.slice((page - 1) * pageSize, page * pageSize);
}
