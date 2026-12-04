'use client';

import { useEffect, useRef, useState } from 'react';
import {
  AlarmClock,
  ArrowDownUp,
  FileText,
  History,
  LogOut,
  Minus,
  PauseCircle,
  Percent,
  PlayCircle,
  Plus,
  ScanBarcode,
  RotateCcw,
  Search,
  Trash2,
  UserRound,
  Vault,
} from 'lucide-react';
import { Button, Select, useFeedback } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { ProductPhoto } from '@/components/ProductPhoto';
import {
  estimateCart,
  lineNet,
  posApi,
  type Authorization,
  type CartLine,
  type CatalogProduct,
  type PosCustomer,
  type PriceList,
  type SaleDraft,
  type SalePreview,
  type SaleResult,
  type SessionReport,
} from '../pos-api';
import { PaymentDialog } from './PaymentDialog';
import { ReturnDialog } from './ReturnDialog';
import { CloseSessionDialog, MovementDialog, ReportDialog, TicketDialog } from './Dialogs';
import {
  CustomerDialog,
  DiscountDialog,
  HeldSalesDialog,
  HistoryDialog,
  SupervisorDialog,
  type HeldSale,
} from './CounterDialogs';
import styles from '../register.module.css';

type Modal =
  | { kind: 'payment'; preview: SalePreview; draft: SaleDraft; key: string }
  | { kind: 'ticket'; saleId: string; reprint?: boolean }
  | { kind: 'movement' }
  | { kind: 'report' }
  | { kind: 'close' }
  | { kind: 'customer'; notice?: string; thenCharge?: boolean }
  | { kind: 'discount'; productId: string | null }
  | { kind: 'supervisor'; percent: number; limit: number }
  | { kind: 'held' }
  | { kind: 'history' }
  | { kind: 'return' }
  | null;

interface PosSettings {
  final_consumer_max_amount: number;
  cashier_max_discount_percent: number;
}

const heldKey = (sessionId: string) => `pos-held-${sessionId}`;

function readHeld(sessionId: string): HeldSale[] {
  if (typeof window === 'undefined') return [];
  try {
    return JSON.parse(window.localStorage.getItem(heldKey(sessionId)) || '[]') as HeldSale[];
  } catch {
    return [];
  }
}

/** Pantalla de venta de una sesión de caja abierta. */
export function Register({
  session,
  canVoid,
  onSessionClosed,
  onLogout,
}: {
  session: SessionReport['session'];
  canVoid: boolean;
  onSessionClosed: () => void;
  onLogout: () => void;
}) {
  const { toast } = useFeedback();
  const settings = useApiQuery<PosSettings>('/api/pos/settings');
  const searchRef = useRef<HTMLInputElement>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CatalogProduct[]>([]);
  const [active, setActive] = useState(0);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customer, setCustomer] = useState<PosCustomer | null>(null);
  const [discount, setDiscount] = useState(0);
  const [priceLists, setPriceLists] = useState<PriceList[]>([]);
  const [priceListId, setPriceListId] = useState<string | null>(null);
  const [authorization, setAuthorization] = useState<Authorization | null>(null);
  const [held, setHeld] = useState<HeldSale[]>(() => readHeld(session.id));
  const [modal, setModal] = useState<Modal>(null);
  const [charging, setCharging] = useState(false);
  // Clave de idempotencia del cobro en curso: se conserva mientras la venta no cambie,
  // para que un reintento tras un error de red no duplique una venta ya registrada.
  const [chargeKey, setChargeKey] = useState<string | null>(null);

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
    minutesLeft === null ? null : shiftExpired ? 'Turno terminado' : `Turno: quedan ${Math.floor(minutesLeft / 60)} h ${String(minutesLeft % 60).padStart(2, '0')} min`;

  const cashierLimit = settings.data?.cashier_max_discount_percent ?? null;
  const finalConsumerLimit = settings.data?.final_consumer_max_amount ?? null;
  const totals = estimateCart(cart, discount);
  const units = cart.reduce((sum, line) => sum + line.quantity, 0);
  const overFinalConsumer = !customer && finalConsumerLimit !== null && totals.total > finalConsumerLimit;

  const focusSearch = () => requestAnimationFrame(() => searchRef.current?.focus());

  // Listas de precios que aplican al cliente (o al público). Se elige la más específica.
  useEffect(() => {
    let cancelled = false;
    posApi
      .priceLists(customer?.id ?? null)
      .then((lists) => {
        if (cancelled) return;
        setPriceLists(lists);
        setPriceListId((current) => (current && lists.some((l) => l.id === current) ? current : lists.find((l) => l.for_customer)?.id ?? null));
      })
      .catch(() => !cancelled && setPriceLists([]));
    return () => {
      cancelled = true;
    };
  }, [customer?.id]);

  useEffect(() => {
    window.localStorage.setItem(heldKey(session.id), JSON.stringify(held));
  }, [held, session.id]);

  function invalidateCharge() {
    setChargeKey(null);
  }

  function changeCart(next: (current: CartLine[]) => CartLine[]) {
    setCart(next);
    invalidateCharge();
  }

  function resetSale() {
    setCart([]);
    setCustomer(null);
    setDiscount(0);
    setPriceListId(null);
    setAuthorization(null);
    setChargeKey(null);
  }

  function addProduct(product: CatalogProduct, quantity = 1) {
    changeCart((current) => {
      const existing = current.find((line) => line.product.id === product.id);
      if (existing) return current.map((line) => (line.product.id === product.id ? { ...line, quantity: line.quantity + quantity } : line));
      return [...current, { product, quantity, discount: 0 }];
    });
    if (product.available <= 0) toast(`${product.name}: sin stock disponible en la sucursal.`, 'error');
    setQuery('');
    setResults([]);
    focusSearch();
  }

  function setQuantity(productId: string, quantity: number) {
    changeCart((current) =>
      quantity <= 0 ? current.filter((line) => line.product.id !== productId) : current.map((line) => (line.product.id === productId ? { ...line, quantity } : line)),
    );
  }

  function setLineDiscount(productId: string, percent: number) {
    changeCart((current) => current.map((line) => (line.product.id === productId ? { ...line, discount: percent } : line)));
  }

  async function runSearch(text: string, fromEnter: boolean) {
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    try {
      const found = await posApi.catalog(text, controller.signal);
      // Lector de código de barras: escribe el código y envía Enter. Si hay una coincidencia exacta, se agrega directo.
      if (fromEnter && found[0]?.exact_match) {
        addProduct(found[0]);
        return;
      }
      if (fromEnter && found.length === 0) toast(`No se encontró «${text}».`, 'error');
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
    if (value.trim().length < 2) {
      setResults([]);
      return;
    }
    searchTimer.current = setTimeout(() => void runSearch(value.trim(), false), 250);
  }

  function onSearchKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' && results.length) {
      event.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (event.key === 'ArrowUp' && results.length) {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (searchTimer.current) clearTimeout(searchTimer.current);
      const text = query.trim();
      if (results[active] && !results[0]?.exact_match) addProduct(results[active]);
      else if (text) void runSearch(text, true);
    } else if (event.key === 'Escape') {
      setResults([]);
    }
  }

  function buildDraft(overrides: { customer?: PosCustomer | null; authorization?: Authorization | null } = {}): SaleDraft {
    const buyer = overrides.customer !== undefined ? overrides.customer : customer;
    const auth = overrides.authorization !== undefined ? overrides.authorization : authorization;
    return {
      items: cart.map((line) => ({ product_id: line.product.id, quantity: line.quantity, discount: line.discount })),
      customer_id: buyer?.id ?? null,
      discount,
      price_list_id: priceListId,
      ...(auth ? { authorization_id: auth.authorization_id } : {}),
    };
  }

  /**
   * Cobro: pide al backend el total exacto y las reglas que aplican.
   *  - Más del límite de consumidor final → pide identificar al cliente.
   *  - Descuento sobre el límite del cajero → pide la clave de un supervisor.
   */
  async function charge(overrides: { customer?: PosCustomer | null; authorization?: Authorization | null } = {}) {
    if (!cart.length || charging) return;
    if (shiftExpired) {
      toast('Tu turno terminó: cierra la caja. El siguiente turno abre una caja nueva.', 'error');
      setModal({ kind: 'close' });
      return;
    }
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
      const auth = overrides.authorization !== undefined ? overrides.authorization : authorization;
      const authValid = auth && auth.max_percent >= preview.effective_discount && new Date(auth.expires_at).getTime() > Date.now();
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

  function onPaid(result: SaleResult) {
    resetSale();
    setModal({ kind: 'ticket', saleId: result.sale_id });
    toast(`Venta ${result.sale_number} registrada${result.change_given > 0 ? ` · vuelto ${formatMoney(result.change_given)}` : ''}.`, 'success');
  }

  function holdSale() {
    if (!cart.length) return;
    const sale: HeldSale = {
      id: crypto.randomUUID(),
      held_at: new Date().toISOString(),
      label: `Espera ${held.length + 1}`,
      cart,
      customer,
      discount,
      price_list_id: priceListId,
    };
    setHeld((current) => [...current, sale]);
    resetSale();
    toast(`Venta aparcada como «${sale.label}».`, 'success');
    focusSearch();
  }

  function resumeSale(sale: HeldSale) {
    if (cart.length) {
      toast('Cobra o aparca la venta actual antes de retomar otra.', 'error');
      return;
    }
    setCart(sale.cart.map((line) => ({ ...line, discount: line.discount ?? 0 })));
    setCustomer(sale.customer);
    setDiscount(sale.discount);
    setPriceListId(sale.price_list_id);
    setAuthorization(null);
    setChargeKey(null);
    setHeld((current) => current.filter((h) => h.id !== sale.id));
    setModal(null);
    focusSearch();
  }

  // Atajos de teclado. Se suscribe una vez y llama siempre a la versión actual de las acciones.
  const actions = useRef({ charge, holdSale, openCustomer: () => {}, openDiscount: () => {} });
  useEffect(() => {
    actions.current = {
      charge: () => (modal ? Promise.resolve() : charge()),
      holdSale: () => !modal && holdSale(),
      openCustomer: () => !modal && setModal({ kind: 'customer' }),
      openDiscount: () => !modal && cart.length > 0 && setModal({ kind: 'discount', productId: null }),
    };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const map: Record<string, () => unknown> = {
        F2: () => searchRef.current?.focus(),
        F4: () => actions.current.holdSale(),
        F7: () => actions.current.openCustomer(),
        F8: () => actions.current.openDiscount(),
        F9: () => void actions.current.charge(),
      };
      const run = map[event.key];
      if (run) {
        event.preventDefault();
        run();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const closeModal = () => {
    setModal(null);
    focusSearch();
  };

  const discountLine = modal?.kind === 'discount' && modal.productId ? cart.find((l) => l.product.id === modal.productId) : null;

  return (
    <div className={styles.screen}>
      <header className={styles.topbar}>
        <div className={styles.topbarInfo}>
          <span className={styles.topbarTitle}>
            {session.terminal_code} · {session.terminal_name}
          </span>
          <span className={styles.topbarMeta}>
            {session.cashier_name} · abierta {formatDateTime(session.opened_at)} · {session.branch_name}
          </span>
        </div>
        {shiftLabel && (
          <span className={[styles.shiftChip, minutesLeft !== null && minutesLeft <= 30 && styles.shiftChipWarn, shiftExpired && styles.shiftChipOver].filter(Boolean).join(' ')}>
            <AlarmClock size={14} aria-hidden="true" /> {shiftLabel}
          </span>
        )}
        <div className={styles.topbarActions}>
          <Button variant="secondary" size="sm" icon={<History size={14} />} onClick={() => setModal({ kind: 'history' })}>
            Ventas del turno
          </Button>
          <Button variant="secondary" size="sm" icon={<RotateCcw size={14} />} onClick={() => setModal({ kind: 'return' })}>
            Devolución
          </Button>
          <Button variant="secondary" size="sm" icon={<ArrowDownUp size={14} />} onClick={() => setModal({ kind: 'movement' })}>
            Ingreso / egreso
          </Button>
          <Button variant="secondary" size="sm" icon={<FileText size={14} />} onClick={() => setModal({ kind: 'report' })}>
            Reporte X
          </Button>
          <Button variant="secondary" size="sm" icon={<Vault size={14} />} onClick={() => setModal({ kind: 'close' })}>
            Cerrar caja
          </Button>
          <Button variant="ghost" size="sm" icon={<LogOut size={14} />} onClick={onLogout}>
            Salir
          </Button>
        </div>
      </header>

      {shiftExpired && (
        <div className={styles.shiftBanner} role="alert">
          <span>
            <strong>Tu turno terminó.</strong> Ya no se puede vender en esta caja: cuenta el efectivo y ciérrala. El siguiente cajero abre su propio turno.
          </span>
          <Button size="sm" icon={<Vault size={14} />} onClick={() => setModal({ kind: 'close' })}>
            Cerrar caja
          </Button>
        </div>
      )}

      <div className={styles.body}>
        <main className={styles.main}>
          <div className={styles.search}>
            <Search size={18} className={styles.searchIcon} aria-hidden="true" />
            <input
              ref={searchRef}
              className={styles.searchInput}
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              onKeyDown={onSearchKey}
              placeholder="Escanea o busca por código, SKU o nombre (F2)"
              aria-label="Buscar producto"
              aria-controls="pos-results"
              aria-expanded={results.length > 0}
              role="combobox"
              autoComplete="off"
              autoFocus
            />
            {results.length > 0 && (
              <ul id="pos-results" className={styles.results} role="listbox">
                {results.map((product, index) => (
                  <li key={product.id} role="option" aria-selected={index === active}>
                    <button
                      type="button"
                      className={[styles.result, index === active && styles.resultActive].filter(Boolean).join(' ')}
                      onMouseEnter={() => setActive(index)}
                      onClick={() => addProduct(product)}
                    >
                      <span className={styles.resultName}>
                        <ProductPhoto photoId={product.photo_id} alt="" size={32} rounded={6} />
                        {product.name}
                      </span>
                      <span className={styles.resultPrice}>{formatMoney(product.sale_price)}</span>
                      <span className={styles.resultMeta}>
                        {[product.sku, product.barcode].filter(Boolean).join(' · ')} · disponible {formatNumber(product.available)} · IVA{' '}
                        {formatNumber(product.iva_rate)}%
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className={styles.hint}>
              <ScanBarcode size={12} aria-hidden="true" /> F2 buscar · F4 en espera · F7 cliente · F8 descuento · F9 cobrar
            </p>
          </div>

          <section className={styles.cart} aria-label="Carrito">
            {cart.length === 0 ? (
              <div className={styles.cartEmpty}>
                <ScanBarcode size={32} aria-hidden="true" />
                <span>Escanea un producto para empezar la venta.</span>
                {held.length > 0 && (
                  <Button variant="secondary" size="sm" icon={<PlayCircle size={14} />} onClick={() => setModal({ kind: 'held' })}>
                    Retomar venta en espera ({held.length})
                  </Button>
                )}
              </div>
            ) : (
              cart.map((line) => {
                const { product, quantity } = line;
                return (
                  <div key={product.id} className={styles.line}>
                    <div>
                      <div className={styles.lineName}>{product.name}</div>
                      <div className={styles.lineMeta}>
                        {formatMoney(product.sale_price)} + IVA {formatNumber(product.iva_rate)}% · {product.sku}
                        {quantity > product.available && <strong> · stock insuficiente ({formatNumber(product.available)})</strong>}
                      </div>
                    </div>
                    <div className={styles.stepper}>
                      <button type="button" aria-label={`Quitar una unidad de ${product.name}`} onClick={() => setQuantity(product.id, quantity - 1)}>
                        <Minus size={14} />
                      </button>
                      <input
                        aria-label={`Cantidad de ${product.name}`}
                        inputMode="numeric"
                        value={quantity}
                        onChange={(e) => {
                          const next = Number.parseInt(e.target.value, 10);
                          if (Number.isFinite(next) && next >= 0) setQuantity(product.id, next);
                        }}
                      />
                      <button type="button" aria-label={`Agregar una unidad de ${product.name}`} onClick={() => setQuantity(product.id, quantity + 1)}>
                        <Plus size={14} />
                      </button>
                    </div>
                    <button
                      type="button"
                      className={[styles.discountChip, line.discount > 0 && styles.discountChipActive].filter(Boolean).join(' ')}
                      onClick={() => setModal({ kind: 'discount', productId: product.id })}
                      aria-label={`Descuento de ${product.name}`}
                    >
                      <Percent size={12} aria-hidden="true" />
                      {line.discount > 0 ? `−${formatNumber(line.discount)}` : 'Desc.'}
                    </button>
                    <span className={styles.lineTotal}>
                      {line.discount > 0 && <span className={styles.lineOld}>{formatMoney(product.sale_price * quantity)}</span>}
                      {formatMoney(lineNet(line))}
                    </span>
                    <button type="button" className={styles.iconButton} aria-label={`Eliminar ${product.name}`} onClick={() => setQuantity(product.id, 0)}>
                      <Trash2 size={16} />
                    </button>
                  </div>
                );
              })
            )}
          </section>
        </main>

        <aside className={styles.side} aria-label="Resumen de la venta">
          <div className={styles.panel}>
            <span className={styles.panelLabel}>Cliente (F7)</span>
            <div className={styles.customer}>
              <span>
                <UserRound size={14} aria-hidden="true" /> {customer ? customer.name : 'Consumidor final'}
                {customer?.identification_number && (
                  <span className={styles.lineMeta} style={{ display: 'block' }}>
                    {customer.identification_number}
                  </span>
                )}
              </span>
              <Button variant="ghost" size="sm" onClick={() => setModal({ kind: 'customer' })}>
                {customer ? 'Cambiar' : 'Elegir'}
              </Button>
            </div>
            {overFinalConsumer && (
              <p className={styles.notice}>Más de {formatMoney(finalConsumerLimit ?? 0)}: al cobrar se pedirá cédula o RUC.</p>
            )}
            {priceLists.length > 0 && (
              <label className={styles.priceList}>
                <span className={styles.panelLabel}>Lista de precios</span>
                <Select
                  value={priceListId ?? ''}
                  onChange={(e) => {
                    setPriceListId(e.target.value || null);
                    invalidateCharge();
                  }}
                >
                  <option value="">Precio de venta (público)</option>
                  {priceLists.map((list) => (
                    <option key={list.id} value={list.id}>
                      {list.name}
                      {list.for_customer ? ' · del cliente' : ''}
                    </option>
                  ))}
                </Select>
              </label>
            )}
          </div>

          <div className={styles.panel}>
            <span className={styles.panelLabel}>Total</span>
            <dl className={styles.rows}>
              <div className={styles.row}>
                <dt>Artículos</dt>
                <dd>{formatNumber(units)}</dd>
              </div>
              <div className={styles.row}>
                <dt>Subtotal</dt>
                <dd>{formatMoney(totals.subtotal)}</dd>
              </div>
              <div className={styles.row}>
                <dt>
                  <button type="button" className={styles.linkButton} disabled={!cart.length} onClick={() => setModal({ kind: 'discount', productId: null })}>
                    Descuento general{discount > 0 ? ` (${formatNumber(discount)} %)` : ''} · F8
                  </button>
                </dt>
                <dd>{totals.discount > 0 ? `−${formatMoney(totals.discount)}` : formatMoney(0)}</dd>
              </div>
              <div className={styles.row}>
                <dt>IVA</dt>
                <dd>{formatMoney(totals.tax)}</dd>
              </div>
              <div className={`${styles.row} ${styles.rowTotal}`}>
                <dt>Total</dt>
                <dd>{formatMoney(totals.total)}</dd>
              </div>
            </dl>
            <span className={styles.note}>
              {priceListId ? 'Con lista de precios, el total exacto se confirma al cobrar.' : 'El importe exacto se confirma al cobrar.'}
              {authorization && ` Descuento autorizado por ${authorization.supervisor_name} (hasta ${formatNumber(authorization.max_percent)} %).`}
            </span>
          </div>

          <div className={styles.charge}>
            <Button size="lg" block loading={charging} disabled={!cart.length || shiftExpired} onClick={() => void charge()}>
              {shiftExpired ? 'Turno terminado' : 'Cobrar (F9)'}
            </Button>
            <div className={styles.chargeSecondary}>
              <Button variant="secondary" icon={<PauseCircle size={14} />} disabled={!cart.length} onClick={holdSale}>
                En espera (F4)
              </Button>
              <Button variant="secondary" icon={<PlayCircle size={14} />} disabled={!held.length} onClick={() => setModal({ kind: 'held' })}>
                Retomar ({held.length})
              </Button>
            </div>
            {cart.length > 0 && (
              <Button variant="ghost" block onClick={resetSale} style={{ marginTop: 'var(--space-2)' }}>
                Cancelar venta
              </Button>
            )}
          </div>
        </aside>
      </div>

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
        />
      )}
      {modal?.kind === 'ticket' && <TicketDialog saleId={modal.saleId} reprint={modal.reprint} onClose={closeModal} />}
      {modal?.kind === 'movement' && <MovementDialog sessionId={session.id} onClose={closeModal} />}
      {modal?.kind === 'return' && <ReturnDialog canAuthorize={canVoid} onClose={closeModal} />}
      {modal?.kind === 'report' && <ReportDialog sessionId={session.id} onClose={closeModal} />}
      {modal?.kind === 'close' && (
        <CloseSessionDialog
          sessionId={session.id}
          onCancel={closeModal}
          onClosed={() => {
            setHeld([]);
            onSessionClosed();
          }}
        />
      )}
      {modal?.kind === 'customer' && (
        <CustomerDialog
          notice={modal.notice}
          allowFinalConsumer={!modal.thenCharge}
          onClose={closeModal}
          onSelect={(selected) => {
            const thenCharge = modal.thenCharge;
            setCustomer(selected);
            setPriceListId(null);
            invalidateCharge();
            setModal(null);
            if (thenCharge && selected) void charge({ customer: selected });
            else focusSearch();
          }}
        />
      )}
      {modal?.kind === 'discount' && (
        <DiscountDialog
          title={discountLine ? `Descuento · ${discountLine.product.name}` : 'Descuento general'}
          base={discountLine ? cartBase([discountLine]) : totals.subtotal}
          initial={discountLine ? discountLine.discount : discount}
          cashierLimit={cashierLimit}
          onClose={closeModal}
          onApply={(percent) => {
            if (discountLine) setLineDiscount(discountLine.product.id, percent);
            else {
              setDiscount(percent);
              invalidateCharge();
            }
            closeModal();
          }}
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
        <HeldSalesDialog
          held={held}
          onClose={closeModal}
          onResume={resumeSale}
          onDiscard={(id) => setHeld((current) => current.filter((h) => h.id !== id))}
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

/** Base sin descuento de unas líneas (precio × cantidad), para calcular descuentos en valor. */
function cartBase(lines: CartLine[]) {
  return lines.reduce((sum, line) => sum + line.product.sale_price * line.quantity, 0);
}
