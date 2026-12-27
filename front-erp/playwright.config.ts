import { defineConfig, devices } from '@playwright/test';

/**
 * E2E del backoffice contra los backends falsos de `e2e/fake-backend.ts` (sin base de datos).
 * El backend falso guarda estado en memoria: las pruebas corren en serie con un solo worker.
 */
const FAKE_PORT = 4010;
const APP_PORT = 3013;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${APP_PORT}`,
    locale: 'es-PE',
    timezoneId: 'America/Lima',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node e2e/fake-backend.ts',
      url: `http://localhost:${FAKE_PORT}/erp/api/v1/health`,
      env: { FAKE_BACKEND_PORT: String(FAKE_PORT) },
      reuseExistingServer: false,
    },
    {
      command: `next dev -p ${APP_PORT}`,
      url: `http://localhost:${APP_PORT}/login`,
      env: {
        ERP_API_URL: `http://localhost:${FAKE_PORT}/erp/api/v1`,
        ECOMMERCE_API_URL: `http://localhost:${FAKE_PORT}/store/api/v1`,
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
