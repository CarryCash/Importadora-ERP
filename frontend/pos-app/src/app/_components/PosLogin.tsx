'use client';

import { useState } from 'react';
import { Store } from 'lucide-react';
import { Button, Field, Input } from '@/components/ui';
import { useAuth } from '@/components/AuthProvider';
import styles from '../register.module.css';
import { rememberCredential } from '../offline';

/**
 * Login del punto de venta. Es independiente del ERP: guarda su propia sesión, así un
 * cajero entra con su usuario aunque en el mismo equipo haya un administrador en el ERP.
 */
export function PosLogin({ notice }: { notice?: string }) {
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(notice ?? null);
  const [loading, setLoading] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!username.trim() || !password) return;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data?.message || 'Usuario o clave incorrectos.');
        return;
      }
      if (!(data.user?.permissions ?? []).includes('pos.access')) {
        void fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${data.access_token}` } }).catch(() => undefined);
        setError('Este usuario no tiene acceso al punto de venta. Pide al administrador el rol de cajero.');
        return;
      }
      // D79: huella de la clave para poder abrir la caja sin servidor (solo si la empresa lo permite).
      if (data.user?.id) void rememberCredential(data.user.id, password);
      login(data.access_token, data.user);
    } catch {
      setError('No se pudo conectar con el servidor.');
    } finally {
      setLoading(false);
      setPassword('');
    }
  }

  return (
    <main className={styles.center}>
      <form className={styles.card} onSubmit={submit}>
        <div>
          <Store size={32} aria-hidden="true" />
          <h1 className={styles.cardTitle}>Punto de venta</h1>
          <p className={styles.cardText}>Ingresa con tu usuario de cajero.</p>
        </div>
        <Field label="Usuario">
          <Input value={username} autoComplete="username" onChange={(e) => setUsername(e.target.value)} autoFocus />
        </Field>
        <Field label="Clave">
          <Input type="password" value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" block loading={loading} disabled={!username.trim() || !password}>
          Ingresar
        </Button>
      </form>
    </main>
  );
}
