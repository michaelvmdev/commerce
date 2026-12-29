/**
 * Tienda en desarrollo contra el backend falso (sin Docker ni base de datos):
 *
 *   pnpm --filter front-ecommerce dev:fake     → http://localhost:3011
 *
 * Cuenta de prueba y comportamiento del pago en `e2e/fake-backend.ts`.
 */
import { spawn } from 'node:child_process';

const FAKE_PORT = '4020';
const fake = `http://localhost:${FAKE_PORT}`;
const children = [
  spawn(process.execPath, ['e2e/fake-backend.ts'], {
    stdio: 'inherit',
    env: { ...process.env, FAKE_BACKEND_PORT: FAKE_PORT },
  }),
  spawn('pnpm', ['exec', 'next', 'dev', '-p', '3011'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      API_URL: `${fake}/api/v1`,
      SITE_URL: 'http://localhost:3011',
      CULQI_SCRIPT_URL: `${fake}/culqi/checkout.js`,
      CULQI_3DS_SCRIPT_URL: `${fake}/culqi/3ds.js`,
    },
  }),
];

const stop = () => {
  for (const child of children) child.kill();
  process.exit();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const child of children) child.on('exit', stop);
