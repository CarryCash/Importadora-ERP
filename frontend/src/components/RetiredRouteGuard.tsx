'use client';

import { usePathname, useRouter } from 'next/navigation';
import { Archive } from 'lucide-react';
import { Button, EmptyState } from '@/components/ui';
import { retiredRoute } from '@/modules/registry';

/**
 * Muestra un aviso en las pantallas retiradas del ERP (modules/registry.ts → RETIRED_ROUTES)
 * en lugar de cargarlas. El código de esas pantallas no se borra.
 */
export default function RetiredRouteGuard({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const retired = retiredRoute(pathname);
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
