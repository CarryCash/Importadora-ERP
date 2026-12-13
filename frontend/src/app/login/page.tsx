'use client';

import React, { useEffect, useState } from 'react';
import { useAuth } from '../../components/AuthProvider';
import { useTheme } from '../../components/ThemeProvider';
import { Moon, Sun } from 'lucide-react';

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { login } = useAuth();
  const { theme, toggleTheme, preferences } = useTheme();
  // D85: instalación nueva sin usuarios → se ofrece crear el primer administrador.
  const [firstAdmin, setFirstAdmin] = useState(false);
  const { form, set, error: firstAdminError, saving, submit } = useFirstAdminForm((token, user) => login(token, user));

  useEffect(() => {
    let alive = true;
    fetch('/api/setup/first-admin')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (alive && data?.needed) setFirstAdmin(true);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, otp }),
      });

      const data = await response.json();

      if (response.ok) {
        // El POS es una aplicación aparte: un cajero (solo permisos de caja) no entra al ERP.
        const permissions: string[] = data.user?.permissions ?? [];
        const cashierOnly = permissions.includes('pos.access') && !permissions.includes('dashboard.read');
        if (cashierOnly) {
          void fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${data.access_token}` } }).catch(() => undefined);
          setError('Este usuario es de caja: ingresa desde la aplicación «Caja».');
        } else {
          login(data.access_token, data.user);
        }
      } else {
        setError(data.message || 'Error de autenticación');
      }
    } catch (err) {
      setError('Error al conectar con el servidor');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-container">
      <div className="login-card glass-card">
        <div className="login-header">
          {preferences.logoDataUrl && (
            <img
              src={preferences.logoDataUrl}
              alt=""
              style={{
                width: 52,
                height: 52,
                objectFit: 'contain',
                marginBottom: 12,
                borderRadius: 12,
              }}
            />
          )}
          <h1>{firstAdmin ? 'Bienvenido' : preferences.companyName}</h1>
          <p>{firstAdmin ? 'Sistema recién instalado: crea el usuario administrador.' : 'Bienvenido, por favor inicia sesión'}</p>
        </div>

        {firstAdmin ? (
      <form onSubmit={submit} className="login-form">
        <div className="form-group">
          <label htmlFor="fa-business">Nombre del negocio</label>
          <input id="fa-business" value={form.business_name} onChange={set('business_name')} maxLength={120} required autoFocus />
        </div>
        <div className="form-group">
          <label htmlFor="fa-name">Tu nombre</label>
          <input id="fa-name" value={form.full_name} onChange={set('full_name')} maxLength={150} required />
        </div>
        <div className="form-group">
          <label htmlFor="fa-user">Usuario para ingresar</label>
          <input id="fa-user" value={form.username} onChange={set('username')} autoComplete="username" pattern="[A-Za-z0-9._\-]{3,50}" title="De 3 a 50 letras, números, punto, guion o guion bajo" required />
        </div>
        <div className="form-group">
          <label htmlFor="fa-email">Correo (opcional)</label>
          <input id="fa-email" type="email" value={form.email} onChange={set('email')} maxLength={150} />
        </div>
        <div className="form-group">
          <label htmlFor="fa-pass">Contraseña (mínimo 12 caracteres)</label>
          <input id="fa-pass" type="password" value={form.password} onChange={set('password')} autoComplete="new-password" minLength={12} required />
        </div>
        <div className="form-group">
          <label htmlFor="fa-confirm">Repite la contraseña</label>
          <input id="fa-confirm" type="password" value={form.confirm} onChange={set('confirm')} autoComplete="new-password" minLength={12} required />
        </div>
        {firstAdminError && <div className="error-message">{firstAdminError}</div>}
        <button type="submit" disabled={saving} className="login-button">
          {saving ? 'Creando…' : 'Crear administrador y entrar'}
        </button>
      </form>
        ) : (
        <form onSubmit={handleSubmit} className="login-form">
          <div className="form-group">
            <label htmlFor="username">Usuario</label>
            <input
              id="username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Ej: admin"
              required
            />
          </div>

          <div className="form-group">
            <label htmlFor="password">Contraseña</label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              required
            />
          </div>

          <div className="form-group">
            <label htmlFor="otp">Código MFA (si está activado)</label>
            <input
              id="otp"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="000000"
            />
          </div>

          {error && <div className="error-message">{error}</div>}

          <button type="submit" disabled={loading} className="login-button">
            {loading ? 'Cargando...' : 'Entrar al Sistema'}
          </button>
        </form>
        )}

        <div className="theme-toggle-container">
          <button onClick={toggleTheme} className="theme-toggle">
            {theme === 'light' ? (
              <>
                <Moon size={16} /> Modo Oscuro
              </>
            ) : (
              <>
                <Sun size={16} /> Modo Claro
              </>
            )}
          </button>
        </div>
      </div>

      <style jsx>{`
        .login-container {
          display: flex;
          justify-content: center;
          align-items: center;
          min-height: 100vh;
          background: linear-gradient(135deg, var(--background) 0%, var(--secondary) 100%);
          padding: 20px;
        }

        .login-card {
          width: 100%;
          max-width: 400px;
          padding: 40px;
          text-align: center;
        }

        .login-header h1 {
          font-size: 2rem;
          margin-bottom: 8px;
          color: var(--primary);
        }

        .login-header p {
          color: var(--muted-foreground);
          font-size: 0.9rem;
          margin-bottom: 30px;
        }

        .login-form {
          text-align: left;
        }

        .form-group {
          margin-bottom: 20px;
        }

        .form-group label {
          display: block;
          margin-bottom: 8px;
          font-size: 0.85rem;
          font-weight: 500;
          color: var(--foreground);
        }

        .form-group input {
          width: 100%;
          padding: 12px 16px;
          border-radius: var(--radius);
          border: 1px solid var(--border);
          background: var(--background);
          color: var(--foreground);
          font-size: 1rem;
          outline: none;
          transition: border-color 0.2s;
        }

        .form-group input:focus {
          border-color: var(--primary);
        }

        .error-message {
          color: var(--destructive);
          font-size: 0.85rem;
          margin-bottom: 20px;
          text-align: center;
        }

        .login-button {
          width: 100%;
          padding: 14px;
          border-radius: var(--radius);
          background: var(--brand-surface);
          color: var(--primary-foreground);
          font-weight: 600;
          font-size: 1rem;
          margin-top: 10px;
          transition: opacity 0.2s;
        }

        .login-button:hover {
          opacity: 0.9;
        }

        .login-button:disabled {
          opacity: 0.6;
          cursor: not-allowed;
        }

        .theme-toggle-container {
          margin-top: 40px;
          border-top: 1px solid var(--border);
          padding-top: 20px;
        }

        .theme-toggle {
          background: none;
          color: var(--muted-foreground);
          font-size: 0.85rem;
          padding: 8px 16px;
          border-radius: var(--radius);
          border: 1px solid var(--border);
        }

        .theme-toggle:hover {
          background: var(--accent);
          color: var(--accent-foreground);
        }
      `}</style>
    </div>
  );
}

type LoggedUser = Parameters<ReturnType<typeof useAuth>['login']>[1];

/** D85: alta del primer administrador. El servidor la rechaza si ya existe algún usuario. */
function useFirstAdminForm(onDone: (token: string, user: LoggedUser) => void) {
  const [form, setForm] = useState({ business_name: '', full_name: '', username: '', email: '', password: '', confirm: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (form.password.length < 12) return setError('La contraseña debe tener al menos 12 caracteres.');
    if (form.password !== form.confirm) return setError('Las contraseñas no coinciden.');
    setSaving(true);
    try {
      const { confirm: _confirm, ...body } = form;
      void _confirm;
      const response = await fetch('/api/setup/first-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = Array.isArray(data.message) ? data.message.join(' ') : data.message;
        setError(message || 'No se pudo crear el administrador.');
        return;
      }
      // D86: al entrar por primera vez se abre el recorrido del sistema.
      try {
        localStorage.setItem('erp_tour_pending', '1');
      } catch {
        /* sin almacenamiento: el recorrido queda en el menú del usuario */
      }
      onDone(data.access_token, data.user);
    } catch {
      setError('Error al conectar con el servidor');
    } finally {
      setSaving(false);
    }
  };

  return { form, set, error, saving, submit };
}
