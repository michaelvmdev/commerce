import { resolve } from 'node:path';
import type { NextConfig } from 'next';

/** Raíz del monorepo: Turbopack y el trazado de archivos deben ver `packages/ui`. */
const monorepoRoot = resolve(process.cwd(), '..');

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Culqi Checkout abre su formulario de pago en un iframe propio: `payment` queda para la página.
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(self)' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
];

const config: NextConfig = {
  poweredByHeader: false,
  // Las instrucciones para agentes van en CLAUDE.md (convención del monorepo).
  agentRules: false,
  experimental: { agentUpgrade: false },
  reactStrictMode: true,
  transpilePackages: ['@commerce/ui'],
  turbopack: { root: monorepoRoot },
  outputFileTracingRoot: monorepoRoot,
  images: {
    // Imágenes del catálogo: en local las sirve el backend por `/media/<id>` (ver `src/lib/media.ts`);
    // en Vercel, Vercel Blob.
    localPatterns: [{ pathname: '/media/**' }],
    remotePatterns: [{ protocol: 'https', hostname: '*.public.blob.vercel-storage.com' }],
    formats: ['image/avif', 'image/webp'],
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default config;
