import path from 'node:path';
import type { NextConfig } from 'next';

/*
 * Caja (D84): el POS se compila como sitio estático y va dentro de la aplicación de escritorio
 * (pos-desktop). No hay servidor web del POS: la app sirve estos archivos y pasa /api y /uploads
 * al servidor de la oficina. Comparte componentes con el ERP (frontend/src) por el alias @/.
 */
const nextConfig: NextConfig = {
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
  poweredByHeader: false,
  env: { NEXT_PUBLIC_APP_AREA: 'pos' },
  turbopack: { root: path.join(__dirname, '..', '..') },
};

export default nextConfig;
