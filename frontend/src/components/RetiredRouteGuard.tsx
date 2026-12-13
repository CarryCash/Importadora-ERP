'use client';

import { usePathname, useRouter } from 'next/navigation';
import { Archive, PowerOff } from 'lucide-react';
import { Button, EmptyState } from '@/components/ui';
import { useTheme } from '@/components/ThemeProvider';
import { disabledModuleFor, retiredRoute } from '@/modules/registry';

/**
 * Muestra un aviso en las pantallas retiradas del ERP (modules/registry.ts → RETIRED_ROUTES)
 * en lugar de cargarlas. El código de esas pantallas no se borra.
 * D82: también en las pantallas de una función apagada para la empresa (Configuración → Funciones).
 */
export default function RetiredRouteGuard({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { preferences } = useTheme();
  const retired = retiredRoute(pathname);
  const off = retired ? null : disabledModuleFor(pathname, preferences.enabledModules);
  if (off) {
    return (
      <main className="dashboard-content">
        <EmptyState
          icon={<PowerOff size={32} aria-hidden="true" />}
          title={`${off.name}: función apagada`}
          description="Tu empresa no usa esta función. Sus datos se conservan; el administrador puede encenderla en Configuración → Tipo de negocio y funciones."
          action={<Button onClick={() => router.push('/dashboard')}>Ir al inicio</Button>}
        />
      </main>
    );
  }
  if (!retired) return <>{children}</>;
  return (
    <main className="dashboard-content">
      <EmptyState
        icon={<Archive size={32} aria-hidden="true" />}
        title={`${retired.name}: pantalla retirada`}
        description={`${retired.reason} Se quitó del menú para simplificar el ERP; sus datos se conservan.`}
        action={<Button onClick={() => router.push('/dashboard')}>Ir al inicio</Button>}
      />
    </main>
  );
}
