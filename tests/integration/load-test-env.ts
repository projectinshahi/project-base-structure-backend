import { resolveTestEnv } from '../../scripts/db-test-reset.js';

// Each integration worker uses the TEST environment only (.env.test / CI variables), never .env.
const env = resolveTestEnv();
for (const [key, value] of Object.entries(env)) {
  if (value !== undefined && process.env[key] === undefined) process.env[key] = value;
}
process.env.NODE_ENV = 'test';
