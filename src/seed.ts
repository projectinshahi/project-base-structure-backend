import { config } from './config/index.js';
import { disconnectDatabase, prisma } from './infrastructure/database/prisma.js';
import { logger } from './infrastructure/logger/logger.js';
import { syncRbac } from './modules/rbac/rbac.seed.js';
import { collectPermissions, modules } from './modules/registry.js';
import { ensureInitialAdmin, seedEnvSchema } from './modules/users/users.seed.js';

/**
 * Idempotent seed — safe to run repeatedly, in every environment.
 *   1. RBAC: permissions from code + system roles      (all environments)
 *   2. Initial admin, only if explicitly configured     (all environments)
 *   3. Module sample data                               (never in production)
 */
async function main() {
  const seedEnv = seedEnvSchema.parse(process.env);

  await syncRbac(prisma, collectPermissions(), logger);
  await ensureInitialAdmin(prisma, seedEnv, logger);

  if (config.isProduction) {
    logger.info('Production: sample data is never seeded');
  } else if (seedEnv.SEED_SAMPLE_DATA === 'true') {
    for (const mod of modules) {
      await mod.seedSampleData?.({ db: prisma, logger });
    }
  }
  logger.info('Seed completed');
}

main()
  .catch((err: unknown) => {
    logger.error({ err }, 'Seed failed');
    // eslint-disable-next-line no-console -- the logger is silent in tests
    if (config.isTest) console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDatabase());
