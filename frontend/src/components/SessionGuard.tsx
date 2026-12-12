'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from './AuthProvider';

// Rutas que se pueden ver sin sesión. La raíz decide por sí misma a dónde ir.
// /pos tiene su propio login dentro de la pantalla de caja (aplicación aparte).
const PUBLIC_PATHS = new Set(['/', '/login', '/accept-invitation', '/pos', '/pos/display']);
// El catálogo de componentes solo existe en desarrollo (en producción da 404).
if (process.env.NODE_ENV !== 'production') PUBLIC_PATHS.add('/design-system');

/**
 * Protección de rutas en el cliente.
 *
 * El token vive en localStorage, que solo existe en el navegador; por eso la
 * comprobación no puede hacerse en el servidor (proxy de Next) sin cambiar el
 * backend para usar cookies. La seguridad real la sigue aplicando el backend
 * en cada petición: esto solo evita mostrar pantallas vacías sin sesión.
 */
export default function SessionGuard({ children }: { children: React.ReactNode }) {
  const { token, isLoading } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const isPublic = PUBLIC_PATHS.has(pathname);
  const mustRedirect = !isPublic && !isLoading && !token;

  useEffect(() => {
    if (mustRedirect) router.replace('/login');
  }, [mustRedirect, router]);

  if (isPublic) return <>{children}</>;
  if (isLoading || !token) {
    return (
      <div className="session-loading" role="status" aria-live="polite">
        Verificando sesión…
      </div>
    );
  }
  return <>{children}</>;
}
