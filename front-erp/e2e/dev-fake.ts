/**
 * Backoffice en desarrollo contra los backends falsos (sin Docker ni base de datos):
 *
 *   pnpm --filter front-erp dev:fake     → http://localhost:3013
 */
import { spawn } from 'node:child_process';

const FAKE_PORT = '4010';
const children = [
  spawn(process.execPath, ['e2e/fake-backend.ts'], {
    stdio: 'inherit',
    env: { ...process.env, FAKE_BACKEND_PORT: FAKE_PORT },
  }),
  spawn('pnpm', ['exec', 'next', 'dev', '-p', '3013'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      ERP_API_URL: `http://localhost:${FAKE_PORT}/erp/api/v1`,
      ECOMMERCE_API_URL: `http://localhost:${FAKE_PORT}/store/api/v1`,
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
