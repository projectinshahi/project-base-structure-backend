import type { Store } from 'express-rate-limit';

/**
 * Where rate-limit counters live. Default: in memory, PER PROCESS — correct for a single
 * instance, but N instances behind a load balancer allow N× the configured limits.
 *
 * For multi-instance deployments return a shared store here (one place, every limiter uses it):
 *
 *   // npm install @acpr/rate-limit-postgresql   (reuses the app's PostgreSQL — no Redis needed;
 *   //   last published 2024: check its README and maintenance status before adopting)
 *   import { PostgresStore } from '@acpr/rate-limit-postgresql';
 *   export function createRateLimitStore(name: string): Store | undefined {
 *     return new PostgresStore({ connectionString: config.database.url }, `rl_${name}`);
 *   }
 *
 *   // or Redis: npm install rate-limit-redis redis
 *   //   return new RedisStore({ sendCommand: (...a) => redisClient.sendCommand(a), prefix: `rl:${name}:` });
 *
 * `name` is unique per limiter (e.g. "global", "auth-login") so counters never collide.
 * See docs/SERVICES.md → "Rate-limit store for multiple instances".
 */
export function createRateLimitStore(_name: string): Store | undefined {
  return undefined; // express-rate-limit's MemoryStore
}
