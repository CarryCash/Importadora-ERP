import { getIdempotencyRequest } from '../idempotency';
import { getSessionToken, notifyUnauthorized } from './session';

/*
 * Cliente HTTP único del ERP.
 *
 * Centraliza lo que hoy repiten 13 helpers distintos en las páginas:
 *   - cabecera Authorization con el token vigente;
 *   - serialización JSON (o FormData para archivos);
 *   - clave Idempotency-Key para las operaciones logísticas protegidas
 *     (lib/idempotency.ts): se conserva si la petición falla, para que un
 *     reintento use la misma clave y el backend no duplique el movimiento;
 *   - errores normalizados (ApiError) con el mensaje que envía NestJS;
 *   - 401 = sesión vencida → cierre de sesión, salvo en los endpoints donde
 *     el 401 significa otra cosa (credenciales o contraseña actual incorrecta).
 *
 * No cambia ningún contrato: mismas rutas, métodos, cabeceras y cuerpos.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RequestOptions {
  method?: Method;
  /** Objeto (se envía como JSON) o FormData (subida de archivos). */
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /**
   * Si es false, un 401 no cierra la sesión (login, cambio de contraseña…).
   * Por defecto true.
   */
  sessionRequired?: boolean;
}

const FALLBACK_MESSAGE = 'No se pudo completar la operación.';

function errorMessage(body: unknown, status: number) {
  if (body && typeof body === 'object' && 'message' in body) {
    const message = (body as { message: unknown }).message;
    if (Array.isArray(message)) return message.join(', ');
    if (typeof message === 'string' && message) return message;
  }
  if (status === 0) return 'No hay conexión con el servidor.';
  if (status === 403) return 'No tienes permiso para realizar esta acción.';
  if (status >= 500) return 'Error del servidor. Inténtalo de nuevo en unos minutos.';
  return FALLBACK_MESSAGE;
}

async function readBody(response: Response): Promise<unknown> {
  if (response.status === 204) return null;
  const type = response.headers.get('content-type') ?? '';
  if (type.includes('application/json')) return response.json().catch(() => null);
  return response.text().catch(() => null);
}

export async function apiRequest<T = unknown>(
  path: string,
  { method = 'GET', body, headers = {}, signal, sessionRequired = true }: RequestOptions = {},
): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const serialized = body === undefined ? undefined : isFormData ? body : JSON.stringify(body);
  const idempotency = getIdempotencyRequest(path, method, serialized);
  const token = getSessionToken();

  const finalHeaders: Record<string, string> = {
    // Con FormData el navegador pone Content-Type con el boundary correcto.
    ...(serialized !== undefined && !isFormData ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(idempotency ? { 'Idempotency-Key': idempotency.key } : {}),
    ...headers,
  };

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: finalHeaders,
      body: serialized as BodyInit | undefined,
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(0, errorMessage(null, 0), null);
  }

  const data = await readBody(response);

  if (!response.ok) {
    if (response.status === 401 && sessionRequired && token) notifyUnauthorized();
    throw new ApiError(response.status, errorMessage(data, response.status), data);
  }

  idempotency?.complete();
  return data as T;
}

/** Atajos con la misma semántica que apiRequest. */
export const api = {
  get: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'GET' }),
  post: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'POST', body }),
  patch: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'PATCH', body }),
  put: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'PUT', body }),
  delete: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'DELETE' }),
};

/** Construye una query string ignorando valores vacíos: { page: 1, q: '' } → "?page=1". */
export function toQuery(params: Record<string, string | number | boolean | null | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}
