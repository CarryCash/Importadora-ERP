'use client';

import { useEffect, useState } from 'react';
import { Skeleton } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { useOnChange } from '@/lib/use-on-change';
import { type SessionReport } from './pos-api';
import { loadGrant, loadLocalSession, rememberSessionShape, syncLocalSession, type LocalSession } from './offline';
import { OfflineOpen } from './_components/OfflineOpen';
import { OpenSession } from './_components/OpenSession';
import { PosLogin } from './_components/PosLogin';
import { Register } from './_components/Register';
import styles from './register.module.css';

/*
 * Punto de venta: aplicación aparte del ERP (misma base de datos y API, sesión propia).
 *   - Sin sesión de POS: login de cajero.
 *   - Sin caja abierta: apertura de la caja asignada (empieza el turno).
 *   - Con caja abierta: venta, cobro, ticket, movimientos, reporte X y cierre con Z.
 *   - Sin servidor (D79): si la empresa lo permite, el cajero abre el turno en el equipo y se registra
 *     cuando vuelve la conexión.
 * Toda la lógica de dinero la valida el backend; esta pantalla no decide importes.
 */
const CURRENT = '/api/pos/sessions/current';

/** No hay servidor (sin red, o el proxy no llega al backend). */
const unreachable = (error: unknown) => error instanceof ApiError && (error.status === 0 || error.status >= 502);

export default function PosPage() {
  const { user, token, isLoading, logout } = useAuth();
  const permissions = user?.permissions ?? [];
  const canSell = Boolean(token) && permissions.includes('pos.access');
  const current = useApiQuery<SessionReport | null>(canSell ? CURRENT : null, { staleTime: 0 });
  const userId = user?.id ?? null;
  const [local, setLocal] = useState<LocalSession | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Turno abierto sin servidor guardado en el equipo (se lee al entrar).
  useOnChange(userId, (id) => setLocal(id ? loadLocalSession(id) : null));

  // Datos de la caja para un futuro turno sin servidor.
  const session = current.data?.session;
  useEffect(() => {
    if (userId && session) rememberSessionShape(userId, session as unknown as Record<string, unknown>);
  }, [userId, session]);

  // Con servidor, el turno abierto sin conexión se registra y la pantalla pasa a la sesión real.
  const serverUp = Boolean(current.data !== undefined && !current.error) || (current.error && !unreachable(current.error));
  useEffect(() => {
    if (!userId || !local || !serverUp) return;
    let alive = true;
    void syncLocalSession(userId).then((problem) => {
      if (!alive) return;
      setSyncError(problem);
      if (!problem) {
        setLocal(null);
        void current.refresh();
      }
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- se reintenta cuando cambia el estado del servidor
  }, [userId, local, serverUp]);

  // Sin servidor con un turno local: se reintenta al volver la red y cada 30 s.
  useEffect(() => {
    if (!local || serverUp) return;
    const retry = () => void current.refresh();
    window.addEventListener('online', retry);
    const timer = setInterval(retry, 30_000);
    return () => {
      window.removeEventListener('online', retry);
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- current.refresh es estable para esta ruta
  }, [local, serverUp]);

  if (isLoading) {
    return (
      <main className={styles.center}>
        <div className={styles.card}>
          <Skeleton height={32} />
          <Skeleton height={160} />
        </div>
      </main>
    );
  }

  if (!token || !user) return <PosLogin />;
  if (!canSell) return <PosLogin notice="Este usuario no tiene acceso al punto de venta." />;

  const registerProps = {
    canVoid: permissions.includes('pos.void'),
    canMargin: permissions.includes('pos.margin'),
    canPrice: permissions.includes('pos.price'),
    canSupervise: permissions.includes('pos.supervise'),
    onSessionClosed: () => void current.refresh(),
    onLogout: logout,
  };

  // Turno abierto sin servidor que aún no se registra: se sigue vendiendo con él.
  if (local && current.data?.session.id !== local.session_id) {
    return (
      <>
        {syncError && (
          <p className={styles.error} role="alert">
            Turno abierto sin conexión: {syncError}
          </p>
        )}
        <Register key={local.session_id} session={local.session as unknown as SessionReport['session']} {...registerProps} />
      </>
    );
  }

  if (current.loading) {
    return (
      <main className={styles.center}>
        <div className={styles.card}>
          <Skeleton height={32} />
          <Skeleton height={160} />
        </div>
      </main>
    );
  }

  if (current.error) {
    const grant = userId && unreachable(current.error) ? loadGrant(userId) : null;
    if (grant && userId) return <OfflineOpen userId={userId} grant={grant} onLogout={logout} onOpened={setLocal} />;
    return (
      <main className={styles.center}>
        <div className={styles.card}>
          <p className={styles.error} role="alert">{current.error.message}</p>
        </div>
      </main>
    );
  }

  if (!current.data) {
    return <OpenSession cashierName={user.full_name || user.username} onLogout={logout} onOpened={() => void current.refresh()} />;
  }

  return <Register key={current.data.session.id} session={current.data.session} {...registerProps} />;
}
