import { AppError } from '../../core/http/app-error.js';
import { recordAudit, type RequestContext } from '../audit/audit.service.js';
import type { AuthContext } from '../auth/auth.types.js';
import { assertCanChangeRole } from './rbac.guards.js';
import * as repo from './rbac.repository.js';

/**
 * Custom role management. System roles (admin, user) are read-only; custom roles can be created,
 * renamed, given permissions and deleted, within the escalation rules of `findRoleChangeViolations`.
 * Permission changes apply on the next request of every holder (permissions are loaded per request).
 */

type Actor = Pick<AuthContext, 'userId' | 'permissions' | 'roles'>;

export const listRoles = repo.listRoles;
export const listPermissions = repo.listPermissions;

export async function getRole(id: string) {
  const role = await repo.findRole(id);
  if (!role) throw AppError.notFound('Role');
  return role;
}

/** Permission ids for the keys; 400 for keys that do not exist (typos, removed modules). */
async function resolvePermissions(keys: readonly string[]) {
  const unique = [...new Set(keys)];
  const found = await repo.findPermissions(unique);
  const known = new Set(found.map((p) => p.key));
  const unknown = unique.filter((k) => !known.has(k));
  if (unknown.length) {
    throw AppError.validation([
      { field: 'permissions', message: `Unknown permissions: ${unknown.join(', ')}` },
    ]);
  }
  return found.map((p) => p.id);
}

export interface CreateRoleInput {
  name: string;
  description?: string | null | undefined;
  permissions: string[];
}

export async function createRole(input: CreateRoleInput, actor: Actor, ctx: RequestContext) {
  assertCanChangeRole({ actor, grants: input.permissions });
  const id = await repo.createRole({
    name: input.name,
    description: input.description ?? null,
    permissionIds: await resolvePermissions(input.permissions),
  });
  const role = await getRole(id);
  await recordAudit({
    action: 'role.created',
    actorId: actor.userId,
    entityType: 'role',
    entityId: id,
    metadata: { name: role.name, permissions: role.permissions },
    context: ctx,
  });
  return role;
}

export async function updateRole(
  id: string,
  input: { name?: string | undefined; description?: string | null | undefined },
  actor: Actor,
  ctx: RequestContext,
) {
  const before = await getRole(id);
  assertCanChangeRole({ actor, role: before });
  if (!(await repo.updateRole(id, input))) throw AppError.notFound('Role');
  await recordAudit({
    action: 'role.updated',
    actorId: actor.userId,
    entityType: 'role',
    entityId: id,
    metadata: { fields: Object.keys(input), from: before.name, to: input.name ?? before.name },
    context: ctx,
  });
  return getRole(id);
}

export async function setRolePermissions(
  id: string,
  permissions: string[],
  actor: Actor,
  ctx: RequestContext,
) {
  const before = await getRole(id);
  assertCanChangeRole({ actor, role: before, grants: permissions });
  if (!(await repo.setRolePermissions(id, await resolvePermissions(permissions)))) {
    throw AppError.notFound('Role');
  }
  const next = new Set(permissions);
  await recordAudit({
    action: 'role.permissions_changed',
    actorId: actor.userId,
    entityType: 'role',
    entityId: id,
    metadata: {
      name: before.name,
      added: [...next].filter((p) => !before.permissions.includes(p)).sort(),
      removed: before.permissions.filter((p) => !next.has(p)),
      affectedUsers: before.userCount,
    },
    context: ctx,
  });
  return getRole(id);
}

export async function deleteRole(id: string, actor: Actor, ctx: RequestContext) {
  const role = await getRole(id);
  assertCanChangeRole({ actor, role });
  const result = await repo.deleteRole(id);
  if (result === 'not-found') throw AppError.notFound('Role');
  if (result === 'in-use') {
    throw AppError.conflict('The role is assigned to users; assign them other roles first');
  }
  await recordAudit({
    action: 'role.deleted',
    actorId: actor.userId,
    entityType: 'role',
    entityId: id,
    metadata: { name: role.name, permissions: role.permissions },
    context: ctx,
  });
}
