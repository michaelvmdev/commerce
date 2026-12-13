import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';

export interface TestDatabase {
  readonly url: string;
  stop(): Promise<void>;
}

/**
 * PostgreSQL 17 real en un contenedor desechable (Testcontainers) con TODAS las
 * migraciones y semillas aplicadas: las pruebas validan también triggers y CHECK.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer('postgres:17-alpine').start();
  const url = container.getConnectionUri();
  const prismaDir = join(__dirname, '..', '..', 'prisma');
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const migrationsDir = join(prismaDir, 'migrations');
    const migrations = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const name of migrations) {
      await client.query(readFileSync(join(migrationsDir, name, 'migration.sql'), 'utf8'));
    }
    const seedDir = join(prismaDir, 'seed');
    for (const file of readdirSync(seedDir)
      .filter((f) => f.endsWith('.sql'))
      .sort()) {
      await client.query(readFileSync(join(seedDir, file), 'utf8'));
    }
  } finally {
    await client.end();
  }
  return { url, stop: async () => void (await container.stop()) };
}
