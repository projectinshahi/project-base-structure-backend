import { describe, expect, it } from 'vitest';
import { assertCanAssignRoles, findRoleAssignmentViolations } from './rbac.guards.js';

const manager = {
  userId: 'manager',
  permissions: new Set([
    'users:read',
    'users:assign-roles',
    'categories:read',
    'categories:create',
  ]),
};
const editor = { name: 'editor', permissions: ['categories:read', 'categories:create'] };
const admin = { name: 'admin', permissions: ['users:read', 'roles:read', 'users:delete'] };

describe('role assignment guard', () => {
  it('allows granting roles within the actor’s own permissions', () => {
    expect(
      findRoleAssignmentViolations({
        actor: manager,
        targetUserId: 'u2',
        targetCurrentPermissions: ['categories:read'],
        nextRoles: [editor],
      }),
    ).toEqual([]);
  });

  it('blocks self-assignment', () => {
    expect(() => {
      assertCanAssignRoles({
        actor: manager,
        targetUserId: 'manager',
        targetCurrentPermissions: [],
        nextRoles: [editor],
      });
    }).toThrow(/your own roles/);
  });

  it('blocks granting a role with permissions the actor lacks (privilege escalation)', () => {
    expect(() => {
      assertCanAssignRoles({
        actor: manager,
        targetUserId: 'u2',
        targetCurrentPermissions: [],
        nextRoles: [admin],
      });
    }).toThrow(/cannot assign role "admin"/);
  });

  it('blocks managing (e.g. demoting) a more privileged user', () => {
    expect(() => {
      assertCanAssignRoles({
        actor: manager,
        targetUserId: 'u2',
        targetCurrentPermissions: ['users:delete'],
        nextRoles: [],
      });
    }).toThrow(/permissions you do not have/);
  });

  it('throws 403 FORBIDDEN', () => {
    let error: unknown;
    try {
      assertCanAssignRoles({
        actor: manager,
        targetUserId: 'manager',
        targetCurrentPermissions: [],
        nextRoles: [],
      });
    } catch (e) {
      error = e;
    }
    expect(error).toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });
});
