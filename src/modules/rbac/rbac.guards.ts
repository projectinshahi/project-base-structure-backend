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

  const beyondActor = targetCurrentPermissions.filter((p) => !actor.permissions.has(p));
  if (beyondActor.length) {
    violations.push('You cannot manage a user who has permissions you do not have');
  }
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
