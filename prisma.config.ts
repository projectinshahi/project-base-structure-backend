import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Prisma 7 does not load .env files itself. Load exactly ONE file:
//   NODE_ENV=test → .env.test   (never falls back to .env — keeps test and dev databases isolated)
//   otherwise     → .env        (absent in production: the platform provides env vars)
// Variables that are already set (CI, Render, explicit child-process env) always win.
const envFile = process.env.NODE_ENV === 'test' ? '.env.test' : '.env';
if (existsSync(envFile)) process.loadEnvFile(envFile);

// Refuse schema-destroying CLI commands against a production environment.
const args = process.argv.slice(2).join(' ');
const destructive = /\bmigrate (reset|dev)\b|\bdb push\b.*--force-reset|\bdb push\b/;
if (process.env.NODE_ENV === 'production' && destructive.test(args)) {
  throw new Error(
    `Refusing "prisma ${args}" with NODE_ENV=production. Use "prisma migrate deploy" in production.`,
  );
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    // Run with `npm run db:seed`. Compiled equivalent for production: `npm run db:seed:prod`.
    seed: 'tsx src/seed.ts',
  },
  datasource: {
    // The CLI (migrate, studio) uses the DIRECT (non-pooled) connection.
    // Neon's PgBouncer pooler does not support the session features migrations need.
    // The application runtime uses DATABASE_URL (pooled) — see src/infrastructure/database/prisma.ts.
    url: process.env.DIRECT_URL || process.env.DATABASE_URL,
    ...(process.env.SHADOW_DATABASE_URL
      ? { shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL }
      : {}),
  },
});
