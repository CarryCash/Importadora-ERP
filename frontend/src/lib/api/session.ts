/*
 * Puente mínimo entre AuthProvider (React) y el cliente HTTP (módulo normal).
 *
 * El cliente no puede usar hooks, así que AuthProvider registra aquí el token
 * vigente y qué hacer cuando la sesión vence. Así hay UNA sola fuente del
 * token: hoy hay 38 lecturas directas de localStorage.getItem('token') que se
 * irán eliminando al migrar cada página al cliente.
 */

let currentToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setSessionToken(token: string | null) {
  currentToken = token;
}

export function getSessionToken() {
  return currentToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

export function notifyUnauthorized() {
  unauthorizedHandler?.();
}
