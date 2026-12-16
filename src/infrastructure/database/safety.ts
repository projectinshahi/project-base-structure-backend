import pg from 'pg';

/**
 * Guard for DESTRUCTIVE database operations (reset, truncate, drop).
 *
 * A name check alone is not enough, so every layer below must pass:
 *   1. NODE_ENV === 'test'
 *   2. explicit opt-in TEST_DATABASE_RESET_ALLOWED=true (only ever set in .env.test / CI)
 *   3. target database name contains "test"
 *   4. target (host, port, database) differs from every protected URL
 *      (the DATABASE_URL / DIRECT_URL configured for development in .env)
 *   5. LIVE: the database is empty, or carries the marker table that only this guard writes
 *
 * Layers 1–4 are pure (unit tested). Layer 5 needs a connection.
 */

export const GUARD_SCHEMA = 'test_guard';
export const GUARD_TABLE = 'marker';

export interface DatabaseIdentity {
  host: string;
  port: number;
  database: string;
}

/**
 * Host + port + database. Neon pooled hosts ("ep-x-pooler.region…") are normalized to the
 * direct host so the pooled and direct URLs of the same database compare as equal.
 */
export function databaseIdentity(url: string): DatabaseIdentity {
  const u = new URL(url);
  const host = u.hostname.toLowerCase().replace(/-pooler(?=\.)/, '');
  return {
    host,
    port: u.port ? Number(u.port) : 5432,
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
}

export function sameDatabase(a: string, b: string): boolean {
  const x = databaseIdentity(a);
  const y = databaseIdentity(b);
  return x.host === y.host && x.port === y.port && x.database === y.database;
}

export interface GuardInput {
  targetUrl: string | undefined;
  env: Record<string, string | undefined>;
  /** URLs that must never be touched (e.g. dev DATABASE_URL/DIRECT_URL read from .env). */
  protectedUrls: (string | undefined)[];
}

/** Returns the list of violated rules; empty means layers 1–4 pass. */
export function checkDestructiveGuard({ targetUrl, env, protectedUrls }: GuardInput): string[] {
  const violations: string[] = [];
  if (env.NODE_ENV !== 'test') violations.push('NODE_ENV must be "test"');
  if (env.TEST_DATABASE_RESET_ALLOWED !== 'true') {
    violations.push('TEST_DATABASE_RESET_ALLOWED must be "true" (set it only in .env.test / CI)');
  }
  if (!targetUrl) {
    violations.push('target database URL is not set');
    return violations;
  }

  let identity: DatabaseIdentity;
  try {
    identity = databaseIdentity(targetUrl);
  } catch {
    violations.push('target database URL is not a valid URL');
    return violations;
  }
  if (!/test/i.test(identity.database)) {
    violations.push(`database name "${identity.database}" must contain "test"`);
  }
  for (const url of protectedUrls) {
    if (!url) continue;
    try {
      if (sameDatabase(targetUrl, url)) {
        violations.push('target database is the same as a protected (development) database');
      }
    } catch {
      // An unparsable protected URL cannot be the same database.
    }
  }
  return violations;
}

export class UnsafeDatabaseOperationError extends Error {
  constructor(violations: string[]) {
    super(`Refusing destructive database operation:\n  - ${violations.join('\n  - ')}`);
    this.name = 'UnsafeDatabaseOperationError';
  }
}

export function assertDestructiveGuard(input: GuardInput): void {
  const violations = checkDestructiveGuard(input);
  if (violations.length) throw new UnsafeDatabaseOperationError(violations);
}

/**
 * Layer 5 (live). Allows the operation only if the database has no user tables at all,
 * or already carries the guard marker. A populated database without the marker is refused.
 */
export async function assertDisposableDatabase(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    const marker = await client.query<{ exists: boolean }>(
      `SELECT to_regclass($1) IS NOT NULL AS exists`,
      [`${GUARD_SCHEMA}.${GUARD_TABLE}`],
    );
    if (marker.rows[0]?.exists) return;

    const tables = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM information_schema.tables
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema', $1)
          AND table_schema NOT LIKE 'pg_%'`,
      [GUARD_SCHEMA],
    );
    if (Number(tables.rows[0]?.count ?? 0) > 0) {
      throw new UnsafeDatabaseOperationError([
        'database contains tables but no test marker — it may not be a test database',
      ]);
    }
  } finally {
    await client.end();
  }
}

/** Marks a database as a disposable test database (called after a guarded reset). */
export async function writeTestMarker(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${GUARD_SCHEMA}`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${GUARD_SCHEMA}.${GUARD_TABLE} (created_at timestamptz NOT NULL DEFAULT now())`,
    );
    await client.query(
      `INSERT INTO ${GUARD_SCHEMA}.${GUARD_TABLE} SELECT WHERE NOT EXISTS (SELECT 1 FROM ${GUARD_SCHEMA}.${GUARD_TABLE})`,
    );
  } finally {
    await client.end();
  }
}
