import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    // El BFF corre en Node; los componentes declaran `@vitest-environment jsdom` en su archivo.
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./vitest.setup.ts'],
    env: {
      ERP_API_URL: 'http://erp.test/api/v1',
      ECOMMERCE_API_URL: 'http://store.test/api/v1',
      BFF_PROXY_SECRET: 'test-secret-with-at-least-32-characters',
    },
    coverage: {
      provider: 'v8',
      include: ['src/lib/**', 'src/proxy.ts', 'src/features/**/*.ts'],
      exclude: ['src/**/*.test.{ts,tsx}'],
      thresholds: { branches: 80, functions: 80, lines: 80, statements: 80 },
    },
  },
});
