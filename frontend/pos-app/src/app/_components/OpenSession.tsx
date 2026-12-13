'use client';

import { useState } from 'react';
import { LogOut, Store } from 'lucide-react';
import { Button, Field, Input, Skeleton } from '@/components/ui';
import { useApiQuery } from '@/lib/api/query';
import { ApiError } from '@/lib/api/client';
import { formatDateTime, formatMoney } from '@/lib/format';
import { posApi, type PendingHandover, type SessionReport, type Terminal } from '../pos-api';
import { DenominationGrid, readCounts } from './CashDialogs';
import styles from '../register.module.css';

/**
 * Apertura de caja. El cajero ve solo la caja que le asignó el administrador (un supervisor
 * ve todas). Al abrir empieza su turno, que dura las horas configuradas (8 por defecto).
 * D52: el fondo se cuenta por denominación (o se escribe el total).
 * D64: conteo a ciegas. El cajero no ve el fondo fijo ni lo que entregó el anterior; si su conteo
 * no cuadra, la apertura necesita la clave de un supervisor y una explicación.
 */
export function OpenSession({
  onOpened,
  cashierName,
  onLogout,
}: {
  onOpened: (report: SessionReport) => void;
  cashierName: string;
  onLogout: () => void;
}) {
  const terminals = useApiQuery<Terminal[]>('/api/pos/terminals', { staleTime: 0 });
  const settings = useApiQuery<{ shift_hours: number }>('/api/pos/settings');
  const shiftHours = settings.data?.shift_hours ?? 8;
  const [selected, setSelected] = useState<string | null>(null);
  const [float, setFloat] = useState('');
  const handover = useApiQuery<PendingHandover | null>('/api/pos/sessions/handover', { staleTime: 0 });
  const [byDenomination, setByDenomination] = useState(true);
  const [counts, setCounts] = useState<Record<string, string> | null>(null);
  // Conteo a ciegas (D64): no se muestra cuánto debería haber; el servidor compara con el fondo fijo
  // o con lo que entregó el cajero anterior y, si no cuadra, pide la clave de un supervisor.
  const shownCounts = counts ?? {};
  const [mismatch, setMismatch] = useState(false);
  const [supervisor, setSupervisor] = useState({ username: '', password: '' });
  const counted = readCounts(shownCounts);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const available = (terminals.data ?? []).filter((t) => t.is_active);
  // Si hay una sola caja libre, queda elegida sin pedir un clic.
  const free = available.filter((t) => !t.open_session_id);
  const handoverTerminal = handover.data && free.some((t) => t.id === handover.data!.terminal_id) ? handover.data.terminal_id : null;
  const terminalId = selected ?? handoverTerminal ?? (free.length === 1 ? free[0].id : null);

  const typed = float.trim() === '' ? NaN : Number(float.replace(',', '.'));
  const amount = byDenomination ? (counted.invalid ? NaN : counted.total) : typed;
  const floatError = !byDenomination && float.trim() !== '' && (!Number.isFinite(typed) || typed < 0) ? 'Escribe un importe válido.' : undefined;

  async function open(event: React.FormEvent) {
    event.preventDefault();
    if (!terminalId || !Number.isFinite(amount) || amount < 0) return;
    if (mismatch && (!supervisor.username.trim() || !supervisor.password)) return setError('Escribe el usuario y la clave del supervisor.');
    if (mismatch && !notes.trim()) return setError('Explica en las notas por qué no cuadra el conteo.');
    setSaving(true);
    setError(null);
    try {
      onOpened(
        await posApi.openSession({
          terminal_id: terminalId,
          opening_float: Math.round(amount * 100) / 100,
          ...(byDenomination ? { opening_detail: counted.detail } : {}),
          notes: notes.trim() || undefined,
          ...(mismatch ? { supervisor: { username: supervisor.username.trim(), password: supervisor.password } } : {}),
        }),
      );
    } catch (err) {
      if (err instanceof ApiError && (err.body as { code?: string } | null)?.code === 'opening_mismatch') setMismatch(true);
      setSupervisor((s) => ({ ...s, password: '' }));
      setError(err instanceof ApiError ? err.message : 'No se pudo abrir la caja.');
      void terminals.refresh();
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className={styles.center}>
      <form className={styles.card} onSubmit={open}>
        <div>
          <Store size={32} aria-hidden="true" />
          <h1 className={styles.cardTitle}>Abrir caja</h1>
          <p className={styles.cardText}>
            {cashierName}: cuenta el efectivo con el que empiezas. Tu turno dura {shiftHours} horas desde que abres la caja.
          </p>
        </div>

        {terminals.loading ? (
          <Skeleton height={96} />
        ) : available.length === 0 ? (
          <p className={styles.error}>No tienes una caja asignada. Pide al administrador que te asigne una en Cajas y turnos.</p>
        ) : (
          <div className={styles.terminals} role="radiogroup" aria-label="Caja">
            {available.map((terminal) => {
              const busy = Boolean(terminal.open_session_id);
              const isSelected = terminal.id === terminalId;
              return (
                <button
                  key={terminal.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  disabled={busy}
                  className={[styles.terminal, isSelected && styles.terminalSelected].filter(Boolean).join(' ')}
                  onClick={() => setSelected(terminal.id)}
                >
                  <span>
                    <strong>{terminal.code}</strong> · {terminal.name}
                    <span className={styles.topbarMeta} style={{ display: 'block' }}>{terminal.branch_name}</span>
                  </span>
                  <span className={styles.topbarMeta}>{busy ? `En uso: ${terminal.open_session_cashier_name ?? 'otro cajero'}` : 'Libre'}</span>
                </button>
              );
            })}
          </div>
        )}

        {handover.data && (
          <p className={styles.notice}>
            Recibes la caja de {handover.data.from_cashier ?? 'otro cajero'} ({handover.data.terminal_code}). Cuenta el efectivo que te entregó: el sistema compara tu conteo con el suyo.
          </p>
        )}
        <div className={styles.quick}>
          <Button size="sm" variant={byDenomination ? 'primary' : 'secondary'} onClick={() => setByDenomination(true)}>Por denominación</Button>
          <Button size="sm" variant={byDenomination ? 'secondary' : 'primary'} onClick={() => setByDenomination(false)}>Solo el total</Button>
        </div>
        {byDenomination ? (
          <>
            <DenominationGrid counts={shownCounts} onChange={(c) => { setCounts(c); setMismatch(false); }} />
            {counted.invalid && <p className={styles.error}>Las cantidades deben ser números enteros.</p>}
            <div className={styles.status}><span>Fondo inicial</span><span>{formatMoney(counted.total)}</span></div>
          </>
        ) : (
          <Field label="Fondo inicial en efectivo (USD)" required error={floatError} hint="Billetes y monedas para dar vuelto.">
            <Input inputMode="decimal" autoComplete="off" value={float} onChange={(e) => { setFloat(e.target.value); setMismatch(false); }} placeholder="0,00" />
          </Field>
        )}
        <Field label={mismatch ? 'Por qué no cuadra (obligatorio)' : 'Notas (opcional)'}>
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
        </Field>

        {mismatch && (
          <div className={styles.inlineForm}>
            <Input aria-label="Usuario del supervisor" placeholder="Usuario del supervisor" autoComplete="off" value={supervisor.username} onChange={(e) => setSupervisor((s) => ({ ...s, username: e.target.value }))} />
            <Input aria-label="Clave del supervisor" placeholder="Clave" type="password" autoComplete="off" value={supervisor.password} onChange={(e) => setSupervisor((s) => ({ ...s, password: e.target.value }))} />
          </div>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}

        <Button type="submit" size="lg" block loading={saving} disabled={!terminalId || !Number.isFinite(amount) || amount < 0}>
          {mismatch ? 'Abrir con aprobación del supervisor' : 'Abrir caja'}
        </Button>
        <Button variant="ghost" icon={<LogOut size={16} />} onClick={onLogout}>
          Cambiar de usuario
        </Button>
        <span className={styles.note}>Hora del equipo: {formatDateTime(new Date())}</span>
      </form>
    </main>
  );
}
