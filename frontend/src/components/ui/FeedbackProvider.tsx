'use client';

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { Field, Textarea } from './Field';
import styles from './Feedback.module.css';

/*
 * Sustituye a window.alert / confirm / prompt (26 usos en el código actual).
 * Los diálogos nativos del navegador bloquean toda la página, no se pueden
 * estilizar, no respetan el tema y su texto no se controla. Estas funciones
 * devuelven una Promise, así que el código que las usa se lee igual:
 *
 *   if (!(await confirm({ title: 'Anular venta', danger: true }))) return;
 *   const reason = await prompt({ title: 'Motivo de la anulación' });
 */

interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Acción destructiva: el botón principal se muestra en rojo. */
  danger?: boolean;
}

interface PromptOptions extends ConfirmOptions {
  label?: string;
  /** Texto mínimo exigido (p. ej. un motivo obligatorio). */
  minLength?: number;
}

type ToastTone = 'success' | 'error' | 'info';

interface FeedbackContextValue {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  prompt: (options: PromptOptions) => Promise<string | null>;
  toast: (message: string, tone?: ToastTone) => void;
}

const FeedbackContext = createContext<FeedbackContextValue | null>(null);

type Pending =
  | { kind: 'confirm'; options: ConfirmOptions; resolve: (value: boolean) => void }
  | { kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void };

interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
}

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [reason, setReason] = useState('');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextToastId = useRef(1);

  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => setPending({ kind: 'confirm', options, resolve })),
    [],
  );

  const prompt = useCallback(
    (options: PromptOptions) =>
      new Promise<string | null>((resolve) => {
        setReason('');
        setPending({ kind: 'prompt', options, resolve });
      }),
    [],
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const toast = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      const id = nextToastId.current++;
      setToasts((current) => [...current, { id, message, tone }]);
      window.setTimeout(() => dismissToast(id), tone === 'error' ? 8000 : 4000);
    },
    [dismissToast],
  );

  const close = (accepted: boolean) => {
    if (!pending) return;
    if (pending.kind === 'confirm') pending.resolve(accepted);
    else pending.resolve(accepted ? reason.trim() : null);
    setPending(null);
  };

  const value = useMemo(() => ({ confirm, prompt, toast }), [confirm, prompt, toast]);
  const options = pending?.options;
  const minLength = pending?.kind === 'prompt' ? (pending.options.minLength ?? 1) : 0;
  const canAccept = pending?.kind !== 'prompt' || reason.trim().length >= minLength;

  return (
    <FeedbackContext.Provider value={value}>
      {children}

      <Dialog
        open={pending !== null}
        onClose={() => close(false)}
        title={options?.title ?? ''}
        footer={
          <>
            <Button variant="secondary" onClick={() => close(false)}>
              {options?.cancelLabel ?? 'Cancelar'}
            </Button>
            <Button
              variant={options?.danger ? 'danger' : 'primary'}
              disabled={!canAccept}
              onClick={() => close(true)}
            >
              {options?.confirmLabel ?? 'Aceptar'}
            </Button>
          </>
        }
      >
        {options?.message && <p className={styles.message}>{options.message}</p>}
        {pending?.kind === 'prompt' && (
          <Field
            className={styles.reason}
            label={pending.options.label ?? 'Motivo'}
            required
            hint={minLength > 1 ? `Mínimo ${minLength} caracteres.` : undefined}
          >
            <Textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              autoFocus
            />
          </Field>
        )}
      </Dialog>

      <div className={styles.toasts} role="status" aria-live="polite">
        {toasts.map((item) => (
          <div key={item.id} className={`${styles.toast} ${styles[item.tone]}`}>
            <span className={styles.toastText}>{item.message}</span>
            <button
              type="button"
              className={styles.toastClose}
              aria-label="Cerrar aviso"
              onClick={() => dismissToast(item.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </FeedbackContext.Provider>
  );
}

export function useFeedback() {
  const context = useContext(FeedbackContext);
  if (!context) throw new Error('useFeedback debe usarse dentro de <FeedbackProvider>');
  return context;
}
