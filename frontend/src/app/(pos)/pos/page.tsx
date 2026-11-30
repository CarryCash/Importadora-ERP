'use client';

import Link from 'next/link';
import { Store } from 'lucide-react';
import { Skeleton } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import { useApiQuery } from '@/lib/api/query';
import { type SessionReport } from './pos-api';
import { OpenSession } from './_components/OpenSession';
import { Register } from './_components/Register';
import shell from '../pos.module.css';
import styles from './register.module.css';

/*
 * Punto de venta a pantalla completa (Etapa 2.4, docs/pos/DISENO_POS.md §5).
 *   - Sin permiso pos.access: aviso.
 *   - Sin sesión de caja abierta: apertura (caja + fondo inicial).
 *   - Con sesión: pantalla de venta, cobro, ticket, movimientos, reporte X y cierre con Z.
 * Toda la lógica de dinero la valida el backend; esta pantalla no decide importes.
 */
const CURRENT = '/api/pos/sessions/current';

export default function PosPage() {
  const { user, logout } = useAuth();
  const permissions = user?.permissions ?? [];
  const canSell = permissions.includes('pos.access');
  const canUseBackOffice = permissions.includes('dashboard.read');
  const current = useApiQuery<SessionReport | null>(canSell ? CURRENT : null, { staleTime: 0 });

  if (!canSell) {
    return (
      <main className={shell.placeholder}>
        <section className={shell.card}>
          <Store size={40} aria-hidden="true" style={{ margin: '0 auto' }} />
          <h1 className={shell.title}>Punto de venta</h1>
          <p className={shell.text}>Tu usuario no tiene acceso al punto de venta. Pide a un administrador el rol de cajero.</p>
          <div className={shell.actions}>
            <Link className={`${shell.link} ${shell.linkPrimary}`} href="/dashboard">
              Volver al back-office
            </Link>
          </div>
        </section>
      </main>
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
    return (
      <main className={styles.center}>
        <div className={styles.card}>
          <p className={styles.error} role="alert">{current.error.message}</p>
        </div>
      </main>
    );
  }

  if (!current.data) {
    return <OpenSession canUseBackOffice={canUseBackOffice} onOpened={() => void current.refresh()} />;
  }

  return (
    <Register
      key={current.data.session.id}
      session={current.data.session}
      canUseBackOffice={canUseBackOffice}
      canVoid={permissions.includes('pos.void')}
      onSessionClosed={() => void current.refresh()}
      onLogout={logout}
    />
  );
}
