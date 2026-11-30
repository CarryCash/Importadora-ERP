'use client';

import { Skeleton } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { useApiQuery } from '@/lib/api/query';
import { type SessionReport } from './pos-api';
import { OpenSession } from './_components/OpenSession';
import { PosLogin } from './_components/PosLogin';
import { Register } from './_components/Register';
import styles from './register.module.css';

/*
 * Punto de venta: aplicación aparte del ERP (misma base de datos y API, sesión propia).
 *   - Sin sesión de POS: login de cajero.
 *   - Sin caja abierta: apertura de la caja asignada (empieza el turno).
 *   - Con caja abierta: venta, cobro, ticket, movimientos, reporte X y cierre con Z.
 * Toda la lógica de dinero la valida el backend; esta pantalla no decide importes.
 */
const CURRENT = '/api/pos/sessions/current';

export default function PosPage() {
  const { user, token, isLoading, logout } = useAuth();
  const permissions = user?.permissions ?? [];
  const canSell = Boolean(token) && permissions.includes('pos.access');
  const current = useApiQuery<SessionReport | null>(canSell ? CURRENT : null, { staleTime: 0 });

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

  return (
    <Register
      key={current.data.session.id}
      session={current.data.session}
      canVoid={permissions.includes('pos.void')}
      onSessionClosed={() => void current.refresh()}
      onLogout={logout}
    />
  );
}
