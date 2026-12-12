'use client';

import { api, ApiError } from '@/lib/api/client';
import type { CatalogProduct, ConfiguredPaymentMethod, PaymentInput, SaleDraft } from './pos-api';

/*
 * Venta sin conexión parcial (D61). Todo vive en el navegador de la caja (localStorage):
 *  - Catálogo: productos activos de la sucursal con precio público, IVA, presentaciones y códigos
 *    (sin costos), y las formas de pago. Se renueva cada 30 min mientras hay conexión.
 *  - Cola: las ventas hechas sin conexión, cada una con un identificador único (client_id). Al volver
 *    la conexión se envían en orden; el servidor registra cada una una sola vez aunque llegue dos veces.
 *  - Número provisional por caja (C01-SC-0007) para el ticket sin conexión.
 * Lo guardado no tiene datos de tarjeta completos ni costos; la cola es de un solo turno (la caja no
 * se cierra con ventas por enviar).
 */

export interface OfflineCreditCustomer {
  id: string;
  name: string;
  identification_number: string | null;
  /** Cupo disponible cuando se descargó (sin deuda vencida). */
  available: number;
}

export interface OfflineVoucher {
  id: string;
  credit_number: string;
  balance: number;
  customer_id: string | null;
  customer_name: string | null;
  expires_at: string | null;
}

export interface OfflineGrant {
  token: string;
  terminal_id: string;
  expires_at: string;
}

export interface OfflineCatalog {
  enabled: boolean;
  generated_at: string;
  products: CatalogProduct[];
  codes: Array<{ product_id: string; code: string }>;
  methods: ConfiguredPaymentMethod[];
  /** D79: lo que la empresa permite sin conexión. */
  offline_credit?: boolean;
  offline_vouchers?: boolean;
  offline_serials?: boolean;
  credit_customers?: OfflineCreditCustomer[];
  vouchers?: OfflineVoucher[];
  serials?: Array<{ product_id: string; serial: string }>;
  open_grant?: OfflineGrant;
}

/** Lo que se imprime en el ticket provisional (el servidor no lo conoce hasta sincronizar). */
export interface ProvisionalTicket {
  lines: Array<{ name: string; quantity: number; unit: string; unit_price: number; discount: number; total: number }>;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  payments: Array<{ name: string; amount: number }>;
  change: number;
  customer_name: string | null;
  cashier_name: string | null;
  terminal_code: string;
}

export interface QueuedSale {
  client_id: string;
  session_id: string;
  offline_number: string;
  sold_at: string;
  charged_total: number;
  sale: SaleDraft & { payments: PaymentInput[] };
  ticket: ProvisionalTicket;
}

export interface SyncResult {
  status: 'synced' | 'review' | 'reviewed' | 'failed' | 'discarded';
  sale_id: string | null;
  sale_number: string | null;
  issues: string[];
  error: string | null;
}

const catalogKey = (terminalId: string) => `pos-offline-catalog:${terminalId}`;
const queueKey = (sessionId: string) => `pos-offline-queue:${sessionId}`;
const counterKey = (terminalId: string) => `pos-offline-seq:${terminalId}`;
/** D79: lo que esta caja ya usó sin conexión (vales, series, cupo) hasta que el servidor lo confirme. */
const usedKey = (terminalId: string) => `pos-offline-used:${terminalId}`;
const grantKey = (userId: string) => `pos-offline-grant:${userId}`;
const credKey = (userId: string) => `pos-offline-cred:${userId}`;
const localSessionKey = (userId: string) => `pos-offline-session:${userId}`;

function read<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    // Sin espacio en el equipo: se sigue sin catálogo guardado (la caja lo avisa).
    return false;
  }
}

// ─── Catálogo ──────────────────────────────────────────────────────────────
export function loadCatalog(terminalId: string) {
  return read<OfflineCatalog>(catalogKey(terminalId));
}

/** Descarga el catálogo y las formas de pago y los guarda en el equipo. */
export async function refreshCatalog(terminalId: string): Promise<OfflineCatalog | null> {
  const [pkg, methods] = await Promise.all([
    api.get<Partial<OfflineCatalog> & { enabled: boolean }>('/api/pos/offline/catalog'),
    api.get<{ methods: ConfiguredPaymentMethod[] }>('/api/payment-methods'),
  ]);
  if (!pkg.enabled) {
    window.localStorage.removeItem(catalogKey(terminalId));
    return null;
  }
  const catalog: OfflineCatalog = {
    enabled: true,
    generated_at: pkg.generated_at ?? new Date().toISOString(),
    products: pkg.products ?? [],
    codes: pkg.codes ?? [],
    methods: (methods.methods ?? []).filter((m) => m.kind !== 'credit_note'),
    offline_credit: pkg.offline_credit,
    offline_vouchers: pkg.offline_vouchers,
    offline_serials: pkg.offline_serials,
    credit_customers: pkg.credit_customers,
    vouchers: pkg.vouchers,
    serials: pkg.serials,
  };
  // El permiso para abrir sin servidor va aparte: se guarda por cajero y sobrevive al cierre del turno.
  if (pkg.open_grant) saveGrant(pkg.open_grant);
  return write(catalogKey(terminalId), catalog) ? catalog : null;
}

/** Horas desde que se descargó el catálogo. */
export const catalogAgeHours = (catalog: OfflineCatalog) => (Date.now() - new Date(catalog.generated_at).getTime()) / 3_600_000;

const normalize = (text: string) => text.normalize('NFKC').toUpperCase().replace(/[\s-]/g, '');
const fold = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Búsqueda en el catálogo guardado: exactos (código, SKU, código adicional, presentación) primero. */
export function searchOffline(catalog: OfflineCatalog, query: string): CatalogProduct[] {
  const q = query.trim();
  if (!q) return [];
  const lower = q.toLowerCase();
  const code = normalize(q);
  const byCode = new Set(catalog.codes.filter((c) => c.code === code).map((c) => c.product_id));
  const exact: CatalogProduct[] = [];
  for (const p of catalog.products) {
    const presentation = p.presentations?.find((x) => x.barcode && x.barcode.toLowerCase() === lower);
    if (p.barcode?.toLowerCase() === lower || p.sku?.toLowerCase() === lower || byCode.has(p.id) || presentation) {
      exact.push({ ...p, exact_match: true, presentation_id: presentation?.id ?? null });
    }
  }
  if (exact.length) return exact.slice(0, 30);
  const words = fold(q).split(/\s+/).filter(Boolean).slice(0, 6);
  return catalog.products
    .filter((p) => {
      const text = fold([p.name, p.sku, p.barcode, p.reference, p.brand, p.category].filter(Boolean).join(' '));
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => Number(b.available > 0) - Number(a.available > 0) || a.name.localeCompare(b.name, 'es'))
    .slice(0, 30)
    .map((p) => ({ ...p, exact_match: false }));
}

/** Variantes de un producto padre, del catálogo guardado. */
export const offlineVariants = (catalog: OfflineCatalog, parentId: string) => catalog.products.filter((p) => p.parent_product_id === parentId);

// ─── Cola ──────────────────────────────────────────────────────────────────
export const loadQueue = (sessionId: string) => read<QueuedSale[]>(queueKey(sessionId)) ?? [];

export function enqueue(sale: QueuedSale) {
  const queue = loadQueue(sale.session_id);
  if (!write(queueKey(sale.session_id), [...queue, sale])) throw new Error('No hay espacio en el equipo para guardar la venta sin conexión.');
}

function dequeue(sessionId: string, clientId: string) {
  write(queueKey(sessionId), loadQueue(sessionId).filter((s) => s.client_id !== clientId));
}

/** Número provisional de la caja: C01-SC-0007 (sigue entre turnos en el mismo equipo). */
export function nextOfflineNumber(terminalId: string, terminalCode: string) {
  const n = (read<number>(counterKey(terminalId)) ?? 0) + 1;
  write(counterKey(terminalId), n);
  return `${terminalCode}-SC-${String(n).padStart(4, '0')}`;
}

let flushing = false;

/**
 * Envía la cola en orden. Cada venta que el servidor contesta (registrada, por revisar o no registrada)
 * sale de la cola; si se cae la conexión o falla el servidor, se detiene y se reintenta después.
 */
export async function flushQueue(sessionId: string): Promise<Array<{ sale: QueuedSale; result: SyncResult }>> {
  if (flushing) return [];
  // D79: el turno abierto sin servidor se registra primero; hasta entonces las ventas esperan.
  if (localSessionPending(sessionId)) return [];
  flushing = true;
  const done: Array<{ sale: QueuedSale; result: SyncResult }> = [];
  try {
    for (const sale of loadQueue(sessionId)) {
      try {
        // El ticket provisional se queda en la caja: al servidor va la venta.
        const body = { client_id: sale.client_id, session_id: sale.session_id, offline_number: sale.offline_number, sold_at: sale.sold_at, charged_total: sale.charged_total, sale: sale.sale };
        const result = await api.post<SyncResult>('/api/pos/offline/sales', body);
        dequeue(sessionId, sale.client_id);
        done.push({ sale, result });
      } catch (error) {
        // Un 4xx de validación del envío (datos dañados) tampoco se arregla reintentando: se informa.
        if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 403 && error.status !== 408 && error.status !== 429) {
          dequeue(sessionId, sale.client_id);
          done.push({ sale, result: { status: 'failed', sale_id: null, sale_number: null, issues: [], error: error.message } });
          continue;
        }
        break;
      }
    }
  } finally {
    flushing = false;
  }
  return done;
}

// ─── Lo usado sin conexión (D79) ─────────────────────────────────────────────
export interface OfflineUsed {
  /** Vale → importe ya usado en esta caja. */
  vouchers: Record<string, number>;
  /** Series vendidas (en minúsculas). */
  serials: string[];
  /** Cliente → crédito ya dado en esta caja. */
  credit: Record<string, number>;
}

export const loadUsed = (terminalId: string): OfflineUsed => ({ vouchers: {}, serials: [], credit: {}, ...(read<OfflineUsed>(usedKey(terminalId)) ?? {}) });

export function markUsed(terminalId: string, patch: { vouchers?: Record<string, number>; serials?: string[]; credit?: Record<string, number> }) {
  const used = loadUsed(terminalId);
  for (const [k, v] of Object.entries(patch.vouchers ?? {})) used.vouchers[k] = (used.vouchers[k] ?? 0) + v;
  for (const [k, v] of Object.entries(patch.credit ?? {})) used.credit[k] = (used.credit[k] ?? 0) + v;
  used.serials = [...new Set([...used.serials, ...(patch.serials ?? []).map((x) => x.toLowerCase())])];
  write(usedKey(terminalId), used);
}

/** Con la cola vacía y el catálogo nuevo, lo usado ya está en el servidor: se olvida. */
export function clearUsed(terminalId: string) {
  window.localStorage.removeItem(usedKey(terminalId));
}

/** Saldo de un vale descontando lo usado sin conexión en esta caja. */
export const voucherBalance = (v: OfflineVoucher, used: OfflineUsed) => Math.round((v.balance - (used.vouchers[v.id] ?? 0)) * 100) / 100;

/** Cupo de un cliente descontando el crédito dado sin conexión en esta caja. */
export const creditAvailable = (c: OfflineCreditCustomer, used: OfflineUsed) => Math.round((c.available - (used.credit[c.id] ?? 0)) * 100) / 100;

/** Serie guardada de un producto, si está en stock y no se vendió sin conexión. */
export function findOfflineSerial(catalog: OfflineCatalog, terminalId: string, productId: string, raw: string): string | null {
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  if (loadUsed(terminalId).serials.includes(key)) return null;
  return catalog.serials?.find((s) => s.product_id === productId && s.serial.toLowerCase() === key)?.serial ?? null;
}

// ─── Abrir la caja sin servidor (D79) ────────────────────────────────────────
/** Datos de la caja para armar el turno sin servidor (los de la última sesión en línea). */
export interface OfflineGrantStored extends OfflineGrant {
  user_id: string;
  session: Record<string, unknown> | null;
}

function grantUser(): string | null {
  try {
    const raw = window.localStorage.getItem('pos_user');
    const user = raw ? (JSON.parse(raw) as { id?: string }) : null;
    return user?.id ?? null;
  } catch {
    return null;
  }
}

function saveGrant(grant: OfflineGrant) {
  const userId = grantUser();
  if (!userId) return;
  const current = read<OfflineGrantStored>(grantKey(userId));
  write(grantKey(userId), { ...grant, user_id: userId, session: current?.terminal_id === grant.terminal_id ? current.session : null });
}

/** Guarda los datos visibles de la caja (código, nombre, sucursal) para el turno sin servidor. */
export function rememberSessionShape(userId: string, session: Record<string, unknown>) {
  const current = read<OfflineGrantStored>(grantKey(userId));
  if (current && current.terminal_id === session.terminal_id) write(grantKey(userId), { ...current, session });
}

export const loadGrant = (userId: string) => read<OfflineGrantStored>(grantKey(userId));

/** Clave del cajero guardada como huella (PBKDF2): sirve solo para confirmar quién abre sin servidor. */
async function derive(password: string, salt: string) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 150_000 }, key, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}

export async function rememberCredential(userId: string, password: string) {
  try {
    const salt = crypto.randomUUID();
    write(credKey(userId), { salt, hash: await derive(password, salt) });
  } catch {
    /* sin WebCrypto (http sin localhost): no se podrá abrir sin servidor */
  }
}

export async function checkCredential(userId: string, password: string) {
  const saved = read<{ salt: string; hash: string }>(credKey(userId));
  if (!saved) return false;
  return (await derive(password, saved.salt)) === saved.hash;
}

export const hasCredential = (userId: string) => Boolean(read(credKey(userId)));

/** Turno abierto sin servidor que espera registrarse. */
export interface LocalSession {
  session_id: string;
  terminal_id: string;
  opened_at: string;
  opening_float: number;
  opening_detail: Record<string, number> | null;
  notes: string | null;
  grant: string;
  session: Record<string, unknown>;
}

export const loadLocalSession = (userId: string) => read<LocalSession>(localSessionKey(userId));
export const saveLocalSession = (userId: string, session: LocalSession) => write(localSessionKey(userId), session);
export const clearLocalSession = (userId: string) => window.localStorage.removeItem(localSessionKey(userId));

/** Registra en el servidor el turno abierto sin conexión. Devuelve null si quedó registrado. */
export async function syncLocalSession(userId: string): Promise<string | null> {
  const local = loadLocalSession(userId);
  if (!local) return null;
  try {
    await api.post('/api/pos/offline/sessions', {
      session_id: local.session_id,
      terminal_id: local.terminal_id,
      opened_at: local.opened_at,
      opening_float: local.opening_float,
      opening_detail: local.opening_detail,
      notes: local.notes,
      grant: local.grant,
    });
    clearLocalSession(userId);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'No se pudo registrar el turno abierto sin conexión.';
  }
}

/** ¿Hay un turno abierto sin servidor con este id que aún no se registra? */
export function localSessionPending(sessionId: string) {
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key?.startsWith('pos-offline-session:') && read<LocalSession>(key)?.session_id === sessionId) return true;
    }
  } catch {
    /* sin acceso al almacenamiento */
  }
  return false;
}
