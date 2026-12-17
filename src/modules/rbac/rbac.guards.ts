import { AppError } from '../../core/http/app-error.js';

export interface RoleGrant {
  name: string;
  permissions: readonly string[];
}

export interface RoleAssignmentRequest {
  actor: { userId: string; permissions: ReadonlySet<string> };
  targetUserId: string;
  /** Every permission the target currently holds (through all current roles). */
  targetCurrentPermissions: readonly string[];
  /** The roles the target will have after the change. */
  nextRoles: readonly RoleGrant[];
}

/**
 * Privilege-escalation rules for changing a user's roles (pure; unit tested):
 *  1. Nobody changes their own roles (no self-promotion, no accidental self-lockout).
 *  2. An actor may only manage users whose current permissions are a subset of their own
 *     (cannot demote or alter someone more privileged).
 *  3. An actor may only grant roles whose permissions are a subset of their own.
 * The route must additionally require the `users:assign-roles` permission.
 */
export function findRoleAssignmentViolations(req: RoleAssignmentRequest): string[] {
  const { actor, targetUserId, targetCurrentPermissions, nextRoles } = req;
  const violations: string[] = [];
  if (actor.userId === targetUserId) violations.push('You cannot change your own roles');
  violations.push(...findManageViolations(actor, targetCurrentPermissions));
  for (const role of nextRoles) {
    const missing = role.permissions.filter((p) => !actor.permissions.has(p));
    if (missing.length) {
      violations.push(
        `You cannot assign role "${role.name}": it grants permissions you do not have`,
      );
    }
  }
  return violations;
}

export function assertCanAssignRoles(req: RoleAssignmentRequest): void {
  const [first] = findRoleAssignmentViolations(req);
  if (first) throw AppError.forbidden(first);
}

/**
 * Rule 2 on its own, for every administrative action on another user (edit, activate/deactivate,
 * password reset): the target must not hold permissions the actor lacks.
 */
export function findManageViolations(
  actor: { permissions: ReadonlySet<string> },
  targetPermissions: readonly string[],
): string[] {
  return targetPermissions.some((p) => !actor.permissions.has(p))
    ? ['You cannot manage a user who has permissions you do not have']
    : [];
}

export function assertCanManageUser(
  actor: { userId: string; permissions: ReadonlySet<string> },
  target: { userId: string; permissions: readonly string[] },
  action: string,
): void {
  if (actor.userId === target.userId)
    throw AppError.forbidden(`You cannot ${action} your own account`);
  const [first] = findManageViolations(actor, target.permissions);
  if (first) throw AppError.forbidden(first);
}

export interface RoleChangeRequest {
  actor: { permissions: ReadonlySet<string>; roles: readonly string[] };
  /** The role being edited or deleted; undefined when creating one. */
  role?: { name: string; isSystem: boolean; permissions: readonly string[] };
  /** The permissions the role will grant after the change (create / permission assignment). */
  grants?: readonly string[];
}

/**
 * Rules for creating, editing and deleting roles (pure; unit tested):
 *  1. System roles (admin, user) are read-only: they are maintained by the RBAC sync, and the
 *     admin role must always hold every permission (last-administrator protection relies on it).
 *  2. Nobody edits or deletes a role they hold (no self-escalation, no self-lockout).
 *  3. A role can only be changed by someone who holds every permission it currently grants.
 *  4. Only permissions the actor holds can be granted.
 * The route must additionally require roles:create / roles:update / roles:delete.
 */
export function findRoleChangeViolations(req: RoleChangeRequest): string[] {
  const { actor, role, grants = [] } = req;
  const lacks = (keys: readonly string[]) => keys.some((k) => !actor.permissions.has(k));
  const violations: string[] = [];
  if (role?.isSystem) violations.push(`System role "${role.name}" cannot be changed`);
  if (role && actor.roles.includes(role.name)) {
    violations.push('You cannot change a role you hold');
  }
  if (role && lacks(role.permissions)) {
    violations.push('You cannot change a role that has permissions you do not have');
  }
  if (lacks(grants)) violations.push('You cannot grant permissions you do not have');
  return violations;
}

export function assertCanChangeRole(req: RoleChangeRequest): void {
  const [first] = findRoleChangeViolations(req);
  if (first) throw AppError.forbidden(first);
}
