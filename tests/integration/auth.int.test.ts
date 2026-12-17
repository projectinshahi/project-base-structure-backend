import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { hashToken } from '../../src/core/security/tokens.js';
import { prisma } from '../../src/infrastructure/database/prisma.js';
import { queueMail } from '../../src/infrastructure/mail/mail.service.js';

// Real database (TEST environment). Only the outbound mail transport is captured so the test
// can read the links a user would receive.
vi.mock('../../src/infrastructure/mail/mail.service.js', () => ({
  queueMail: vi.fn(() => Promise.resolve()),
}));

const app = createApp();
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'integration pass 1';
let counter = 0;
const uniqueEmail = () => `user${Date.now().toString()}-${(counter++).toString()}@example.test`;

const lastToken = (to: string) => {
  const mail = vi
    .mocked(queueMail)
    .mock.calls.map(([m]) => m)
    .filter((m) => m.to === to)
    .at(-1);
  return /token=([A-Za-z0-9_-]+)/.exec(mail?.text ?? '')?.[1] ?? '';
};
const refreshCookie = (res: request.Response) => {
  const raw = res.headers['set-cookie'] as unknown;
  const line = (Array.isArray(raw) ? (raw as string[]) : []).find((c) =>
    c.startsWith('refresh_token='),
  );
  return line?.split(';')[0];
};
const refresh = (cookie: string | undefined) =>
  request(app)
    .post('/api/v1/auth/refresh')
    .set('Origin', ORIGIN)
    .set('Cookie', cookie ?? '')
    .send({});

async function registerAndLogin(email = uniqueEmail()) {
  await request(app)
    .post('/api/v1/auth/register')
    .send({ name: 'Int', email, password: PASSWORD })
    .expect(202);
  const login = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD })
    .expect(200);
  return {
    email,
    access: `Bearer ${login.body.data.accessToken as string}`,
    cookie: refreshCookie(login),
    userId: login.body.data.user.id as string,
  };
}

beforeEach(() => {
  vi.mocked(queueMail).mockClear();
});
afterAll(() => prisma.$disconnect());

describe('auth (integration — requires TEST database)', () => {
  it('register → verify email → login → me', async () => {
    const email = uniqueEmail();
    await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Ada', email, password: PASSWORD })
      .expect(202);

    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
      include: { roles: { include: { role: true } } },
    });
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user.roles.map((r) => r.role.name)).toEqual(['user']);
    expect(user.emailVerifiedAt).toBeNull();

    const token = lastToken(email);
    const stored = await prisma.verificationToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(stored.tokenHash).toBe(hashToken(token)); // only the hash is stored

    await request(app).post('/api/v1/auth/verify-email').send({ token }).expect(204);
    await request(app).post('/api/v1/auth/verify-email').send({ token }).expect(400); // single use

    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    const me = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.data.accessToken as string}`)
      .expect(200);
    expect(me.body.data).toMatchObject({ email, emailVerified: true, roles: ['user'] });
    expect(me.body.data.permissions).toContain('categories:read');
  });

  it('duplicate registration is indistinguishable and creates nothing', async () => {
    const { email } = await registerAndLogin();
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'X', email, password: PASSWORD });
    expect(res.status).toBe(202);
    expect(await prisma.user.count({ where: { email } })).toBe(1);
  });

  it('refresh rotates; replaying the old token after the grace window revokes the session', async () => {
    const { cookie, userId } = await registerAndLogin();
    const first = await refresh(cookie).expect(200);
    const rotated = refreshCookie(first);
    expect(rotated).toBeDefined();
    expect(rotated).not.toBe(cookie);

    // Age the rotation beyond REFRESH_TOKEN_REUSE_GRACE.
    await prisma.refreshToken.updateMany({
      where: { userId, revokedReason: 'rotated' },
      data: { revokedAt: new Date(Date.now() - 60_000) },
    });
    await refresh(cookie).expect(401); // reuse detected
    await refresh(rotated).expect(401); // whole family revoked
    expect(
      await prisma.auditLog.count({
        where: { actorId: userId, action: 'auth.refresh_token_reuse_detected' },
      }),
    ).toBe(1);
  });

  it('concurrent refresh with the same cookie: both succeed, only one rotation happens', async () => {
    const { cookie, userId } = await registerAndLogin();
    const [a, b] = await Promise.all([refresh(cookie), refresh(cookie)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([refreshCookie(a), refreshCookie(b)].filter(Boolean)).toHaveLength(1);
    expect(await prisma.refreshToken.count({ where: { userId, revokedAt: null } })).toBe(1);
  });

  it('logout revokes the session: refresh and the existing access token stop working', async () => {
    const { cookie, access } = await registerAndLogin();
    await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', ORIGIN)
      .set('Cookie', cookie ?? '')
      .send({})
      .expect(204);
    await refresh(cookie).expect(401);
    await request(app).get('/api/v1/auth/me').set('Authorization', access).expect(401);
  });

  it('logout-all revokes every device', async () => {
    const { email, access, cookie } = await registerAndLogin();
    const other = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    await request(app)
      .post('/api/v1/auth/logout-all')
      .set('Authorization', access)
      .send({})
      .expect(204);
    await refresh(cookie).expect(401);
    await refresh(refreshCookie(other)).expect(401);
  });

  it('deactivation takes effect immediately on existing tokens', async () => {
    const { access, cookie, userId } = await registerAndLogin();
    await prisma.user.update({ where: { id: userId }, data: { status: 'INACTIVE' } });
    const me = await request(app).get('/api/v1/auth/me').set('Authorization', access);
    expect(me.status).toBe(403);
    expect(me.body.error.code).toBe('ACCOUNT_DISABLED');
    await refresh(cookie).expect(403);
  });

  it('role/permission changes take effect immediately on existing tokens', async () => {
    const { access, userId } = await registerAndLogin();
    await prisma.userRole.deleteMany({ where: { userId } });
    const me = await request(app).get('/api/v1/auth/me').set('Authorization', access).expect(200);
    expect(me.body.data).toMatchObject({ roles: [], permissions: [] });
  });

  it('change password revokes other sessions and keeps the current device signed in', async () => {
    const { email, access } = await registerAndLogin();
    const other = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    const changed = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', access)
      .send({ currentPassword: PASSWORD, newPassword: 'brand new pass 2' })
      .expect(200);
    await refresh(refreshCookie(other)).expect(401);
    await refresh(refreshCookie(changed)).expect(200);
    await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD }).expect(401);
    await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'brand new pass 2' })
      .expect(200);
  });

  it('forgot/reset password: single use, revokes sessions, expired links fail', async () => {
    const { email, cookie, userId } = await registerAndLogin();
    await request(app).post('/api/v1/auth/forgot-password').send({ email }).expect(202);
    const token = lastToken(email);
    await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'reset pass 3' })
      .expect(204);
    await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'again pass 4' })
      .expect(400);
    await refresh(cookie).expect(401);
    await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'reset pass 3' })
      .expect(200);

    await request(app).post('/api/v1/auth/forgot-password').send({ email }).expect(202);
    const expiring = lastToken(email);
    await prisma.verificationToken.updateMany({
      where: { userId, type: 'PASSWORD_RESET', usedAt: null },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: expiring, password: 'late pass 5' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_TOKEN');
  });

  it('forgot-password for an unknown email answers the same and sends nothing', async () => {
    const res = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: uniqueEmail() });
    expect(res.status).toBe(202);
    expect(queueMail).not.toHaveBeenCalled();
  });
});
