import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app.js';
import { config } from '../../config/index.js';
import { createErrorHandler } from '../../core/middleware/error-handler.js';
import { hashPassword } from '../../core/security/password.js';
import { hashToken } from '../../core/security/tokens.js';
import { logger } from '../../infrastructure/logger/logger.js';
import * as repo from './auth.repository.js';
import { authenticate, authorize } from './auth.middleware.js';
import { signAccessToken } from './token.service.js';

// HTTP-level unit tests: the real Express app, middleware and services; only the database
// repository, audit writer and mail transport are mocked. Real-DB tests: tests/integration.
vi.mock('./auth.repository.js');
vi.mock('../audit/audit.service.js');
vi.mock('../../infrastructure/mail/mail.service.js', () => ({
  queueMail: vi.fn(() => Promise.resolve()),
}));

const app = createApp();
const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
const passwordHash = await hashPassword(PASSWORD);
type MutableAuth = { -readonly [K in keyof typeof config.auth]: (typeof config.auth)[K] };
const authConfig = config.auth as MutableAuth;
const original = { ...config.auth };

type Principal = NonNullable<Awaited<ReturnType<typeof repo.loadPrincipal>>>;
const principal = (
  over: Partial<Principal> = {},
  user: Partial<Principal['user']> = {},
): Principal => ({
  userId: 'user-1',
  user: {
    id: 'user-1',
    email: 'ada@example.com',
    name: 'Ada',
    status: 'ACTIVE',
    emailVerifiedAt: new Date('2026-01-01'),
    avatarFileId: null,
    ...user,
  },
  roles: ['user'],
  permissions: new Set(['categories:read']),
  sessionActive: true,
  ...over,
});
const bearer = async () =>
  `Bearer ${(await signAccessToken({ userId: 'user-1', sessionId: 'fam-1' })).token}`;
const cookieHeader = (res: request.Response) => {
  const raw = res.headers['set-cookie'] as unknown;
  return (Array.isArray(raw) ? raw : []).join('\n');
};

beforeEach(() => {
  vi.mocked(repo.loadPrincipal).mockResolvedValue(principal());
});
afterEach(() => {
  Object.assign(authConfig, original);
  vi.resetAllMocks();
});

describe('strict validation', () => {
  it('rejects unknown fields (no mass assignment of role/status)', async () => {
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Eve', email: 'eve@example.com', password: PASSWORD, role: 'admin' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(repo.createUserWithRole).not.toHaveBeenCalled();
  });

  it('reports field errors without echoing the password', async () => {
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: '', email: 'not-an-email', password: 'short' });
    expect(res.status).toBe(400);
    const fields = (res.body.error.details as { field: string }[]).map((d) => d.field).sort();
    expect(fields).toEqual(['email', 'name', 'password']);
    expect(JSON.stringify(res.body)).not.toContain('short');
  });
});

describe('register / login', () => {
  it('register answers 202 with a generic message whether or not the email exists', async () => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue(null);
    vi.mocked(repo.createUserWithRole).mockResolvedValue({
      id: 'u',
      email: 'new@example.com',
      name: 'New',
      passwordHash,
      status: 'ACTIVE',
      emailVerifiedAt: null,
    });
    const fresh = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'New', email: 'new@example.com', password: PASSWORD });

    vi.mocked(repo.findUserByEmail).mockResolvedValue({
      id: 'u',
      email: 'taken@example.com',
      name: 'T',
      passwordHash,
      status: 'ACTIVE',
      emailVerifiedAt: null,
    });
    const taken = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Other', email: 'taken@example.com', password: PASSWORD });

    expect(fresh.status).toBe(202);
    expect(taken.status).toBe(202);
    expect(taken.body).toEqual(fresh.body);
  });

  it('login: access token in the body, refresh token only in a hardened httpOnly cookie', async () => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue({
      id: 'user-1',
      email: 'ada@example.com',
      name: 'Ada',
      passwordHash,
      status: 'ACTIVE',
      emailVerifiedAt: null,
    });
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: '  Ada@Example.com ', password: PASSWORD });

    expect(res.status).toBe(200);
    expect(repo.findUserByEmail).toHaveBeenCalledWith('ada@example.com');
    expect(res.body.data).toMatchObject({
      tokenType: 'Bearer',
      expiresIn: 900,
      user: { id: 'user-1' },
    });
    expect(Object.keys(res.body.data).sort()).toEqual([
      'accessToken',
      'expiresIn',
      'tokenType',
      'user',
    ]);

    const cookie = cookieHeader(res);
    expect(cookie).toMatch(/^refresh_token=[A-Za-z0-9_-]{43};/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
    expect(cookie).toMatch(/Expires=/);
    expect(cookie).not.toMatch(/Secure/); // test env; production forces Secure (env validation)
  });
});

describe('refresh / logout (cookie endpoints, CSRF-protected)', () => {
  const storedToken = {
    id: 't1',
    userId: 'user-1',
    familyId: 'fam-1',
    expiresAt: new Date(Date.now() + 86_400_000),
    sessionExpiresAt: new Date(Date.now() + 86_400_000),
    tokenHash: 'h',
    revokedAt: null,
    revokedReason: null,
    replacedById: null,
    user: { status: 'ACTIVE' as const },
  };

  it('requires a JSON content type (blocks HTML form CSRF) → 415', async () => {
    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', 'refresh_token=abc')
      .type('form')
      .send('x=1');
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('rejects a foreign Origin → 403', async () => {
    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'https://evil.example')
      .set('Cookie', 'refresh_token=abc')
      .send({});
    expect(res.status).toBe(403);
    expect(repo.findRefreshTokenByHash).not.toHaveBeenCalled();
  });

  it('rotates the cookie from an allowed origin', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(storedToken);
    vi.mocked(repo.rotateRefreshToken).mockResolvedValue(true);
    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', 'refresh_token=old-token-value')
      .send({});
    expect(res.status).toBe(200);
    expect(repo.findRefreshTokenByHash).toHaveBeenCalledWith(hashToken('old-token-value'));
    expect(res.body.data.accessToken).toEqual(expect.any(String));
    expect(cookieHeader(res)).toMatch(/^refresh_token=[A-Za-z0-9_-]{43};/);
  });

  it('rejects a request with neither Origin nor Referer → 403', async () => {
    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', 'refresh_token=abc')
      .send({});
    expect(res.status).toBe(403);
    expect(repo.findRefreshTokenByHash).not.toHaveBeenCalled();
  });

  it('rejects Origin: null (sandboxed/opaque origins) → 403', async () => {
    const res = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'null')
      .set('Cookie', 'refresh_token=abc')
      .send({});
    expect(res.status).toBe(403);
  });

  it('logout is idempotent: 204 without a cookie or with an unknown one (never 401)', async () => {
    for (const cookie of [undefined, 'refresh_token=unknown']) {
      let req = request(app).post('/api/v1/auth/logout').set('Origin', ORIGIN);
      if (cookie) req = req.set('Cookie', cookie);
      const res = await req.send({});
      expect(res.status).toBe(204);
    }
  });

  it('a database outage during refresh keeps the cookie; a rejected session clears it', async () => {
    const refresh = () =>
      request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', ORIGIN)
        .set('Cookie', 'refresh_token=abc')
        .send({});
    vi.mocked(repo.findRefreshTokenByHash).mockRejectedValueOnce(
      new PrismaClientKnownRequestError('x', { code: 'P1001', clientVersion: '7' }),
    );
    const outage = await refresh();
    expect(outage.status).toBe(503);
    expect(outage.headers['set-cookie']).toBeUndefined();

    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValueOnce(null);
    const rejected = await refresh();
    expect(rejected.status).toBe(401);
    expect(String(rejected.headers['set-cookie'])).toContain('refresh_token=;');
  });

  it('falls back to an allowlisted Referer when Origin is absent; rejects foreign/invalid ones', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(storedToken);
    const ok = await request(app)
      .post('/api/v1/auth/logout')
      .set('Referer', `${ORIGIN}/settings?tab=1`)
      .set('Cookie', 'refresh_token=abc')
      .send({});
    expect(ok.status).toBe(204);
    for (const referer of ['https://evil.example/x', 'not a url']) {
      const bad = await request(app)
        .post('/api/v1/auth/logout')
        .set('Referer', referer)
        .set('Cookie', 'refresh_token=abc')
        .send({});
      expect(bad.status).toBe(403);
    }
  });

  it('concurrent refresh from the same client in the grace window → access token, cookie unchanged', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue({
      ...storedToken,
      revokedAt: new Date(Date.now() - 1000),
      revokedReason: 'rotated',
      replacedById: 't2',
    });
    vi.mocked(repo.findRefreshTokenSuccessor).mockResolvedValue({
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      ip: '127.0.0.1', // supertest's loopback client
      userAgent: 'tab-test',
    });
    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', ORIGIN)
      .set('User-Agent', 'tab-test')
      .set('Cookie', 'refresh_token=old-token-value')
      .send({});
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined();

    // Same replay from another client: reuse detected, session revoked, cookie cleared.
    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', ORIGIN)
      .set('User-Agent', 'attacker')
      .set('Cookie', 'refresh_token=old-token-value')
      .send({});
    expect(replay.status).toBe(401);
    expect(repo.revokeFamily).toHaveBeenCalledWith('fam-1', 'reuse_detected', expect.any(Date));
    expect(cookieHeader(replay)).toMatch(/^refresh_token=;/);
  });

  it('failed refresh clears the cookie', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(null);
    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', 'refresh_token=unknown')
      .send({});
    expect(res.status).toBe(401);
    expect(cookieHeader(res)).toMatch(/^refresh_token=;.*Expires=Thu, 01 Jan 1970/);
  });

  it('missing cookie → 401', async () => {
    const res = await request(app).post('/api/v1/auth/refresh').set('Origin', ORIGIN).send({});
    expect(res.status).toBe(401);
  });

  it('logout revokes the session and clears the cookie → 204', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(storedToken);
    const res = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', ORIGIN)
      .set('Cookie', 'refresh_token=old-token-value')
      .send({});
    expect(res.status).toBe(204);
    expect(repo.revokeFamily).toHaveBeenCalledWith('fam-1', 'logout', expect.any(Date));
    expect(cookieHeader(res)).toMatch(/^refresh_token=;/);
  });
});

describe('authenticate (GET /me)', () => {
  it('no token → 401', async () => {
    const res = await request(app).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('malformed or invalid token → 401', async () => {
    for (const header of ['Bearer nope', 'Basic abc', 'Bearer a.b.c']) {
      const res = await request(app).get('/api/v1/auth/me').set('Authorization', header);
      expect(res.status).toBe(401);
    }
  });

  it('valid token → current user with roles and effective permissions', async () => {
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', await bearer());
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: 'user-1',
      roles: ['user'],
      permissions: ['categories:read'],
      emailVerified: true,
    });
    expect(repo.loadPrincipal).toHaveBeenCalledWith('user-1', 'fam-1', expect.any(Date));
  });

  it('revoked session (logout elsewhere / password change) → 401 immediately, despite a valid JWT', async () => {
    vi.mocked(repo.loadPrincipal).mockResolvedValue(principal({ sessionActive: false }));
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', await bearer());
    expect(res.status).toBe(401);
  });

  it('deactivated user → 403 ACCOUNT_DISABLED immediately', async () => {
    vi.mocked(repo.loadPrincipal).mockResolvedValue(principal({}, { status: 'INACTIVE' }));
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', await bearer());
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCOUNT_DISABLED');
  });

  it('deleted user → 401', async () => {
    vi.mocked(repo.loadPrincipal).mockResolvedValue(null);
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', await bearer());
    expect(res.status).toBe(401);
  });

  it('unverified email → 403 only when verification is required', async () => {
    vi.mocked(repo.loadPrincipal).mockResolvedValue(principal({}, { emailVerifiedAt: null }));
    const call = async () =>
      request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', await bearer());
    expect((await call()).status).toBe(200);
    authConfig.emailVerification = 'required';
    const res = await call();
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('logout-all requires authentication', async () => {
    const res = await request(app).post('/api/v1/auth/logout-all').send({});
    expect(res.status).toBe(401);
    expect(repo.revokeAllUserSessions).not.toHaveBeenCalled();
  });
});

describe('authorize (permission-based)', () => {
  const guarded = express();
  guarded.get('/things', authenticate, authorize('categories:read'), (_req, res) => {
    res.json({ ok: true });
  });
  guarded.post('/things', authenticate, authorize('categories:create'), (_req, res) => {
    res.json({ ok: true });
  });
  guarded.use(createErrorHandler(logger));

  it('allows when the permission is held, 403 FORBIDDEN otherwise', async () => {
    const token = await bearer();
    expect((await request(guarded).get('/things').set('Authorization', token)).status).toBe(200);
    const res = await request(guarded).post('/things').set('Authorization', token);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('unauthenticated → 401 (not 403)', async () => {
    expect((await request(guarded).post('/things')).status).toBe(401);
  });

  it('permission changes apply to the SAME access token immediately', async () => {
    const token = await bearer();
    vi.mocked(repo.loadPrincipal).mockResolvedValue(
      principal({ permissions: new Set(['categories:read', 'categories:create']) }),
    );
    expect((await request(guarded).post('/things').set('Authorization', token)).status).toBe(200);
    vi.mocked(repo.loadPrincipal).mockResolvedValue(principal({ permissions: new Set() }));
    expect((await request(guarded).get('/things').set('Authorization', token)).status).toBe(403);
  });
});

describe('HTTP security', () => {
  it('sets security headers (helmet)', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=/);
    expect(res.headers['content-security-policy']).toMatch(/default-src 'self'/);
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
  });

  it('CORS: allowlisted origin gets credentials access, others get no CORS headers', async () => {
    const ok = await request(app)
      .options('/api/v1/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Access-Control-Request-Method', 'POST');
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(ok.headers['access-control-allow-credentials']).toBe('true');

    const evil = await request(app)
      .options('/api/v1/auth/refresh')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('auth endpoints are rate limited per IP + email → 429 envelope', async () => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue(null);
    const send = () =>
      request(app).post('/api/v1/auth/forgot-password').send({ email: 'limit@example.com' });
    for (let i = 0; i < config.rateLimit.authMax; i++) expect((await send()).status).toBe(202);
    const blocked = await send();
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ success: false, error: { code: 'RATE_LIMITED' } });
    expect(blocked.headers.ratelimit).toEqual(expect.any(String));
    // A different email from the same IP has its own budget.
    const other = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'other@example.com' });
    expect(other.status).toBe(202);
  });
});
