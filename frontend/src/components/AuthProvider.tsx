'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

interface User {
  id?: string;
  username: string;
  full_name?: string;
  email?: string;
  avatar_url?: string;
  company_id?: string;
  branch_id?: string;
  permissions?: string[];
  role?: string;
  roles?: string[];
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  login: (token: string, user: User) => void;
  updateUser: (user: Partial<User>) => void;
  logout: () => void;
  isLoading: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// Endpoints donde un 401 NO significa "sesión vencida":
// - login: credenciales incorrectas.
// - logout: la sesión ya no existe; no debe provocar otra redirección.
// - accept-invitation: no usa sesión.
// - PATCH /api/users/me: el backend responde 401 si la contraseña actual es
//   incorrecta al cambiarla (users.service.ts); cerrar sesión ahí sería un error.
const NON_SESSION_401 = [
  { method: 'POST', path: '/api/auth/login' },
  { method: 'POST', path: '/api/auth/logout' },
  { method: 'POST', path: '/api/security/accept-invitation' },
  { method: 'PATCH', path: '/api/users/me' },
];

function isSessionRequest(input: RequestInfo | URL, init: RequestInit | undefined, token: string) {
  const request = input instanceof Request ? input : null;
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(rawUrl, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) return false;

  const method = (init?.method || request?.method || 'GET').toUpperCase();
  if (NON_SESSION_401.some((rule) => rule.method === method && rule.path === url.pathname))
    return false;

  // Solo cuenta si la petición llevaba el token vigente: una respuesta tardía
  // de una sesión anterior no debe cerrar la sesión nueva.
  const headers = new Headers(init?.headers ?? request?.headers);
  return headers.get('Authorization') === `Bearer ${token}`;
}

export default function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const router = useRouter();

  useEffect(() => {
    try {
      const savedToken = localStorage.getItem('token');
      const savedUser = localStorage.getItem('user');

      if (!savedToken || !savedUser) {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        return;
      }

      const parsedUser: unknown = JSON.parse(savedUser);
      if (!parsedUser || typeof parsedUser !== 'object' || !('username' in parsedUser)) {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        return;
      }

      setToken(savedToken);
      setUser(parsedUser as User);
    } catch {
      // A malformed or inaccessible local session must never keep the app on
      // the startup screen. Discard it and let the route guard send the user
      // to sign in again.
      try {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
      } catch {
        // Storage can be disabled by the browser; in-memory auth stays empty.
      }
      setToken(null);
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const login = (newToken: string, newUser: User) => {
    setToken(newToken);
    setUser(newUser);
    localStorage.setItem('token', newToken);
    localStorage.setItem('user', JSON.stringify(newUser));
    router.push('/dashboard');
  };

  const logout = () => {
    if (token)
      void fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => undefined);
    setToken(null);
    setUser(null);
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    router.push('/login');
  };

  const updateUser = useCallback((updates: Partial<User>) => {
    setUser((current) => {
      if (!current) return current;
      const next = { ...current, ...updates };
      localStorage.setItem('user', JSON.stringify(next));
      return next;
    });
  }, []);

  // Sesión vencida o revocada: si el backend responde 401 a una petición que
  // llevaba el token actual, se limpia la sesión y se vuelve al login.
  //
  // TEMPORAL: hoy hay ~200 llamadas fetch repartidas por las páginas y no
  // existe un cliente HTTP común, así que se intercepta window.fetch en un solo
  // lugar. Cuando exista lib/api/client.ts (Fase 2) esta lógica se mueve ahí y
  // se elimina el interceptor.
  useEffect(() => {
    if (!token) return;
    const originalFetch = window.fetch;
    const interceptedFetch: typeof window.fetch = async (input, init) => {
      const response = await originalFetch(input, init);
      if (response.status === 401 && isSessionRequest(input, init, token)) {
        setToken(null);
        setUser(null);
        try {
          localStorage.removeItem('token');
          localStorage.removeItem('user');
        } catch {
          // Si el almacenamiento está bloqueado, basta con limpiar el estado.
        }
        router.replace('/login');
      }
      return response;
    };
    window.fetch = interceptedFetch;
    return () => {
      // Solo se restaura si nadie más lo reemplazó después.
      if (window.fetch === interceptedFetch) window.fetch = originalFetch;
    };
  }, [token, router]);

  return (
    <AuthContext.Provider value={{ user, token, login, updateUser, logout, isLoading }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
