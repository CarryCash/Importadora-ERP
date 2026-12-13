import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // D83: cabeceras de seguridad para todas las páginas (la cámara queda permitida para leer códigos de barras).
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(), payment=()' },
      ],
    }];
  },
  // Permite levantar un segundo servidor de desarrollo (p. ej. contra la base de prueba) sin chocar con el principal.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  async rewrites() {
    const backend = process.env.BACKEND_URL || 'http://localhost:3001';
    return [{
      source: '/api/:path*',
      destination: `${backend}/api/:path*`,
    }, {
      source: '/uploads/:path*',
      destination: `${backend}/uploads/:path*`,
    }];
  },
};

export default nextConfig;
