import type { AppModule, PermissionDefinition } from './module.types.js';
import { auditModule } from './audit/index.js';
import { authModule } from './auth/index.js';
import { categoriesModule } from './categories/index.js';
import { filesModule } from './files/index.js';
import { notificationsModule } from './notifications/index.js';
import { rbacModule } from './rbac/index.js';
import { usersModule } from './users/index.js';

/**
 * Every feature module, in mount order. To add a module: create src/modules/<name>/index.ts
 * exporting an AppModule and append it here. To remove one: delete its line and folder.
 */
export const modules: readonly AppModule[] = [
  authModule,
  rbacModule,
  usersModule,
  filesModule,
  notificationsModule,
  auditModule,
  categoriesModule, // SAMPLE MODULE — safe to remove
];

/** All permissions declared in code — the source of truth synced to the database by the seed. */
export function collectPermissions(list: readonly AppModule[] = modules): PermissionDefinition[] {
  const seen = new Set<string>();
  const result: PermissionDefinition[] = [];
  for (const mod of list) {
    for (const permission of mod.permissions ?? []) {
      if (seen.has(permission.key)) {
        throw new Error(`Duplicate permission "${permission.key}" (module "${mod.name}")`);
      }
      seen.add(permission.key);
      result.push(permission);
    }
  }
  return result;
}
