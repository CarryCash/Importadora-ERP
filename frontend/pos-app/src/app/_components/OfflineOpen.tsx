'use client';

import { useState } from 'react';
import { LogOut, WifiOff } from 'lucide-react';
import { Button, Field, Input } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import type { SessionReport } from '../pos-api';
import { checkCredential, loadCatalog, saveLocalSession, type LocalSession, type OfflineGrantStored } from '../offline';
import { DenominationGrid, readCounts } from './CashDialogs';
import styles from '../register.module.css';

/*
 * Abrir la caja sin servidor (D79). Solo si la empresa lo permite, el cajero ya trabajó en este equipo
 * (permiso firmado y vigente, catálogo guardado) y confirma su clave. El turno vive en el equipo y se
 * registra en el servidor al volver la conexión, marcado «abierto sin conexión» para revisión.
 */
export function OfflineOpen({
  userId,
  grant,
  onOpened,
  onLogout,
}: {
  userId: string;
  grant: OfflineGrantStored;
  onOpened: (local: LocalSession) => void;
  onLogout: () => void;
}) {
  const shape = (grant.session ?? {}) as Partial<SessionReport['session']>;
  const catalog = loadCatalog(grant.terminal_id);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const counted = readCounts(counts);
  const [password, setPassword] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now] = useState(() => Date.now());
  const expired = new Date(grant.expires_at).getTime() < now;
  const blocked = expired ? 'El permiso para abrir sin conexión de este equipo ya venció.' : !catalog ? 'Esta caja no tiene el catálogo guardado.' : null;

  async function open(event: React.FormEvent) {
    event.preventDefault();
    if (blocked || counted.invalid) return;
    setBusy(true);
    setError(null);
    try {
      if (!(await checkCredential(userId, password))) {
        setError('La clave no coincide con la guardada en este equipo.');
        return;
      }
      const openedAt = new Date().toISOString();
      const original = shape.opened_at && shape.shift_ends_at ? new Date(shape.shift_ends_at).getTime() - new Date(shape.opened_at).getTime() : 8 * 3_600_000;
      const local: LocalSession = {
        session_id: crypto.randomUUID(),
        terminal_id: grant.terminal_id,
        opened_at: openedAt,
        opening_float: counted.total,
        opening_detail: counted.detail,
        notes: notes.trim() || null,
        grant: grant.token,
        session: {
          ...shape,
          status: 'open',
          terminal_id: grant.terminal_id,
          opened_at: openedAt,
          shift_ends_at: new Date(Date.now() + Math.max(original, 3_600_000)).toISOString(),
          shift_expired: false,
          opening_float: counted.total,
          closed_at: null,
          closed_by_name: null,
          forced_close: false,
          z_number: null,
          closing_notes: null,
          count_detail: null,
        },
      };
      if (!saveLocalSession(userId, local)) {
        setError('No hay espacio en el equipo para guardar el turno.');
        return;
      }
      onOpened(local);
    } finally {
      setBusy(false);
      setPassword('');
    }
  }

  return (
    <main className={styles.center}>
      <form className={styles.card} onSubmit={open}>
        <div>
          <WifiOff size={32} aria-hidden="true" />
          <h1 className={styles.cardTitle}>Abrir caja sin conexión</h1>
          <p className={styles.cardText}>
            No hay conexión con el servidor. Puedes abrir la caja {shape.terminal_code ?? ''} {shape.terminal_name ? `· ${shape.terminal_name}` : ''} con tu clave: el turno se
            registra cuando vuelva la conexión y queda marcado «abierto sin conexión».
          </p>
        </div>
        {blocked ? (
          <p className={styles.error}>{blocked} Espera a que vuelva la conexión.</p>
        ) : (
          <>
            <DenominationGrid counts={counts} onChange={setCounts} />
            {counted.invalid && <p className={styles.error}>Las cantidades deben ser números enteros.</p>}
            <Field label="Notas (opcional)">
              <Input value={notes} maxLength={400} onChange={(e) => setNotes(e.target.value)} />
            </Field>
            <Field label="Tu clave" required hint="La misma con la que entraste por última vez en este equipo.">
              <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            {error && <p className={styles.error} role="alert">{error}</p>}
            <Button type="submit" size="lg" block loading={busy} disabled={!password || counted.invalid}>
              Abrir sin conexión
            </Button>
          </>
        )}
        <Button variant="ghost" icon={<LogOut size={16} />} onClick={onLogout}>
          Cambiar de usuario
        </Button>
        <span className={styles.note}>Permiso válido hasta {formatDateTime(grant.expires_at)}</span>
      </form>
    </main>
  );
}
