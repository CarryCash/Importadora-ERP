'use client';

import { useState } from 'react';
import { LogOut, Store } from 'lucide-react';
import { Button, Field, Input, Skeleton } from '@/components/ui';
import { useApiQuery } from '@/lib/api/query';
import { ApiError } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';
import { posApi, type SessionReport, type Terminal } from '../pos-api';
import styles from '../register.module.css';

/**
 * Apertura de caja. El cajero ve solo la caja que le asignó el administrador (un supervisor
 * ve todas). Al abrir empieza su turno, que dura las horas configuradas (8 por defecto).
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
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const available = (terminals.data ?? []).filter((t) => t.is_active);
  // Si hay una sola caja libre, queda elegida sin pedir un clic.
  const free = available.filter((t) => !t.open_session_id);
  const terminalId = selected ?? (free.length === 1 ? free[0].id : null);

  const amount = float.trim() === '' ? NaN : Number(float.replace(',', '.'));
  const floatError = float.trim() !== '' && (!Number.isFinite(amount) || amount < 0) ? 'Escribe un importe válido.' : undefined;

  async function open(event: React.FormEvent) {
    event.preventDefault();
    if (!terminalId || !Number.isFinite(amount) || amount < 0) return;
    setSaving(true);
    setError(null);
    try {
      onOpened(await posApi.openSession({ terminal_id: terminalId, opening_float: Math.round(amount * 100) / 100, notes: notes.trim() || undefined }));
    } catch (err) {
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

        <Field label="Fondo inicial en efectivo (USD)" required error={floatError} hint="Billetes y monedas para dar vuelto.">
          <Input inputMode="decimal" autoComplete="off" value={float} onChange={(e) => setFloat(e.target.value)} placeholder="0,00" />
        </Field>
        <Field label="Notas (opcional)">
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
        </Field>

        {error && <p className={styles.error} role="alert">{error}</p>}

        <Button type="submit" size="lg" block loading={saving} disabled={!terminalId || !Number.isFinite(amount) || amount < 0}>
          Abrir caja
        </Button>
        <Button variant="ghost" icon={<LogOut size={16} />} onClick={onLogout}>
          Cambiar de usuario
        </Button>
        <span className={styles.note}>Hora del equipo: {formatDateTime(new Date())}</span>
      </form>
    </main>
  );
}
