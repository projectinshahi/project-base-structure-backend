import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordAudit } from '../audit/audit.service.js';
import * as repo from './rbac.repository.js';
import * as rbac from './rbac.service.js';

// Isolated unit test: repository and audit are mocked; the rules are real.
vi.mock('./rbac.repository.js');
vi.mock('../audit/audit.service.js');

const ctx = {};
const actor = {
  userId: 'mgr-1',
  roles: ['manager'],
  // 'reports:read' is held but no longer exists in the database (e.g. its module was removed).
  permissions: new Set([
    'roles:create',
    'roles:update',
    'roles:delete',
    'categories:read',
    'reports:read',
  ]),
};
const role = (over: Partial<repo.RoleRow> = {}): repo.RoleRow => ({
  id: 'role-1',
  name: 'editor',
  description: null,
  isSystem: false,
  userCount: 2,
  permissions: ['categories:read'],
  ...over,
});
const known = [
  { id: 'p-cat', key: 'categories:read' },
  { id: 'p-create', key: 'roles:create' },
];

beforeEach(() => {
  vi.mocked(repo.findRole).mockResolvedValue(role());
  vi.mocked(repo.findPermissions).mockImplementation((keys) =>
    Promise.resolve(known.filter((p) => keys.includes(p.key))),
  );
  vi.mocked(repo.createRole).mockResolvedValue('role-1');
  vi.mocked(repo.updateRole).mockResolvedValue(true);
  vi.mocked(repo.setRolePermissions).mockResolvedValue(true);
  vi.mocked(repo.deleteRole).mockResolvedValue('deleted');
});
afterEach(() => {
  vi.resetAllMocks();
});

describe('create', () => {
  it('creates a role with known permissions and audits it', async () => {
    await rbac.createRole({ name: 'editor', permissions: ['categories:read'] }, actor, ctx);
    expect(repo.createRole).toHaveBeenCalledWith({
      name: 'editor',
      description: null,
      permissionIds: ['p-cat'],
    });
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({ action: 'role.created' });
  });

  it('rejects unknown permission keys (400) and escalation (403) before writing', async () => {
    await expect(
      rbac.createRole({ name: 'x1', permissions: ['categories:read', 'reports:read'] }, actor, ctx),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      rbac.createRole({ name: 'x1', permissions: ['users:delete'] }, actor, ctx),
    ).rejects.toMatchObject({ status: 403 });
    expect(repo.createRole).not.toHaveBeenCalled();
  });
});

describe('edit and permission assignment', () => {
  it('replaces permissions and audits what was added and removed', async () => {
    await rbac.setRolePermissions('role-1', ['roles:create'], actor, ctx);
    expect(repo.setRolePermissions).toHaveBeenCalledWith('role-1', ['p-create']);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: 'role.permissions_changed',
      metadata: { added: ['roles:create'], removed: ['categories:read'], affectedUsers: 2 },
    });
  });

  it.each([
    ['a system role', role({ name: 'admin', isSystem: true }), /System role "admin"/],
    ['a role the actor holds', role({ name: 'manager' }), /role you hold/],
    ['a more privileged role', role({ permissions: ['users:delete'] }), /permissions you do not/],
  ])('refuses to edit %s (403)', async (_label, target, message) => {
    vi.mocked(repo.findRole).mockResolvedValue(target);
    await expect(rbac.updateRole('role-1', { name: 'x1' }, actor, ctx)).rejects.toMatchObject({
      status: 403,
      message: expect.stringMatching(message),
    });
    await expect(rbac.setRolePermissions('role-1', [], actor, ctx)).rejects.toMatchObject({
      status: 403,
    });
    await expect(rbac.deleteRole('role-1', actor, ctx)).rejects.toMatchObject({ status: 403 });
    expect(repo.updateRole).not.toHaveBeenCalled();
    expect(repo.setRolePermissions).not.toHaveBeenCalled();
    expect(repo.deleteRole).not.toHaveBeenCalled();
  });

  it('unknown roles are 404', async () => {
    vi.mocked(repo.findRole).mockResolvedValue(undefined);
    await expect(rbac.updateRole('x', { name: 'x1' }, actor, ctx)).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('delete', () => {
  it('deletes an unassigned custom role and audits it', async () => {
    await rbac.deleteRole('role-1', actor, ctx);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({ action: 'role.deleted' });
  });

  it('refuses while users hold the role (409)', async () => {
    vi.mocked(repo.deleteRole).mockResolvedValue('in-use');
    await expect(rbac.deleteRole('role-1', actor, ctx)).rejects.toMatchObject({ status: 409 });
    expect(recordAudit).not.toHaveBeenCalled();
  });
});
