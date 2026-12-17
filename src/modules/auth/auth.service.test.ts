import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config/index.js';
import { hashPassword, verifyPassword } from '../../core/security/password.js';
import { hashToken } from '../../core/security/tokens.js';
import { queueMail } from '../../infrastructure/mail/mail.service.js';
import * as repo from './auth.repository.js';
import * as auth from './auth.service.js';
import { verifyAccessToken } from './token.service.js';

// Isolated unit test: database repository, mail and audit are mocked. Session/token logic is real.
vi.mock('./auth.repository.js');
vi.mock('../audit/audit.service.js');
vi.mock('../../infrastructure/mail/mail.service.js', () => ({
  queueMail: vi.fn(() => Promise.resolve()),
}));

type MutableAuth = { -readonly [K in keyof typeof config.auth]: (typeof config.auth)[K] };
const authConfig = config.auth as MutableAuth;
const original = { ...config.auth };

const ctx = { ip: '203.0.113.5' };
const PASSWORD = 'correct horse battery';
const passwordHash = await hashPassword(PASSWORD);

const dbUser = (
  over: Partial<NonNullable<Awaited<ReturnType<typeof repo.findUserByEmail>>>> = {},
) => ({
  id: 'user-1',
  email: 'ada@example.com',
  name: 'Ada',
  passwordHash,
  status: 'ACTIVE' as const,
  emailVerifiedAt: new Date('2026-01-01'),
  ...over,
});

const principal = (sessionActive = true) => ({
  userId: 'user-1',
  user: {
    id: 'user-1',
    email: 'ada@example.com',
    name: 'Ada',
    status: 'ACTIVE' as const,
    emailVerifiedAt: null,
    avatarFileId: null,
  },
  roles: ['user'],
  permissions: new Set(['categories:read']),
  sessionActive,
});

const sentMails = () => vi.mocked(queueMail).mock.calls.map(([m]) => m);
const tokenFromLastMail = () => /token=([A-Za-z0-9_-]+)/.exec(sentMails().at(-1)?.text ?? '')?.[1];

beforeEach(() => {
  vi.mocked(repo.loadPrincipal).mockResolvedValue(principal());
  vi.mocked(repo.completePasswordReset).mockResolvedValue(true);
  vi.mocked(repo.completeEmailVerification).mockResolvedValue(true);
});
afterEach(() => {
  Object.assign(authConfig, original);
  vi.clearAllMocks();
  vi.mocked(repo.findUserByEmail).mockReset();
  vi.mocked(repo.findVerificationToken).mockReset();
});

describe('register', () => {
  const input = { name: 'Ada', email: 'ada@example.com', password: PASSWORD };

  it('is refused when AUTH_REGISTRATION_ENABLED=false', async () => {
    authConfig.registrationEnabled = false;
    await expect(auth.register(input, ctx)).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    expect(repo.createUserWithRole).not.toHaveBeenCalled();
  });

  it('creates the user with the configured default role and sends a verification email', async () => {
    authConfig.defaultRole = 'member';
    vi.mocked(repo.findUserByEmail).mockResolvedValue(null);
    vi.mocked(repo.createUserWithRole).mockResolvedValue(dbUser({ emailVerifiedAt: null }));
    await expect(auth.register(input, ctx)).resolves.toBeUndefined();

    const [data, role] = vi.mocked(repo.createUserWithRole).mock.calls[0] ?? [];
    expect(role).toBe('member');
    expect(data).toMatchObject({ email: 'ada@example.com', name: 'Ada' });
    expect(data?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(data?.passwordHash ?? '', PASSWORD)).toBe(true);

    const issued = vi.mocked(repo.issueVerificationToken).mock.calls[0]?.[0];
    expect(issued?.type).toBe('EMAIL_VERIFICATION');
    expect(issued?.tokenHash).toBe(hashToken(tokenFromLastMail() ?? ''));
  });

  it('AUTH_EMAIL_VERIFICATION=off: no verification token, only a welcome email without a link token', async () => {
    authConfig.emailVerification = 'off';
    vi.mocked(repo.findUserByEmail).mockResolvedValue(null);
    vi.mocked(repo.createUserWithRole).mockResolvedValue(dbUser());
    await auth.register(input, ctx);
    expect(repo.issueVerificationToken).not.toHaveBeenCalled();
    expect(sentMails()).toHaveLength(1);
    expect(sentMails()[0]?.subject).toMatch(/welcome/i);
    expect(sentMails()[0]?.text).not.toMatch(/token=/);
  });

  it('existing email: same result, nothing created, the real owner is notified (no enumeration)', async () => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue(dbUser());
    await expect(auth.register(input, ctx)).resolves.toBeUndefined();
    expect(repo.createUserWithRole).not.toHaveBeenCalled();
    expect(sentMails()).toEqual([expect.objectContaining({ to: 'ada@example.com' })]);
    expect(sentMails()[0]?.text).not.toMatch(/token=/);
  });

  it('a concurrent duplicate registration (P2002) resolves the same way', async () => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue(null);
    vi.mocked(repo.createUserWithRole).mockRejectedValue(
      new PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'test' }),
    );
    await expect(auth.register(input, ctx)).resolves.toBeUndefined();
  });
});

describe('login', () => {
  it('returns a verifiable access token, a refresh token and the public user', async () => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue(dbUser());
    const result = await auth.login({ email: 'ada@example.com', password: PASSWORD }, ctx);

    const claims = await verifyAccessToken(result.accessToken);
    expect(claims.userId).toBe('user-1');
    expect(repo.createRefreshToken).toHaveBeenCalledWith(
      expect.objectContaining({
        familyId: claims.sessionId,
        tokenHash: hashToken(result.refresh?.token ?? ''),
      }),
    );
    expect(result.user).toMatchObject({
      id: 'user-1',
      roles: ['user'],
      permissions: ['categories:read'],
    });
    expect(JSON.stringify(result.user)).not.toMatch(/passwordHash|argon2/);
    expect(repo.updateLastLogin).toHaveBeenCalled();
  });

  it('unknown email and wrong password give the identical 401', async () => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue(null);
    const unknown = await auth
      .login({ email: 'x@example.com', password: PASSWORD }, ctx)
      .catch((e: unknown) => e);
    vi.mocked(repo.findUserByEmail).mockResolvedValue(dbUser());
    const wrong = await auth
      .login({ email: 'ada@example.com', password: 'wrong-password' }, ctx)
      .catch((e: unknown) => e);

    for (const err of [unknown, wrong]) {
      expect(err).toMatchObject({
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Invalid email or password',
      });
    }
    expect(repo.createRefreshToken).not.toHaveBeenCalled();
  });

  it('deactivated account → 403 ACCOUNT_DISABLED (only after the password is proven)', async () => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue(dbUser({ status: 'INACTIVE' }));
    await expect(
      auth.login({ email: 'ada@example.com', password: PASSWORD }, ctx),
    ).rejects.toMatchObject({
      code: 'ACCOUNT_DISABLED',
    });
    await expect(
      auth.login({ email: 'ada@example.com', password: 'wrong-password' }, ctx),
    ).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('unverified email: blocked only when AUTH_EMAIL_VERIFICATION=required', async () => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue(dbUser({ emailVerifiedAt: null }));
    const login = () => auth.login({ email: 'ada@example.com', password: PASSWORD }, ctx);

    authConfig.emailVerification = 'optional';
    await expect(login()).resolves.toHaveProperty('accessToken');
    authConfig.emailVerification = 'required';
    await expect(login()).rejects.toMatchObject({ status: 403, code: 'EMAIL_NOT_VERIFIED' });
  });
});

describe('refresh', () => {
  it('fails when the session was revoked in the meantime', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue({
      id: 't',
      userId: 'user-1',
      familyId: 'fam',
      expiresAt: new Date(Date.now() + 60_000),
      sessionExpiresAt: new Date(Date.now() + 60_000),
      tokenHash: 'h',
      revokedAt: null,
      revokedReason: null,
      replacedById: null,
      user: { status: 'ACTIVE' },
    });
    vi.mocked(repo.rotateRefreshToken).mockResolvedValue(true);
    vi.mocked(repo.loadPrincipal).mockResolvedValue(principal(false));
    await expect(auth.refresh('raw', ctx)).rejects.toMatchObject({ status: 401 });
  });
});

describe('password reset', () => {
  const resetToken = (over: Record<string, unknown> = {}) => ({
    id: 'vt-1',
    userId: 'user-1',
    expiresAt: new Date(Date.now() + 60_000),
    usedAt: null,
    user: { status: 'ACTIVE' as const, emailVerifiedAt: null },
    ...over,
  });

  it('forgot-password issues a hashed single-use token and emails the raw one', async () => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue(dbUser());
    await auth.forgotPassword('ada@example.com', ctx);
    const issued = vi.mocked(repo.issueVerificationToken).mock.calls[0]?.[0];
    expect(issued?.type).toBe('PASSWORD_RESET');
    expect(issued?.tokenHash).toBe(hashToken(tokenFromLastMail() ?? ''));
    // PASSWORD_RESET_TOKEN_TTL default 30m
    expect(Math.abs((issued?.expiresAt.getTime() ?? 0) - Date.now() - 30 * 60_000)).toBeLessThan(
      5000,
    );
  });

  it.each([
    ['unknown', null],
    ['deactivated', dbUser({ status: 'INACTIVE' })],
  ])('forgot-password for an %s account does nothing but resolves the same', async (_n, user) => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue(user);
    await expect(auth.forgotPassword('ada@example.com', ctx)).resolves.toBeUndefined();
    expect(repo.issueVerificationToken).not.toHaveBeenCalled();
    expect(queueMail).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown', null],
    ['expired', resetToken({ expiresAt: new Date(Date.now() - 1) })],
    ['already used', resetToken({ usedAt: new Date() })],
    ['for a deactivated user', resetToken({ user: { status: 'INACTIVE', emailVerifiedAt: null } })],
  ])('reset with an %s token → 400 INVALID_TOKEN', async (_n, token) => {
    vi.mocked(repo.findVerificationToken).mockResolvedValue(token);
    await expect(
      auth.resetPassword({ token: 'a'.repeat(43), password: 'new password 1' }, ctx),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_TOKEN' });
    expect(repo.completePasswordReset).not.toHaveBeenCalled();
  });

  it('reset consumed concurrently → INVALID_TOKEN', async () => {
    vi.mocked(repo.findVerificationToken).mockResolvedValue(resetToken());
    vi.mocked(repo.completePasswordReset).mockResolvedValue(false);
    await expect(
      auth.resetPassword({ token: 'a'.repeat(43), password: 'new password 1' }, ctx),
    ).rejects.toMatchObject({ code: 'INVALID_TOKEN' });
  });

  it('valid reset stores the new hash atomically (sessions revoked in the same transaction)', async () => {
    vi.mocked(repo.findVerificationToken).mockResolvedValue(resetToken());
    vi.mocked(repo.findUserById).mockResolvedValue(dbUser());
    await auth.resetPassword({ token: 'a'.repeat(43), password: 'new password 1' }, ctx);

    expect(repo.findVerificationToken).toHaveBeenCalledWith(
      hashToken('a'.repeat(43)),
      'PASSWORD_RESET',
    );
    const [tokenId, userId, hash] = vi.mocked(repo.completePasswordReset).mock.calls[0] ?? [];
    expect([tokenId, userId]).toEqual(['vt-1', 'user-1']);
    expect(await verifyPassword(hash ?? '', 'new password 1')).toBe(true);
    expect(sentMails().at(-1)?.subject).toMatch(/password/i);
  });
});

describe('change password', () => {
  const me = { ...principal(), sessionId: 'fam-1' };

  it('wrong current password → 400 VALIDATION_ERROR on currentPassword', async () => {
    vi.mocked(repo.findUserById).mockResolvedValue(dbUser());
    await expect(
      auth.changePassword(me, { currentPassword: 'nope-nope', newPassword: 'another pass 1' }, ctx),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', details: [{ field: 'currentPassword' }] });
    expect(repo.changePassword).not.toHaveBeenCalled();
  });

  it('rejects reusing the same password', async () => {
    vi.mocked(repo.findUserById).mockResolvedValue(dbUser());
    await expect(
      auth.changePassword(me, { currentPassword: PASSWORD, newPassword: PASSWORD }, ctx),
    ).rejects.toMatchObject({ details: [{ field: 'newPassword' }] });
  });

  it('revokes all sessions and continues on a brand-new session', async () => {
    vi.mocked(repo.findUserById).mockResolvedValue(dbUser());
    const result = await auth.changePassword(
      me,
      { currentPassword: PASSWORD, newPassword: 'another pass 1' },
      ctx,
    );
    expect(repo.changePassword).toHaveBeenCalledWith(
      'user-1',
      expect.stringMatching(/^\$argon2id\$/),
      expect.any(Date),
    );
    const claims = await verifyAccessToken(result.accessToken);
    expect(claims.sessionId).not.toBe('fam-1');
    expect(result.refresh?.token).toBeDefined();
  });
});

describe('email verification', () => {
  it('verify and resend are refused when AUTH_EMAIL_VERIFICATION=off', async () => {
    authConfig.emailVerification = 'off';
    await expect(auth.verifyEmail('a'.repeat(43), ctx)).rejects.toMatchObject({ status: 403 });
    await expect(auth.resendVerification('ada@example.com')).rejects.toMatchObject({ status: 403 });
  });

  it('expired verification token → INVALID_TOKEN', async () => {
    vi.mocked(repo.findVerificationToken).mockResolvedValue({
      id: 'vt',
      userId: 'user-1',
      expiresAt: new Date(Date.now() - 1),
      usedAt: null,
      user: { status: 'ACTIVE', emailVerifiedAt: null },
    });
    await expect(auth.verifyEmail('a'.repeat(43), ctx)).rejects.toMatchObject({
      code: 'INVALID_TOKEN',
    });
    expect(repo.completeEmailVerification).not.toHaveBeenCalled();
  });

  it('valid token marks the email verified', async () => {
    vi.mocked(repo.findVerificationToken).mockResolvedValue({
      id: 'vt',
      userId: 'user-1',
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
      user: { status: 'ACTIVE', emailVerifiedAt: null },
    });
    await auth.verifyEmail('a'.repeat(43), ctx);
    expect(repo.completeEmailVerification).toHaveBeenCalledWith('vt', 'user-1', expect.any(Date));
  });

  it('resend: only unverified active users get an email; response is identical', async () => {
    vi.mocked(repo.findUserByEmail).mockResolvedValue(dbUser()); // already verified
    await expect(auth.resendVerification('ada@example.com')).resolves.toBeUndefined();
    vi.mocked(repo.findUserByEmail).mockResolvedValue(null);
    await expect(auth.resendVerification('x@example.com')).resolves.toBeUndefined();
    expect(queueMail).not.toHaveBeenCalled();

    vi.mocked(repo.findUserByEmail).mockResolvedValue(dbUser({ emailVerifiedAt: null }));
    await auth.resendVerification('ada@example.com');
    expect(queueMail).toHaveBeenCalledTimes(1);
  });
});

describe('logout', () => {
  it('logout-all revokes every session of the user', async () => {
    await auth.logoutAll({ ...principal(), sessionId: 'fam-1' }, ctx);
    expect(repo.revokeAllUserSessions).toHaveBeenCalledWith(
      'user-1',
      'logout_all',
      expect.any(Date),
    );
  });

  it('logout without a cookie is a no-op', async () => {
    await auth.logout(undefined, ctx);
    expect(repo.findRefreshTokenByHash).not.toHaveBeenCalled();
  });
});
