import { describe, expect, it } from 'vitest';
import {
  assertCanAssignRoles,
  findRoleAssignmentViolations,
  findRoleChangeViolations,
} from './rbac.guards.js';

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

describe('role change guard (create / edit / delete roles)', () => {
  const actor = { permissions: manager.permissions, roles: ['manager'] };
  const custom = { name: 'editor', isSystem: false, permissions: ['categories:read'] };

  it('allows managing a custom role within the actor’s permissions', () => {
    expect(findRoleChangeViolations({ actor, grants: ['categories:create'] })).toEqual([]);
    expect(findRoleChangeViolations({ actor, role: custom, grants: ['users:read'] })).toEqual([]);
    expect(findRoleChangeViolations({ actor, role: custom })).toEqual([]);
  });

  it('protects system roles, even from someone holding every permission', () => {
    const all = { permissions: new Set(['users:read', 'roles:read']), roles: ['owner'] };
    for (const name of ['admin', 'user']) {
      expect(
        findRoleChangeViolations({ actor: all, role: { name, isSystem: true, permissions: [] } }),
      ).toContain(`System role "${name}" cannot be changed`);
    }
  });

  it('blocks granting permissions the actor lacks (escalation)', () => {
    expect(findRoleChangeViolations({ actor, grants: ['users:delete'] })).toEqual([
      'You cannot grant permissions you do not have',
    ]);
  });

  it('blocks editing a role that is more privileged than the actor', () => {
    const powerful = { ...custom, permissions: ['users:delete'] };
    expect(findRoleChangeViolations({ actor, role: powerful })).toEqual([
      'You cannot change a role that has permissions you do not have',
    ]);
  });

  it('blocks changing a role the actor holds (self-escalation / self-lockout)', () => {
    expect(findRoleChangeViolations({ actor, role: { ...custom, name: 'manager' } })).toEqual([
      'You cannot change a role you hold',
    ]);
  });
});
