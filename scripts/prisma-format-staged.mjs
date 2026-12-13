// lint-staged: formatea los esquemas Prisma del backend al que pertenecen los archivos.
import { execFileSync } from 'node:child_process';

const apps = new Set(
  process.argv
    .slice(2)
    .map((file) => file.replaceAll('\\', '/').match(/(back-[a-z]+)\/prisma\//)?.[1])
    .filter(Boolean),
);
for (const app of apps) {
  execFileSync('pnpm', ['--filter', `./${app}`, 'exec', 'prisma', 'format'], {
    stdio: 'inherit',
    shell: true,
  });
}
