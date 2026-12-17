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

export interface PermissionMeta {
  description: string;
  defaultRoles?: SystemRoleName[];
}

/**
 * Declares a resource's permissions once and returns:
 *  - `keys`: typed constants for code, e.g. `CATEGORY_PERMISSIONS.keys.create` → "categories:create"
 *  - `definitions`: the list registered on the module and synced to the database by the seed
 *
 * @example
 *   export const INVOICE_PERMISSIONS = definePermissions('invoices', {
 *     read: { description: 'View invoices', defaultRoles: ['user'] },
 *     approve: { description: 'Approve invoices' },
 *   });
 *   router.post('/:id/approve', authenticate, authorize(INVOICE_PERMISSIONS.keys.approve), ...);
 */
export function definePermissions<
  const R extends string,
  const A extends Record<string, PermissionMeta>,
>(resource: R, actions: A) {
  const keys = {} as { [K in keyof A & string]: `${R}:${K}` };
  const definitions: PermissionDefinition[] = [];
  for (const [action, meta] of Object.entries(actions)) {
    const key = `${resource}:${action}`;
    (keys as Record<string, string>)[action] = key;
    definitions.push({ key, ...meta });
  }
  return { keys: Object.freeze(keys), definitions } as const;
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
