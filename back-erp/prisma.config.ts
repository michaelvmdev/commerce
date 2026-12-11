import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Esquema dividido en varios archivos (uno por módulo) dentro de prisma/schema.
export default defineConfig({
  schema: 'prisma/schema',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed/index.ts',
  },
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://commerce:commerce@localhost:5433/postgres',
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
  },
});
