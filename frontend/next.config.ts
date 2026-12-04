import type { NextConfig } from "next";

const nextConfig: NextConfig = {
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
