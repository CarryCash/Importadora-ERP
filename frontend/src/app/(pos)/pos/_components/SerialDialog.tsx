'use client';

import { useState } from 'react';
import { Button, Dialog } from '@/components/ui';
import type { CartLine } from '../pos-api';
import styles from '../register.module.css';

/**
 * Series o IMEI de una línea (D49). Con D64 el panel de la línea desapareció: si un producto con serie
 * se agregó sin escanearla, el cajero la escanea aquí. Una serie por unidad.
 */
export function SerialDialog({
  line,
  onAdd,
  onRemove,
  onClose,
}: {
  line: CartLine;
  /** Devuelve el error si la serie no está disponible. */
  onAdd: (serial: string) => Promise<string | null>;
  onRemove: (serial: string) => void;
  onClose: () => void;
}) {
  const [serial, setSerial] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = line.serials?.length ?? 0;

  async function add() {
    if (!serial.trim() || checking) return;
    setChecking(true);
    setError(null);
    const problem = await onAdd(serial);
    setChecking(false);
    if (problem) return setError(problem);
    setSerial('');
    if (done + 1 >= line.quantity) onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Escanear series"
      description={`${line.product.name} · ${done} de ${line.quantity}`}
      footer={<Button variant="secondary" onClick={onClose}>Listo</Button>}
    >
      <div className={styles.stack}>
        <label className={styles.field}>
          <span>Serie o IMEI</span>
          <input
            autoFocus
            value={serial}
            placeholder="Escanea la serie de cada unidad"
            onChange={(e) => setSerial(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void add();
              }
            }}
          />
        </label>
        {done > 0 && (
          <div className={styles.serialChips}>
            {(line.serials ?? []).map((s) => (
              <button key={s} type="button" className={styles.tag} onClick={() => onRemove(s)} aria-label={`Quitar la serie ${s}`}>
                {s} ×
              </button>
            ))}
          </div>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
