'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowDownUp, FileText, LogOut, Minus, Plus, ScanBarcode, Search, Trash2, UserRound, Vault } from 'lucide-react';
import { Button, useFeedback } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import {
  estimateCart,
  posApi,
  type CartLine,
  type CatalogProduct,
  type PosCustomer,
  type SalePreview,
  type SaleResult,
  type SessionReport,
} from '../pos-api';
import { PaymentDialog } from './PaymentDialog';
import { CloseSessionDialog, CustomerDialog, MovementDialog, ReportDialog, TicketDialog } from './Dialogs';
import styles from '../register.module.css';

type Modal =
  | { kind: 'payment'; preview: SalePreview; key: string }
  | { kind: 'ticket'; saleId: string }
  | { kind: 'movement' }
  | { kind: 'report' }
  | { kind: 'close' }
  | { kind: 'customer' }
  | null;

/** Pantalla de venta de una sesión de caja abierta. */
export function Register({
  session,
  canUseBackOffice,
  onSessionClosed,
  onLogout,
}: {
  session: SessionReport['session'];
  canUseBackOffice: boolean;
  onSessionClosed: () => void;
  onLogout: () => void;
}) {
  const { toast } = useFeedback();
  const searchRef = useRef<HTMLInputElement>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CatalogProduct[]>([]);
  const [active, setActive] = useState(0);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customer, setCustomer] = useState<PosCustomer | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [charging, setCharging] = useState(false);
  // Clave de idempotencia del cobro en curso: se conserva mientras el carrito no cambie,
  // para que un reintento tras un error de red no duplique una venta ya registrada.
  const [chargeKey, setChargeKey] = useState<string | null>(null);

  const totals = estimateCart(cart);
  const units = cart.reduce((sum, line) => sum + line.quantity, 0);

  const focusSearch = () => requestAnimationFrame(() => searchRef.current?.focus());

  function changeCart(next: (current: CartLine[]) => CartLine[]) {
    setCart(next);
    setChargeKey(null);
  }

  function addProduct(product: CatalogProduct, quantity = 1) {
    changeCart((current) => {
      const existing = current.find((line) => line.product.id === product.id);
      if (existing) return current.map((line) => (line.product.id === product.id ? { ...line, quantity: line.quantity + quantity } : line));
      return [...current, { product, quantity }];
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

  async function charge() {
    if (!cart.length || charging || modal) return;
    setCharging(true);
    try {
      const items = cart.map((line) => ({ product_id: line.product.id, quantity: line.quantity }));
      const preview = await posApi.preview({ items, customer_id: customer?.id ?? null });
      const key = chargeKey ?? crypto.randomUUID();
      setChargeKey(key);
      setModal({ kind: 'payment', preview, key });
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'No se pudo calcular el total.', 'error');
    } finally {
      setCharging(false);
    }
  }

  function onPaid(result: SaleResult) {
    setCart([]);
    setCustomer(null);
    setChargeKey(null);
    setModal({ kind: 'ticket', saleId: result.sale_id });
    toast(`Venta ${result.sale_number} registrada${result.change_given > 0 ? ` · vuelto ${formatMoney(result.change_given)}` : ''}.`, 'success');
  }

  // Atajos: F2 buscar, F9 cobrar. Se suscribe al teclado del navegador (no cambia estado durante el render).
  const chargeRef = useRef(charge);
  useEffect(() => {
    chargeRef.current = charge;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'F2') {
        event.preventDefault();
        searchRef.current?.focus();
      } else if (event.key === 'F9') {
        event.preventDefault();
        void chargeRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const closeModal = () => {
    setModal(null);
    focusSearch();
  };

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
        <div className={styles.topbarActions}>
          <Button variant="secondary" size="sm" icon={<ArrowDownUp size={14} />} onClick={() => setModal({ kind: 'movement' })}>
            Ingreso / egreso
          </Button>
          <Button variant="secondary" size="sm" icon={<FileText size={14} />} onClick={() => setModal({ kind: 'report' })}>
            Reporte X
          </Button>
          <Button variant="secondary" size="sm" icon={<Vault size={14} />} onClick={() => setModal({ kind: 'close' })}>
            Cerrar caja
          </Button>
          {canUseBackOffice && (
            <Link href="/dashboard" className={styles.topbarMeta} style={{ alignSelf: 'center' }}>
              Back-office
            </Link>
          )}
          <Button variant="ghost" size="sm" icon={<LogOut size={14} />} onClick={onLogout}>
            Salir
          </Button>
        </div>
      </header>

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
                      <span className={styles.resultName}>{product.name}</span>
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
              <ScanBarcode size={12} aria-hidden="true" /> Con lector de código de barras, el producto se agrega al escanear. F9 cobra.
            </p>
          </div>

          <section className={styles.cart} aria-label="Carrito">
            {cart.length === 0 ? (
              <div className={styles.cartEmpty}>
                <ScanBarcode size={32} aria-hidden="true" />
                <span>Escanea un producto para empezar la venta.</span>
              </div>
            ) : (
              cart.map(({ product, quantity }) => (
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
                  <span className={styles.lineTotal}>{formatMoney(product.sale_price * quantity)}</span>
                  <button type="button" className={styles.iconButton} aria-label={`Eliminar ${product.name}`} onClick={() => setQuantity(product.id, 0)}>
                    <Trash2 size={16} />
                  </button>
                </div>
              ))
            )}
          </section>
        </main>

        <aside className={styles.side} aria-label="Resumen de la venta">
          <div className={styles.panel}>
            <span className={styles.panelLabel}>Cliente</span>
            <div className={styles.customer}>
              <span>
                <UserRound size={14} aria-hidden="true" /> {customer ? customer.name : 'Consumidor final'}
                {customer?.identification_number && <span className={styles.lineMeta} style={{ display: 'block' }}>{customer.identification_number}</span>}
              </span>
              <Button variant="ghost" size="sm" onClick={() => setModal({ kind: 'customer' })}>
                {customer ? 'Cambiar' : 'Elegir'}
              </Button>
            </div>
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
                <dt>IVA</dt>
                <dd>{formatMoney(totals.tax)}</dd>
              </div>
              <div className={`${styles.row} ${styles.rowTotal}`}>
                <dt>Total</dt>
                <dd>{formatMoney(totals.total)}</dd>
              </div>
            </dl>
            <span className={styles.note}>El importe exacto se confirma al cobrar.</span>
          </div>

          <div className={styles.charge}>
            <Button size="lg" block loading={charging} disabled={!cart.length} onClick={() => void charge()}>
              Cobrar (F9)
            </Button>
            {cart.length > 0 && (
              <Button variant="ghost" block onClick={() => changeCart(() => [])} style={{ marginTop: 'var(--space-2)' }}>
                Vaciar carrito
              </Button>
            )}
          </div>
        </aside>
      </div>

      {modal?.kind === 'payment' && (
        <PaymentDialog
          key={modal.key}
          preview={modal.preview}
          cart={cart}
          customer={customer}
          idempotencyKey={modal.key}
          onClose={closeModal}
          onPaid={onPaid}
        />
      )}
      {modal?.kind === 'ticket' && <TicketDialog saleId={modal.saleId} onClose={closeModal} />}
      {modal?.kind === 'movement' && <MovementDialog sessionId={session.id} onClose={closeModal} />}
      {modal?.kind === 'report' && <ReportDialog sessionId={session.id} onClose={closeModal} />}
      {modal?.kind === 'close' && <CloseSessionDialog sessionId={session.id} onCancel={closeModal} onClosed={onSessionClosed} />}
      {modal?.kind === 'customer' && (
        <CustomerDialog
          onClose={closeModal}
          onSelect={(selected) => {
            setCustomer(selected);
            setChargeKey(null);
            closeModal();
          }}
        />
      )}
    </div>
  );
}
