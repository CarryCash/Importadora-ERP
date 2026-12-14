'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Input, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney, formatNumber } from '@/lib/format';
import { ProductPhoto } from '@/components/ProductPhoto';
import { useTheme } from '@/components/ThemeProvider';
import {
  baseQty,
  autoPrice,
  cents,
  estimateCart,
  lineAvailable,
  unitLabel,
  lineNet,
  linePrice,
  posApi,
  type Authorization,
  type CartLine,
  type CatalogProduct,
  type PaymentInput,
  type PosCombo,
  type PosCustomer,
  type PriceList,
  type PriceQuote,
  type QuoteForSale,
  type SaleDraft,
  type ServerHeldSale,
  type SalePreview,
  type SaleResult,
  type Seller,
  type SessionReport,
} from '../pos-api';
import { PaymentDialog } from './PaymentDialog';
import { ReturnDialog } from './ReturnDialog';
import { CollectDialog } from './CollectDialog';
import { SerialDialog } from './SerialDialog';
import { readWeight } from '../hardware';
import { MenuBar, type Menu } from './MenuBar';
import { ProductCardDialog } from './ProductCardDialog';
import { AdvancedSearchDialog, InactiveAuthDialog } from './AdvancedSearchDialog';
import { ReportDialog, TicketDialog } from './Dialogs';
import { RepairsDialog, ServiceDialog, type BalanceProduct, type IntakeData, type RepairDetail } from './RepairDialogs';
import { AdvanceDialog, CloseSessionDialog, DrawerDialog, IncidentDialog, MovementDialog, PartialCountDialog } from './CashDialogs';
import { useHardware } from '../hardware';
import {
  CustomerDialog,
  HeldSalesDialog,
  HistoryDialog,
  HoldDialog,
  SupervisorDialog,
  type HeldSale,
} from './CounterDialogs';
import { QuoteDialog, WarrantyDialog } from './DocumentDialogs';
import { HelpDialog, MoreDialog, type MoreAction } from './MoreMenu';
import { comboHints, CustomerHistoryDialog } from './CommercialDialogs';
import { OfflinePaymentDialog, OfflineTicketDialog, type OfflineExtras } from './OfflineDialogs';
import {
  catalogAgeHours,
  enqueue,
  flushQueue,
  loadCatalog,
  loadQueue,
  nextOfflineNumber,
  clearUsed,
  findOfflineSerial,
  loadUsed,
  markUsed,
  offlineVariants,
  refreshCatalog,
  searchOffline,
  type OfflineCatalog,
  type ProvisionalTicket,
  type QueuedSale,
} from '../offline';
import { eventKeyName, keyLabel, withDefaults, type ShortcutAction } from '../shortcuts';
import { AddressPicker } from './AddressPicker';
import { openCustomerDisplay, useDisplayPhotoCache, useDisplayPublisher, type DisplayHeader, type DisplayState } from '../customer-display';
import styles from '../register.module.css';

/*
 * Pantalla de venta (D48, etapa 1 del POS): todo en una pantalla y con teclado.
 *   Encabezado: empresa, sucursal, caja, cajero, turno y conexión.
 *   Buscador: lector de código de barras, SKU o nombre; «5*código» agrega 5 unidades.
 *     D49: códigos adicionales, marca, categoría y referencia; serie o IMEI; variantes (se elige
 *     la variante); búsqueda avanzada con Ctrl+F; inactivos solo con clave de supervisor.
 *   Carrito en tabla; la línea elegida se edita abajo (cantidad, precio, descuento, nota…).
 *   Panel derecho: cliente, lista de precios, totales y margen (solo con pos.margin).
 *   Pie: atajos y acciones de la caja.
 */

type Modal =
  | { kind: 'payment'; preview: SalePreview; draft: SaleDraft; key: string }
  | { kind: 'ticket'; saleId: string; reprint?: boolean }
  | { kind: 'movement' }
  | { kind: 'report' }
  | { kind: 'close' }
  | { kind: 'customer'; notice?: string; thenCharge?: boolean }
  | { kind: 'serials'; key: string }
  | { kind: 'supervisor'; percent: number; limit: number }
  | { kind: 'held' }
  | { kind: 'hold' }
  | { kind: 'history' }
  | { kind: 'return' }
  | { kind: 'collect' }
  | { kind: 'advance' }
  | { kind: 'repairs'; orderId?: string; autoPrint?: boolean }
  | { kind: 'service' }
  | { kind: 'count' }
  | { kind: 'incident' }
  | { kind: 'drawer' }
  | { kind: 'product'; productId: string }
  | { kind: 'advanced' }
  | { kind: 'inactive'; names: string[] }
  | { kind: 'belowCost'; names: string[] }
  | { kind: 'quote' }
  | { kind: 'warranty' }
  | { kind: 'more' }
  | { kind: 'help' }
  | { kind: 'customerHistory'; customerId: string }
  | { kind: 'offlinePay'; total: number }
  | { kind: 'offlineTicket'; sale: QueuedSale }
  | null;

interface PosSettings {
  final_consumer_max_amount: number;
  cashier_max_discount_percent: number;
  /** Límite de descuento de quien está en la caja, según sus puestos (D51). */
  my_discount_limit?: number;
  credit_sales?: boolean;
  repairs?: boolean;
  /** Vender sin stock (D54): lo que falta queda pendiente de regularizar. */
  allow_negative_stock?: boolean;
  /** Mensaje de bienvenida de la pantalla del cliente (D58). */
  display_message?: string;
  /** Venta sin conexión (D61). */
  offline_enabled?: boolean;
  offline_max_amount?: number;
  offline_catalog_hours?: number;
  /** D79: atajos efectivos de esta caja y sin conexión ampliado. */
  shortcuts_effective?: Partial<Record<string, string>>;
  offline_credit_enabled?: boolean;
  offline_vouchers_enabled?: boolean;
  offline_serials_enabled?: boolean;
  offline_open_enabled?: boolean;
}

const newKey = () => crypto.randomUUID();

/**
 * Ventas aparcadas en el navegador antes de D53 (claves «pos-held-<sesión>»): se suben al servidor
 * una vez y se borran del navegador.
 */
function legacyHeld(): Array<{ key: string; sales: HeldSale[] }> {
  if (typeof window === 'undefined') return [];
  const found: Array<{ key: string; sales: HeldSale[] }> = [];
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    if (!key?.startsWith('pos-held-')) continue;
    try {
      const sales = JSON.parse(window.localStorage.getItem(key) || '[]') as HeldSale[];
      found.push({ key, sales: Array.isArray(sales) ? sales : [] });
    } catch {
      found.push({ key, sales: [] });
    }
  }
  return found;
}

/** El carrito como se guarda en espera: sin el precio calculado (se vuelve a pedir al retomarla). */
const storableCart = (lines: CartLine[]) => lines.map((line) => ({ ...line, quote: undefined }));
const heldItems = (lines: CartLine[]) => lines.map((line) => ({ product_id: line.product.id, quantity: baseQty(line) }));

/** «5*7861234» o «5x cable» → 5 unidades de lo que sigue; «2,5*cable» → 2,5 (productos fraccionados). */
function splitMultiplier(text: string): { quantity: number; text: string } {
  const match = /^(\d{1,4}(?:[.,]\d{1,3})?)\s*[*xX]\s*(.*)$/.exec(text.trim());
  if (!match) return { quantity: 1, text: text.trim() };
  const quantity = Number(match[1].replace(',', '.'));
  return { quantity: quantity > 0 ? quantity : 1, text: match[2].trim() };
}

/** Estado de la conexión con el servidor: el navegador avisa si se cae la red y se consulta cada 30 s. */
function useConnection() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    let alive = true;
    const check = async () => {
      if (!navigator.onLine) return alive && setOnline(false);
      try {
        await api.get('/api/pos/settings');
        if (alive) setOnline(true);
      } catch (error) {
        // Un error HTTP (401, 500…) significa que el servidor respondió: hay conexión.
        if (alive) setOnline(error instanceof ApiError && error.status > 0);
      }
    };
    const goOffline = () => setOnline(false);
    const goOnline = () => void check();
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    const timer = setInterval(() => void check(), 30_000);
    return () => {
      alive = false;
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
      clearInterval(timer);
    };
  }, []);
  return online;
}

/** Barra inferior de atajos (D63); las teclas salen de la configuración (D79). */
const FKEYS: Array<[ShortcutAction | string, string]> = [
  ['help', 'ayuda'],
  ['search', 'buscar'],
  ['product', 'ficha'],
  ['hold', 'espera'],
  ['customer', 'cliente'],
  ['line_discount', 'descuento'],
  ['Enter', 'cantidad'],
  ['charge', 'cobrar'],
  ['return', 'devolución'],
  ['more', 'más'],
  ['Supr', 'borrar línea'],
];

/** Pantalla de venta de una sesión de caja abierta. */
/** La autorización del supervisor ya venció. */
const isExpired = (iso: string) => new Date(iso).getTime() <= Date.now();

export function Register({
  session,
  canVoid,
  canMargin,
  canPrice,
  canSupervise = false,
  onSessionClosed,
  onLogout,
}: {
  session: SessionReport['session'];
  canVoid: boolean;
  /** Permiso pos.margin: ve costo y margen estimado. */
  canMargin: boolean;
  /** Permiso pos.price: cambia precios sin supervisor. */
  canPrice: boolean;
  /** Permiso pos.supervise: aprueba pagos y diferencias de cierre sin pedir otra clave (D52). */
  canSupervise?: boolean;
  onSessionClosed: () => void;
  onLogout: () => void;
}) {
  const { toast, confirm } = useFeedback();
  // Agente de hardware de la caja (D62): ticketera, cajón y balanza.
  const hardware = useHardware();
  const hwReady = Boolean(hardware.device && hardware.alive);
  const settings = useApiQuery<PosSettings>(`/api/pos/settings?terminal_id=${session.terminal_id}`);
  // Atajos configurados (D79): la tecla de cada acción y cómo se muestra.
  const keys = withDefaults(settings.data?.shortcuts_effective);
  const kl = (action: ShortcutAction) => keyLabel(keys[action]);
  const keysRef = useRef(keys);
  useEffect(() => {
    keysRef.current = keys;
  });
  const online = useConnection();
  // Venta sin conexión (D61): catálogo guardado en el equipo y cola de ventas por enviar.
  const [offlineCatalog, setOfflineCatalog] = useState<OfflineCatalog | null>(() => loadCatalog(session.terminal_id));
  const [pending, setPending] = useState(() => loadQueue(session.id).length);
  useEffect(() => {
    if (!online) return;
    let alive = true;
    const refresh = () =>
      refreshCatalog(session.terminal_id)
        .then((catalog) => {
          // D79: con la cola vacía, lo usado sin conexión ya está en el servidor y en el catálogo nuevo.
          if (!loadQueue(session.id).length) clearUsed(session.terminal_id);
          if (alive) setOfflineCatalog(catalog);
        })
        .catch(() => undefined);
    void refresh();
    const timer = setInterval(() => void refresh(), 30 * 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [online, session.id, session.terminal_id]);
  // Al volver la conexión se envía la cola (y se reintenta cada minuto si el servidor no respondió).
  useEffect(() => {
    if (!online || !pending) return;
    const send = () =>
      void flushQueue(session.id).then((done) => {
        setPending(loadQueue(session.id).length);
        if (!done.length) return;
        const review = done.filter((d) => d.result.status === 'review').length;
        const failed = done.filter((d) => d.result.status === 'failed');
        const ok = done.length - failed.length;
        if (ok) toast(`${ok} venta${ok === 1 ? '' : 's'} sin conexión enviada${ok === 1 ? '' : 's'}${review ? ` · ${review} por revisar en el ERP` : ''}.`, 'success');
        for (const f of failed) {
          toast(`${f.sale.offline_number} no se pudo registrar: ${f.result.error ?? 'error'}. Queda en el ERP (Cajas → Ventas sin conexión).`, 'error');
        }
      });
    send();
    const timer = setInterval(send, 60_000);
    return () => clearInterval(timer);
  }, [online, pending, session.id, toast]);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CatalogProduct[]>([]);
  const [active, setActive] = useState(0);
  const [cart, setCart] = useState<CartLine[]>([]);
  // Copia sincrónica del carrito: dos lecturas seguidas del lector no deben pisarse.
  const cartRef = useRef<CartLine[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  // D64: la cantidad se cambia con doble clic en la línea (o Enter con el buscador vacío); nada más.
  const [qtyEdit, setQtyEdit] = useState<{ key: string; value: string } | null>(null);
  const [discEdit, setDiscEdit] = useState<{ key: string; value: string } | null>(null);
  const [weighing, setWeighing] = useState(false);
  const [customer, setCustomer] = useState<PosCustomer | null>(null);
  // Dirección elegida (D79): vale solo para el cliente con el que se eligió.
  const [address, setAddress] = useState<{ customerId: string; id: string } | null>(null);
  const saleAddress = address && customer && address.customerId === customer.id ? address.id : '';
  const sellersQuery = useApiQuery<Seller[]>('/api/pos/sellers');
  const sellers = sellersQuery.data ?? [];
  const [sellerId, setSellerId] = useState<string>('');
  const [discount, setDiscount] = useState(0);
  // Posventa y comercial (D60): cupón del cliente, vale de cambio por usar y combos vigentes.
  const [coupon, setCoupon] = useState<{ code: string; saving: number } | null>(null);
  const [couponText, setCouponText] = useState('');
  const [couponBusy, setCouponBusy] = useState(false);
  const [pendingVoucher, setPendingVoucher] = useState<string | null>(null);
  const combos = useApiQuery<PosCombo[]>('/api/pos/combos');
  const [priceLists, setPriceLists] = useState<PriceList[]>([]);
  const [priceListId, setPriceListId] = useState<string | null>(null);
  const [authorization, setAuthorization] = useState<Authorization | null>(null);
  // Precios cambiados en la caja ya no existen (D64); queda solo para ventas en espera antiguas.
  const [priceAuth] = useState<Authorization | null>(null);
  const [inactiveAuth, setInactiveAuth] = useState<Authorization | null>(null);
  // Venta bajo costo (D51): autorización y productos que el cobro marcó.
  const [belowCostAuth, setBelowCostAuth] = useState<Authorization | null>(null);
  const [belowCostIds, setBelowCostIds] = useState<string[]>([]);
  // Producto padre cuyas variantes se están mostrando en los resultados.
  const [variantOf, setVariantOf] = useState<CatalogProduct | null>(null);
  // Ventas en espera de la sucursal (servidor, D53) y la que se retomó en esta caja.
  const [held, setHeld] = useState<ServerHeldSale[]>([]);
  const [heldId, setHeldId] = useState<string | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  // Cotización que se está cobrando. El vendedor es siempre quien cobra (D64).
  const [quoteSale, setQuoteSale] = useState<{ id: string; number: string } | null>(null);
  // Cupón: detrás de un enlace bajo el total.
  const [showPricing, setShowPricing] = useState(false);
  const [charging, setCharging] = useState(false);
  // Clave de idempotencia del cobro en curso: se conserva mientras la venta no cambie,
  // para que un reintento tras un error de red no duplique una venta ya registrada.
  const [chargeKey, setChargeKey] = useState<string | null>(null);
  // Servicio técnico (D91): equipo nuevo que se registra al cobrar, con las líneas que lo pagan.
  const [repairDraft, setRepairDraft] = useState<{ lineKeys: string[]; data: IntakeData } | null>(null);
  // La venta se cobró pero el equipo no se pudo registrar: se reintenta con la misma venta.
  const [repairRetry, setRepairRetry] = useState<{ saleId: string; saleNumber: string; productIds: string[]; data: IntakeData; error: string } | null>(null);
  // Orden recién creada: se abre (etiqueta y comprobante) al cerrar el ticket de la venta.
  const repairReady = useRef<string | null>(null);

  // Turno: dura desde la apertura hasta shift_ends_at; al vencer, la caja no cobra y pide cerrar.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const shiftEnds = session.shift_ends_at ? new Date(session.shift_ends_at).getTime() : null;
  const minutesLeft = shiftEnds === null ? null : Math.floor((shiftEnds - now) / 60_000);
  const shiftExpired = minutesLeft !== null && minutesLeft <= 0;
  const shiftLabel =
    minutesLeft === null ? null : shiftExpired ? 'Turno terminado' : `Turno: ${Math.floor(minutesLeft / 60)} h ${String(minutesLeft % 60).padStart(2, '0')} min`;

  // Motor de precios (D50): el precio de cada línea depende del cliente, la lista elegida, la cantidad y las promociones.
  const priceContext = `${customer?.id ?? ''}|${priceListId ?? ''}`;
  const [quotes, setQuotes] = useState<Record<string, PriceQuote>>({});
  // El motor cotiza por unidad base: una caja de 24 se pide como 24 unidades (D54).
  const priced = cart.map((line) => ({ ...line, quote: quotes[`${priceContext}|${line.product.id}|${baseQty(line)}`] }));
  const missingQuotes = [...new Set(priced.filter((l) => !l.quote).map((l) => `${l.product.id}|${baseQty(l)}`))].sort().join(',');
  useEffect(() => {
    if (!missingQuotes) return;
    const controller = new AbortController();
    const context = priceContext;
    const items = missingQuotes.split(',').map((pair) => {
      const [product_id, quantity] = pair.split('|');
      return { product_id, quantity: Number(quantity) };
    });
    const timer = setTimeout(() => {
      posApi
        .prices({ customer_id: context.split('|')[0] || null, price_list_id: context.split('|')[1] || null, items }, controller.signal)
        .then((result) =>
          setQuotes((current) => {
            const next = { ...current };
            items.forEach((item, i) => {
              if (result[i]) next[`${context}|${item.product_id}|${item.quantity}`] = result[i];
            });
            return next;
          }),
        )
        .catch(() => undefined);
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [missingQuotes, priceContext]);

  const cashierLimit = settings.data?.my_discount_limit ?? settings.data?.cashier_max_discount_percent ?? null;
  const finalConsumerLimit = settings.data?.final_consumer_max_amount ?? null;
  const totals = estimateCart(priced, discount);
  const units = cart.reduce((sum, line) => sum + line.quantity, 0);
  const hints = comboHints(combos.data ?? [], cart.map((l) => ({ productId: l.product.id, quantity: baseQty(l) })));
  const overFinalConsumer = !customer && finalConsumerLimit !== null && totals.total > finalConsumerLimit;
  const catalogAge = offlineCatalog ? catalogAgeHours(offlineCatalog) : null;
  const offlineBlock =
    settings.data && settings.data.offline_enabled === false ? 'la venta sin conexión está desactivada'
    : !offlineCatalog ? 'esta caja no tiene el catálogo guardado'
    : (catalogAge ?? 0) > (settings.data?.offline_catalog_hours ?? 24) ? `el catálogo guardado tiene ${formatNumber(Math.floor(catalogAge ?? 0))} h, demasiado viejo`
    : null;
  const selectedLine = priced.find((l) => l.key === selected) ?? null;
  // Margen estimado con el costo promedio del stock; el exacto (lotes FEFO) sale al cobrar.
  const knownCost = cart.every((l) => l.product.unit_cost !== undefined);
  const cost = cents(cart.reduce((sum, l) => sum + (l.product.unit_cost ?? 0) * baseQty(l), 0));
  const netSales = cents(totals.subtotal - totals.discount);
  const marginPct = netSales > 0 ? Math.round(((netSales - cost) / netSales) * 1000) / 10 : null;

  const focusSearch = () => requestAnimationFrame(() => searchRef.current?.focus());

  // Pantalla del cliente (D58): la caja publica lo que el cliente puede ver; nunca costos, márgenes ni notas.
  // El avance se guarda con la clave del cobro: al abrir otro cobro, el anterior no cuenta.
  const { preferences } = useTheme();
  const photoUrls = useDisplayPhotoCache(cart.map((l) => l.product.photo_id));
  const [payProgress, setPayProgress] = useState<{ key: string; paid: number; remaining: number; change: number } | null>(null);
  const [displayDone, setDisplayDone] = useState<DisplayState | null>(null);
  useEffect(() => {
    if (!displayDone) return;
    const timer = window.setTimeout(() => setDisplayDone(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [displayDone]);
  const displayHeader: DisplayHeader = {
    company: session.company_name ?? '',
    branch: session.branch_name,
    terminal: session.terminal_code,
    message: settings.data?.display_message ?? '',
    logo: preferences.logoDataUrl || undefined,
    brandColor: preferences.brandColor || undefined,
    actionColor: preferences.actionColor || undefined,
    combos: (combos.data ?? [])
      .filter((c) => c.is_active)
      .slice(0, 6)
      .map((c) => ({
        id: c.id,
        name: c.name,
        price: c.price,
        items: c.items.map((i) => `${i.quantity > 1 ? `${i.quantity}× ` : ''}${i.name}`),
      })),
  };
  const savings = cents(
    priced.reduce((sum, line) => {
      const list = line.quote && !line.presentation ? Math.max(line.quote.base_price, linePrice(line)) : linePrice(line);
      return sum + list * line.quantity - lineNet(line);
    }, 0) + totals.discount,
  );
  const displayLines = priced.map((line) => {
    const unit = unitLabel(line);
    return {
      key: line.key,
      name: line.product.name,
      quantity: `${formatNumber(line.quantity)}${unit ? ` ${unit}` : ''}`,
      unit_price: linePrice(line),
      total: lineNet(line),
      tag: line.discount > 0 ? `−${formatNumber(Math.round(line.discount * 100) / 100)} %` : line.quote?.is_promotion ? line.quote.source : undefined,
      photo: line.product.photo_id ? (photoUrls[line.product.photo_id] ?? null) : null,
    };
  });
  const activeSeller = sellerId ? sellers.find((s) => s.user_id === sellerId)?.full_name ?? session.cashier_name : session.cashier_name;
  const displayState: DisplayState =
    modal?.kind === 'payment'
      ? {
          mode: 'payment',
          lines: displayLines,
          units,
          customer: customer?.name ?? null,
          total: modal.preview.total_amount,
          paid: payProgress?.key === modal.key ? payProgress.paid : 0,
          remaining: payProgress?.key === modal.key ? payProgress.remaining : modal.preview.total_amount,
          change: payProgress?.key === modal.key ? payProgress.change : 0,
        }
      : cart.length > 0
        ? {
            mode: 'cart',
            lines: displayLines,
            last: selected ?? cart[cart.length - 1]?.key ?? null,
            units,
            subtotal: totals.subtotal,
            discount: totals.discount,
            tax: totals.tax,
            total: totals.total,
            savings: savings > 0.004 ? savings : 0,
            customer: customer?.name ?? null,
            seller: activeSeller ?? null,
            coupon: coupon?.code ?? null,
            combos: hints.ready.map((c) => c.name),
          }
        : displayDone ?? { mode: 'idle' };
  useDisplayPublisher(session.terminal_id, displayHeader, displayState);

  // Listas que el cajero puede forzar a mano; por defecto el motor elige solo («Automático»).
  useEffect(() => {
    let cancelled = false;
    posApi
      .priceLists(customer?.id ?? null)
      .then((lists) => {
        if (cancelled) return;
        setPriceLists(lists);
        setPriceListId((current) => (current && lists.some((l) => l.id === current) ? current : null));
      })
      .catch(() => !cancelled && setPriceLists([]));
    return () => {
      cancelled = true;
    };
  }, [customer?.id]);


  async function refreshHeld() {
    try {
      setHeld(await posApi.heldSales());
    } catch {
      /* sin conexión: se reintenta al abrir la lista */
    }
  }

  useEffect(() => {
    let alive = true;
    (async () => {
      // Migración única de las ventas aparcadas en el navegador.
      for (const { key, sales } of legacyHeld()) {
        let pending = false;
        for (const sale of sales) {
          if (!sale?.cart?.length) continue;
          try {
            await posApi.hold({
              cart: storableCart(sale.cart),
              items: heldItems(sale.cart),
              customer_id: sale.customer?.id ?? null,
              discount: sale.discount ?? 0,
              price_list_id: sale.price_list_id ?? null,
              notes: `${sale.label ?? 'Venta en espera'} (pasada desde el navegador)`,
              estimated_total: estimateCart(sale.cart, sale.discount ?? 0).total,
            });
          } catch {
            pending = true;
          }
        }
        if (!pending) window.localStorage.removeItem(key);
      }
      if (!alive) return;
      try {
        const list = await posApi.heldSales();
        if (alive) setHeld(list);
      } catch {
        /* se reintenta al abrir la lista */
      }
    })();
    const timer = window.setInterval(() => void posApi.heldSales().then((list) => alive && setHeld(list)).catch(() => undefined), 60_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [session.id]);

  function invalidateCharge() {
    setChargeKey(null);
  }

  function changeCart(next: (current: CartLine[]) => CartLine[]) {
    const updated = next(cartRef.current);
    cartRef.current = updated;
    setCart(updated);
    setBelowCostIds([]);
    invalidateCharge();
  }

  function resetSale() {
    changeCart(() => []);
    setSelected(null);
    setCustomer(null);
    setSellerId('');
    setDiscount(0);
    setPriceListId(null);
    setAuthorization(null);
    setInactiveAuth(null);
    setBelowCostAuth(null);
    setChargeKey(null);
    setHeldId(null);
    setQuoteSale(null);
    setCoupon(null);
    setCouponText('');
    setRepairDraft(null);
  }

  /** Valida el cupón con la vista previa (el backend dice si aplica y cuánto descuenta). */
  async function applyCoupon() {
    const code = couponText.trim().toUpperCase();
    if (!code || !cart.length) return;
    setCouponBusy(true);
    try {
      const preview = await posApi.preview({ ...buildDraft(), coupon_code: code });
      const promo = (preview.promotions ?? []).find((p) => p.kind === 'coupon');
      setCoupon({ code, saving: promo?.amount ?? 0 });
      setCouponText('');
      invalidateCharge();
      toast(`Cupón ${code} aplicado${promo ? ` · ahorra ${formatMoney(promo.amount)}` : ''}.`, 'success');
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo validar el cupón.', 'error');
    } finally {
      setCouponBusy(false);
    }
  }

  function clearSearch() {
    setQuery('');
    setResults([]);
    setVariantOf(null);
    focusSearch();
  }

  /** Producto con variantes: los resultados pasan a ser sus variantes para elegir una. */
  async function pickVariant(product: CatalogProduct) {
    try {
      const variants = !online && offlineCatalog ? offlineVariants(offlineCatalog, product.id) : await posApi.variants(product.id);
      if (!variants.length) return toast(`${product.name} no tiene variantes activas.`, 'error');
      setVariantOf(product);
      setResults(variants);
      setActive(0);
      setQuery('');
      focusSearch();
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudieron cargar las variantes.', 'error');
    }
  }

  /** Unidad escaneada por su serie o IMEI: va a la línea del producto (una serie por unidad). */
  function addSerialUnit(product: CatalogProduct, serial: string) {
    const lines = cartRef.current;
    if (lines.some((l) => l.serials?.some((s) => s.toLowerCase() === serial.toLowerCase()))) {
      toast(`La serie ${serial} ya está en la venta.`, 'error');
      return clearSearch();
    }
    const line = lines.find((l) => l.product.id === product.id && (l.serials?.length ?? 0) < l.quantity) ?? lines.find((l) => l.product.id === product.id && l.price === undefined && !l.note);
    if (line) {
      const serials = [...(line.serials ?? []), serial];
      changeCart((current) => current.map((l) => (l.key === line.key ? { ...l, serials, quantity: Math.max(l.quantity, serials.length) } : l)));
      setSelected(line.key);
    } else {
      const key = newKey();
      changeCart((current) => [...current, { key, product: { ...product, serial: null }, quantity: 1, discount: 0, serials: [serial] }]);
      setSelected(key);
    }
    clearSearch();
  }

  /** Serie escrita o escaneada en el panel de la línea: se confirma que esté en stock en la sucursal. */
  async function addSerialToLine(key: string, raw: string): Promise<string | null> {
    const serial = raw.trim();
    const line = cartRef.current.find((l) => l.key === key);
    if (!serial || !line) return null;
    if (cartRef.current.some((l) => l.serials?.some((s) => s.toLowerCase() === serial.toLowerCase()))) return `La serie ${serial} ya está en la venta.`;
    // Sin conexión (D79): solo las series guardadas en la caja que no se vendieron sin conexión.
    if (!online) {
      if (!offlineCatalog?.offline_serials) return 'Sin conexión, los productos con serie se venden cuando vuelva.';
      const found = findOfflineSerial(offlineCatalog, session.terminal_id, line.product.id, serial);
      if (!found) return `La serie ${serial} no está guardada en esta caja para ${line.product.name} (o ya se vendió sin conexión).`;
      const serials = [...(line.serials ?? []), found];
      changeCart((current) => current.map((l) => (l.key === key ? { ...l, serials, quantity: Math.max(l.quantity, serials.length) } : l)));
      return null;
    }
    try {
      const match = (await posApi.catalog(serial)).find((p) => p.id === line.product.id && p.serial);
      if (!match?.serial) return `La serie ${serial} no está disponible en esta sucursal para ${line.product.name}.`;
      const serials = [...(line.serials ?? []), match.serial];
      changeCart((current) => current.map((l) => (l.key === key ? { ...l, serials, quantity: Math.max(l.quantity, serials.length) } : l)));
      return null;
    } catch (error) {
      return error instanceof ApiError ? error.message : 'No se pudo revisar la serie.';
    }
  }

  /** Aviso de stock: con «vender sin stock» activo solo informa que quedará pendiente. */
  function stockWarning(name: string, needed: number, available: number, unit: string) {
    if (needed <= available) return false;
    const missing = formatNumber(Math.round((needed - available) * 1000) / 1000);
    if (settings.data?.allow_negative_stock) toast(`${name}: faltan ${missing} ${unit || 'u.'}; se venderá sin stock y bodega lo regulariza.`);
    else toast(`${name}: ${available > 0 ? `solo hay ${formatNumber(available)} ${unit || 'disponibles'}` : 'agotado en esta sucursal'}.`, 'error');
    return true;
  }

  /**
   * Suma al carrito: si el producto ya está (misma presentación, sin precio ni nota propios) sube la cantidad.
   * D54: el código de una presentación (caja, paquete) agrega esa presentación; la etiqueta de balanza trae el peso.
   */
  function addProduct(product: CatalogProduct, quantity = 1) {
    if ((product.variant_count ?? 0) > 0) return void pickVariant(product);
    setVariantOf(null);
    if (product.serial) return addSerialUnit(product, product.serial);
    const presentation = product.presentation_id ? product.presentations?.find((p) => p.id === product.presentation_id) : undefined;
    if (product.scale_quantity) quantity = product.scale_quantity;
    if (!product.allows_decimals && !product.scale_quantity && !Number.isInteger(quantity)) quantity = Math.max(1, Math.round(quantity));
    const existing = cartRef.current.find(
      (l) => l.product.id === product.id && l.presentation?.id === presentation?.id && !l.warehouse && !l.fromQuote && l.price === undefined && !l.note,
    );
    const key = existing?.key ?? newKey();
    const total = Math.round(((existing?.quantity ?? 0) + quantity) * 1000) / 1000;
    changeCart((current) =>
      existing ? current.map((l) => (l.key === key ? { ...l, quantity: total } : l)) : [...current, { key, product, quantity, discount: 0, presentation }],
    );
    setSelected(key);
    const unit = product.measure_unit && product.measure_unit !== 'u' ? product.measure_unit : '';
    if (stockWarning(product.name, baseQty({ quantity: total, presentation }), product.available, unit)) {
      /* avisado */
    } else if (product.is_active === false) toast(`${product.name} está inactivo: al cobrar se pedirá la clave de un supervisor.`);
    setQuery('');
    setResults([]);
    if (product.needs_serial) {
      // Se vende escaneando la serie o IMEI de cada unidad.
      setModal({ kind: 'serials', key });
    } else {
      focusSearch();
    }
  }

  function updateLine(key: string, patch: Partial<CartLine>) {
    const line = cartRef.current.find((l) => l.key === key);
    if (!line) return;
    if (patch.quantity !== undefined && patch.quantity <= 0) return removeLine(key);
    // Bajar la cantidad de una línea con series quita las últimas escaneadas.
    if (patch.quantity !== undefined && line.serials && line.serials.length > patch.quantity) patch = { ...patch, serials: line.serials.slice(0, patch.quantity) };
    const next = { ...line, ...patch };
    if ((patch.quantity !== undefined || 'presentation' in patch || 'warehouse' in patch) && baseQty(next) > baseQty(line) - 1e-9) {
      stockWarning(line.product.name, baseQty(next), lineAvailable(next), next.product.measure_unit && next.product.measure_unit !== 'u' ? next.product.measure_unit : '');
    }
    // Si cambia la cantidad o el precio, un descuento escrito en $ queda como su % (ya no es el mismo valor).
    if ((patch.quantity !== undefined || 'price' in patch) && line.discountAmount && !('discountAmount' in patch)) patch = { ...patch, discountAmount: undefined };
    changeCart((current) => current.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function removeLine(key: string) {
    const index = cartRef.current.findIndex((l) => l.key === key);
    const rest = cartRef.current.filter((l) => l.key !== key);
    changeCart(() => rest);
    setSelected(rest[Math.min(index, rest.length - 1)]?.key ?? null);
    focusSearch();
  }

  function duplicateLine(key: string) {
    const index = cartRef.current.findIndex((l) => l.key === key);
    if (index < 0) return;
    const copy = { ...cartRef.current[index], key: newKey(), serials: undefined };
    changeCart((current) => [...current.slice(0, index + 1), copy, ...current.slice(index + 1)]);
    setSelected(copy.key);
  }

  function moveSelection(step: number) {
    const lines = cartRef.current;
    if (!lines.length) return;
    const index = lines.findIndex((l) => l.key === selected);
    const next = index < 0 ? (step > 0 ? 0 : lines.length - 1) : Math.min(Math.max(index + step, 0), lines.length - 1);
    setSelected(lines[next].key);
  }

  /** Abre la edición de descuento (%) de una línea (doble clic en % Des. o F8). */
  function startDiscEdit(key: string) {
    const line = cartRef.current.find((l) => l.key === key);
    if (!line) return;
    setSelected(key);
    setQtyEdit(null);
    setDiscEdit({ key, value: line.discount ? String(line.discount) : '' });
  }

  /** Guarda el descuento (%) de la línea; al cobrar el backend valida límite o supervisor. */
  function commitDisc() {
    if (!discEdit) return;
    const line = cartRef.current.find((l) => l.key === discEdit.key);
    const raw = discEdit.value.trim().replace(',', '.');
    setDiscEdit(null);
    focusSearch();
    if (!line) return;
    const n = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100) return toast('El descuento debe estar entre 0 y 100 %.', 'error');
    const rounded = Math.round(n * 100) / 100;
    if (rounded !== line.discount) updateLine(line.key, { discount: rounded, discountAmount: undefined });
  }

  /** Abre la edición de cantidad de una línea (doble clic o Enter con el buscador vacío). */
  function startQtyEdit(key: string) {
    const line = cartRef.current.find((l) => l.key === key);
    if (!line) return;
    setSelected(key);
    setQtyEdit({ key, value: String(line.quantity) });
  }

  /** Guarda la cantidad escrita; con decimales solo si el producto se vende fraccionado. */
  function commitQty() {
    if (!qtyEdit) return;
    const line = cartRef.current.find((l) => l.key === qtyEdit.key);
    setQtyEdit(null);
    focusSearch();
    if (!line) return;
    const n = Number(qtyEdit.value.trim().replace(',', '.'));
    const decimals = Boolean(line.product.allows_decimals) && !line.presentation;
    if (!Number.isFinite(n) || n <= 0) return toast('La cantidad debe ser mayor a cero.', 'error');
    if (decimals ? Math.round(n * 1000) !== n * 1000 : !Number.isInteger(n)) {
      return toast(decimals ? 'La cantidad admite hasta 3 decimales.' : 'La cantidad debe ser un número entero.', 'error');
    }
    if (n !== line.quantity) updateLine(line.key, { quantity: n });
  }

  async function weigh(line: CartLine) {
    setWeighing(true);
    try {
      const w = await readWeight(line.product.measure_unit ?? 'kg');
      if (w.quantity <= 0) toast('La balanza marca cero: pon el producto y vuelve a pesar.', 'error');
      else {
        setQtyEdit({ key: line.key, value: String(w.quantity) });
        if (!w.stable) toast('El peso no estaba estable: revisa la cantidad.', 'error');
      }
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setWeighing(false);
    }
  }

  async function runSearch(text: string, fromEnter: boolean) {
    const { quantity, text: code } = splitMultiplier(text);
    if (!code) return;
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    try {
      const found = !online && offlineCatalog ? searchOffline(offlineCatalog, code) : await posApi.catalog(code, controller.signal);
      // Lector de código de barras: escribe el código y envía Enter. Si hay una coincidencia exacta, se agrega directo.
      if (fromEnter && found[0]?.exact_match) {
        addProduct(found[0], quantity);
        return;
      }
      if (fromEnter && found.length === 0) toast(`No existe un producto con «${code}».`, 'error');
      setResults(found);
      setActive(0);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      toast(error instanceof ApiError ? error.message : 'No se pudo buscar el producto.', 'error');
    }
  }

  function onQueryChange(value: string) {
    setQuery(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    if (splitMultiplier(value).text.length < 2) {
      setResults([]);
      return;
    }
    searchTimer.current = setTimeout(() => void runSearch(value, false), 250);
  }

  function onSearchKey(event: React.KeyboardEvent<HTMLInputElement>) {
    const empty = query.trim() === '';
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      if (results.length) setActive((i) => Math.min(Math.max(i + step, 0), results.length - 1));
      else moveSelection(step);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (searchTimer.current) clearTimeout(searchTimer.current);
      if (results[active] && !results[0]?.exact_match) addProduct(results[active], splitMultiplier(query).quantity);
      else if (!empty) void runSearch(query, true);
      // D64: con el buscador vacío, Enter cambia la cantidad de la línea elegida.
      else if (selectedLine) startQtyEdit(selectedLine.key);
    } else if (event.key === 'Escape') {
      setResults([]);
      setQuery('');
      setVariantOf(null);
    } else if (empty && selectedLine && (event.key === '+' || event.key === '-')) {
      // Con el buscador vacío, + y − cambian la cantidad de la línea elegida.
      event.preventDefault();
      updateLine(selectedLine.key, { quantity: selectedLine.quantity + (event.key === '+' ? 1 : -1) });
    } else if (empty && selectedLine && event.key === 'Delete') {
      event.preventDefault();
      removeLine(selectedLine.key);
    }
  }

  type Overrides = { customer?: PosCustomer | null; authorization?: Authorization | null; inactive?: Authorization; belowCost?: Authorization };
  function buildDraft(overrides: Overrides = {}): SaleDraft {
    const buyer = overrides.customer !== undefined ? overrides.customer : customer;
    const auth = overrides.authorization !== undefined ? overrides.authorization : authorization;
    return {
      items: cart.map((line) => ({
        product_id: line.product.id,
        quantity: line.quantity,
        discount: line.discount,
        ...(line.price !== undefined ? { unit_price: line.price } : {}),
        ...(line.note ? { note: line.note } : {}),
        ...(line.serials?.length ? { serials: line.serials } : {}),
        ...(line.presentation ? { presentation_id: line.presentation.id } : {}),
        ...(line.warehouse ? { warehouse_id: line.warehouse.id } : {}),
        ...(line.repair ? { repair_order_id: line.repair.order_id, ...(line.repair.amount ? { repair_amount: line.repair.amount } : {}) } : {}),
      })),
      customer_id: buyer?.id ?? null,
      ...(saleAddress && buyer?.id === customer?.id ? { customer_address_id: saleAddress } : {}),
      ...(sellerId ? { seller_id: sellerId } : {}),
      discount,
      price_list_id: priceListId,
      ...(quoteSale ? { quote_id: quoteSale.id } : {}),
      ...(heldId ? { held_sale_id: heldId } : {}),
      ...(coupon ? { coupon_code: coupon.code } : {}),
      ...(auth ? { authorization_id: auth.authorization_id } : {}),
      ...(priceAuth && cart.some((l) => l.price !== undefined) ? { price_authorization_id: priceAuth.authorization_id } : {}),
      ...(overrides.inactive ?? inactiveAuth ? { inactive_authorization_id: (overrides.inactive ?? inactiveAuth)!.authorization_id } : {}),
      ...(overrides.belowCost ?? belowCostAuth ? { below_cost_authorization_id: (overrides.belowCost ?? belowCostAuth)!.authorization_id } : {}),
    };
  }

  /**
   * Cobro: pide al backend el total exacto y las reglas que aplican.
   *  - Más del límite de consumidor final → pide identificar al cliente.
   *  - Descuento sobre el límite del cajero → pide la clave de un supervisor.
   */
  async function charge(overrides: Overrides = {}) {
    if (!cart.length || charging) return;
    const missing = cart.find((l) => l.product.needs_serial && (l.serials?.length ?? 0) !== l.quantity);
    if (missing) {
      setSelected(missing.key);
      setModal({ kind: 'serials', key: missing.key });
      toast(`${missing.product.name}: escanea la serie o IMEI de cada unidad (${missing.serials?.length ?? 0} de ${missing.quantity}).`, 'error');
      return;
    }
    if (shiftExpired) {
      toast('Tu turno terminó: cierra la caja. El siguiente turno abre una caja nueva.', 'error');
      setModal({ kind: 'close' });
      return;
    }
    if (!online) return chargeOffline();
    setCharging(true);
    try {
      const draft = buildDraft(overrides);
      const preview = await posApi.preview(draft);
      if (preview.requires_customer) {
        setModal({
          kind: 'customer',
          thenCharge: true,
          notice: `Venta de ${formatMoney(preview.total_amount)}: supera ${formatMoney(preview.final_consumer_max_amount)}, el límite para consumidor final. Identifica al cliente.`,
        });
        return;
      }
      if (preview.requires_inactive_authorization && !(overrides.inactive ?? inactiveAuth)) {
        setModal({ kind: 'inactive', names: cart.filter((l) => l.product.is_active === false).map((l) => l.product.name) });
        return;
      }
      setBelowCostIds((preview.below_cost ?? []).map((b) => b.product_id));
      if (preview.requires_below_cost_authorization && !(overrides.belowCost ?? belowCostAuth)) {
        setModal({ kind: 'belowCost', names: (preview.below_cost ?? []).map((b) => b.name) });
        return;
      }
      if (preview.requires_price_authorization && !priceAuth) {
        toast('Cambiaste un precio: autoriza el cambio con la clave de un supervisor (F6 en la línea).', 'error');
        return;
      }
      if (preview.shortages?.length) {
        const list = preview.shortages.map((s) => `${s.name}: ${formatNumber(s.quantity)}`).join(' · ');
        const ok = await confirm({
          title: 'Venta sin stock',
          message: `No hay stock suficiente de: ${list}. Se vende igual y queda pendiente para que bodega lo regularice cuando llegue la mercadería.`,
          confirmLabel: 'Vender igual',
          cancelLabel: 'Revisar',
        });
        if (!ok) return;
      }
      const auth = overrides.authorization !== undefined ? overrides.authorization : authorization;
      const authValid = auth && auth.max_percent >= preview.effective_discount && !isExpired(auth.expires_at);
      if (preview.requires_authorization && !authValid) {
        setModal({ kind: 'supervisor', percent: preview.effective_discount, limit: preview.cashier_max_discount_percent });
        return;
      }
      const key = chargeKey ?? crypto.randomUUID();
      setChargeKey(key);
      setModal({ kind: 'payment', preview, draft, key });
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo calcular el total.', 'error');
    } finally {
      setCharging(false);
    }
  }

  /** Sin conexión (D61): solo lo que la caja puede validar sola; lo demás espera a la conexión. */
  function chargeOffline() {
    const s = settings.data;
    if (offlineBlock) return toast(`Sin conexión: ${offlineBlock}`, 'error');
    const worst = Math.max(0, ...cart.map((l) => l.discount));
    const effective = Math.round(100 * (1 - (1 - worst / 100) * (1 - discount / 100)) * 100) / 100;
    const problem =
      cart.some((l) => l.product.needs_serial) && !offlineCatalog?.offline_serials ? 'los productos con serie se venden con conexión.'
      : cart.some((l) => l.product.needs_serial && (l.serials?.length ?? 0) !== l.quantity) ? 'escanea la serie de cada unidad de los productos con serie.'
      : quoteSale || heldId ? 'las cotizaciones y las ventas en espera se cobran con conexión.'
      : coupon ? 'quita el cupón: se valida con conexión.'
      : cart.some((l) => l.warehouse) ? 'vender desde otra bodega necesita conexión.'
      : cart.some((l) => l.price !== undefined) && !canPrice ? 'cambiaste un precio y sin conexión no hay clave de supervisor.'
      : effective > (cashierLimit ?? 0) + 1e-9 ? `el descuento (${formatNumber(effective)} %) pasa tu límite y sin conexión no hay clave de supervisor.`
      : s?.offline_max_amount && totals.total > s.offline_max_amount ? `el tope por venta sin conexión es ${formatMoney(s.offline_max_amount)}.`
      : overFinalConsumer ? `más de ${formatMoney(finalConsumerLimit ?? 0)} a consumidor final: identificar al cliente necesita conexión.`
      : null;
    if (problem) return toast(`Sin conexión: ${problem}`, 'error');
    setModal({ kind: 'offlinePay', total: totals.total });
  }

  function onOfflinePaid(payments: PaymentInput[], ticketPayments: ProvisionalTicket['payments'], change: number, extras?: OfflineExtras) {
    const base = buildDraft();
    // Crédito sin conexión (D79): el cliente del crédito queda como cliente de la venta.
    const draft = extras?.credit_customer
      ? { ...base, customer_id: extras.credit_customer.id, ...(extras.credit_customer.id !== customer?.id ? { customer_address_id: undefined } : {}) }
      : base;
    const sale: QueuedSale = {
      client_id: crypto.randomUUID(),
      session_id: session.id,
      offline_number: nextOfflineNumber(session.terminal_id, session.terminal_code),
      sold_at: new Date().toISOString(),
      charged_total: totals.total,
      sale: {
        ...draft,
        // Precio que vio el cliente en cada línea: el servidor lo respeta y anota si cambió.
        items: draft.items.map((item, i) => ({ ...item, unit_price: cents(linePrice(priced[i])) })),
        payments,
        ...(extras?.credit_amount ? { credit_amount: extras.credit_amount } : {}),
      },
      ticket: {
        lines: priced.map((l) => ({ name: l.product.name, quantity: l.quantity, unit: unitLabel(l), unit_price: linePrice(l), discount: l.discount, total: lineNet(l) })),
        subtotal: totals.subtotal,
        discount: totals.discount,
        tax: totals.tax,
        total: totals.total,
        payments: ticketPayments,
        change,
        customer_name: extras?.credit_customer?.name ?? customer?.name ?? null,
        cashier_name: session.cashier_name,
        terminal_code: session.terminal_code,
      },
    };
    try {
      enqueue(sale);
    } catch (error) {
      toast(error instanceof Error ? error.message : 'No se pudo guardar la venta.', 'error');
      return;
    }
    // Lo usado queda bloqueado en esta caja hasta que el servidor lo confirme (D79).
    markUsed(session.terminal_id, {
      vouchers: extras?.voucher ? { [extras.voucher.id]: extras.voucher.amount } : {},
      credit: extras?.credit_customer ? { [extras.credit_customer.id]: extras.credit_amount } : {},
      serials: cart.flatMap((l) => l.serials ?? []),
    });
    setPending(loadQueue(session.id).length);
    setDisplayDone({ mode: 'done', sale_number: sale.offline_number, total: totals.total, change });
    resetSale();
    setModal({ kind: 'offlineTicket', sale });
  }

  /** Registra el equipo nuevo con la venta recién cobrada (D91). */
  async function registerRepair(saleId: string, saleNumber: string, productIds: string[], data: IntakeData) {
    try {
      const order = await api.post<RepairDetail>('/api/pos/repairs', { ...data, sale_id: saleId, product_ids: productIds });
      setRepairRetry(null);
      setModal((m) => {
        if (!m) return { kind: 'repairs', orderId: order.id, autoPrint: true };
        repairReady.current = order.id;
        return m;
      });
    } catch (error) {
      setRepairRetry({ saleId, saleNumber, productIds, data, error: error instanceof ApiError ? error.message : 'No se pudo registrar el equipo.' });
    }
  }

  function onPaid(result: SaleResult) {
    setPendingVoucher(null);
    if (repairDraft) {
      const productIds = [...new Set(cart.filter((l) => repairDraft.lineKeys.includes(l.key)).map((l) => l.product.id))];
      if (productIds.length) void registerRepair(result.sale_id, result.sale_number, productIds, repairDraft.data);
    }
    setDisplayDone({
      mode: 'done',
      sale_number: result.sale_number,
      total: result.total_amount,
      change: result.change_given,
      customer: customer?.name ?? null,
    });
    resetSale();
    setModal({ kind: 'ticket', saleId: result.sale_id });
    toast(`Venta ${result.sale_number} registrada${result.change_given > 0 ? ` · vuelto ${formatMoney(result.change_given)}` : ''}.`, 'success');
  }

  /** Deja la venta en espera en el servidor (con observaciones); si era una retomada, conserva su número. */
  async function holdSale(notes: string) {
    if (!cart.length) return;
    const saved = await posApi.hold({
      ...(heldId ? { id: heldId } : {}),
      cart: storableCart(cart),
      items: heldItems(cart),
      customer_id: customer?.id ?? null,
      discount,
      price_list_id: priceListId,
      notes: notes.trim() || undefined,
      estimated_total: totals.total,
    });
    resetSale();
    setModal(null);
    void refreshHeld();
    toast(`Venta en espera ${saved.hold_number}${saved.reserves_stock ? ' · mercadería apartada' : ''}.`, 'success');
    focusSearch();
  }

  async function resumeSale(sale: ServerHeldSale) {
    if (cart.length) {
      toast('Cobra o deja en espera la venta actual antes de retomar otra.', 'error');
      return;
    }
    let taken: ServerHeldSale;
    try {
      taken = await posApi.resumeHeld(sale.id);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409 || !/Confirma/.test(error.message)) {
        toast(error instanceof ApiError ? error.message : 'No se pudo retomar la venta.', 'error');
        void refreshHeld();
        return;
      }
      if (!(await confirm({ title: 'Venta en atención', message: error.message, confirmLabel: 'Tomarla yo', cancelLabel: 'Dejarla' }))) return;
      try {
        taken = await posApi.resumeHeld(sale.id, true);
      } catch (again) {
        toast(again instanceof ApiError ? again.message : 'No se pudo retomar la venta.', 'error');
        return;
      }
    }
    // Las líneas guardadas antes de la pantalla nueva pueden no traer key.
    const lines = (taken.cart as CartLine[]).map((line) => ({ ...line, key: line.key ?? newKey(), discount: line.discount ?? 0 }));
    changeCart(() => lines);
    setSelected(lines[lines.length - 1]?.key ?? null);
    let buyer: PosCustomer | null = null;
    if (taken.customer_id) {
      buyer = { id: taken.customer_id, name: taken.customer_name ?? 'Cliente', identification_number: taken.customer_identification, customer_type: null };
      try {
        const found = await posApi.customers(taken.customer_identification ?? taken.customer_name ?? '');
        buyer = found.find((c) => c.id === taken.customer_id) ?? buyer;
      } catch {
        /* se queda con los datos guardados */
      }
    }
    setCustomer(buyer);
    setDiscount(taken.discount);
    setPriceListId(taken.price_list_id);
    setAuthorization(null);
    setInactiveAuth(null);
    setBelowCostAuth(null);
    setChargeKey(null);
    setHeldId(taken.id);
    setModal(null);
    void refreshHeld();
    toast(`Retomaste ${taken.hold_number}${taken.notes ? ` · ${taken.notes}` : ''}.`, 'info');
    focusSearch();
  }

  /** Carga una cotización vigente en el carrito con sus precios y descuentos (D55). */
  function loadQuote(q: QuoteForSale) {
    if (cartRef.current.length) {
      toast('Cobra o deja en espera la venta actual antes de cargar una cotización.', 'error');
      return;
    }
    const lines: CartLine[] = [];
    const missing: string[] = [];
    for (const item of q.items) {
      const product = q.products.find((p) => p.id === item.product_id);
      if (!product) {
        missing.push(item.product_id);
        continue;
      }
      lines.push({ key: newKey(), product, quantity: item.quantity, discount: item.discount, price: item.unit_price, fromQuote: true });
    }
    changeCart(() => lines);
    setSelected(lines[0]?.key ?? null);
    setCustomer(q.customer);
    setPriceListId(q.price_list_id);
    setDiscount(q.discount_percent);
    setQuoteSale({ id: q.id, number: q.quote_number });
    setModal(null);
    toast(`Cotización ${q.quote_number} cargada${missing.length ? ` · ${missing.length} producto(s) ya no están disponibles` : ''}.`, missing.length ? 'error' : 'success');
    for (const line of lines) stockWarning(line.product.name, line.quantity, line.product.available, '');
    focusSearch();
  }

  async function cancelSale() {
    if (!cart.length) return;
    const message = heldId
      ? 'Se vacía el carrito y la venta en espera queda descartada en el historial. Nada se cobra ni se descuenta del stock.'
      : 'Se vacía el carrito. Nada se cobra ni se descuenta del stock.';
    if (await confirm({ title: 'Cancelar la venta', message, confirmLabel: 'Cancelar venta', cancelLabel: 'Seguir vendiendo', danger: true })) {
      if (heldId) {
        try {
          await posApi.discardHeld(heldId, 'Cancelada en la caja al retomarla');
        } catch {
          /* si ya se cerró, no hay nada que descartar */
        }
        void refreshHeld();
      }
      resetSale();
    }
    focusSearch();
  }

  /** Cerrar caja protegido (D57): nunca con una venta a medias y siempre con confirmación antes del arqueo. */
  async function requestClose() {
    const queued = loadQueue(session.id).length;
    if (queued) {
      toast(`Hay ${queued} venta${queued === 1 ? '' : 's'} sin conexión por enviar: espera a que vuelva la conexión para cerrar la caja.`, 'error');
      setModal(null);
      return;
    }
    if (cartRef.current.length) {
      toast('Cobra, deja en espera o cancela la venta actual antes de cerrar la caja.', 'error');
      setModal(null);
      return;
    }
    setModal(null);
    const ok = await confirm({
      title: 'Cerrar caja',
      message: 'Vas a terminar tu turno: cuentas el efectivo por denominación y se imprime la Z. Después ya no se vende en esta sesión. Si solo te vas un momento, usa «Salir».',
      confirmLabel: 'Contar y cerrar',
      cancelLabel: 'Seguir vendiendo',
    });
    if (ok) setModal({ kind: 'close' });
    else focusSearch();
  }

  /** Opción elegida en el menú «Más». */
  function pickMore(action: MoreAction) {
    if (action === 'close') return void requestClose();
    if (action === 'display') {
      if (!openCustomerDisplay(session.terminal_id)) toast('El navegador bloqueó la ventana: permite las ventanas emergentes de este sitio.', 'error');
      return closeModal();
    }
    setModal({ kind: action });
  }

  // Atajos de teclado. Se suscribe una vez y llama siempre a la versión actual de las acciones.
  const actions = useRef<Record<string, () => unknown>>({});
  useEffect(() => {
    const free = !modal;
    actions.current = {
      search: () => searchRef.current?.focus(),
      product: () => free && selectedLine && setModal({ kind: 'product', productId: selectedLine.product.id }),
      hold: () => free && cart.length > 0 && setModal({ kind: 'hold' }),
      held: () => free && setModal({ kind: 'held' }),
      customer: () => free && setModal({ kind: 'customer' }),
      line_discount: () => free && selectedLine && startDiscEdit(selectedLine.key),
      general_discount: () => {
        if (!free) return;
        setShowPricing(true);
        setTimeout(() => document.getElementById('pos-general-discount')?.focus(), 0);
      },
      charge: () => free && void charge(),
      return: () => free && setModal({ kind: 'return' }),
      help: () => free && setModal({ kind: 'help' }),
      more: () => free && setModal({ kind: 'more' }),
      duplicate: () => free && selectedLine && duplicateLine(selectedLine.key),
      advanced: () => free && setModal({ kind: 'advanced' }),
    };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const name = eventKeyName(event);
      const action = (Object.keys(keysRef.current) as ShortcutAction[]).find((a) => keysRef.current[a] === name);
      const run = action ? actions.current[action] : undefined;
      if (run) {
        event.preventDefault();
        run();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const closeModal = () => {
    const order = repairReady.current;
    repairReady.current = null;
    if (order) return setModal({ kind: 'repairs', orderId: order, autoPrint: true });
    setModal(null);
    focusSearch();
  };

  /** «Cobrar saldo» (D91): el saldo entra a la venta como una línea del producto de servicio técnico. */
  async function chargeRepairBalance(order: RepairDetail, amount: number, product: BalanceProduct) {
    if (cart.some((l) => l.repair?.order_id === order.id && l.repair.amount)) {
      toast(`El saldo de ${order.number} ya está en la venta.`, 'error');
      return closeModal();
    }
    const line: CartLine = {
      key: crypto.randomUUID(),
      product: { ...product, category: null, available: 1_000_000, exact_match: false, is_service: true, is_active: true },
      quantity: 1,
      discount: 0,
      price: amount / (1 + product.iva_rate / 100),
      note: `Saldo ${order.number}`,
      repair: { order_id: order.id, number: order.number, amount },
    };
    changeCart((c) => [...c, line]);
    setSelected(line.key);
    if (!customer) {
      const found = await posApi.customers(order.customer_name).catch(() => [] as PosCustomer[]);
      const match = found.find((c) => c.id === order.customer_id);
      if (match) setCustomer(match);
    }
    toast(`Saldo de ${order.number} agregado: cobre la venta y luego entregue el equipo.`, 'success');
    closeModal();
  }

  /** Otro equipo del cliente: queda como cliente de la venta para facturar y pulsar «Servicio». */
  async function newRepairForCustomer(target: { id: string; name: string }) {
    const found = await posApi.customers(target.name).catch(() => [] as PosCustomer[]);
    const match = found.find((c) => c.id === target.id);
    if (match) setCustomer(match);
    toast('Agregue a la venta el trabajo (DP, batería, revisión…), selecciónelo y pulse «Servicio».', 'success');
    closeModal();
  }

  const newSale = () => (cart.length ? void cancelSale() : focusSearch());
  const menus: Menu[] = [
    {
      label: 'Archivo',
      items: [
        { label: 'Nueva venta', onSelect: newSale },
        { label: 'Ventas del turno', onSelect: () => pickMore('history') },
        { label: 'Reporte X', onSelect: () => pickMore('report') },
        'separator',
        { label: 'Cerrar caja…', onSelect: () => void requestClose() },
        { label: 'Salir', onSelect: onLogout },
      ],
    },
    {
      label: 'Edición',
      items: [
        { label: 'Cambiar cantidad', hint: 'Enter', disabled: !selectedLine, onSelect: () => selectedLine && startQtyEdit(selectedLine.key) },
        { label: 'Duplicar línea', hint: 'Ctrl D', disabled: !selectedLine, onSelect: () => selectedLine && duplicateLine(selectedLine.key) },
        { label: 'Borrar línea', hint: 'Supr', disabled: !selectedLine, onSelect: () => selectedLine && removeLine(selectedLine.key) },
        { label: 'Cancelar venta', disabled: !cart.length, onSelect: () => void cancelSale() },
      ],
    },
    {
      label: 'Ver',
      items: [
        { label: 'Ficha del producto', hint: kl('product'), disabled: !selectedLine, onSelect: () => selectedLine && setModal({ kind: 'product', productId: selectedLine.product.id }) },
        { label: 'Búsqueda avanzada', hint: 'Ctrl F', onSelect: () => setModal({ kind: 'advanced' }) },
        { label: 'Pantalla del cliente', onSelect: () => pickMore('display') },
      ],
    },
    {
      label: 'Operaciones',
      items: [
        { label: 'Dejar en espera', hint: kl('hold'), disabled: !cart.length, onSelect: () => setModal({ kind: 'hold' }) },
        { label: `Retomar venta${held.length ? ` (${held.length})` : ''}`, hint: kl('held'), onSelect: () => setModal({ kind: 'held' }) },
        { label: 'Cotizaciones', onSelect: () => pickMore('quote') },
        { label: 'Devoluciones', hint: kl('return'), onSelect: () => pickMore('return') },
        { label: 'Anticipos', onSelect: () => pickMore('advance') },
        ...(settings.data?.repairs ? [{ label: 'Servicio técnico', onSelect: () => pickMore('repairs') }] : []),
        { label: 'Garantías', onSelect: () => pickMore('warranty') },
        ...(settings.data?.credit_sales ? [{ label: 'Cobrar deuda', onSelect: () => pickMore('collect') }] : []),
        'separator',
        { label: 'Movimientos de caja', onSelect: () => pickMore('movement') },
        { label: 'Arqueo', onSelect: () => pickMore('count') },
        { label: 'Incidencias', onSelect: () => pickMore('incident') },
        ...(hwReady && hardware.device?.config.drawer.enabled ? [{ label: 'Abrir cajón', onSelect: () => pickMore('drawer') }] : []),
        { label: 'Más operaciones…', hint: kl('more'), onSelect: () => setModal({ kind: 'more' }) },
      ],
    },
    { label: 'Ayuda', items: [{ label: 'Atajos de teclado', hint: kl('help'), onSelect: () => setModal({ kind: 'help' }) }] },
  ];
  const fillerRows = Math.max(0, 14 - priced.length - (cart.length ? 0 : 1));
  const chargeLabel = shiftExpired
    ? 'Turno terminado'
    : !online
      ? offlineBlock
        ? 'Sin conexión'
        : `Cobrar sin conexión ${cart.length ? formatMoney(totals.total) : ''} (${kl('charge')})`
      : `Cobrar ${cart.length ? formatMoney(totals.total) : ''} (${kl('charge')})`;

  return (
    <div className={styles.screen}>
      <header className={styles.titlebar}>
        <span className={styles.titlebarApp}>
          {session.company_name ? `${session.company_name} · ` : ''}
          {session.branch_name} — Punto de Venta
        </span>
        <span className={styles.titlebarInfo}>
          <span>
            Caja {session.terminal_code} · {session.terminal_name} · {session.cashier_name}
          </span>
          {shiftLabel && (
            <span className={[styles.titleStatus, minutesLeft !== null && minutesLeft <= 30 && styles.titleWarn, shiftExpired && styles.titleBad].filter(Boolean).join(' ')}>
              {shiftLabel}
            </span>
          )}
          <span className={[styles.titleStatus, !online && styles.titleBad].filter(Boolean).join(' ')} role="status">
            ● {online ? 'En línea' : 'Sin conexión'}
          </span>
          {hardware.device && (
            <span
              className={[styles.titleStatus, !hardware.alive && styles.titleWarn].filter(Boolean).join(' ')}
              role="status"
              title={hardware.alive ? `Agente ${hardware.device.name}: imprime directo en la ticketera` : 'El agente de la caja no responde en esta PC: se imprime por el navegador'}
            >
              {hardware.alive ? 'Agente' : 'Agente apagado'}
            </span>
          )}
          {pending > 0 && (
            <span className={`${styles.titleStatus} ${styles.titleWarn}`} role="status" title="Ventas hechas sin conexión que aún no llegan al servidor">
              {pending} por enviar
            </span>
          )}
        </span>
      </header>

      <MenuBar menus={menus} />

      <div className={styles.toolbar}>
        <button type="button" className={styles.tool} onClick={newSale}>
          Nueva venta
        </button>
        <button type="button" className={styles.tool} disabled={!cart.length} onClick={() => setModal({ kind: 'hold' })}>
          En espera ({kl('hold')})
        </button>
        {held.length > 0 && (
          <button type="button" className={styles.tool} onClick={() => setModal({ kind: 'held' })}>
            Retomar ({held.length})
          </button>
        )}
        <button type="button" className={styles.tool} onClick={() => setModal({ kind: 'quote' })}>
          Cotización
        </button>
        <button type="button" className={styles.tool} onClick={() => setModal({ kind: 'return' })}>
          Devoluciones (F10)
        </button>
        {settings.data?.repairs && (
          <button
            type="button"
            className={styles.tool}
            disabled={!cart.length || !online}
            title={!online ? 'El servicio técnico se registra con conexión.' : 'Une las líneas elegidas a un equipo de servicio técnico'}
            onClick={() => setModal({ kind: 'service' })}
          >
            Servicio
          </button>
        )}
        <button type="button" className={styles.tool} onClick={() => setModal({ kind: 'more' })}>
          Más (F12)
        </button>
        <span className={styles.spacer} />
        <button type="button" className={styles.tool} onClick={onLogout}>
          Salir
        </button>
      </div>

      {repairDraft && (
        <div className={styles.repairBanner} role="status">
          <span>
            Servicio técnico: <strong>{repairDraft.data.brand} {repairDraft.data.model}</strong> · {repairDraft.data.job} — se registra al cobrar.
          </span>
          <button type="button" className={styles.tool} onClick={() => setModal({ kind: 'service' })}>Cambiar</button>
          <button type="button" className={styles.tool} onClick={() => setRepairDraft(null)}>Quitar</button>
        </div>
      )}
      {repairRetry && (
        <div className={styles.shiftBanner} role="alert">
          <span>La venta {repairRetry.saleNumber} se cobró, pero el equipo no se registró: {repairRetry.error}</span>
          <button type="button" className={styles.tool} onClick={() => void registerRepair(repairRetry.saleId, repairRetry.saleNumber, repairRetry.productIds, repairRetry.data)}>Reintentar</button>
          <button type="button" className={styles.tool} onClick={() => setRepairRetry(null)}>Descartar</button>
        </div>
      )}
      {!online && (
        <div className={styles.shiftBanner} role="alert">
          <span>
            <strong>Sin conexión con el servidor.</strong>{' '}
            {offlineBlock
              ? `No se puede cobrar hasta que vuelva (${offlineBlock}); el carrito se mantiene.`
              : `Se vende con el catálogo guardado (de hace ${formatNumber(Math.floor(catalogAge ?? 0))} h): solo contado, sin crédito, vales ni cupones. Las ventas se envían solas al volver la conexión.`}
          </span>
        </div>
      )}
      {shiftExpired && (
        <div className={styles.shiftBanner} role="alert">
          <span>
            <strong>Tu turno terminó.</strong> Ya no se puede vender en esta caja: cuenta el efectivo y ciérrala. El siguiente cajero abre su propio turno.
          </span>
          <Button size="sm" onClick={() => void requestClose()}>
            Cerrar caja
          </Button>
        </div>
      )}

      <div className={styles.body}>
        <main className={styles.main}>
          <fieldset className={styles.group}>
            <legend>Datos de la venta</legend>
            <div className={styles.saleFields}>
              <div className={`${styles.field} ${styles.fieldWide}`}>
                <span>Cliente ({kl('customer')})</span>
                <span className={styles.pickRow}>
                  <input
                    readOnly
                    aria-label="Cliente"
                    value={customer ? `${customer.name}${customer.identification_number ? ` · ${customer.identification_number}` : ''}` : 'Consumidor final'}
                    onClick={() => setModal({ kind: 'customer' })}
                  />
                  <button type="button" className={styles.tool} aria-label="Elegir cliente" title={`Elegir cliente (${kl('customer')})`} onClick={() => setModal({ kind: 'customer' })}>
                    …
                  </button>
                  {customer && (
                    <button type="button" className={styles.tool} onClick={() => setModal({ kind: 'customerHistory', customerId: customer.id })}>
                      Historial
                    </button>
                  )}
                </span>
              </div>
              {customer && (
                <AddressPicker
                  key={customer.id}
                  customerId={customer.id}
                  value={saleAddress}
                  disabled={!online}
                  onChange={(id) => setAddress(id ? { customerId: customer.id, id } : null)}
                />
              )}
              <label className={styles.field}>
                <span>Vendedor</span>
                <select aria-label="Vendedor" value={sellerId} onChange={(e) => setSellerId(e.target.value)}>
                  <option value="">{session.cashier_name ?? 'Cajero'}</option>
                  {sellers.map((s) => (
                    <option key={s.user_id} value={s.user_id}>
                      {s.full_name}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                <span>Lista de precio</span>
                <select
                  value={priceListId ?? ''}
                  disabled={!priceLists.length}
                  onChange={(e) => {
                    setPriceListId(e.target.value || null);
                    invalidateCharge();
                  }}
                >
                  <option value="">Automática</option>
                  {priceLists.map((list) => (
                    <option key={list.id} value={list.id}>
                      {list.name}
                      {list.for_customer ? ' · del cliente' : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {overFinalConsumer && <p className={styles.notice}>Más de {formatMoney(finalConsumerLimit ?? 0)}: al cobrar se pedirá cédula o RUC.</p>}
            {quoteSale && (
              <p className={styles.notice}>
                Cobrando la cotización <strong>{quoteSale.number}</strong>: sus precios y descuentos ya están aprobados.{' '}
                <button type="button" className={styles.linkButton} onClick={() => setQuoteSale(null)}>
                  Desligar
                </button>
              </p>
            )}
          </fieldset>

          <div className={styles.searchBar}>
            <label htmlFor="pos-search" className={styles.searchLabel}>
              Buscar ({kl('search')}):
            </label>
            <div className={styles.search}>
              <input
                id="pos-search"
                ref={searchRef}
                className={styles.searchInput}
                value={query}
                onChange={(e) => onQueryChange(e.target.value)}
                onKeyDown={onSearchKey}
                placeholder="Código, SKU, nombre, marca, referencia, serie · 5*código agrega 5"
                aria-controls="pos-results"
                aria-expanded={results.length > 0}
                role="combobox"
                autoComplete="off"
                autoFocus
              />
              {results.length > 0 && (
                <ul id="pos-results" className={styles.results} role="listbox">
                  {variantOf && (
                    <li className={styles.resultsHeader} role="presentation">
                      Elige la variante de <strong>{variantOf.name}</strong> · Esc para volver
                    </li>
                  )}
                  {results.map((product, index) => (
                    <li key={product.id} role="option" aria-selected={index === active}>
                      <button
                        type="button"
                        className={[styles.result, index === active && styles.resultActive].filter(Boolean).join(' ')}
                        onMouseEnter={() => setActive(index)}
                        onClick={() => addProduct(product, splitMultiplier(query).quantity)}
                      >
                        <span className={styles.resultName}>
                          <ProductPhoto photoId={product.photo_id} alt="" size={28} rounded={2} />
                          {product.name}
                          {product.variant_label && <span className={styles.lineMeta}>· {product.variant_label}</span>}
                          {product.is_active === false && <span className={styles.tag}>inactivo</span>}
                          {(product.variant_count ?? 0) > 0 && <span className={styles.tag}>{product.variant_count} variantes ›</span>}
                          {product.serial && <span className={styles.tag}>serie {product.serial}</span>}
                        </span>
                        <span className={styles.resultPrice}>{formatMoney(product.sale_price)}</span>
                        <span className={styles.resultMeta}>
                          {[product.sku, product.brand, product.barcode].filter(Boolean).join(' · ')} ·{' '}
                          {product.is_service ? 'servicio' : product.available > 0 ? `disponible ${formatNumber(product.available)}` : <strong className={styles.bad}>agotado</strong>}
                          {product.reserved ? ` (${formatNumber(product.reserved)} apartadas en espera)` : ''} · IVA {formatNumber(product.iva_rate)} %
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <button type="button" className={styles.tool} onClick={() => (query.trim() ? void runSearch(query, true) : setModal({ kind: 'advanced' }))}>
              Buscar
            </button>
            <button type="button" className={`${styles.tool} ${styles.searchAdvanced}`} title="Búsqueda avanzada (Ctrl F)" onClick={() => setModal({ kind: 'advanced' })}>
              Avanzada
            </button>
          </div>

          <section className={styles.cart} aria-label="Carrito">
            <table className={styles.cartTable}>
              <thead>
                <tr>
                  <th className={styles.colNo}>#</th>
                  <th className={styles.colCode}>Código</th>
                  <th>Descripción</th>
                  <th className={styles.num}>Stock</th>
                  <th className={styles.num}>Cant.</th>
                  <th className={styles.num}>Precio</th>
                  <th className={`${styles.num} ${styles.colOpt}`}>% Des.</th>
                  <th className={`${styles.num} ${styles.colOpt}`}>IVA</th>
                  <th className={styles.num}>Extendido</th>
                </tr>
              </thead>
              <tbody>
                {priced.map((line, index) => {
                  const { product, quantity, quote } = line;
                  const special = line.price === undefined && !line.presentation && quote && quote.unit_price < quote.base_price;
                  const available = lineAvailable(line);
                  const short = baseQty(line) > available;
                  const unit = unitLabel(line);
                  return (
                    <tr
                      key={line.key}
                      className={line.key === selected ? styles.cartRowSelected : undefined}
                      onClick={() => setSelected(line.key)}
                      onDoubleClick={() => startQtyEdit(line.key)}
                      title="Doble clic para cambiar la cantidad"
                      aria-selected={line.key === selected}
                    >
                      <td className={styles.colNo}>{index + 1}</td>
                      <td className={styles.colCode}>{product.sku ?? product.barcode ?? '—'}</td>
                      <td>
                        <div className={styles.lineName}>
                          {product.name}
                          {product.brand && <span className={styles.lineMeta}> · {product.brand}</span>}
                        </div>
                        <div className={styles.lineMeta}>
                          {short && (
                            <strong className={styles.bad}>
                              {available > 0 ? `solo hay ${formatNumber(available)}` : 'agotado'}
                              {settings.data?.allow_negative_stock ? ' (se vende sin stock)' : ''}{' '}
                            </strong>
                          )}
                          {line.presentation && <span className={styles.tag}>{line.presentation.name} = {formatNumber(line.presentation.factor)} {product.measure_unit ?? 'u'}</span>}
                          {line.warehouse && <span className={styles.tag}>sale de {line.warehouse.label}</span>}
                          {line.fromQuote && quoteSale && <span className={styles.tag}>{quoteSale.number}</span>}
                          {(product.warranty_months ?? 0) > 0 && <span className={styles.tag}>garantía {product.warranty_months} m</span>}
                          {line.repair && !line.repair.amount && <span className={styles.tag}>servicio {line.repair.number}</span>}
                          {repairDraft?.lineKeys.includes(line.key) && <span className={styles.tag}>servicio técnico</span>}
                          {line.note && <em>{line.note} </em>}
                          {line.price === undefined && !line.presentation && quote && quote.source !== 'Precio público' && (
                            <span className={quote.is_promotion ? styles.promoTag : styles.tag}>{quote.source}</span>
                          )}
                          {line.price === undefined && !line.presentation && quote?.next_tier && (
                            <span className={styles.tierHint}>
                              Desde {formatNumber(quote.next_tier.min_quantity)} u.: {formatMoney(quote.next_tier.unit_price)} c/u
                            </span>
                          )}
                          {product.is_active === false && <span className={styles.tag}>inactivo</span>}
                          {belowCostIds.includes(product.id) && <span className={styles.belowCostTag}>bajo costo</span>}
                          {line.serials && line.serials.length > 0 && <span style={{ display: 'block' }}>Serie: {line.serials.join(', ')}</span>}
                          {product.needs_serial && (line.serials?.length ?? 0) < quantity && (
                            <strong className={styles.bad} style={{ display: 'block' }}>
                              Falta escanear {quantity - (line.serials?.length ?? 0)} serie(s) ·{' '}
                              <button type="button" className={styles.linkButton} onClick={(e) => { e.stopPropagation(); setModal({ kind: 'serials', key: line.key }); }}>
                                Escanear
                              </button>
                            </strong>
                          )}
                        </div>
                      </td>
                      <td className={[styles.num, short && styles.bad].filter(Boolean).join(' ')}>{product.is_service ? '—' : formatNumber(available)}</td>
                      <td className={styles.num}>
                        {qtyEdit?.key === line.key ? (
                          <span className={styles.qtyEdit} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                            <input
                              autoFocus
                              aria-label={`Cantidad de ${product.name}`}
                              inputMode={product.allows_decimals && !line.presentation ? 'decimal' : 'numeric'}
                              value={qtyEdit.value}
                              onFocus={(e) => e.target.select()}
                              onChange={(e) => setQtyEdit({ key: line.key, value: e.target.value })}
                              onBlur={() => !weighing && commitQty()}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitQty();
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setQtyEdit(null);
                                  focusSearch();
                                }
                              }}
                            />
                            {hwReady && hardware.device?.config.scale.enabled && product.allows_decimals && !line.presentation && (
                              <button type="button" className={styles.tool} onMouseDown={(e) => e.preventDefault()} onClick={() => void weigh(line)} disabled={weighing}>
                                {weighing ? 'Pesando…' : 'Pesar'}
                              </button>
                            )}
                          </span>
                        ) : (
                          <>
                            {formatNumber(quantity)}
                            {unit && <small className={styles.unitHint}> {unit}</small>}
                          </>
                        )}
                      </td>
                      <td className={styles.num}>
                        {formatMoney(linePrice(line))}
                        {line.price !== undefined && !line.repair?.amount && <span className={styles.lineOld}>{formatMoney(autoPrice(line))}</span>}
                        {special && <span className={styles.lineOld}>{formatMoney(quote.base_price)}</span>}
                      </td>
                      <td
                        className={`${styles.num} ${styles.colOpt}`}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          startDiscEdit(line.key);
                        }}
                        title={`Doble clic o ${kl('line_discount')} para cambiar descuento %`}
                      >
                        {discEdit?.key === line.key ? (
                          <span className={styles.qtyEdit} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                            <input
                              autoFocus
                              aria-label={`Descuento % de ${product.name}`}
                              inputMode="decimal"
                              value={discEdit.value}
                              onFocus={(e) => e.target.select()}
                              onChange={(e) => setDiscEdit({ key: line.key, value: e.target.value })}
                              onBlur={() => commitDisc()}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitDisc();
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setDiscEdit(null);
                                  focusSearch();
                                }
                              }}
                            />
                          </span>
                        ) : line.discountAmount ? (
                          formatMoney(line.discountAmount)
                        ) : (
                          (Math.round(line.discount * 100) / 100).toFixed(2).replace('.', ',')
                        )}
                      </td>
                      <td className={`${styles.num} ${styles.colOpt}`}>{formatNumber(product.iva_rate)} %</td>
                      <td className={`${styles.num} ${styles.lineTotal}`}>{formatMoney(lineNet(line))}</td>
                    </tr>
                  );
                })}
                {cart.length === 0 && (
                  <tr className={styles.emptyRow}>
                    <td colSpan={9}>
                      Escanea o busca un producto para empezar la venta.
                      {held.length > 0 && (
                        <>
                          {' '}
                          <button type="button" className={styles.linkButton} onClick={() => setModal({ kind: 'held' })}>
                            Retomar venta en espera ({held.length})
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                )}
                {Array.from({ length: fillerRows }, (_, i) => (
                  <tr key={`fill-${i}`} className={styles.fillerRow} aria-hidden="true">
                    <td className={styles.colNo} />
                    <td className={styles.colCode} />
                    <td />
                    <td />
                    <td />
                    <td />
                    <td className={styles.colOpt} />
                    <td className={styles.colOpt} />
                    <td />
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <div className={styles.gridActions}>
            <button type="button" className={styles.tool} disabled={!selectedLine} onClick={() => selectedLine && removeLine(selectedLine.key)}>
              Borrar línea (Supr)
            </button>
            <button type="button" className={styles.tool} disabled={!selectedLine} onClick={() => selectedLine && duplicateLine(selectedLine.key)}>
              Duplicar (Ctrl D)
            </button>
            <button type="button" className={styles.tool} disabled={!selectedLine} onClick={() => selectedLine && startDiscEdit(selectedLine.key)}>
              Desc. ({kl('line_discount')})
            </button>
            <button type="button" className={styles.tool} disabled={!selectedLine} onClick={() => selectedLine && setModal({ kind: 'product', productId: selectedLine.product.id })}>
              Ficha ({kl('product')})
            </button>
            <span className={styles.spacer} />
            {cart.length > 0 && (
              <span className={styles.gridCount}>
                {cart.length} {cart.length === 1 ? 'línea' : 'líneas'} · {formatNumber(units)} art.
                {heldId && <> · retomada {held.find((h) => h.id === heldId)?.hold_number ?? ''}</>}
              </span>
            )}
            <button type="button" className={`${styles.tool} ${styles.toolDanger}`} disabled={!cart.length} onClick={() => void cancelSale()}>
              Cancelar venta
            </button>
          </div>
        </main>

        <aside className={styles.side} aria-label="Resumen de la venta">
          <fieldset className={styles.group}>
            <legend>Totales</legend>
            <dl className={styles.rows}>
              <div className={styles.row}>
                <dt>Subtotal · {formatNumber(units)} art.</dt>
                <dd>{formatMoney(totals.subtotal)}</dd>
              </div>
              <div className={styles.row}>
                <dt>Descuento{totals.discount > 0 ? ` general (${formatNumber(discount)} %)` : ''}</dt>
                <dd>{totals.discount > 0 ? `−${formatMoney(totals.discount)}` : formatMoney(0)}</dd>
              </div>
              <div className={styles.row}>
                <dt>Impuestos (IVA)</dt>
                <dd>{formatMoney(totals.tax)}</dd>
              </div>
              {coupon && (
                <div className={`${styles.row} ${styles.rowSaving}`}>
                  <dt>
                    Cupón {coupon.code}{' '}
                    <button
                      type="button"
                      className={styles.linkButton}
                      onClick={() => {
                        setCoupon(null);
                        invalidateCharge();
                      }}
                    >
                      Quitar
                    </button>
                  </dt>
                  <dd>{coupon.saving > 0 ? `−${formatMoney(coupon.saving)}` : 'al cobrar'}</dd>
                </div>
              )}
              {canMargin && cart.length > 0 && (
                <div className={`${styles.row} ${styles.rowMargin}`}>
                  <dt>Margen estimado</dt>
                  <dd className={marginPct !== null && marginPct < 0 ? styles.bad : styles.good}>
                    {knownCost && marginPct !== null ? `${formatMoney(netSales - cost)} · ${formatNumber(marginPct)} %` : '—'}
                  </dd>
                </div>
              )}
            </dl>
            <div className={styles.totalBox}>
              <span>Total a pagar{coupon || hints.ready.length ? ' (antes de promociones)' : ''}</span>
              <strong>{formatMoney(totals.total)}</strong>
            </div>
            {hints.ready.map((c) => (
              <p key={c.id} className={styles.promoHint}>
                Combo <strong>{c.name}</strong> armado: se cobra a {formatMoney(c.price)} al cobrar.
              </p>
            ))}
            {hints.close.slice(0, 2).map(({ combo, missing }) => (
              <p key={combo.id} className={styles.note}>
                Para el combo {combo.name} ({formatMoney(combo.price)}) falta: {missing.join(', ')}.
              </p>
            ))}
            {pendingVoucher && (
              <p className={styles.notice}>
                Vale de cambio <strong>{pendingVoucher}</strong>: se aplica solo al cobrar.{' '}
                <button type="button" className={styles.linkButton} onClick={() => setPendingVoucher(null)}>
                  No usar
                </button>
              </p>
            )}
            <button type="button" className={styles.linkButton} aria-expanded={showPricing} onClick={() => setShowPricing((v) => !v)}>
              {showPricing ? 'Ocultar descuentos y cupón' : `Descuento / cupón${discount > 0 || coupon ? ' · aplicado' : ''}`}
            </button>
            {showPricing && (
              <div className={styles.pricingBox}>
                <label className={styles.field}>
                  <span>Descuento general % ({kl('general_discount')})</span>
                  <Input
                    id="pos-general-discount"
                    inputMode="decimal"
                    value={discount ? String(discount) : ''}
                    placeholder="0"
                    disabled={!cart.length}
                    onChange={(e) => {
                      const raw = e.target.value.replace(',', '.');
                      if (raw === '') {
                        setDiscount(0);
                        invalidateCharge();
                        return;
                      }
                      const n = Number(raw);
                      if (Number.isFinite(n) && n >= 0 && n <= 100) {
                        setDiscount(Math.round(n * 100) / 100);
                        invalidateCharge();
                      }
                    }}
                  />
                </label>
                <div className={styles.couponRow}>
                  <Input
                    aria-label="Código del cupón"
                    placeholder="Código del cupón"
                    value={couponText}
                    onChange={(e) => setCouponText(e.target.value.toUpperCase().slice(0, 30))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void applyCoupon();
                      }
                    }}
                  />
                  <Button variant="secondary" size="sm" loading={couponBusy} disabled={!cart.length || !couponText.trim()} onClick={() => void applyCoupon()}>
                    Aplicar cupón
                  </Button>
                </div>
                <span className={styles.note}>
                  Los precios salen de las listas y promociones del administrador; descuentos por encima de tu límite ({formatNumber(cashierLimit ?? 0)} %) piden clave de supervisor.
                  {authorization && ` Descuento autorizado por ${authorization.supervisor_name} (hasta ${formatNumber(authorization.max_percent)} %).`}
                </span>
              </div>
            )}
          </fieldset>

          <div className={styles.charge}>
            <Button size="lg" block loading={charging} disabled={!cart.length || shiftExpired || (!online && Boolean(offlineBlock))} onClick={() => void charge()}>
              {chargeLabel}
            </Button>
          </div>
        </aside>
      </div>

      <footer className={styles.footer}>
        {FKEYS.map(([key, label]) => (
          <span key={key}>
            <kbd>{key in keys ? kl(key as ShortcutAction) : key}</kbd> {label}
          </span>
        ))}
      </footer>

      {modal?.kind === 'payment' && (
        <PaymentDialog
          key={modal.key}
          preview={modal.preview}
          draft={modal.draft}
          customerName={customer?.name ?? null}
          customer={customer ?? null}
          idempotencyKey={modal.key}
          onClose={closeModal}
          onPaid={onPaid}
          onProgress={(progress) => setPayProgress({ key: modal.key, ...progress })}
          pendingVoucher={pendingVoucher}
        />
      )}
      {modal?.kind === 'ticket' && <TicketDialog saleId={modal.saleId} reprint={modal.reprint} onClose={closeModal} />}
      {modal?.kind === 'movement' && <MovementDialog sessionId={session.id} canSupervise={canSupervise} onClose={closeModal} />}
      {modal?.kind === 'count' && <PartialCountDialog sessionId={session.id} onClose={closeModal} />}
      {modal?.kind === 'incident' && <IncidentDialog sessionId={session.id} onClose={closeModal} />}
      {modal?.kind === 'drawer' && <DrawerDialog onClose={closeModal} />}
      {modal?.kind === 'repairs' && (
        <RepairsDialog
          onClose={closeModal}
          initialOrderId={modal.orderId}
          autoPrint={modal.autoPrint}
          onChargeBalance={(order, amount, product) => void chargeRepairBalance(order, amount, product)}
          onNewDevice={(c) => void newRepairForCustomer(c)}
        />
      )}
      {modal?.kind === 'service' && (
        <ServiceDialog
          lines={priced.map((l) => ({
            key: l.key,
            productId: l.product.id,
            name: l.product.name,
            total: cents(lineNet(l) * (1 + l.product.iva_rate / 100)),
            orderNumber: l.repair?.number,
          }))}
          selectedKey={selected}
          customer={customer}
          onClose={closeModal}
          onNew={(data, lineKeys) => {
            setRepairDraft({ lineKeys, data });
            changeCart((c) => c.map((l) => (lineKeys.includes(l.key) && l.repair && !l.repair.amount ? { ...l, repair: undefined } : l)));
            toast('Listo: el equipo se registra al cobrar la venta.', 'success');
            closeModal();
          }}
          onExisting={(order, lineKeys) => {
            changeCart((c) => c.map((l) => (lineKeys.includes(l.key) ? { ...l, repair: { order_id: order.id, number: order.number } } : l)));
            setRepairDraft((d) => (d ? { ...d, lineKeys: d.lineKeys.filter((k) => !lineKeys.includes(k)) } : d));
            toast(`Esas líneas se cobran para ${order.number}.`, 'success');
            closeModal();
          }}
        />
      )}
      {modal?.kind === 'advance' && <AdvanceDialog initialCustomer={cart.length ? null : customer ?? null} onClose={closeModal} />}
      {modal?.kind === 'return' && (
        <ReturnDialog
          canAuthorize={canVoid}
          onClose={closeModal}
          onExchange={(number) => {
            setPendingVoucher(number);
            closeModal();
            toast(`Vale ${number} listo: agrega lo que se lleva el cliente y cobra; el vale se aplica solo.`, 'success');
          }}
        />
      )}
      {modal?.kind === 'offlinePay' && (
        <OfflinePaymentDialog
          total={modal.total}
          methods={offlineCatalog?.methods ?? []}
          catalog={offlineCatalog}
          used={loadUsed(session.terminal_id)}
          customerId={customer?.id ?? null}
          onClose={closeModal}
          onConfirm={onOfflinePaid}
        />
      )}
      {modal?.kind === 'offlineTicket' && <OfflineTicketDialog sale={modal.sale} companyName={session.company_name ?? null} onClose={closeModal} />}
      {modal?.kind === 'customerHistory' && (
        <CustomerHistoryDialog customerId={modal.customerId} onClose={closeModal} onReprint={(saleId) => setModal({ kind: 'ticket', saleId, reprint: true })} />
      )}
      {modal?.kind === 'collect' && <CollectDialog initialCustomer={cart.length ? null : customer ?? null} onClose={closeModal} />}
      {modal?.kind === 'product' && <ProductCardDialog productId={modal.productId} onClose={closeModal} />}
      {modal?.kind === 'advanced' && (
        <AdvancedSearchDialog
          onClose={closeModal}
          onPick={(product) => {
            setModal(null);
            addProduct(product);
          }}
        />
      )}
      {modal?.kind === 'inactive' && (
        <InactiveAuthDialog
          names={modal.names}
          onClose={closeModal}
          onAuthorized={(auth) => {
            setInactiveAuth(auth);
            setModal(null);
            toast(`Venta de inactivos autorizada por ${auth.supervisor_name}.`, 'success');
            void charge({ inactive: auth });
          }}
        />
      )}
      {modal?.kind === 'belowCost' && (
        <InactiveAuthDialog
          action="below_cost"
          names={modal.names}
          onClose={closeModal}
          onAuthorized={(auth) => {
            setBelowCostAuth(auth);
            setModal(null);
            toast(`Venta bajo costo autorizada por ${auth.supervisor_name}.`, 'success');
            void charge({ belowCost: auth });
          }}
        />
      )}
      {modal?.kind === 'more' && <MoreDialog creditSales={Boolean(settings.data?.credit_sales)} repairs={Boolean(settings.data?.repairs)} drawer={hwReady && Boolean(hardware.device?.config.drawer.enabled)} onPick={pickMore} onClose={closeModal} />}
      {modal?.kind === 'help' && <HelpDialog onClose={closeModal} keys={keys} />}
      {modal?.kind === 'quote' && <QuoteDialog onClose={closeModal} onLoad={loadQuote} />}
      {modal?.kind === 'warranty' && <WarrantyDialog onClose={closeModal} />}
      {modal?.kind === 'report' && <ReportDialog sessionId={session.id} onClose={closeModal} />}
      {modal?.kind === 'close' && (
        <CloseSessionDialog
          sessionId={session.id}
          canSupervise={canSupervise}
          onCancel={closeModal}
          onClosed={onSessionClosed}
        />
      )}
      {modal?.kind === 'customer' && (
        <CustomerDialog
          notice={modal.notice}
          allowFinalConsumer={!modal.thenCharge}
          onClose={closeModal}
          onSelect={(chosen) => {
            const thenCharge = modal.thenCharge;
            setCustomer(chosen);
            setPriceListId(null);
            invalidateCharge();
            setModal(null);
            if (thenCharge && chosen) void charge({ customer: chosen });
            else focusSearch();
          }}
        />
      )}
      {modal?.kind === 'serials' && priced.find((l) => l.key === modal.key) && (
        <SerialDialog
          line={priced.find((l) => l.key === modal.key)!}
          onAdd={(serial) => addSerialToLine(modal.key, serial)}
          onRemove={(serial) => {
            const line = cartRef.current.find((l) => l.key === modal.key);
            if (line) updateLine(line.key, { serials: (line.serials ?? []).filter((x) => x !== serial), quantity: Math.max(1, line.quantity - 1) });
          }}
          onClose={closeModal}
        />
      )}
      {modal?.kind === 'supervisor' && (
        <SupervisorDialog
          percent={modal.percent}
          limit={modal.limit}
          onClose={closeModal}
          onAuthorized={(auth) => {
            setAuthorization(auth);
            setModal(null);
            toast(`Descuento autorizado por ${auth.supervisor_name}.`, 'success');
            void charge({ authorization: auth });
          }}
        />
      )}
      {modal?.kind === 'held' && (
        <HeldSalesDialog held={held} onClose={closeModal} onResume={(sale) => void resumeSale(sale)} onChanged={refreshHeld} />
      )}
      {modal?.kind === 'hold' && (
        <HoldDialog
          number={held.find((h) => h.id === heldId)?.hold_number ?? null}
          units={cart.reduce((t, l) => t + l.quantity, 0)}
          total={totals.total}
          onCancel={closeModal}
          onHold={holdSale}
        />
      )}
      {modal?.kind === 'history' && (
        <HistoryDialog
          sessionId={session.id}
          canVoid={canVoid}
          onClose={closeModal}
          onReprint={(saleId) => setModal({ kind: 'ticket', saleId, reprint: true })}
        />
      )}
    </div>
  );
}
