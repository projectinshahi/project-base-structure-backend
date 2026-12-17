import type { Prisma, UserStatus } from '../../generated/prisma/client.js';
import { prisma } from '../../infrastructure/database/prisma.js';
import { withTransaction } from '../../infrastructure/database/transaction.js';
import { revokeAllUserSessions } from '../auth/auth.repository.js';
import { ADMIN_ROLE } from '../rbac/rbac.seed.js';

/** Database access for user management. Business rules live in users.service.ts. */

export const userSelect = {
  id: true,
  email: true,
  name: true,
  status: true,
  emailVerifiedAt: true,
  lastLoginAt: true,
  avatarFileId: true,
  createdAt: true,
  updatedAt: true,
  roles: { select: { role: { select: { id: true, name: true } } } },
} as const;

export type UserRow = Prisma.UserGetPayload<{ select: typeof userSelect }>;

export async function listUsers(
  where: Prisma.UserWhereInput,
  page: { orderBy: Prisma.UserOrderByWithRelationInput[]; skip: number; take: number },
) {
  const [items, total] = await Promise.all([
    prisma.user.findMany({ where, select: userSelect, ...page }),
    prisma.user.count({ where }),
  ]);
  return { items, total };
}

export function findUser(id: string) {
  return prisma.user.findUnique({ where: { id }, select: userSelect });
}

/** The target's effective permissions, for the "cannot manage someone more privileged" rule. */
export async function findUserPermissions(id: string) {
  const row = await prisma.user.findUnique({
    where: { id },
    select: {
      roles: {
        select: {
          role: {
            select: {
              name: true,
              permissions: { select: { permission: { select: { key: true } } } },
            },
          },
        },
      },
    },
  });
  if (!row) return null;
  const roles = row.roles.map((r) => r.role.name);
  const permissions = [
    ...new Set(row.roles.flatMap((r) => r.role.permissions.map((p) => p.permission.key))),
  ];
  return { roles, permissions };
}

export async function findRolesWithPermissions(where: Prisma.RoleWhereInput) {
  const rows = await prisma.role.findMany({
    where,
    select: {
      id: true,
      name: true,
      permissions: { select: { permission: { select: { key: true } } } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    permissions: r.permissions.map((p) => p.permission.key),
  }));
}

export async function createUser(data: {
  email: string;
  name: string;
  passwordHash: string;
  status: UserStatus;
  emailVerifiedAt: Date | null;
  roleIds: string[];
}): Promise<UserRow> {
  const { roleIds, ...user } = data;
  return prisma.user.create({
    data: { ...user, roles: { create: roleIds.map((roleId) => ({ roleId })) } },
    select: userSelect,
  });
}

/** Updates a user. An email change also voids every outstanding emailed link (verification,
 * password reset, invitation): those were sent to the old address. */
export async function updateUser(id: string, data: Prisma.UserUpdateInput): Promise<UserRow> {
  if (data.email === undefined)
    return prisma.user.update({ where: { id }, data, select: userSelect });
  return withTransaction(async (tx) => {
    await tx.verificationToken.updateMany({
      where: { userId: id, usedAt: null },
      data: { usedAt: new Date() },
    });
    return tx.user.update({ where: { id }, data, select: userSelect });
  });
}

/**
 * Last-administrator protection, race-free: every change that can remove an active admin takes a
 * row lock on the admin role first, so concurrent changes are serialized and each one counts the
 * admins left by the previous. Returns false when `userId` is the last active admin.
 */
async function keepsAnotherAdmin(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw`SELECT id FROM roles WHERE name = ${ADMIN_ROLE} FOR UPDATE`;
  const adminWhere = { status: 'ACTIVE', roles: { some: { role: { name: ADMIN_ROLE } } } } as const;
  const targetIsAdmin = await tx.user.count({ where: { id: userId, ...adminWhere } });
  if (!targetIsAdmin) return true;
  return (await tx.user.count({ where: { id: { not: userId }, ...adminWhere } })) > 0;
}

/** Deactivation also revokes every session. False = blocked (last active administrator). */
export function setStatus(id: string, status: UserStatus, now: Date) {
  return withTransaction(async (tx) => {
    if (status === 'INACTIVE' && !(await keepsAnotherAdmin(tx, id))) return false;
    await tx.user.update({ where: { id }, data: { status }, select: { id: true } });
    if (status === 'INACTIVE') await revokeAllUserSessions(id, 'deactivated', now, tx);
    return true;
  });
}

/** Replaces all roles. False = blocked (would remove the last active administrator). */
export function replaceRoles(id: string, roleIds: string[], removesAdmin: boolean) {
  return withTransaction(async (tx) => {
    if (removesAdmin && !(await keepsAnotherAdmin(tx, id))) return false;
    await tx.userRole.deleteMany({ where: { userId: id } });
    await tx.userRole.createMany({ data: roleIds.map((roleId) => ({ userId: id, roleId })) });
    return true;
  });
}

/** Sets the avatar and returns the previous avatar file id (to be discarded). */
export function setAvatar(userId: string, fileId: string | null) {
  return withTransaction(async (tx) => {
    const before = await tx.user.findUnique({
      where: { id: userId },
      select: { avatarFileId: true },
    });
    await tx.user.update({
      where: { id: userId },
      data: { avatarFileId: fileId },
      select: { id: true },
    });
    return before?.avatarFileId ?? null;
  });
}
