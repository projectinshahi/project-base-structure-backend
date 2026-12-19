/**
 * Guarded reset of the TEST database: drop everything, apply all migrations, mark as test DB, seed.
 *
 *   npm run db:test:reset        (also used by the integration test global setup)
 *
 * Reads ONLY .env.test (plus variables already set, e.g. in CI). Never reads .env values into the
 * environment — .env is parsed solely to learn which development databases must be protected.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import {
  assertDestructiveGuard,
  assertDisposableDatabase,
  sameDatabase,
  writeTestMarker,
} from '../src/infrastructure/database/safety.js';

function readEnvFile(path: string): Record<string, string> {
  return existsSync(path) ? (parseEnv(readFileSync(path, 'utf8')) as Record<string, string>) : {};
}

/** Test environment = already-set variables, then .env.test for anything missing. */
export function resolveTestEnv(): Record<string, string | undefined> {
  const fromFile = readEnvFile('.env.test');
  const env: Record<string, string | undefined> = { ...fromFile, ...process.env };
  if (!env.DATABASE_URL) {
    throw new Error(
      'No test database configured. Copy .env.test.example to .env.test and set DATABASE_URL ' +
        '(a SEPARATE database, e.g. a dedicated Neon branch). See TESTING.md → Integration tests.',
    );
  }
  return env;
}

export async function resetTestDatabase(): Promise<void> {
  const env = resolveTestEnv();
  const dev = readEnvFile('.env');
  const protectedUrls = [dev.DATABASE_URL, dev.DIRECT_URL];

  // Layers 1–4 for every URL the reset could touch.
  assertDestructiveGuard({ targetUrl: env.DATABASE_URL, env, protectedUrls });
  if (env.DIRECT_URL) assertDestructiveGuard({ targetUrl: env.DIRECT_URL, env, protectedUrls });

  if (env.DATABASE_URL && env.DIRECT_URL && !sameDatabase(env.DATABASE_URL, env.DIRECT_URL)) {
    throw new Error('.env.test: DATABASE_URL and DIRECT_URL must point at the same test database.');
  }

  const target = env.DIRECT_URL || env.DATABASE_URL;
  if (!target) throw new Error('unreachable: DATABASE_URL checked above');
  await assertDisposableDatabase(target); // layer 5 (live)

  // Child processes receive the test URLs explicitly; nothing can inherit a development URL.
  const childEnv = { ...env, NODE_ENV: 'test', DATABASE_URL: env.DATABASE_URL, DIRECT_URL: target };
  run(['prisma', 'migrate', 'reset', '--force'], childEnv);
  await writeTestMarker(target);
  run(['prisma', 'db', 'seed'], { ...childEnv, SEED_SAMPLE_DATA: 'false' });
}

function run(args: string[], env: Record<string, string | undefined>) {
  const result = spawnSync('npx', args, {
    stdio: 'inherit',
    env,
    shell: process.platform === 'win32', // npx is a .cmd file there
  });
  if (result.status !== 0)
    throw new Error(`"npx ${args.join(' ')}" failed (exit ${result.status})`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  resetTestDatabase()
    .then(() => {
      console.log('✔ Test database reset, migrated, marked and seeded.');
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
