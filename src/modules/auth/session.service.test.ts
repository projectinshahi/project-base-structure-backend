import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config/index.js';
import { hashToken } from '../../core/security/tokens.js';
import { recordAudit } from '../audit/audit.service.js';
import * as repo from './auth.repository.js';
import { endSession, refreshSession, startSession } from './session.service.js';

// Isolated unit test: the repository (database) and audit writer are mocked.
vi.mock('./auth.repository.js');
vi.mock('../audit/audit.service.js');

const NOW = new Date('2026-12-17T12:00:00Z');
const ctx = { ip: '203.0.113.5', userAgent: 'vitest' };
const DAY = 86_400_000;

type Stored = NonNullable<Awaited<ReturnType<typeof repo.findRefreshTokenByHash>>>;
const stored = (over: Partial<Stored> = {}): Stored => ({
  id: 'tok-1',
  userId: 'user-1',
  familyId: 'fam-1',
  expiresAt: new Date(NOW.getTime() + DAY),
  sessionExpiresAt: new Date(NOW.getTime() + 20 * DAY),
  tokenHash: 'hash-1',
  revokedAt: null,
  revokedReason: null,
  replacedById: null,
  user: { status: 'ACTIVE' },
  ...over,
});

/** T1 rotated `agoMs` ago into an unused successor created by the same client as `ctx`. */
const rotated = (agoMs: number) =>
  stored({
    revokedAt: new Date(NOW.getTime() - agoMs),
    revokedReason: 'rotated',
    replacedById: 'tok-2',
  });
type Successor = NonNullable<Awaited<ReturnType<typeof repo.findRefreshTokenSuccessor>>>;
const successor = (over: Partial<Successor> = {}): Successor => ({
  revokedAt: null,
  expiresAt: new Date(NOW.getTime() + DAY),
  ip: ctx.ip,
  userAgent: ctx.userAgent,
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.mocked(repo.rotateRefreshToken).mockResolvedValue(true);
  vi.mocked(repo.findRefreshTokenSuccessor).mockResolvedValue(successor());
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('startSession', () => {
  it('stores only the hash of an opaque refresh token in a new family', async () => {
    const { sessionId, refresh } = await startSession('user-1', ctx);
    const saved = vi.mocked(repo.createRefreshToken).mock.calls[0]?.[0];
    expect(saved).toMatchObject({ userId: 'user-1', familyId: sessionId, ip: ctx.ip });
    expect(saved?.tokenHash).toBe(hashToken(refresh.token));
    expect(saved?.tokenHash).not.toContain(refresh.token);
    expect(refresh.token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes
    // REFRESH_TOKEN_TTL default 7d, SESSION_MAX_AGE default 30d
    expect(refresh.expiresAt.getTime()).toBe(NOW.getTime() + 7 * DAY);
    expect(saved?.sessionExpiresAt.getTime()).toBe(NOW.getTime() + 30 * DAY);
  });
});

describe('refreshSession', () => {
  it('rotates: revokes the presented token and issues a new one in the same family', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(stored());
    const out = await refreshSession('raw-old', ctx);

    expect(repo.findRefreshTokenByHash).toHaveBeenCalledWith(hashToken('raw-old'));
    const [oldId, next] = vi.mocked(repo.rotateRefreshToken).mock.calls[0] ?? [];
    expect(oldId).toBe('tok-1');
    expect(next).toMatchObject({ familyId: 'fam-1', userId: 'user-1' });
    expect(out.refresh?.token).toBeDefined();
    expect(next?.tokenHash).toBe(hashToken(out.refresh?.token ?? ''));
    expect(out).toMatchObject({ userId: 'user-1', sessionId: 'fam-1' });
  });

  it('never extends a session beyond its absolute expiry', async () => {
    const sessionEnd = new Date(NOW.getTime() + DAY);
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(
      stored({ sessionExpiresAt: sessionEnd }),
    );
    const out = await refreshSession('raw', ctx);
    expect(out.refresh?.expiresAt).toEqual(sessionEnd);
  });

  it('rejects unknown tokens', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(null);
    await expect(refreshSession('nope', ctx)).rejects.toMatchObject({ status: 401 });
  });

  it('rejects expired tokens', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(
      stored({ expiresAt: new Date(NOW.getTime() - 1) }),
    );
    await expect(refreshSession('raw', ctx)).rejects.toMatchObject({
      status: 401,
      message: 'Session expired',
    });
    expect(repo.rotateRefreshToken).not.toHaveBeenCalled();
  });

  it('rejects tokens revoked by logout/password change without flagging theft', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(
      stored({ revokedAt: new Date(NOW.getTime() - 1000), revokedReason: 'password_changed' }),
    );
    await expect(refreshSession('raw', ctx)).rejects.toMatchObject({ status: 401 });
    expect(repo.revokeFamily).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('deactivated user: revokes the session and answers ACCOUNT_DISABLED', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(
      stored({ user: { status: 'INACTIVE' } }),
    );
    await expect(refreshSession('raw', ctx)).rejects.toMatchObject({ code: 'ACCOUNT_DISABLED' });
    expect(repo.revokeFamily).toHaveBeenCalledWith('fam-1', 'account_disabled', NOW);
  });

  it('concurrent refresh (same client, successor unused, within grace): access only, cookie untouched', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(rotated(2000));
    const out = await refreshSession('raw', ctx);
    expect(out).toEqual({ userId: 'user-1', sessionId: 'fam-1', refresh: undefined });
    expect(repo.findRefreshTokenSuccessor).toHaveBeenCalledWith('tok-2');
    expect(repo.revokeFamily).not.toHaveBeenCalled();
  });

  const expectReuse = async () => {
    await expect(refreshSession('raw', ctx)).rejects.toMatchObject({ status: 401 });
    expect(repo.revokeFamily).toHaveBeenCalledWith('fam-1', 'reuse_detected', NOW);
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.refresh_token_reuse_detected', actorId: 'user-1' }),
    );
  };

  it('REUSE after the grace window (default 5s) revokes the whole family and is audited', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(rotated(6000));
    await expectReuse();
  });

  it('replay within the window from a DIFFERENT user agent is theft, not concurrency', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(rotated(1000));
    vi.mocked(repo.findRefreshTokenSuccessor).mockResolvedValue(successor({ userAgent: 'curl/8' }));
    await expectReuse();
  });

  it('replay within the window from a DIFFERENT IP is theft, not concurrency', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(rotated(1000));
    vi.mocked(repo.findRefreshTokenSuccessor).mockResolvedValue(successor({ ip: '198.51.100.9' }));
    await expectReuse();
  });

  it('replay after the successor was itself rotated/revoked is theft', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(rotated(1000));
    vi.mocked(repo.findRefreshTokenSuccessor).mockResolvedValue(
      successor({ revokedAt: new Date(NOW.getTime() - 500) }),
    );
    await expectReuse();
  });

  it('replay for a deactivated account is never granted', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue({
      ...rotated(1000),
      user: { status: 'INACTIVE' },
    });
    await expectReuse();
    expect(repo.findRefreshTokenSuccessor).not.toHaveBeenCalled();
  });

  it('REFRESH_TOKEN_REUSE_GRACE=0s disables the window entirely', async () => {
    const refreshCfg = config.auth.refreshToken as { reuseGraceMs: number };
    const original = refreshCfg.reuseGraceMs;
    refreshCfg.reuseGraceMs = 0;
    try {
      vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(rotated(1));
      await expectReuse();
    } finally {
      refreshCfg.reuseGraceMs = original;
    }
  });

  it('lost rotation race: re-reads the token and applies the same rules (same client → access only)', async () => {
    vi.mocked(repo.findRefreshTokenByHash)
      .mockResolvedValueOnce(stored({ replacedById: null }))
      .mockResolvedValueOnce(rotated(0));
    vi.mocked(repo.rotateRefreshToken).mockResolvedValue(false);
    const out = await refreshSession('raw', ctx);
    expect(out.refresh).toBeUndefined();
    expect(repo.findRefreshTokenByHash).toHaveBeenLastCalledWith('hash-1');
    expect(repo.revokeFamily).not.toHaveBeenCalled();
  });

  it('lost rotation race from a different client → reuse detected', async () => {
    vi.mocked(repo.findRefreshTokenByHash)
      .mockResolvedValueOnce(stored())
      .mockResolvedValueOnce(rotated(0));
    vi.mocked(repo.findRefreshTokenSuccessor).mockResolvedValue(successor({ userAgent: 'other' }));
    vi.mocked(repo.rotateRefreshToken).mockResolvedValue(false);
    await expectReuse();
  });
});

describe('endSession', () => {
  it('revokes the family of the presented token', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(stored());
    await expect(endSession('raw')).resolves.toBe('user-1');
    expect(repo.revokeFamily).toHaveBeenCalledWith('fam-1', 'logout', NOW);
  });

  it('ignores unknown tokens', async () => {
    vi.mocked(repo.findRefreshTokenByHash).mockResolvedValue(null);
    await expect(endSession('raw')).resolves.toBeNull();
  });
});
