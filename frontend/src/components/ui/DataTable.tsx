'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { EmptyState, Skeleton } from './Display';
import styles from './DataTable.module.css';

export interface Column<T> {
  key: string;
  header: string;
  /** Contenido de la celda. Por defecto, `row[key]` como texto. */
  render?: (row: T) => ReactNode;
  /** Valor usado para ordenar; si falta, la columna no es ordenable. */
  sortValue?: (row: T) => string | number | null | undefined;
  align?: 'left' | 'right' | 'center';
}

interface DataTableProps<T> {
  /** Descripción para lectores de pantalla (no se muestra). */
  caption: string;
  columns: Column<T>[];
  rows: T[];
  getRowKey: (row: T) => string;
  loading?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  onRowClick?: (row: T) => void;
}

type SortState = { key: string; direction: 'asc' | 'desc' } | null;

const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

function compare(a: string | number | null | undefined, b: string | number | null | undefined) {
  if (a == null && b == null) return 0;
  if (a == null) return 1; // los vacíos siempre al final
  if (b == null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return collator.compare(String(a), String(b));
}

/**
 * Tabla de datos genérica para el back-office.
 *
 * Ordena en el cliente las filas recibidas (útil para listados ya paginados
 * por el backend). Las filas clicables son accesibles por teclado (Enter).
 * En pantallas estrechas la tabla se desplaza horizontalmente dentro de su
 * contenedor en lugar de desbordar la página.
 */
export function DataTable<T>({
  caption,
  columns,
  rows,
  getRowKey,
  loading = false,
  emptyTitle = 'Sin resultados',
  emptyDescription,
  onRowClick,
}: DataTableProps<T>) {
  const [sort, setSort] = useState<SortState>(null);

  const sortedRows = useMemo(() => {
    if (!sort) return rows;
    const column = columns.find((item) => item.key === sort.key);
    if (!column?.sortValue) return rows;
    const factor = sort.direction === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => factor * compare(column.sortValue!(a), column.sortValue!(b)));
  }, [rows, columns, sort]);

  const toggleSort = (key: string) => {
    setSort((current) =>
      current?.key !== key
        ? { key, direction: 'asc' }
        : current.direction === 'asc'
          ? { key, direction: 'desc' }
          : null,
    );
  };

  const alignClass = (align?: Column<T>['align']) =>
    align === 'right' ? styles.right : align === 'center' ? styles.center : undefined;

  if (!loading && rows.length === 0) {
    return (
      <div className={styles.wrapper}>
        <EmptyState title={emptyTitle} description={emptyDescription} />
      </div>
    );
  }

  return (
    <div className={styles.wrapper}>
      <table className={styles.table} aria-busy={loading || undefined}>
        <caption className={styles.caption}>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => {
              const active = sort?.key === column.key ? sort.direction : null;
              return (
                <th
                  key={column.key}
                  scope="col"
                  className={[styles.th, alignClass(column.align)].filter(Boolean).join(' ')}
                  aria-sort={
                    active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : undefined
                  }
                >
                  {column.sortValue ? (
                    <button
                      type="button"
                      className={styles.sortButton}
                      onClick={() => toggleSort(column.key)}
                    >
                      {column.header}
                      {active === 'asc' ? (
                        <ArrowUp size={13} aria-hidden="true" />
                      ) : active === 'desc' ? (
                        <ArrowDown size={13} aria-hidden="true" />
                      ) : (
                        <ArrowUpDown size={13} aria-hidden="true" />
                      )}
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {loading
            ? Array.from({ length: 5 }, (_, index) => (
                <tr key={`skeleton-${index}`} className={styles.row}>
                  {columns.map((column) => (
                    <td key={column.key} className={styles.td}>
                      <Skeleton height={14} />
                    </td>
                  ))}
                </tr>
              ))
            : sortedRows.map((row) => (
                <tr
                  key={getRowKey(row)}
                  className={[styles.row, onRowClick && styles.clickable].filter(Boolean).join(' ')}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  onKeyDown={
                    onRowClick
                      ? (event) => {
                          if (event.key === 'Enter') onRowClick(row);
                        }
                      : undefined
                  }
                  tabIndex={onRowClick ? 0 : undefined}
                >
                  {columns.map((column) => (
                    <td
                      key={column.key}
                      className={[styles.td, alignClass(column.align)].filter(Boolean).join(' ')}
                    >
                      {column.render
                        ? column.render(row)
                        : String((row as Record<string, unknown>)[column.key] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
        </tbody>
      </table>
    </div>
  );
}
