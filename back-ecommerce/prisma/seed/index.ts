/**
 * Ejecuta las semillas SQL de prisma/seed/*.sql en orden, dentro de UNA transacción.
 * Son idempotentes (ON CONFLICT DO NOTHING): se pueden correr varias veces.
 * Uso: pnpm db:seed   (lo invoca `prisma db seed` según prisma.config.ts)
 */
import 'dotenv/config';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Falta DATABASE_URL');

  const dir = __dirname;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const file of files) {
      await client.query(readFileSync(join(dir, file), 'utf8'));
      console.log(`✔ ${file}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
