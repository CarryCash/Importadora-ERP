'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Bell, CheckCheck } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { useAuth } from './AuthProvider';
import styles from './NotificationBell.module.css';

/*
 * Notificaciones del ERP y del negocio (al lado del botón de tema).
 *   Pendientes: lo que requiere atención ahora (turnos vencidos, lotes por vencer, cobros vencidos…).
 *   Actividad: lo que pasó en los últimos 7 días; el número rojo cuenta lo nuevo desde que la abriste.
 */

type Severity = 'danger' | 'warning' | 'info' | 'success';

interface NotificationsResponse {
  pending: Array<{ id: string; severity: Severity; title: string; detail?: string; href: string }>;
  activity: Array<{ id: string; at: string; severity: Severity; title: string; detail?: string | null; href: string; actor?: string | null; unread: boolean }>;
  unread_activity: number;
  urgent: number;
}

const REFRESH_MS = 60_000;

function timeAgo(iso: string) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return 'ahora';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'ayer' : `hace ${days} días`;
}

export default function NotificationBell() {
  const { user } = useAuth();
  const canSee = user?.role === 'admin' || Boolean(user?.permissions?.includes('dashboard.read'));
  const data = useApiQuery<NotificationsResponse>(canSee ? '/api/notifications' : null, { staleTime: 30_000 });
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'pending' | 'activity'>('pending');
  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Se actualiza sola cada minuto.
  const refreshRef = useRef(data.refresh);
  useEffect(() => {
    refreshRef.current = data.refresh;
  });
  useEffect(() => {
    if (!canSee) return;
    const timer = setInterval(() => void refreshRef.current(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [canSee]);

  // Cerrar al hacer clic fuera o con Escape.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!panelRef.current?.contains(e.target as Node) && !buttonRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!canSee) return null;

  const d = data.data;
  const unread = d?.unread_activity ?? 0;
  const pendingCount = d?.pending.length ?? 0;
  const badge = unread + (d?.urgent ?? 0);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      setTab(unread > 0 && !(d?.urgent ?? 0) ? 'activity' : 'pending');
      void data.refresh();
    } else if (unread > 0) {
      // Al cerrar, lo visto queda como leído.
      await api.post('/api/notifications/seen').catch(() => undefined);
      void data.refresh();
    }
  }

  async function markAllRead() {
    await api.post('/api/notifications/seen').catch(() => undefined);
    void data.refresh();
  }

  return (
    <div className={styles.wrap}>
      <button
        ref={buttonRef}
        type="button"
        className="topbar-theme-button"
        aria-label={badge ? `Notificaciones: ${badge} nuevas` : 'Notificaciones'}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Notificaciones"
        onClick={() => void toggle()}
      >
        <Bell size={19} />
        {badge > 0 && <span className={[styles.badge, (d?.urgent ?? 0) > 0 && styles.badgeUrgent].filter(Boolean).join(' ')}>{badge > 99 ? '99+' : badge}</span>}
      </button>

      {open && (
        <div ref={panelRef} className={styles.panel} role="dialog" aria-label="Notificaciones">
          <div className={styles.head}>
            <strong>Notificaciones</strong>
            {unread > 0 && (
              <button type="button" className={styles.linkButton} onClick={() => void markAllRead()}>
                <CheckCheck size={14} aria-hidden="true" /> Marcar como leídas
              </button>
            )}
          </div>
          <div className={styles.tabs} role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'pending'} className={tab === 'pending' ? styles.tabActive : undefined} onClick={() => setTab('pending')}>
              Pendientes{pendingCount ? ` (${pendingCount})` : ''}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'activity'} className={tab === 'activity' ? styles.tabActive : undefined} onClick={() => setTab('activity')}>
              Actividad{unread ? ` (${unread} nuevas)` : ''}
            </button>
          </div>

          <div className={styles.body}>
            {data.loading && !d && <p className={styles.empty}>Cargando…</p>}
            {data.error && <p className={styles.empty}>{data.error.message}</p>}
            {d && tab === 'pending' &&
              (d.pending.length === 0 ? (
                <p className={styles.empty}>Todo en orden: no hay pendientes.</p>
              ) : (
                <ul className={styles.list}>
                  {d.pending.map((p) => (
                    <li key={p.id}>
                      <Link href={p.href} className={styles.item} onClick={() => setOpen(false)}>
                        <span className={`${styles.dot} ${styles[p.severity]}`} aria-hidden="true" />
                        <span>
                          <span className={styles.title}>{p.title}</span>
                          {p.detail && <span className={styles.detail}>{p.detail}</span>}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ))}
            {d && tab === 'activity' &&
              (d.activity.length === 0 ? (
                <p className={styles.empty}>Sin actividad en los últimos 7 días.</p>
              ) : (
                <ul className={styles.list}>
                  {d.activity.map((a) => (
                    <li key={a.id}>
                      <Link href={a.href} className={[styles.item, a.unread && styles.unread].filter(Boolean).join(' ')} onClick={() => setOpen(false)}>
                        <span className={`${styles.dot} ${styles[a.severity]}`} aria-hidden="true" />
                        <span>
                          <span className={styles.title}>{a.title}</span>
                          {a.detail && <span className={styles.detail}>{a.detail}</span>}
                          <span className={styles.meta}>
                            {timeAgo(a.at)}
                            {a.actor ? ` · ${a.actor}` : ''}
                          </span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
