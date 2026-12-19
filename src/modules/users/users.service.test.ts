import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config/index.js';
import { queueMail } from '../../infrastructure/mail/mail.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { issueVerificationToken } from '../auth/auth.repository.js';
import { notify } from '../notifications/notifications.service.js';
import * as repo from './users.repository.js';
import * as users from './users.service.js';

// Isolated unit test: repositories, mail, audit and notifications are mocked; rules are real.
vi.mock('./users.repository.js');
vi.mock('../auth/auth.repository.js');
vi.mock('../audit/audit.service.js');
vi.mock('../notifications/notifications.service.js');
vi.mock('../files/files.service.js');
vi.mock('../../infrastructure/mail/mail.service.js', () => ({
  queueMail: vi.fn(() => Promise.resolve()),
}));

const ctx = { ip: '203.0.113.5' };
const ALL = [
  'users:read',
  'users:create',
  'users:update',
  'users:update-status',
  'users:assign-roles',
  'users:reset-password',
  'roles:read',
];
const admin = { userId: 'admin-1', permissions: new Set(ALL) };
const manager = {
  userId: 'mgr-1',
  permissions: new Set(['users:read', 'users:update-status', 'users:assign-roles', 'users:create']),
};

const ADMIN_ROLE = { id: '00000000-0000-7000-8000-000000000001', name: 'admin', permissions: ALL };
const USER_ROLE = {
  id: '00000000-0000-7000-8000-000000000002',
  name: 'user',
  permissions: ['users:read'],
};

const row = (over: Partial<repo.UserRow> = {}): repo.UserRow => ({
  id: 'target-1',
  email: 'bob@example.com',
  name: 'Bob',
  status: 'ACTIVE',
  emailVerifiedAt: null,
  lastLoginAt: null,
  avatarFileId: null,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  roles: [{ role: { id: USER_ROLE.id, name: 'user' } }],
  ...over,
});

beforeEach(() => {
  vi.mocked(repo.findUser).mockResolvedValue(row());
  vi.mocked(repo.findUserPermissions).mockResolvedValue({
    roles: ['user'],
    permissions: ['users:read'],
  });
  vi.mocked(repo.setStatus).mockResolvedValue(true);
  vi.mocked(repo.replaceRoles).mockResolvedValue(true);
  vi.mocked(repo.createUser).mockImplementation((data) =>
    Promise.resolve(row({ id: 'new-1', email: data.email, name: data.name })),
  );
});
afterEach(() => {
  vi.resetAllMocks();
});

describe('status changes', () => {
  it('deactivates, audits and emails the user', async () => {
    const dto = await users.setStatus('target-1', 'INACTIVE', admin, ctx);
    expect(dto.status).toBe('INACTIVE');
    expect(repo.setStatus).toHaveBeenCalledWith('target-1', 'INACTIVE', expect.any(Date));
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: 'user.deactivated',
      entityId: 'target-1',
    });
    expect(vi.mocked(queueMail).mock.calls[0]?.[0].subject).toMatch(/deactivated/);
  });

  it('refuses to change your own status', async () => {
    await expect(users.setStatus('admin-1', 'INACTIVE', admin, ctx)).rejects.toMatchObject({
      status: 403,
    });
    expect(repo.setStatus).not.toHaveBeenCalled();
  });

  it('refuses to manage someone holding permissions the actor lacks', async () => {
    vi.mocked(repo.findUserPermissions).mockResolvedValue({ roles: ['admin'], permissions: ALL });
    await expect(users.setStatus('target-1', 'INACTIVE', manager, ctx)).rejects.toMatchObject({
      status: 403,
    });
    expect(repo.setStatus).not.toHaveBeenCalled();
  });

  it('never deactivates the last active administrator', async () => {
    vi.mocked(repo.setStatus).mockResolvedValue(false);
    await expect(users.setStatus('target-1', 'INACTIVE', admin, ctx)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/last active administrator/),
    });
    expect(queueMail).not.toHaveBeenCalled();
  });

  it('is a no-op when the status is unchanged', async () => {
    await users.setStatus('target-1', 'ACTIVE', admin, ctx);
    expect(repo.setStatus).not.toHaveBeenCalled();
  });
});

describe('role assignment', () => {
  it('replaces roles, audits from/to and notifies the user', async () => {
    vi.mocked(repo.findRolesWithPermissions).mockResolvedValue([ADMIN_ROLE]);
    await users.setRoles('target-1', [ADMIN_ROLE.id], admin, ctx);
    expect(repo.replaceRoles).toHaveBeenCalledWith('target-1', [ADMIN_ROLE.id], false);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: 'user.roles_changed',
      metadata: { from: ['user'], to: ['admin'] },
    });
    expect(vi.mocked(notify).mock.calls[0]?.[0]).toBe('target-1');
  });

  it('blocks privilege escalation: granting a role with permissions the actor lacks', async () => {
    vi.mocked(repo.findRolesWithPermissions).mockResolvedValue([ADMIN_ROLE]);
    await expect(users.setRoles('target-1', [ADMIN_ROLE.id], manager, ctx)).rejects.toMatchObject({
      status: 403,
    });
    expect(repo.replaceRoles).not.toHaveBeenCalled();
  });

  it('blocks changing your own roles', async () => {
    vi.mocked(repo.findRolesWithPermissions).mockResolvedValue([USER_ROLE]);
    await expect(users.setRoles('admin-1', [USER_ROLE.id], admin, ctx)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('rejects unknown role ids', async () => {
    vi.mocked(repo.findRolesWithPermissions).mockResolvedValue([]);
    await expect(users.setRoles('target-1', [USER_ROLE.id], admin, ctx)).rejects.toMatchObject({
      status: 400,
    });
  });

  it('flags admin removal so the repository applies last-admin protection', async () => {
    vi.mocked(repo.findUserPermissions).mockResolvedValue({ roles: ['admin'], permissions: ALL });
    vi.mocked(repo.findRolesWithPermissions).mockResolvedValue([USER_ROLE]);
    vi.mocked(repo.replaceRoles).mockResolvedValue(false);
    await expect(users.setRoles('target-1', [USER_ROLE.id], admin, ctx)).rejects.toMatchObject({
      status: 409,
    });
    expect(repo.replaceRoles).toHaveBeenCalledWith('target-1', [USER_ROLE.id], true);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('create user', () => {
  const input = {
    name: 'Bob',
    email: 'bob@example.com',
    status: 'ACTIVE' as const,
    emailVerified: false,
  };

  it('without a password: unusable password + invitation link (sensitive email)', async () => {
    vi.mocked(repo.findRolesWithPermissions).mockResolvedValue([USER_ROLE]);
    await users.createUser(input, admin, ctx);
    expect(vi.mocked(issueVerificationToken).mock.calls[0]?.[0]).toMatchObject({
      type: 'PASSWORD_RESET',
      userId: 'new-1',
    });
    const mail = vi.mocked(queueMail).mock.calls[0]?.[0];
    expect(mail?.sensitive).toBe(true);
    expect(mail?.text).toMatch(/reset-password\?token=/);
    expect(vi.mocked(repo.createUser).mock.calls[0]?.[0].roleIds).toEqual([USER_ROLE.id]);
  });

  it('with a password and a confirmed email: no token, plain welcome email', async () => {
    vi.mocked(repo.findRolesWithPermissions).mockResolvedValue([USER_ROLE]);
    const confirmed = { ...input, password: 'correct horse battery', emailVerified: true };
    await users.createUser(confirmed, admin, ctx);
    expect(issueVerificationToken).not.toHaveBeenCalled();
    expect(vi.mocked(queueMail).mock.calls[0]?.[0].sensitive).toBeUndefined();
  });

  it('with a password but an unconfirmed email: also sends the confirmation link', async () => {
    vi.mocked(repo.findRolesWithPermissions).mockResolvedValue([USER_ROLE]);
    await users.createUser({ ...input, password: 'correct horse battery' }, admin, ctx);
    expect(vi.mocked(issueVerificationToken).mock.calls[0]?.[0].type).toBe('EMAIL_VERIFICATION');
  });

  it('explicit roles need users:assign-roles and pass the escalation guard', async () => {
    const creator = { userId: 'c-1', permissions: new Set(['users:create']) };
    await expect(
      users.createUser({ ...input, roleIds: [ADMIN_ROLE.id] }, creator, ctx),
    ).rejects.toMatchObject({ status: 403 });
    vi.mocked(repo.findRolesWithPermissions).mockResolvedValue([ADMIN_ROLE]);
    await expect(
      users.createUser({ ...input, roleIds: [ADMIN_ROLE.id] }, manager, ctx),
    ).rejects.toMatchObject({ status: 403 });
    expect(repo.createUser).not.toHaveBeenCalled();
  });
});

describe('update and password reset', () => {
  it('changing the email marks it unverified', async () => {
    vi.mocked(repo.updateUser).mockResolvedValue(row());
    await users.updateUser('target-1', { email: 'new@example.com' }, admin, ctx);
    expect(repo.updateUser).toHaveBeenCalledWith('target-1', {
      name: undefined,
      email: 'new@example.com',
      emailVerifiedAt: null,
    });
  });

  it('an email change verifies the new address and tells the old one (verification on)', async () => {
    vi.mocked(repo.updateUser).mockResolvedValue(row({ email: 'new@example.com' }));
    await users.updateUser('target-1', { email: 'new@example.com' }, admin, ctx);
    expect(vi.mocked(issueVerificationToken).mock.calls[0]?.[0]).toMatchObject({
      userId: 'target-1',
      type: 'EMAIL_VERIFICATION',
    });
    const mails = vi.mocked(queueMail).mock.calls.map(([m]) => m);
    expect(mails.map((m) => [m.to, m.subject])).toEqual([
      ['bob@example.com', expect.stringMatching(/^Your account email was changed/)],
      ['new@example.com', expect.stringMatching(/verify/i)],
    ]);
    expect(mails[0]?.text).not.toContain('new@example.com'); // the new address is not revealed
    expect(mails[1]?.sensitive).toBe(true); // carries a token: never queued durably
  });

  it('with AUTH_EMAIL_VERIFICATION=off only the old address is told; same email = no mail', async () => {
    const auth = config.auth as { emailVerification: string };
    const mode = auth.emailVerification;
    auth.emailVerification = 'off';
    try {
      vi.mocked(repo.updateUser).mockResolvedValue(row({ email: 'new@example.com' }));
      await users.updateUser('target-1', { email: 'new@example.com' }, admin, ctx);
      expect(issueVerificationToken).not.toHaveBeenCalled();
      expect(vi.mocked(queueMail).mock.calls.map(([m]) => m.to)).toEqual(['bob@example.com']);
    } finally {
      auth.emailVerification = mode;
    }
    vi.mocked(queueMail).mockClear();
    vi.mocked(repo.updateUser).mockResolvedValue(row());
    await users.updateUser('target-1', { email: 'bob@example.com', name: 'Robert' }, admin, ctx);
    expect(queueMail).not.toHaveBeenCalled();
  });

  it('admin password reset emails a link and never returns the token', async () => {
    await expect(users.sendPasswordReset('target-1', admin, ctx)).resolves.toBeUndefined();
    expect(vi.mocked(queueMail).mock.calls[0]?.[0].sensitive).toBe(true);
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0].metadata).toBeUndefined();
  });

  it('password reset is refused for deactivated users and for yourself', async () => {
    vi.mocked(repo.findUser).mockResolvedValue(row({ status: 'INACTIVE' }));
    await expect(users.sendPasswordReset('target-1', admin, ctx)).rejects.toMatchObject({
      status: 409,
    });
    await expect(users.sendPasswordReset('admin-1', admin, ctx)).rejects.toMatchObject({
      status: 403,
    });
  });
});
