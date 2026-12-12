'use client';

import { useState } from 'react';
import { CreditCard, RotateCcw, ShieldCheck } from 'lucide-react';
import { Button, Field, Input, Select } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { formatMoney } from '@/lib/format';
import { agentCard, agentCardCancel, type CardTerminalConfig } from '../hardware';
import { useApiQuery } from '@/lib/api/query';
import { posApi, type CardCreditType, type CardIntent } from '../pos-api';

interface CardRoute {
  routing: boolean;
  ready?: boolean;
  provider_name?: string;
  card_terminal_key?: string | null;
  card_terminal_label?: string | null;
  deferred_months?: number[];
  payment_method_name?: string | null;
  error?: string | null;
}
import { PaymentDetailsFields, type PaymentDetailsInput } from './PaymentFields';
import styles from '../register.module.css';

/*
 * Cobro con el datáfono integrado (D67). El cajero elige el datáfono (si la caja tiene más de uno:
 * Datafast, Medianet) y el plazo; el monto va exacto al datáfono y el cliente pasa la tarjeta. La
 * respuesta llega sola: aprobada (con autorización, referencia, lote, marca y últimos 4), rechazada o
 * cancelada. Si el datáfono no funciona, la tarjeta se registra a mano solo con la clave de un
 * supervisor y el motivo (contingencia, queda en el reporte de tarjetas).
 */

export interface CardManual {
  authorization_id: string;
  supervisor_name: string;
  reason: string;
}

export interface CardLineState {
  intent: CardIntent | null;
  manual: CardManual | null;
  terminalKey: string;
  creditType: CardCreditType;
  months: number;
  /** D79: marca y tipo que indica el cajero cuando hay reglas por adquirente. */
  brand?: string;
  cardType?: 'credit' | 'debit' | '';
}

export const emptyCardLine = (terminals: CardTerminalConfig[]): CardLineState => ({
  intent: null,
  manual: null,
  terminalKey: terminals[0]?.key ?? '',
  creditType: 'current',
  months: 0,
});

/** Lo que falta en una línea de tarjeta con datáfono (null = lista para confirmar la venta). */
export function cardProblem(state: CardLineState | undefined, detailsProblem: string | null): string | null {
  if (state?.manual) return detailsProblem ?? (state.manual.reason.trim().length < 3 ? 'Escribe por qué no se usó el datáfono.' : null);
  if (state?.intent?.status === 'approved') return null;
  return 'Cobra la tarjeta en el datáfono.';
}

const MONTHS = [3, 6, 9, 12, 18, 24, 36, 48];
const BRANDS: Array<[string, string]> = [['visa', 'Visa'], ['mastercard', 'Mastercard'], ['diners', 'Diners Club'], ['discover', 'Discover'], ['amex', 'American Express'], ['other', 'Otra']];
const CVM: Record<string, string> = { pin: 'PIN verificado', none: 'Sin contacto · no requiere firma', signature: 'Requiere la firma del cliente en el voucher' };
const STATUS_TEXT: Record<string, string> = {
  declined: 'Rechazada',
  cancelled: 'Cancelada',
  error: 'No se pudo cobrar',
  unknown: 'No se sabe si el cobro pasó',
  reversed: 'Cobro reversado',
  voided: 'Cobro anulado',
};

export function CardCharge({
  amount,
  terminals,
  allowManual,
  state,
  onChange,
  details,
  onDetails,
  onBusy,
  locked,
}: {
  amount: number;
  terminals: CardTerminalConfig[];
  allowManual: boolean;
  state: CardLineState;
  onChange: (patch: Partial<CardLineState>) => void;
  details: PaymentDetailsInput;
  onDetails: (patch: Partial<PaymentDetailsInput>) => void;
  onBusy: (busy: boolean) => void;
  /** La venta se está registrando: no se toca nada. */
  locked: boolean;
}) {
  const [phase, setPhase] = useState<'idle' | 'charging' | 'checking' | 'reversing'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [askManual, setAskManual] = useState(false);
  const [supervisor, setSupervisor] = useState({ username: '', password: '' });
  const [authorizing, setAuthorizing] = useState(false);
  const intent = state.intent;
  // Varios adquirentes (D79): con reglas, la marca, el tipo y el plazo deciden el datáfono y los plazos.
  const routeQuery = new URLSearchParams({
    card_brand: state.brand ?? '',
    card_type: state.cardType ?? '',
    credit_mode: state.creditType === 'current' ? 'current' : 'deferred',
  }).toString();
  const route = useApiQuery<CardRoute>(`/api/pos/card/route?${routeQuery}`, { staleTime: 30_000 });
  const routing = route.data?.routing === true;
  const routedKey = routing ? route.data?.card_terminal_key ?? null : null;
  const terminal = routing ? terminals.find((t) => t.key === routedKey) : terminals.find((t) => t.key === state.terminalKey) ?? terminals[0];
  const allowedMonths = routing && route.data?.deferred_months?.length ? route.data.deferred_months : MONTHS;
  const routeProblem = routing ? (!state.brand || !state.cardType ? 'Elige la marca y el tipo de la tarjeta.' : route.data?.error ?? null) : null;
  const busy = phase !== 'idle';
  const validAmount = Number.isFinite(amount) && amount > 0;

  function begin(next: typeof phase) {
    setPhase(next);
    setError(null);
    onBusy(next !== 'idle');
  }

  function end() {
    setPhase('idle');
    onBusy(false);
  }

  /** Si el agente falla, el servidor dice en qué quedó; si sigue pendiente, «no se sabe». */
  async function settle(id: string, err: unknown) {
    setError(err instanceof Error ? err.message : 'El datáfono no respondió.');
    try {
      const current = await posApi.cardIntentStatus(id);
      onChange({ intent: current.status === 'pending' ? { ...current, status: 'unknown' } : current });
    } catch {
      /* se queda con lo último */
    }
  }

  async function charge() {
    if (!terminal || !validAmount) return;
    begin('charging');
    let created: CardIntent | null = null;
    try {
      created = await posApi.cardIntent({
        amount,
        card_terminal_key: terminal.key,
        credit_type: state.creditType,
        months: state.creditType === 'current' ? 0 : state.months,
        ...(routing ? { card_brand: state.brand, card_type: state.cardType || undefined } : {}),
      });
      onChange({ intent: created });
      onChange({ intent: await agentCard('sale', created.id) });
    } catch (err) {
      if (created) await settle(created.id, err);
      else setError(err instanceof ApiError || err instanceof Error ? err.message : 'No se pudo iniciar el cobro.');
    } finally {
      end();
    }
  }

  async function recover() {
    if (!intent) return;
    begin('checking');
    try {
      onChange({ intent: await agentCard('recover', intent.id) });
    } catch (err) {
      await settle(intent.id, err);
    } finally {
      end();
    }
  }

  /** Reverso de un cobro aprobado que todavía no se usó en la venta (el cliente cambió de medio de pago). */
  async function reverse() {
    if (!intent) return;
    begin('reversing');
    try {
      const voidIntent = await posApi.cardVoid(intent.id, { reason: 'Cobro anulado antes de registrar la venta' });
      const result = await agentCard('void', voidIntent.id);
      if (result.status !== 'approved') throw new Error(result.response_message || 'El datáfono no aprobó la anulación.');
      onChange({ intent: await posApi.cardIntentStatus(intent.id) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo anular en el datáfono.');
    } finally {
      end();
    }
  }

  async function authorizeManual() {
    if (!supervisor.username.trim() || !supervisor.password) return;
    setAuthorizing(true);
    setError(null);
    try {
      const auth = await posApi.authorize({ username: supervisor.username.trim(), password: supervisor.password, action: 'card_manual' });
      onChange({ manual: { authorization_id: auth.authorization_id, supervisor_name: auth.supervisor_name, reason: '' }, intent: null });
      setAskManual(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo autorizar.');
    } finally {
      setSupervisor((s) => ({ ...s, password: '' }));
      setAuthorizing(false);
    }
  }

  // ─── Registro manual (contingencia) ─────────────────────────────────────
  if (state.manual) {
    return (
      <div className={styles.deliveryBox}>
        <p className={styles.hint}>
          <ShieldCheck size={14} aria-hidden="true" /> Registro manual autorizado por {state.manual.supervisor_name}. Cobra en el datáfono aparte y copia los datos del voucher.
        </p>
        <PaymentDetailsFields kind="card" value={details} onChange={onDetails} />
        <Field label="Motivo (por qué no se usó el datáfono integrado)" required>
          <Input value={state.manual.reason} onChange={(e) => onChange({ manual: { ...state.manual!, reason: e.target.value.slice(0, 200) } })} placeholder="Ej.: datáfono sin conexión" />
        </Field>
        <div className={styles.quick}>
          <Button variant="ghost" size="sm" disabled={locked} onClick={() => onChange({ manual: null })}>
            Volver al datáfono integrado
          </Button>
        </div>
      </div>
    );
  }

  // ─── Cobro aprobado ─────────────────────────────────────────────────────
  if (intent?.status === 'approved') {
    return (
      <div className={styles.cardBox}>
        <div className={`${styles.status} ${styles.statusOk}`} role="status">
          <span>
            <CreditCard size={16} aria-hidden="true" /> Aprobada · {intent.card_brand ?? 'Tarjeta'} ****{intent.card_last4 ?? '····'}
            {intent.card_type ? ` · ${intent.card_type === 'debit' ? 'débito' : 'crédito'}` : ''}
          </span>
          <span>{formatMoney(intent.amount)}</span>
        </div>
        <small className={styles.hint}>
          {intent.card_terminal_label} · Aut. {intent.authorization_code ?? '—'} · Ref. {intent.reference ?? '—'} · Lote {intent.batch ?? '—'}
          {intent.months ? ` · Diferido ${intent.months} meses` : ''} · {CVM[intent.cvm ?? ''] ?? ''}
          {intent.provider === 'simulator' ? ' · SIMULADOR' : ''}
        </small>
        {!locked && (
          <div className={styles.quick}>
            <Button variant="ghost" size="sm" icon={<RotateCcw size={14} />} loading={phase === 'reversing'} disabled={busy} onClick={() => void reverse()}>
              Anular este cobro en el datáfono
            </Button>
          </div>
        )}
        {error && <p className={styles.error}>{error}</p>}
      </div>
    );
  }

  // ─── Esperando la tarjeta ───────────────────────────────────────────────
  if (phase === 'charging' && intent) {
    return (
      <div className={styles.cardWait} role="status" aria-live="polite">
        <CreditCard size={28} aria-hidden="true" />
        <strong>Acerque, inserte o deslice la tarjeta</strong>
        <span className={styles.bigAmount}>{formatMoney(intent.amount)}</span>
        <small>
          {intent.card_terminal_label}
          {intent.months ? ` · diferido ${intent.months} meses` : ''}
          {intent.provider === 'simulator' ? ' · MODO SIMULADOR' : ''}
        </small>
        <Button variant="secondary" size="sm" onClick={() => void agentCardCancel(intent.id).catch(() => undefined)}>
          Cancelar
        </Button>
      </div>
    );
  }

  // ─── Listo para cobrar / respuesta negativa ─────────────────────────────
  const unknown = intent?.status === 'unknown' || intent?.status === 'pending';
  return (
    <div className={styles.cardBox}>
      {intent && (
        <div className={`${styles.status} ${unknown ? styles.statusWarn : styles.statusDanger}`} role="alert">
          <span>{STATUS_TEXT[intent.status] ?? intent.status}</span>
          <span>{intent.response_message ?? ''}</span>
        </div>
      )}
      {unknown ? (
        <>
          <p className={styles.hint}>Antes de volver a cobrar hay que saber si el datáfono aprobó: consulta de nuevo o revisa el último voucher del datáfono.</p>
          <div className={styles.quick}>
            <Button size="sm" loading={phase === 'checking'} disabled={busy || locked} onClick={() => void recover()}>
              Consultar de nuevo
            </Button>
          </div>
        </>
      ) : (
        <div className={styles.cardControls}>
          {routing && (
            <>
              <Field label="Marca">
                <Select value={state.brand ?? ''} onChange={(e) => onChange({ brand: e.target.value })} disabled={busy || locked}>
                  <option value="">Elegir…</option>
                  {BRANDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </Select>
              </Field>
              <Field label="Tipo">
                <Select
                  value={state.cardType ?? ''}
                  disabled={busy || locked}
                  onChange={(e) => onChange({ cardType: e.target.value as CardLineState['cardType'], ...(e.target.value === 'debit' ? { creditType: 'current' as CardCreditType, months: 0 } : {}) })}
                >
                  <option value="">Elegir…</option>
                  <option value="credit">Crédito</option>
                  <option value="debit">Débito</option>
                </Select>
              </Field>
            </>
          )}
          {!routing && terminals.length > 1 && (
            <Field label="Datáfono">
              <Select value={terminal?.key ?? ''} onChange={(e) => onChange({ terminalKey: e.target.value })} disabled={busy || locked}>
                {terminals.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Plazo">
            <Select
              value={state.creditType === 'current' ? 'current' : `${state.creditType}:${state.months}`}
              disabled={busy || locked}
              onChange={(e) => {
                const [type, m] = e.target.value.split(':');
                onChange({ creditType: type as CardCreditType, months: Number(m) || 0 });
              }}
            >
              <option value="current">Corriente</option>
              {state.cardType !== 'debit' && allowedMonths.map((m) => (
                <option key={`i${m}`} value={`deferred_interest:${m}`}>
                  Diferido {m} meses con intereses
                </option>
              ))}
              {state.cardType !== 'debit' && allowedMonths.map((m) => (
                <option key={`n${m}`} value={`deferred_no_interest:${m}`}>
                  Diferido {m} meses sin intereses
                </option>
              ))}
            </Select>
          </Field>
          <Button icon={<CreditCard size={16} />} disabled={!validAmount || busy || locked || !terminal || Boolean(routeProblem)} onClick={() => void charge()}>
            {intent ? 'Volver a cobrar' : 'Cobrar'} {validAmount ? formatMoney(amount) : ''} en el datáfono
          </Button>
        </div>
      )}
      {routing && !unknown && (
        <small className={routeProblem && state.brand && state.cardType ? styles.error : styles.hint}>
          {routeProblem ?? `Va por ${route.data?.provider_name} (${route.data?.card_terminal_label})${route.data?.payment_method_name ? ` · queda como «${route.data.payment_method_name}»` : ''}.`}
        </small>
      )}
      {terminal?.provider === 'simulator' && <small className={styles.hint}>Modo simulador: .51 rechaza, .52 cancela, .53 sin conexión, .54 pierde la respuesta, .55 espera, .56 pide firma.</small>}
      {error && <p className={styles.error}>{error}</p>}
      {allowManual && !locked && (askManual ? (
        <div className={styles.deliveryFields}>
          <Field label="Usuario del supervisor">
            <Input autoComplete="off" value={supervisor.username} onChange={(e) => setSupervisor((s) => ({ ...s, username: e.target.value }))} />
          </Field>
          <Field label="Clave">
            <Input type="password" autoComplete="off" value={supervisor.password} onChange={(e) => setSupervisor((s) => ({ ...s, password: e.target.value }))} />
          </Field>
          <Button size="sm" variant="secondary" icon={<ShieldCheck size={14} />} loading={authorizing} disabled={!supervisor.username.trim() || !supervisor.password} onClick={() => void authorizeManual()}>
            Autorizar registro manual
          </Button>
        </div>
      ) : (
        <div className={styles.quick}>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAskManual(true)}>
            El datáfono no funciona: registrar a mano (con supervisor)
          </Button>
        </div>
      ))}
    </div>
  );
}
