import { defineConfig } from 'vitest/config';

/**
 * Two projects:
 *  - unit:        no database required. Runs anywhere (`npm test`).
 *  - integration: needs a real, isolated TEST database from .env.test (`npm run test:integration`).
 *                 Its global setup runs the multi-layer destructive-operation guard before resetting.
 */
export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/generated/**', 'src/**/*.test.ts', 'src/server.ts', 'src/seed.ts'],
      // A floor, not a goal. Repositories only run in integration tests, which this excludes.
      thresholds: { statements: 75, branches: 75, functions: 65, lines: 75 },
    },
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
          environment: 'node',
          // DB-free test configuration. The DATABASE_URL points at a closed local port on purpose:
          // nothing in unit tests may depend on a database; readiness tests assert the "down" path.
          env: {
            NODE_ENV: 'test',
            APP_NAME: 'Test App',
            FRONTEND_URL: 'http://localhost:3000',
            DATABASE_URL: 'postgresql://unit:unit@127.0.0.1:1/unit_test_unreachable',
            JWT_ACCESS_SECRET: 'unit-test-secret-unit-test-secret-0123456789',
            LOG_LEVEL: 'silent',
          },
        },
      },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.int.test.ts'],
          environment: 'node',
          globalSetup: ['tests/integration/global-setup.ts'],
          setupFiles: ['tests/integration/load-test-env.ts'],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
