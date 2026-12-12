'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import styles from './Dialog.module.css';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  size?: 'md' | 'wide';
  /** Si es false, Escape y el clic fuera no cierran (p. ej. mientras se guarda). */
  dismissible?: boolean;
}

/**
 * Modal basado en el elemento nativo <dialog> con showModal().
 *
 * Por qué nativo: el navegador ya resuelve lo difícil de un modal accesible:
 * bloquea el resto de la página (inert), mantiene el foco dentro, cierra con
 * Escape y devuelve el foco al elemento que lo abrió. Reimplementarlo con divs
 * (como hacen hoy las ~22 variantes de .modal-overlay) suele dejar fallos de
 * teclado y lector de pantalla.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  dismissible = true,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  // Sincroniza la prop `open` con el estado del elemento nativo.
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // showModal() enfoca el primer control del diálogo. La prop autoFocus de React no
      // sirve aquí (no deja el atributo en el DOM), así que se marca con data-autofocus.
      dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={[styles.dialog, size === 'wide' && styles.wide].filter(Boolean).join(' ')}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        // Escape: el navegador cerraría el diálogo por su cuenta; lo
        // impedimos y dejamos que el estado de React decida.
        event.preventDefault();
        if (dismissible) onClose();
      }}
      onClick={(event) => {
        // Un clic cuyo destino es el propio <dialog> cae en el fondo (backdrop).
        if (dismissible && event.target === event.currentTarget) onClose();
      }}
    >
      <div className={styles.header} data-part="header">
        <div>
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          {description && (
            <p id={descriptionId} className={styles.description}>
              {description}
            </p>
          )}
        </div>
        {dismissible && (
          <button type="button" className={styles.close} onClick={onClose} aria-label="Cerrar">
            <X size={18} aria-hidden="true" />
          </button>
        )}
      </div>
      {children && <div className={styles.body} data-part="body">{children}</div>}
      {footer && <div className={styles.footer} data-part="footer">{footer}</div>}
    </dialog>
  );
}
