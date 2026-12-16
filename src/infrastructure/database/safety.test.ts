import { describe, expect, it } from 'vitest';
import { checkDestructiveGuard, databaseIdentity, sameDatabase } from './safety.js';

const TEST_URL = 'postgresql://u:p@ep-quiet-test-123.eu-central-1.aws.neon.tech/app_test';
const DEV_URL = 'postgresql://u:p@ep-calm-dev-456.eu-central-1.aws.neon.tech/app';
const okEnv = { NODE_ENV: 'test', TEST_DATABASE_RESET_ALLOWED: 'true' };

describe('databaseIdentity / sameDatabase', () => {
  it('normalizes Neon pooled hosts so pooled and direct URLs of one DB are equal', () => {
    const pooled = 'postgresql://u:p@ep-calm-dev-456-pooler.eu-central-1.aws.neon.tech/app';
    expect(sameDatabase(pooled, DEV_URL)).toBe(true);
    expect(databaseIdentity(pooled).host).toBe('ep-calm-dev-456.eu-central-1.aws.neon.tech');
  });
  it('defaults the port and ignores credentials/query', () => {
    expect(sameDatabase('postgresql://a:b@h/db?sslmode=require', 'postgres://c:d@h:5432/db')).toBe(
      true,
    );
    expect(sameDatabase('postgresql://h/db', 'postgresql://h/db2')).toBe(false);
  });
});

describe('checkDestructiveGuard', () => {
  it('passes when every rule holds', () => {
    expect(
      checkDestructiveGuard({ targetUrl: TEST_URL, env: okEnv, protectedUrls: [DEV_URL] }),
    ).toEqual([]);
  });

  it('rejects when NODE_ENV is not test', () => {
    const v = checkDestructiveGuard({
      targetUrl: TEST_URL,
      env: { ...okEnv, NODE_ENV: 'development' },
      protectedUrls: [],
    });
    expect(v.join()).toMatch(/NODE_ENV/);
  });

  it('rejects without the explicit opt-in flag', () => {
    const v = checkDestructiveGuard({
      targetUrl: TEST_URL,
      env: { NODE_ENV: 'test' },
      protectedUrls: [],
    });
    expect(v.join()).toMatch(/TEST_DATABASE_RESET_ALLOWED/);
  });

  it('rejects a database whose name does not contain "test"', () => {
    const v = checkDestructiveGuard({ targetUrl: DEV_URL, env: okEnv, protectedUrls: [] });
    expect(v.join()).toMatch(/must contain "test"/);
  });

  it('rejects a "test"-named database that is the development database (name check is not enough)', () => {
    const devNamedTest = 'postgresql://u:p@ep-x.neon.tech/my_test_app';
    const pooledSameDb = 'postgresql://u:p@ep-x-pooler.neon.tech/my_test_app';
    const v = checkDestructiveGuard({
      targetUrl: devNamedTest,
      env: okEnv,
      protectedUrls: [pooledSameDb],
    });
    expect(v.join()).toMatch(/same as a protected/);
  });

  it('rejects missing or invalid URLs', () => {
    expect(
      checkDestructiveGuard({ targetUrl: undefined, env: okEnv, protectedUrls: [] }).join(),
    ).toMatch(/not set/);
    expect(
      checkDestructiveGuard({ targetUrl: 'nope', env: okEnv, protectedUrls: [] }).join(),
    ).toMatch(/valid URL/);
  });
});
