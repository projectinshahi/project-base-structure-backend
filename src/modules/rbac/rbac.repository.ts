import { prisma } from '../../infrastructure/database/prisma.js';
import { withTransaction } from '../../infrastructure/database/transaction.js';

/** Database access for roles and permissions. */

const roleSelect = {
  id: true,
  name: true,
  description: true,
  isSystem: true,
  _count: { select: { users: true } },
  permissions: { select: { permission: { select: { key: true } } } },
} as const;

export interface RoleRow {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  userCount: number;
  permissions: string[];
}

const findMany = async (id?: string): Promise<RoleRow[]> =>
  (await prisma.role.findMany({ where: { id }, select: roleSelect, orderBy: { name: 'asc' } })).map(
    ({ _count, permissions, ...role }) => ({
      ...role,
      userCount: _count.users,
      permissions: permissions.map((p) => p.permission.key).sort(),
    }),
  );

export const listRoles = () => findMany();
export const findRole = async (id: string) => (await findMany(id))[0];

export const listPermissions = () =>
  prisma.permission.findMany({
    select: { id: true, key: true, description: true },
    orderBy: { key: 'asc' },
  });

/** Ids for the given permission keys (unknown keys are simply absent). */
export async function findPermissions(
  keys: readonly string[],
): Promise<{ id: string; key: string }[]> {
  return prisma.permission.findMany({
    where: { key: { in: [...keys] } },
    select: { id: true, key: true },
  });
}

export async function createRole(data: {
  name: string;
  description: string | null;
  permissionIds: string[];
}): Promise<string> {
  const { id } = await prisma.role.create({
    data: {
      name: data.name,
      description: data.description,
      permissions: { create: data.permissionIds.map((permissionId) => ({ permissionId })) },
    },
    select: { id: true },
  });
  return id;
}

/** Custom roles only: system roles are never modified through the API. */
export async function updateRole(
  id: string,
  data: { name?: string | undefined; description?: string | null | undefined },
) {
  const { count } = await prisma.role.updateMany({ where: { id, isSystem: false }, data });
  return count === 1;
}

export function setRolePermissions(id: string, permissionIds: string[]) {
  return withTransaction(async (tx) => {
    const { count } = await tx.role.updateMany({
      where: { id, isSystem: false },
      data: { updatedAt: new Date() },
    });
    if (count !== 1) return false;
    await tx.rolePermission.deleteMany({ where: { roleId: id } });
    await tx.rolePermission.createMany({
      data: permissionIds.map((permissionId) => ({ roleId: id, permissionId })),
    });
    return true;
  });
}

/**
 * Deletes an unassigned custom role. The row lock blocks concurrent assignments (their foreign
 * key check needs a share lock on the role), so a role can never be deleted while — or right
 * after — someone is given it. Returns 'in-use' when users still hold it.
 */
export function deleteRole(id: string): Promise<'deleted' | 'in-use' | 'not-found'> {
  return withTransaction(async (tx) => {
    const locked = await tx.$queryRaw<unknown[]>`
      SELECT id FROM roles WHERE id = ${id}::uuid AND is_system = false FOR UPDATE`;
    if (locked.length === 0) return 'not-found';
    if (await tx.userRole.count({ where: { roleId: id } })) return 'in-use';
    await tx.role.delete({ where: { id }, select: { id: true } });
    return 'deleted';
  });
}
