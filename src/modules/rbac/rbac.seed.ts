import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { Logger } from '../../infrastructure/logger/logger.js';
import type { PermissionDefinition, SystemRoleName } from '../module.types.js';

/**
 * The system administrator role (holds every permission). Referenced only by framework rules
 * such as "never remove the last active administrator" — business code checks permissions.
 */
export const ADMIN_ROLE = 'admin' satisfies SystemRoleName;

export const SYSTEM_ROLES: Record<SystemRoleName, string> = {
  admin: 'Full access to every permission',
  user: 'Default role for registered users',
};

/** Pure: which permission keys each system role must have. Admin always gets everything. */
export function planSystemRoleGrants(
  permissions: readonly PermissionDefinition[],
): Record<SystemRoleName, string[]> {
  return {
    admin: permissions.map((p) => p.key),
    user: permissions.filter((p) => p.defaultRoles?.includes('user')).map((p) => p.key),
  };
}

/**
 * Idempotent RBAC sync:
 *  - upserts every permission declared in code, deletes permissions no longer declared
 *    (e.g. after removing a module; role links cascade);
 *  - upserts the system roles;
 *  - admin gets every permission; other system roles get their defaults ADDED
 *    (grants an administrator made later are never removed).
 */
export async function syncRbac(
  db: PrismaClient,
  permissions: readonly PermissionDefinition[],
  logger: Logger,
): Promise<void> {
  const keys = permissions.map((p) => p.key);
  const sync = async (tx: Prisma.TransactionClient) => {
    for (const p of permissions) {
      await tx.permission.upsert({
        where: { key: p.key },
        update: { description: p.description },
        create: { key: p.key, description: p.description },
      });
    }
    const pruned = await tx.permission.deleteMany({ where: { key: { notIn: keys } } });

    const grants = planSystemRoleGrants(permissions);
    for (const [name, description] of Object.entries(SYSTEM_ROLES) as [SystemRoleName, string][]) {
      const role = await tx.role.upsert({
        where: { name },
        update: { isSystem: true },
        create: { name, description, isSystem: true },
      });
      const rows = await tx.permission.findMany({
        where: { key: { in: grants[name] } },
        select: { id: true },
      });
      await tx.rolePermission.createMany({
        data: rows.map((r) => ({ roleId: role.id, permissionId: r.id })),
        skipDuplicates: true,
      });
    }
    logger.info({ permissions: keys.length, pruned: pruned.count }, 'RBAC synchronized');
  };
  // One statement per permission: a distant or just-woken database needs more than Prisma's 5 s.
  await db.$transaction(sync, { maxWait: 30_000, timeout: 120_000 });
}
