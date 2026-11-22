'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { apiRequest } from './client';

/*
 * Estado del servidor con caché en memoria ("stale-while-revalidate").
 *
 * Problema que resuelve: hoy cada página repite useState(data/loading/error) +
 * useEffect(fetch) y, al volver a una pantalla, vuelve a pedir todo desde cero
 * mostrando un "Cargando…". Además ESLint marca ese patrón 52 veces
 * (react-hooks/set-state-in-effect: un setState dentro de un efecto provoca
 * un render extra en cascada).
 *
 * Cómo funciona:
 *   - Cada consulta se identifica por su ruta (la "clave").
 *   - Los resultados viven en un almacén externo a React. Los componentes se
 *     suscriben con useSyncExternalStore, el mecanismo oficial de React para
 *     leer estado externo sin inconsistencias.
 *   - Si hay datos en caché se muestran al instante y, si están viejos
 *     (staleTime), se piden de nuevo en segundo plano.
 *   - Dos componentes que piden la misma ruta comparten UNA petición.
 *   - Tras guardar algo, invalidate('/api/sales') refresca las consultas
 *     cuyas claves empiezan por ese prefijo.
 */

export interface QueryState<T> {
  data: T | undefined;
  error: Error | null;
  /** Primera carga sin datos en caché. */
  loading: boolean;
  /** Hay una petición en curso (incluye revalidaciones con datos visibles). */
  fetching: boolean;
  updatedAt: number;
}

interface Entry {
  state: QueryState<unknown>;
  promise: Promise<void> | null;
  listeners: Set<() => void>;
}

const store = new Map<string, Entry>();

const EMPTY: QueryState<undefined> = Object.freeze({
  data: undefined,
  error: null,
  loading: false,
  fetching: false,
  updatedAt: 0,
});

function getEntry(key: string): Entry {
  let entry = store.get(key);
  if (!entry) {
    entry = { state: EMPTY, promise: null, listeners: new Set() };
    store.set(key, entry);
  }
  return entry;
}

// El estado de cada entrada se reemplaza (nunca se muta): useSyncExternalStore
// compara por referencia para saber si debe volver a renderizar.
function setState(key: string, patch: Partial<QueryState<unknown>>) {
  const entry = getEntry(key);
  entry.state = { ...entry.state, ...patch };
  entry.listeners.forEach((listener) => listener());
}

function fetchQuery(key: string): Promise<void> {
  const entry = getEntry(key);
  if (entry.promise) return entry.promise; // petición compartida

  setState(key, { fetching: true, loading: entry.state.updatedAt === 0, error: null });
  entry.promise = apiRequest(key)
    .then((data) => {
      setState(key, { data, error: null, loading: false, fetching: false, updatedAt: Date.now() });
    })
    .catch((error: unknown) => {
      setState(key, {
        error: error instanceof Error ? error : new Error(String(error)),
        loading: false,
        fetching: false,
      });
    })
    .finally(() => {
      entry.promise = null;
    });
  return entry.promise;
}

/** Vuelve a pedir todas las consultas cuya clave empieza por `prefix`. */
export function invalidate(prefix: string) {
  for (const [key, entry] of store) {
    if (!key.startsWith(prefix)) continue;
    if (entry.listeners.size > 0) void fetchQuery(key);
    else store.delete(key); // nadie la usa: se pedirá al volver a montarse
  }
}

/** Vacía la caché (al cerrar sesión, para no mostrar datos de otro usuario). */
export function clearQueryCache() {
  store.clear();
}

const noopSubscribe = () => () => {};

/**
 * @param path ruta de la API, o null para no consultar (p. ej. falta un filtro).
 * @param staleTime milisegundos durante los que la caché se considera fresca.
 */
export function useApiQuery<T>(path: string | null, { staleTime = 30_000 } = {}) {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!path) return noopSubscribe();
      const entry = getEntry(path);
      entry.listeners.add(listener);
      return () => entry.listeners.delete(listener);
    },
    [path],
  );

  const state = useSyncExternalStore(
    subscribe,
    () => (path ? getEntry(path).state : EMPTY),
    () => EMPTY, // en el servidor no hay datos: se piden al hidratar
  ) as QueryState<T>;

  useEffect(() => {
    if (!path) return;
    const { updatedAt } = getEntry(path).state;
    if (Date.now() - updatedAt > staleTime) void fetchQuery(path);
  }, [path, staleTime]);

  const refresh = useCallback(() => (path ? fetchQuery(path) : Promise.resolve()), [path]);

  // Antes de que el efecto lance la primera petición, una consulta sin datos
  // ya cuenta como "cargando": evita mostrar un instante el estado vacío.
  const loading = state.loading || (path !== null && state.updatedAt === 0 && !state.error);

  return { ...state, loading, refresh };
}
