import { randomUUID } from 'node:crypto';
import { config } from '../../config/index.js';
import { AppError } from '../../core/http/app-error.js';
import { generateOpaqueToken, hashToken } from '../../core/security/tokens.js';
import { logger } from '../../infrastructure/logger/logger.js';
import { recordAudit, type RequestContext } from '../audit/audit.service.js';
import * as repo from './auth.repository.js';

/**
 * Login sessions = refresh-token families.
 *
 *  login            → new family, token T1 (cookie)
 *  refresh with T1  → T1 revoked ("rotated", replacedBy T2), T2 issued in the same family
 *  T1 presented again:
 *    - within REFRESH_TOKEN_REUSE_GRACE of its rotation while the family is still active
 *      → treated as a concurrent request (e.g. two tabs): a new access token is issued, the
 *        cookie is left alone (the browser already holds T2)
 *    - later → REUSE DETECTED: the whole family is revoked and the event is audited
 *  logout / password change / reset / deactivation → family (or all families) revoked
 *
 * Token lifetime slides by REFRESH_TOKEN_TTL on every refresh but never beyond the session's
 * absolute SESSION_MAX_AGE.
 */

export interface SessionTokens {
  sessionId: string;
  refresh: { token: string; expiresAt: Date };
}

export interface RefreshOutcome {
  userId: string;
  sessionId: string;
  /** Undefined when the request was a concurrent duplicate: keep the existing cookie. */
  refresh: { token: string; expiresAt: Date } | undefined;
}

function nextExpiry(now: Date, sessionExpiresAt: Date): Date {
  return new Date(
    Math.min(now.getTime() + config.auth.refreshToken.ttlMs, sessionExpiresAt.getTime()),
  );
}

export async function startSession(userId: string, ctx: RequestContext): Promise<SessionTokens> {
  const now = new Date();
  const sessionId = randomUUID();
  const sessionExpiresAt = new Date(now.getTime() + config.auth.refreshToken.sessionMaxAgeMs);
  const token = generateOpaqueToken();
  const expiresAt = nextExpiry(now, sessionExpiresAt);
  await repo.createRefreshToken({
    id: randomUUID(),
    userId,
    familyId: sessionId,
    tokenHash: hashToken(token),
    expiresAt,
    sessionExpiresAt,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  return { sessionId, refresh: { token, expiresAt } };
}

const invalidSession = () => AppError.unauthenticated('Session is no longer valid');

export async function refreshSession(
  rawToken: string,
  ctx: RequestContext,
): Promise<RefreshOutcome> {
  const now = new Date();
  const current = await repo.findRefreshTokenByHash(hashToken(rawToken));
  if (!current) throw invalidSession();

  if (current.revokedAt) return handleRevokedToken(current, now, ctx);
  if (current.expiresAt <= now) throw AppError.unauthenticated('Session expired');
  if (current.user.status !== 'ACTIVE') {
    await repo.revokeFamily(current.familyId, 'account_disabled', now);
    throw AppError.accountDisabled();
  }

  const token = generateOpaqueToken();
  const expiresAt = nextExpiry(now, current.sessionExpiresAt);
  const rotated = await repo.rotateRefreshToken(
    current.id,
    {
      id: randomUUID(),
      userId: current.userId,
      familyId: current.familyId,
      tokenHash: hashToken(token),
      expiresAt,
      sessionExpiresAt: current.sessionExpiresAt,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    },
    now,
  );
  if (!rotated) {
    // Another request rotated this token between our read and our write: concurrent refresh.
    return handleRevokedToken({ ...current, revokedAt: now, revokedReason: 'rotated' }, now, ctx);
  }
  return { userId: current.userId, sessionId: current.familyId, refresh: { token, expiresAt } };
}

type StoredToken = NonNullable<Awaited<ReturnType<typeof repo.findRefreshTokenByHash>>>;

async function handleRevokedToken(
  token: StoredToken,
  now: Date,
  ctx: RequestContext,
): Promise<RefreshOutcome> {
  // Logged-out / revoked sessions: simply invalid (not theft).
  if (token.revokedReason !== 'rotated' || !token.revokedAt) throw invalidSession();

  const sinceRotation = now.getTime() - token.revokedAt.getTime();
  if (
    sinceRotation <= config.auth.refreshToken.reuseGraceMs &&
    token.user.status === 'ACTIVE' &&
    (await repo.hasActiveTokenInFamily(token.familyId, now))
  ) {
    return { userId: token.userId, sessionId: token.familyId, refresh: undefined };
  }

  // A rotated token came back after the grace window: it was copied. Kill the whole session.
  await repo.revokeFamily(token.familyId, 'reuse_detected', now);
  logger.warn({ userId: token.userId, sessionId: token.familyId }, 'Refresh token reuse detected');
  await recordAudit({
    action: 'auth.refresh_token_reuse_detected',
    actorId: token.userId,
    entityType: 'session',
    entityId: token.familyId,
    context: ctx,
  });
  throw invalidSession();
}

/** Revokes the session the given refresh token belongs to. Unknown tokens are ignored. */
export async function endSession(rawToken: string): Promise<string | null> {
  const token = await repo.findRefreshTokenByHash(hashToken(rawToken));
  if (!token) return null;
  await repo.revokeFamily(token.familyId, 'logout', new Date());
  return token.userId;
}

export function endAllSessions(userId: string, reason = 'logout_all') {
  return repo.revokeAllUserSessions(userId, reason, new Date());
}
