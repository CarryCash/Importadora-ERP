'use client';

import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

export default function AcceptInvitationPage() {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [username, setUsername] = useState(''),
    [password, setPassword] = useState(''),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(false),
    [done, setDone] = useState(false);
  useEffect(() => {
    setToken(new URLSearchParams(window.location.search).get('token') || '');
  }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/security/accept-invitation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, username, password }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || 'No se pudo aceptar la invitación.');
      setDone(true);
      window.setTimeout(() => router.push('/login'), 1800);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error de conexión.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <main className="invite-shell">
      <form className="invite-card" onSubmit={submit}>
        <div className="invite-mark">I</div>
        <p className="invite-eyebrow">IMPORTADORA ERP</p>
        <h1>Activa tu acceso</h1>
        <p className="invite-copy">Crea tu usuario y contraseña para ingresar a la empresa.</p>
        <label>
          Nombre de usuario
          <input
            required
            minLength={3}
            maxLength={50}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
          />
        </label>
        <label>
          Contraseña
          <input
            required
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
        </label>
        {error && <p className="invite-error">{error}</p>}
        {done && <p className="invite-success">Acceso creado. Te llevamos al inicio de sesión…</p>}
        <button disabled={saving || done || !token}>
          {saving ? 'Activando…' : 'Crear acceso'}
        </button>
        {!token && <p className="invite-error">El enlace de invitación no contiene un token.</p>}
      </form>
      <style jsx>{`
        .invite-shell {
          min-height: 100vh;
          display: grid;
          place-items: center;
          background: #f4f7f6;
          padding: 24px;
          font-family: Arial, sans-serif;
        }
        .invite-card {
          width: min(100%, 440px);
          display: grid;
          gap: 16px;
          background: white;
          border: 1px solid #e1e9e6;
          border-radius: 24px;
          padding: 36px;
          box-shadow: 0 20px 60px #14352c12;
        }
        .invite-mark {
          width: 48px;
          height: 48px;
          display: grid;
          place-items: center;
          border-radius: 15px;
          background: #064035;
          color: white;
          font-size: 24px;
          font-weight: 800;
        }
        .invite-eyebrow {
          margin: 0;
          color: #0b7661;
          font-size: 11px;
          font-weight: 800;
          letter-spacing: 0.16em;
        }
        .invite-card h1 {
          margin: 0;
          font-size: 28px;
          color: #142822;
        }
        .invite-copy {
          margin: 0 0 4px;
          color: #687973;
        }
        .invite-card label {
          display: grid;
          gap: 7px;
          color: #243a32;
          font-size: 13px;
          font-weight: 700;
        }
        .invite-card input {
          height: 44px;
          border: 1px solid #d9e2de;
          border-radius: 10px;
          padding: 0 12px;
          font: inherit;
        }
        .invite-card button {
          height: 46px;
          border: 0;
          border-radius: 11px;
          background: #064035;
          color: white;
          font-weight: 700;
          cursor: pointer;
        }
        .invite-card button:disabled {
          opacity: 0.55;
        }
        .invite-error,
        .invite-success {
          margin: 0;
          font-size: 13px;
        }
        .invite-error {
          color: #b42318;
        }
        .invite-success {
          color: #087443;
        }
      `}</style>
    </main>
  );
}
