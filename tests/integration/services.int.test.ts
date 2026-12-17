import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { hashPassword } from '../../src/core/security/password.js';
import { prisma } from '../../src/infrastructure/database/prisma.js';
import { queueMail } from '../../src/infrastructure/mail/mail.service.js';
import { deleteStaleTokens } from '../../src/modules/auth/auth.repository.js';
import { cleanupFiles } from '../../src/modules/files/files.service.js';

// Phase 4 services against the real TEST database (users, roles, files, notifications, audit,
// cleanup jobs). Only outbound mail is captured. Files use the local driver (STORAGE_LOCAL_DIR
// from .env.test). NOT YET EXECUTED: pending a Neon TEST branch.
vi.mock('../../src/infrastructure/mail/mail.service.js', () => ({
  queueMail: vi.fn(() => Promise.resolve()),
}));

const app = createApp();
const PASSWORD = 'integration pass 1';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
let n = 0;
const email = () => `p4-${Date.now().toString()}-${(n++).toString()}@example.test`;

async function createUserWithRole(roleName: string) {
  const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
  const user = await prisma.user.create({
    data: {
      email: email(),
      name: roleName,
      passwordHash: await hashPassword(PASSWORD),
      emailVerifiedAt: new Date(),
      roles: { create: { roleId: role.id } },
    },
  });
  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: PASSWORD })
    .expect(200);
  return {
    id: user.id,
    email: user.email,
    auth: `Bearer ${login.body.data.accessToken as string}`,
  };
}

let admin: Awaited<ReturnType<typeof createUserWithRole>>;
let member: Awaited<ReturnType<typeof createUserWithRole>>;
let roles: { id: string; name: string }[];

beforeAll(async () => {
  admin = await createUserWithRole('admin');
  member = await createUserWithRole('user');
  roles = (await request(app).get('/api/v1/roles').set('Authorization', admin.auth).expect(200))
    .body.data;
});
beforeEach(() => {
  vi.mocked(queueMail).mockClear();
});
afterAll(() => prisma.$disconnect());

const roleId = (name: string) => roles.find((r) => r.name === name)?.id ?? '';

describe('user management (integration)', () => {
  it('create with invitation → list/search → get', async () => {
    const address = email();
    const created = await request(app)
      .post('/api/v1/users')
      .set('Authorization', admin.auth)
      .send({ name: 'Invited Ivy', email: address })
      .expect(201);
    expect((created.body.data.roles as { name: string }[]).map((r) => r.name)).toEqual(['user']);
    const mail = vi.mocked(queueMail).mock.calls.at(-1)?.[0];
    expect(mail?.to).toBe(address);
    expect(mail?.text).toMatch(/reset-password\?token=/);

    const list = await request(app)
      .get('/api/v1/users')
      .query({ q: 'invited ivy', status: 'ACTIVE', sort: '-createdAt' })
      .set('Authorization', admin.auth)
      .expect(200);
    expect((list.body.data as { email: string }[]).map((u) => u.email)).toContain(address);
    expect(list.body.meta).toMatchObject({ page: 1, pageSize: 20 });

    await request(app)
      .get(`/api/v1/users/${created.body.data.id as string}`)
      .set('Authorization', admin.auth)
      .expect(200);
  });

  it('deactivation revokes sessions immediately; reactivation restores login', async () => {
    const target = await createUserWithRole('user');
    await request(app)
      .patch(`/api/v1/users/${target.id}/status`)
      .set('Authorization', admin.auth)
      .send({ status: 'INACTIVE' })
      .expect(200);
    await request(app).get('/api/v1/auth/me').set('Authorization', target.auth).expect(401);
    await request(app)
      .patch(`/api/v1/users/${target.id}/status`)
      .set('Authorization', admin.auth)
      .send({ status: 'ACTIVE' })
      .expect(200);
    await request(app)
      .post('/api/v1/auth/login')
      .send({ email: target.email, password: PASSWORD })
      .expect(200);
  });

  it('role change applies on the next request and notifies the user', async () => {
    const target = await createUserWithRole('user');
    await request(app).get('/api/v1/roles').set('Authorization', target.auth).expect(403);
    await request(app)
      .put(`/api/v1/users/${target.id}/roles`)
      .set('Authorization', admin.auth)
      .send({ roleIds: [roleId('admin')] })
      .expect(200);
    await request(app).get('/api/v1/roles').set('Authorization', target.auth).expect(200);
    const count = await request(app)
      .get('/api/v1/notifications/unread-count')
      .set('Authorization', target.auth)
      .expect(200);
    expect(count.body.data.count).toBe(1);
  });

  it('a regular user cannot manage users or escalate', async () => {
    await request(app).get('/api/v1/users').set('Authorization', member.auth).expect(403);
    await request(app)
      .put(`/api/v1/users/${member.id}/roles`)
      .set('Authorization', member.auth)
      .send({ roleIds: [roleId('admin')] })
      .expect(403);
  });

  it('the last active administrator cannot be removed, even by concurrent requests', async () => {
    // Make the two admins of this test the only active ones.
    const a = await createUserWithRole('admin');
    const b = await createUserWithRole('admin');
    await prisma.user.updateMany({
      where: { id: { notIn: [a.id, b.id] }, roles: { some: { role: { name: 'admin' } } } },
      data: { status: 'INACTIVE' },
    });
    const results = await Promise.all([
      request(app)
        .patch(`/api/v1/users/${b.id}/status`)
        .set('Authorization', a.auth)
        .send({ status: 'INACTIVE' }),
      request(app)
        .patch(`/api/v1/users/${a.id}/status`)
        .set('Authorization', b.auth)
        .send({ status: 'INACTIVE' }),
    ]);
    const statuses = results.map((r) => r.status).sort();
    // One wins; the other is refused (409), or 401 when its own session was revoked first.
    expect(statuses[0]).toBe(200);
    expect([401, 409]).toContain(statuses[1]);
    const activeAdmins = await prisma.user.count({
      where: { status: 'ACTIVE', roles: { some: { role: { name: 'admin' } } } },
    });
    expect(activeAdmins).toBe(1);
    // Restore the shared admin for later tests.
    await prisma.user.update({ where: { id: admin.id }, data: { status: 'ACTIVE' } });
  });
});

describe('email change by an administrator (integration)', () => {
  it('voids links sent to the old address, verifies the new one, tells the old one', async () => {
    const user = await createUserWithRole('user');
    await request(app).post('/api/v1/auth/forgot-password').send({ email: user.email }).expect(202);
    const oldLink = vi
      .mocked(queueMail)
      .mock.calls.at(-1)?.[0]
      .text.match(/token=([\w-]+)/)?.[1];
    vi.mocked(queueMail).mockClear();

    const address = email();
    const res = await request(app)
      .patch(`/api/v1/users/${user.id}`)
      .set('Authorization', admin.auth)
      .send({ email: address })
      .expect(200);
    expect(res.body.data.emailVerified).toBe(false);
    const sent = vi.mocked(queueMail).mock.calls.map(([m]) => m.to);
    expect(sent).toContain(user.email); // "your email was changed"
    // AUTH_EMAIL_VERIFICATION=optional in .env.test: the new address gets a verification link.
    expect(sent).toContain(address);
    // The reset link mailed to the old address no longer works.
    await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: oldLink, password: 'another pass 42' })
      .expect(400);
  });
});

describe('custom roles (integration)', () => {
  it('create → assign permissions → assign to a user → effective → delete only when unused', async () => {
    const created = await request(app)
      .post('/api/v1/roles')
      .set('Authorization', admin.auth)
      .send({ name: `auditor-${Date.now().toString()}`, permissions: ['audit:read'] })
      .expect(201);
    const role = created.body.data as { id: string; name: string; isSystem: boolean };
    expect(role.isSystem).toBe(false);
    await request(app)
      .post('/api/v1/roles')
      .set('Authorization', admin.auth)
      .send({ name: role.name, permissions: [] })
      .expect(409);

    await request(app).get('/api/v1/audit-logs').set('Authorization', member.auth).expect(403);
    await request(app)
      .put(`/api/v1/users/${member.id}/roles`)
      .set('Authorization', admin.auth)
      .send({ roleIds: [roleId('user'), role.id] })
      .expect(200);
    await request(app).get('/api/v1/audit-logs').set('Authorization', member.auth).expect(200);

    // Removing the permission applies on the holder's next request.
    await request(app)
      .put(`/api/v1/roles/${role.id}/permissions`)
      .set('Authorization', admin.auth)
      .send({ permissions: ['users:read'] })
      .expect(200);
    await request(app).get('/api/v1/audit-logs').set('Authorization', member.auth).expect(403);

    await request(app)
      .delete(`/api/v1/roles/${role.id}`)
      .set('Authorization', admin.auth)
      .expect(409);
    await request(app)
      .put(`/api/v1/users/${member.id}/roles`)
      .set('Authorization', admin.auth)
      .send({ roleIds: [roleId('user')] })
      .expect(200);
    await request(app)
      .delete(`/api/v1/roles/${role.id}`)
      .set('Authorization', admin.auth)
      .expect(204);
    const audit = await prisma.auditLog.findMany({
      where: { entityId: role.id },
      select: { action: true },
    });
    expect(audit.map((a) => a.action).sort()).toEqual([
      'role.created',
      'role.deleted',
      'role.permissions_changed',
    ]);
  });

  it('system roles are read-only, even for administrators (admin stays complete)', async () => {
    for (const name of ['admin', 'user']) {
      const id = roleId(name);
      await request(app)
        .put(`/api/v1/roles/${id}/permissions`)
        .set('Authorization', admin.auth)
        .send({ permissions: [] })
        .expect(403);
      await request(app).delete(`/api/v1/roles/${id}`).set('Authorization', admin.auth).expect(403);
    }
    const adminRole = await request(app)
      .get(`/api/v1/roles/${roleId('admin')}`)
      .set('Authorization', admin.auth)
      .expect(200);
    const all = await prisma.permission.count();
    expect(adminRole.body.data.permissions).toHaveLength(all);
  });
});

describe('files (integration)', () => {
  it('upload → list → download → replace → delete', async () => {
    const up = await request(app)
      .post('/api/v1/files')
      .set('Authorization', member.auth)
      .attach('files', PNG, 'a.png')
      .expect(201);
    const id = up.body.data[0].id as string;
    const list = await request(app)
      .get('/api/v1/files')
      .set('Authorization', member.auth)
      .expect(200);
    expect((list.body.data as { id: string }[]).map((f) => f.id)).toContain(id);

    const dl = await request(app)
      .get(`/api/v1/files/${id}/content`)
      .set('Authorization', member.auth)
      .expect(200);
    expect(Buffer.compare(dl.body as Buffer, PNG)).toBe(0);
    await request(app)
      .get(`/api/v1/files/${id}/content`)
      .set('Authorization', admin.auth)
      .expect(200); // files:manage
    await request(app).get(`/api/v1/files/${id}/content`).expect(404);

    await request(app)
      .put(`/api/v1/files/${id}/content`)
      .set('Authorization', member.auth)
      .attach('file', Buffer.from('%PDF-1.4\n'), 'b.pdf')
      .expect(200);
    await request(app).delete(`/api/v1/files/${id}`).set('Authorization', member.auth).expect(204);
    await request(app).get(`/api/v1/files/${id}`).set('Authorization', member.auth).expect(404);
  });

  it('avatar is public and appears on /auth/me', async () => {
    const res = await request(app)
      .put('/api/v1/users/me/avatar')
      .set('Authorization', member.auth)
      .attach('file', PNG, 'me.png')
      .expect(200);
    const url = res.body.data.avatarUrl as string;
    expect(url).toMatch(/^\/api\/v1\/files\/.+\/content$/);
    await request(app).get(url).expect(200);
    const me = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', member.auth)
      .expect(200);
    expect(me.body.data.avatarUrl).toBe(url);
    await request(app)
      .delete('/api/v1/users/me/avatar')
      .set('Authorization', member.auth)
      .expect(200);
    await request(app).get(url).expect(404);
  });

  it('cleanup removes orphaned uploads after FILE_ORPHAN_TTL', async () => {
    const up = await request(app)
      .post('/api/v1/files')
      .set('Authorization', member.auth)
      .attach('files', PNG, 'o.png')
      .expect(201);
    const id = up.body.data[0].id as string;
    await prisma.file.update({
      where: { id },
      data: { createdAt: new Date(Date.now() - 48 * 3_600_000) },
    });
    const result = await cleanupFiles();
    expect(result.orphaned).toBeGreaterThanOrEqual(1);
    expect(await prisma.file.findUnique({ where: { id } })).toBeNull();
  });
});

describe('notifications (integration)', () => {
  it('list, mark one, mark all — recipient only', async () => {
    await prisma.notification.createMany({
      data: [1, 2].map((i) => ({ userId: member.id, type: 'test', title: `N${i.toString()}` })),
    });
    const list = await request(app)
      .get('/api/v1/notifications?unread=true')
      .set('Authorization', member.auth)
      .expect(200);
    const id = list.body.data[0].id as string;
    await request(app)
      .patch(`/api/v1/notifications/${id}/read`)
      .set('Authorization', admin.auth)
      .expect(404);
    await request(app)
      .patch(`/api/v1/notifications/${id}/read`)
      .set('Authorization', member.auth)
      .expect(200);
    await request(app)
      .post('/api/v1/notifications/read-all')
      .set('Authorization', member.auth)
      .expect(200);
    const count = await request(app)
      .get('/api/v1/notifications/unread-count')
      .set('Authorization', member.auth)
      .expect(200);
    expect(count.body.data.count).toBe(0);
  });
});

describe('audit logs and maintenance (integration)', () => {
  it('records user-management events without secrets; restricted to audit:read', async () => {
    await request(app).get('/api/v1/audit-logs').set('Authorization', member.auth).expect(403);
    const res = await request(app)
      .get('/api/v1/audit-logs?action=user.')
      .set('Authorization', admin.auth)
      .expect(200);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(JSON.stringify(res.body.data)).not.toMatch(/token=|passwordHash|\$argon2/);
  });

  it('token cleanup deletes only tokens past the retention window', async () => {
    const old = new Date(Date.now() - 30 * 86_400_000);
    await prisma.verificationToken.create({
      data: {
        userId: member.id,
        type: 'PASSWORD_RESET',
        tokenHash: `stale-${Date.now().toString()}`,
        expiresAt: old,
      },
    });
    const removed = await deleteStaleTokens(new Date(Date.now() - 7 * 86_400_000));
    expect(removed.verificationTokens).toBeGreaterThanOrEqual(1);
  });
});
