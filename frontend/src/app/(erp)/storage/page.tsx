import { redirect } from 'next/navigation';

/** Bodega se simplificó (2026-12-01): ubicaciones y reubicación están en Bodegas y ubicaciones. */
export default function BodegaLegacyRedirect() {
  redirect('/warehouses');
}
