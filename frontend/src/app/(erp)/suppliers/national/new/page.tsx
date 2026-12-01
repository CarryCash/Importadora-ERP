import { redirect } from 'next/navigation';

/** Proveedores se redujo a una sola pantalla (2026-12-01): las rutas antiguas llevan a la lista. */
export default function SupplierLegacyRedirect() {
  redirect('/suppliers');
}
