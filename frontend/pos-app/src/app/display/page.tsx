'use client';

import { Suspense, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, Maximize2, Package, Sparkles, Tag, User } from 'lucide-react';
import { formatMoney, formatNumber } from '@/lib/format';
import { displayChannel, type DisplayHeader, type DisplayLine, type DisplayMessage, type DisplayState } from '../customer-display';
import styles from './display.module.css';

/*
 * Pantalla del cliente (Fase B, D58): segundo monitor de la caja, 100 % pasivo (solo lectura).
 * El cliente nunca toca ni edita nada; solo observa en tiempo real lo que registra el cajero:
 *   - Caja libre: logo y colores de la empresa, mensaje, hora y combos/promociones vigentes.
 *   - Venta: productos con foto (último resaltado), combos/cupones, ahorro y total grande.
 *   - Cobro: mantiene el resumen de productos y muestra total, recibido, falta y vuelto.
 *   - Venta terminada: confirmación visual, vuelto y número de venta; a los 8 s vuelve a bienvenida.
 */

function contrastColor(hex: string): string {
  const channels = hex
    .match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i)
    ?.slice(1)
    .map((value) => parseInt(value, 16) / 255);
  if (!channels) return '#ffffff';
  const luminance = channels
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  return luminance > 0.42 ? '#102033' : '#ffffff';
}

export default function CustomerDisplayPage() {
  return (
    <Suspense fallback={null}>
      <CustomerDisplay />
    </Suspense>
  );
}

function Clock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 10_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, []);
  if (!now) return null;
  const dateText = now.toLocaleDateString('es-EC', { weekday: 'short', day: '2-digit', month: 'short' });
  const timeText = now.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' });
  return (
    <span className={styles.clockWrap}>
      <span className={styles.dateText}>{dateText}</span>
      <span className={styles.clock}>{timeText}</span>
    </span>
  );
}

function ProductThumb({ line, large = false }: { line: DisplayLine; large?: boolean }) {
  if (line.photo) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- data URL enviada por la caja vía BroadcastChannel
      <img src={line.photo} alt={line.name} className={large ? styles.thumbLg : styles.thumb} />
    );
  }
  return (
    <span className={large ? styles.thumbPlaceholderLg : styles.thumbPlaceholder} aria-hidden="true">
      <Package size={large ? 24 : 20} />
    </span>
  );
}

function CustomerDisplay() {
  const terminal = useSearchParams().get('t') ?? '';
  const [header, setHeader] = useState<DisplayHeader | null>(null);
  const [state, setState] = useState<DisplayState>({ mode: 'idle' });
  const [fullscreen, setFullscreen] = useState(false);
  const [comboIndex, setComboIndex] = useState(0);
  const lastRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (!terminal || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(displayChannel(terminal));
    channel.onmessage = (event: MessageEvent<DisplayMessage>) => {
      if (event.data?.type !== 'state') return;
      setHeader(event.data.header);
      setState(event.data.state);
    };
    channel.postMessage({ type: 'hello' } satisfies DisplayMessage);
    return () => channel.close();
  }, [terminal]);

  // Venta terminada: a los 8 segundos vuelve a la bienvenida.
  useEffect(() => {
    if (state.mode !== 'done') return;
    const timer = window.setTimeout(() => setState({ mode: 'idle' }), 8_000);
    return () => window.clearTimeout(timer);
  }, [state]);

  // El último producto escaneado siempre a la vista.
  const last = state.mode === 'cart' ? state.last : null;
  useEffect(() => {
    lastRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [last, state]);

  // Vitrina pasiva de combos en reposo (rota cada 5 segundos).
  const activeCombos = header?.combos ?? [];
  useEffect(() => {
    if (state.mode !== 'idle' || activeCombos.length <= 1) return;
    const timer = window.setInterval(() => {
      setComboIndex((i) => (i + 1) % activeCombos.length);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [state.mode, activeCombos.length]);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  if (!terminal) {
    return (
      <main className={styles.screen}>
        <div className={styles.idle}>
          <p className={styles.message}>Abre esta pantalla desde la caja: Más → Pantalla del cliente.</p>
        </div>
      </main>
    );
  }

  const brandColor = header?.brandColor || '#064035';
  const actionColor = header?.actionColor || '#17365D';
  const brandVars = {
    '--display-brand': brandColor,
    '--display-brand-fg': contrastColor(brandColor),
    '--display-accent': actionColor,
    '--display-accent-fg': contrastColor(actionColor),
  } as CSSProperties;

  const promoCombo = activeCombos.length > 0 ? activeCombos[comboIndex % activeCombos.length] : null;

  return (
    <main className={styles.screen} style={brandVars}>
      <header className={styles.top}>
        <div className={styles.brandGroup}>
          {header?.logo && (
            // eslint-disable-next-line @next/next/no-img-element -- logo en data URL desde la configuración de la empresa
            <img src={header.logo} alt="" className={styles.topLogo} />
          )}
          <div>
            <div className={styles.company}>{header?.company || 'Punto de Venta'}</div>
            {header && (
              <div className={styles.branchMeta}>
                {header.branch} · Caja {header.terminal}
              </div>
            )}
          </div>
        </div>
        <div className={styles.meta}>
          <Clock />
          {!fullscreen && (
            <button type="button" className={styles.fullscreen} onClick={() => void document.documentElement.requestFullscreen?.()}>
              <Maximize2 size={15} aria-hidden="true" /> Pantalla completa
            </button>
          )}
        </div>
      </header>

      {state.mode === 'idle' && (
        <section className={styles.idle} aria-label="Bienvenida">
          <div className={styles.welcomeCard}>
            {header?.logo && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={header.logo} alt={header.company} className={styles.heroLogo} />
            )}
            <h1 className={styles.welcome}>{header?.company || 'Bienvenido'}</h1>
            <p className={styles.message}>{header?.message || '¡Bienvenido! Con gusto le atendemos.'}</p>
          </div>
          {promoCombo && (
            <div className={styles.promoShowcase} aria-live="polite">
              <span className={styles.promoBadge}>
                <Sparkles size={15} aria-hidden="true" /> Promoción vigente
              </span>
              <div className={styles.promoBody}>
                <div>
                  <strong className={styles.promoTitle}>{promoCombo.name}</strong>
                  <div className={styles.promoItems}>{promoCombo.items.join(' + ')}</div>
                </div>
                <strong className={styles.promoPrice}>{formatMoney(promoCombo.price)}</strong>
              </div>
            </div>
          )}
        </section>
      )}

      {state.mode === 'cart' && (
        <div className={styles.sale}>
          <section className={styles.linesPane} aria-label="Productos registrados">
            <div className={styles.paneHead}>
              <span>Detalle de su compra</span>
              <span>
                {state.lines.length} {state.lines.length === 1 ? 'producto' : 'productos'} · {formatNumber(state.units)} art.
              </span>
            </div>
            <ul className={styles.lines} aria-live="polite">
              {state.lines.map((line) => {
                const isLast = line.key === state.last;
                return (
                  <li key={line.key} ref={isLast ? lastRef : undefined} className={isLast ? styles.lineLast : styles.line}>
                    <ProductThumb line={line} large={isLast} />
                    <div className={styles.lineInfo}>
                      <span className={styles.lineName}>
                        {line.name}
                        {line.tag && <span className={styles.tag}>{line.tag}</span>}
                      </span>
                      <span className={styles.lineQty}>
                        {line.quantity} × {formatMoney(line.unit_price)}
                      </span>
                    </div>
                    <span className={styles.lineTotal}>{formatMoney(line.total)}</span>
                  </li>
                );
              })}
            </ul>
          </section>

          <aside className={styles.totals} aria-label="Resumen de compra">
            <div className={styles.partyCard}>
              <div className={styles.partyRow}>
                <User size={16} aria-hidden="true" />
                <div>
                  <small>Cliente</small>
                  <strong>{state.customer || 'Consumidor final'}</strong>
                </div>
              </div>
              {state.seller && (
                <div className={styles.sellerNote}>Atendido por: {state.seller}</div>
              )}
            </div>

            {(state.coupon || (state.combos?.length ?? 0) > 0) && (
              <div className={styles.appliedPromos}>
                {state.coupon && (
                  <span className={styles.promoChip}>
                    <Tag size={13} aria-hidden="true" /> Cupón {state.coupon}
                  </span>
                )}
                {state.combos?.map((c) => (
                  <span key={c} className={styles.promoChip}>
                    <Sparkles size={13} aria-hidden="true" /> Combo {c}
                  </span>
                ))}
              </div>
            )}

            <dl className={styles.summaryRows}>
              <div>
                <dt>Subtotal ({formatNumber(state.units)} art.)</dt>
                <dd>{formatMoney(state.subtotal)}</dd>
              </div>
              {state.discount > 0 && (
                <div className={styles.discountRow}>
                  <dt>Descuento</dt>
                  <dd>−{formatMoney(state.discount)}</dd>
                </div>
              )}
              <div>
                <dt>IVA</dt>
                <dd>{formatMoney(state.tax)}</dd>
              </div>
            </dl>

            <div className={styles.totalCard}>
              <span className={styles.totalLabel}>Total a pagar</span>
              <strong className={styles.total}>{formatMoney(state.total)}</strong>
            </div>

            {state.savings > 0 && (
              <div className={styles.savingsBanner}>Usted ahorra {formatMoney(state.savings)}</div>
            )}
          </aside>
        </div>
      )}

      {state.mode === 'payment' && (
        <div className={styles.sale}>
          <section className={styles.linesPane} aria-label="Resumen de productos">
            <div className={styles.paneHead}>
              <span>Su compra</span>
              {state.units !== undefined && <span>{formatNumber(state.units)} art.</span>}
            </div>
            <ul className={styles.lines}>
              {(state.lines ?? []).map((line) => (
                <li key={line.key} className={styles.line}>
                  <ProductThumb line={line} />
                  <div className={styles.lineInfo}>
                    <span className={styles.lineName}>{line.name}</span>
                    <span className={styles.lineQty}>
                      {line.quantity} × {formatMoney(line.unit_price)}
                    </span>
                  </div>
                  <span className={styles.lineTotal}>{formatMoney(line.total)}</span>
                </li>
              ))}
            </ul>
          </section>

          <aside className={styles.paymentPanel} aria-label="Estado del cobro">
            {state.customer && (
              <div className={styles.partyCard}>
                <div className={styles.partyRow}>
                  <User size={16} aria-hidden="true" />
                  <div>
                    <small>Cliente</small>
                    <strong>{state.customer}</strong>
                  </div>
                </div>
              </div>
            )}

            <div className={styles.totalCard}>
              <span className={styles.totalLabel}>Total a pagar</span>
              <strong className={styles.total}>{formatMoney(state.total)}</strong>
            </div>

            <dl className={styles.paymentRows}>
              <div>
                <dt>Recibido</dt>
                <dd>{formatMoney(state.paid)}</dd>
              </div>
              {state.remaining > 0.004 && (
                <div className={styles.remainingRow}>
                  <dt>Falta</dt>
                  <dd>{formatMoney(state.remaining)}</dd>
                </div>
              )}
              {state.change > 0.004 && (
                <div className={styles.change}>
                  <dt>Su vuelto</dt>
                  <dd>{formatMoney(state.change)}</dd>
                </div>
              )}
            </dl>
          </aside>
        </div>
      )}

      {state.mode === 'done' && (
        <section className={styles.idle} aria-label="Compra finalizada">
          <div className={styles.doneCard}>
            <div className={styles.doneIcon} aria-hidden="true">
              <CheckCircle2 size={54} />
            </div>
            <h1 className={styles.welcome}>¡Gracias por su compra!</h1>
            {state.customer && <p className={styles.doneCustomer}>{state.customer}</p>}
            {state.change > 0.004 ? (
              <div className={styles.doneChangeBox}>
                <span>Su vuelto</span>
                <strong>{formatMoney(state.change)}</strong>
              </div>
            ) : (
              <div className={styles.donePaidBox}>
                <span>Total pagado</span>
                <strong>{formatMoney(state.total)}</strong>
              </div>
            )}
            <p className={styles.doneMeta}>Comprobante {state.sale_number}</p>
          </div>
        </section>
      )}
    </main>
  );
}
