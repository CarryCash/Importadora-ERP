'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Search, X, ArrowRight, Command } from 'lucide-react';
import { useAuth } from './AuthProvider';
import { useTheme } from './ThemeProvider';
import { api, ApiError } from '@/lib/api/client';
import { matchScreens, screensFor } from '@/modules/search-screens';
import { useOnChange } from '@/lib/use-on-change';

/*
 * Buscador del ERP (D66). Encuentra pantallas y secciones (en el navegador, según el menú del
 * usuario) y registros de todos los módulos (en el servidor, /api/search, según sus permisos).
 * Cada resultado lleva al registro exacto. Flechas ↑ ↓ para elegir, Enter para ir, Esc para cerrar.
 */

type Hit = { kind: string; id: string; title: string; detail: string | null; href: string };
type Group = { kind: string; label: string; items: Hit[] };
type Row = { key: string; title: string; detail: string; href: string; badge: string };

const BADGE: Record<string, string> = {
  product: 'P', customer: 'C', supplier: 'Pr', sale: 'V', return: 'D', import: 'I', receipt: 'R', transfer: 'T',
  dispatch: 'De', guide: 'G', payable: '$', expense: 'Ga', user: 'U', warehouse: 'B', terminal: 'Ca',
};

export default function GlobalSearch() {
  const { token, user } = useAuth();
  const { preferences } = useTheme();
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);

  const screens = useMemo(() => screensFor(user, preferences.enabledModules), [user, preferences.enabledModules]);
  const term = query.trim();
  const screenRows: Row[] = useMemo(
    () =>
      (term ? matchScreens(screens, term) : screens.filter((s) => !s.href.includes('?')).slice(0, 6)).map((s) => ({
        key: `screen-${s.href}`,
        title: s.label,
        detail: s.label === s.module ? 'Pantalla' : `${s.module} › sección`,
        href: s.href,
        badge: '',
      })),
    [screens, term],
  );
  const recordGroups = useMemo(() => (term.length >= 2 ? groups : []), [term, groups]);
  const flat: Row[] = useMemo(
    () => [
      ...screenRows,
      ...recordGroups.flatMap((g) =>
        g.items.map((h) => ({ key: `${h.kind}-${h.id}`, title: h.title, detail: h.detail ?? '', href: h.href, badge: BADGE[h.kind] ?? g.label.slice(0, 1) })),
      ),
    ],
    [screenRows, recordGroups],
  );

  // Registros: una sola consulta al servidor, con espera corta mientras se escribe.
  useEffect(() => {
    if (!open || term.length < 2 || !token) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await api.get<{ groups: Group[] }>(`/api/search?q=${encodeURIComponent(term)}`, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setGroups(res.groups);
          setError(null);
        }
      } catch (e) {
        if (controller.signal.aborted) return;
        setGroups([]);
        setError(e instanceof ApiError ? e.message : 'No se pudo buscar.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [term, open, token]);

  // Vuelve a la primera fila cuando cambia lo buscado o llegan resultados nuevos.
  useOnChange(`${term}|${groups.map((g) => `${g.kind}${g.items.length}`).join(',')}`, () => setActive(0));
  const showLoading = loading && term.length >= 2;
  const showError = term.length >= 2 ? error : null;

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen(true);
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, []);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  // Mantiene visible la fila elegida con el teclado.
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function go(row: Row | undefined) {
    if (!row) return;
    setOpen(false);
    setQuery('');
    inputRef.current?.blur();
    router.push(row.href);
  }

  const resultRow = (row: Row, index: number) => (
    <button
      key={row.key}
      type="button"
      role="option"
      aria-selected={index === active}
      data-index={index}
      className={`global-search-result${index === active ? ' is-active' : ''}`}
      onMouseDown={(event) => event.preventDefault()}
      onMouseEnter={() => setActive(index)}
      onClick={() => go(row)}
    >
      {row.badge ? <span className="global-search-record-kind">{row.badge}</span> : <span className="global-search-kind"><Command size={15} /></span>}
      <span className="global-search-result-copy">
        <strong>{row.title}</strong>
        {row.detail && <small>{row.detail}</small>}
      </span>
      <ArrowRight size={16} />
    </button>
  );

  // Posición de la primera fila de cada grupo dentro de la lista completa (para el teclado).
  const offsets = recordGroups.reduce<number[]>((acc, g, i) => [...acc, i === 0 ? screenRows.length : acc[i - 1] + recordGroups[i - 1].items.length], []);
  return (
    <div className="global-search-shell" ref={rootRef}>
      <Search size={18} aria-hidden="true" />
      <input
        ref={inputRef}
        value={query}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setOpen(false);
            inputRef.current?.blur();
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(i + 1, Math.max(flat.length - 1, 0)));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (event.key === 'Enter') {
            event.preventDefault();
            go(flat[active] ?? flat[0]);
          }
        }}
        placeholder="Buscar en todo el ERP: productos, clientes, ventas, pantallas…"
        aria-label="Buscar en todo el ERP"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls="global-search-popover"
      />
      {query && (
        <button
          className="global-search-clear"
          type="button"
          aria-label="Limpiar búsqueda"
          onClick={() => {
            setQuery('');
            setOpen(true);
            inputRef.current?.focus();
          }}
        >
          <X size={16} />
        </button>
      )}
      <kbd className="global-search-shortcut">
        <Command size={12} /> K
      </kbd>
      {open && (
        <div className="global-search-popover" id="global-search-popover" role="listbox" aria-label="Resultados de búsqueda" ref={listRef}>
          {screenRows.length > 0 && <p className="global-search-caption">{term ? 'PANTALLAS Y SECCIONES' : 'IR A'}</p>}
          {screenRows.map((row, i) => resultRow(row, i))}
          {recordGroups.map((g, gi) => (
            <div key={g.kind}>
              <p className="global-search-caption">{g.label.toUpperCase()}</p>
              {g.items.map((h, i) => {
                const at = (offsets[gi] ?? 0) + i;
                return flat[at] ? resultRow(flat[at], at) : <span key={h.id} />;
              })}
            </div>
          ))}
          {showLoading && <p className="global-search-empty">Buscando…</p>}
          {showError && <p className="global-search-empty">{showError}</p>}
          {!showLoading && !showError && term.length >= 2 && flat.length === 0 && (
            <p className="global-search-empty">No encontramos nada con «{term}».</p>
          )}
          {term.length === 1 && <p className="global-search-hint">Escribe al menos 2 letras para buscar registros.</p>}
          {!term && (
            <p className="global-search-hint">
              Busca por nombre, código, SKU, cédula o RUC, número de venta, factura, BL, guía… ↑ ↓ para elegir y Enter para abrir.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
