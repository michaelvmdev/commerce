import { resolve } from 'node:path';
import type { NextConfig } from 'next';

/** Raíz del monorepo: Turbopack y el trazado de archivos deben ver `packages/ui`. */
const monorepoRoot = resolve(process.cwd(), '..');

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  // Backoffice privado: nunca en buscadores.
  { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
];

const config: NextConfig = {
  poweredByHeader: false,
  // Las instrucciones para agentes van en CLAUDE.md (convención del monorepo): sin el AGENTS.md
  // que `next dev` genera con sus reglas y recordatorios de actualización.
  agentRules: false,
  experimental: { agentUpgrade: false },
  reactStrictMode: true,
  transpilePackages: ['@commerce/ui'],
  turbopack: { root: monorepoRoot },
  outputFileTracingRoot: monorepoRoot,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default config;
