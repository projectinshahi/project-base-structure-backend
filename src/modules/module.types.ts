import type { Router } from 'express';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { Logger } from '../infrastructure/logger/logger.js';

/** Roles created and maintained by the seed. */
export type SystemRoleName = 'admin' | 'user';

export interface PermissionDefinition {
  /** "resource:action", e.g. "categories:create". */
  key: string;
  description: string;
  /** System roles (besides admin, which gets everything) that receive this permission by default. */
  defaultRoles?: SystemRoleName[];
}

export interface SeedContext {
  db: PrismaClient;
  logger: Logger;
}

/**
 * A feature module plugs into the app through this one shape.
 * Register it in src/modules/registry.ts; remove it by deleting that line (and its folder).
 */
export interface AppModule {
  /** Unique name; also the default URL segment: /api/v1/<name>. */
  name: string;
  /** Mounted under /api/v1/<path ?? name>. */
  router?: Router;
  path?: string;
  permissions?: readonly PermissionDefinition[];
  /** Development/demo data. Never run in production. Must be idempotent. */
  seedSampleData?: (ctx: SeedContext) => Promise<void>;
}
