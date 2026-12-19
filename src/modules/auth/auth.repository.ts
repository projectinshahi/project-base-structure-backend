import type { Prisma, VerificationTokenType } from '../../generated/prisma/client.js';
import { type DbClient, prisma } from '../../infrastructure/database/prisma.js';
import { withTransaction } from '../../infrastructure/database/transaction.js';
import type { AuthContext } from './auth.types.js';

/** All database access for authentication. No business rules here — see auth/session services. */

const credentialSelect = {
  id: true,
  email: true,
  name: true,
  passwordHash: true,
  status: true,
  emailVerifiedAt: true,
} as const;

export function findUserByEmail(email: string, db: DbClient = prisma) {
  return db.user.findUnique({ where: { email }, select: credentialSelect });
}

export function findUserById(id: string, db: DbClient = prisma) {
  return db.user.findUnique({ where: { id }, select: credentialSelect });
}

/** Creates a user with the given role. Throws if the role does not exist (misconfiguration). */
export async function createUserWithRole(
  data: { email: string; name: string; passwordHash: string },
  roleName: string,
) {
  return withTransaction(async (tx) => {
    const role = await tx.role.findUnique({ where: { name: roleName }, select: { id: true } });
    if (!role) {
      throw new Error(
        `Default role "${roleName}" does not exist. Run the seed or fix AUTH_DEFAULT_ROLE.`,
      );
    }
    return tx.user.create({
      data: { ...data, roles: { create: { roleId: role.id } } },
      select: credentialSelect,
    });
  });
}

/**
 * Loads everything `authenticate` needs in one call (Prisma sends a few indexed lookups): the user, role names, effective
 * permissions and whether the session (refresh-token family) is still active. Because this runs
 * on every request, deactivation, role/permission changes and session revocation take effect
 * immediately — no stale claims live in the access token.
 */
export async function loadPrincipal(
  userId: string,
  sessionId: string,
  now: Date,
  db: DbClient = prisma,
): Promise<(Omit<AuthContext, 'sessionId'> & { sessionActive: boolean }) | null> {
  const row = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      name: true,
      status: true,
      emailVerifiedAt: true,
      avatarFileId: true,
      roles: {
        select: {
          role: {
            select: {
              name: true,
              permissions: { select: { permission: { select: { key: true } } } },
            },
          },
        },
      },
      refreshTokens: {
        where: { familyId: sessionId, revokedAt: null, expiresAt: { gt: now } },
        select: { id: true },
        take: 1,
      },
    },
  });
  if (!row) return null;
  const { roles, refreshTokens, ...user } = row;
  const permissions = new Set(
    roles.flatMap((r) => r.role.permissions.map((p) => p.permission.key)),
  );
  return {
    userId: user.id,
    user,
    roles: roles.map((r) => r.role.name),
    permissions,
    sessionActive: refreshTokens.length > 0,
  };
}

export function updateLastLogin(userId: string, now: Date) {
  return prisma.user.update({
    where: { id: userId },
    data: { lastLoginAt: now },
    select: { id: true },
  });
}

// ───────────────────────────── refresh tokens ─────────────────────────────

export interface NewRefreshToken {
  id: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  sessionExpiresAt: Date;
  ip?: string | undefined;
  userAgent?: string | undefined;
}

export const USER_AGENT_MAX = 500;

function refreshData(t: NewRefreshToken) {
  return { ...t, ip: t.ip ?? null, userAgent: t.userAgent?.slice(0, USER_AGENT_MAX) ?? null };
}

export function createRefreshToken(token: NewRefreshToken, db: DbClient = prisma) {
  return db.refreshToken.create({ data: refreshData(token), select: { id: true } });
}

export function findRefreshTokenByHash(tokenHash: string) {
  return prisma.refreshToken.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      userId: true,
      familyId: true,
      tokenHash: true,
      expiresAt: true,
      sessionExpiresAt: true,
      revokedAt: true,
      revokedReason: true,
      replacedById: true,
      user: { select: { status: true } },
    },
  });
}

/** The token that replaced a rotated one: used to decide whether a replay is a concurrent request. */
export function findRefreshTokenSuccessor(id: string) {
  return prisma.refreshToken.findUnique({
    where: { id },
    select: { revokedAt: true, expiresAt: true, ip: true, userAgent: true },
  });
}

/**
 * Locks the user row until the transaction ends. Rotation and "revoke every session" both take it,
 * so a token created by a rotation in progress can never escape a concurrent revocation.
 */
function lockUser(userId: string, tx: DbClient) {
  return tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
}

/**
 * Atomically replaces token `oldId` with `next`. Returns false when another request already
 * rotated/revoked `oldId` (the conditional update matched nothing) — the caller then treats it
 * as a concurrent refresh, never as two successful rotations.
 */
export function rotateRefreshToken(oldId: string, next: NewRefreshToken, now: Date) {
  return withTransaction(async (tx) => {
    await lockUser(next.userId, tx);
    const claimed = await tx.refreshToken.updateMany({
      where: { id: oldId, revokedAt: null },
      data: { revokedAt: now, revokedReason: 'rotated', replacedById: next.id },
    });
    if (claimed.count !== 1) return false;
    await tx.refreshToken.create({ data: refreshData(next) });
    return true;
  });
}

export function revokeFamily(familyId: string, reason: string, now: Date, db: DbClient = prisma) {
  return db.refreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: now, revokedReason: reason },
  });
}

/** Pass `tx` to make it part of a larger transaction; otherwise it runs in its own. */
export function revokeAllUserSessions(
  userId: string,
  reason: string,
  now: Date,
  tx?: Prisma.TransactionClient,
) {
  const revoke = async (db: Prisma.TransactionClient) => {
    await lockUser(userId, db);
    return db.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now, revokedReason: reason },
    });
  };
  return tx ? revoke(tx) : withTransaction(revoke);
}

// ─────────────────────────── single-use tokens ───────────────────────────

export function invalidateVerificationTokens(
  userId: string,
  type: VerificationTokenType,
  now: Date,
  db: DbClient = prisma,
) {
  return db.verificationToken.updateMany({
    where: { userId, type, usedAt: null },
    data: { usedAt: now },
  });
}

/** Replaces any outstanding token of this type with a new one. */
export function issueVerificationToken(data: {
  userId: string;
  type: VerificationTokenType;
  tokenHash: string;
  expiresAt: Date;
  now: Date;
}) {
  const { now, ...token } = data;
  return withTransaction(async (tx) => {
    await invalidateVerificationTokens(token.userId, token.type, now, tx);
    await tx.verificationToken.create({ data: token, select: { id: true } });
  });
}

export function findVerificationToken(tokenHash: string, type: VerificationTokenType) {
  return prisma.verificationToken.findFirst({
    where: { tokenHash, type },
    select: {
      id: true,
      userId: true,
      expiresAt: true,
      usedAt: true,
      user: { select: { status: true, emailVerifiedAt: true } },
    },
  });
}

/** Marks a token used only if it is still unused. False means it was already consumed. */
async function consumeToken(id: string, now: Date, db: DbClient) {
  const result = await db.verificationToken.updateMany({
    where: { id, usedAt: null },
    data: { usedAt: now },
  });
  return result.count === 1;
}

/**
 * Password reset, atomically: consume the token, set the new hash, revoke every session,
 * invalidate other outstanding reset tokens, and mark the email verified (the reset link
 * proved inbox ownership).
 */
export function completePasswordReset(
  tokenId: string,
  userId: string,
  passwordHash: string,
  now: Date,
) {
  return withTransaction(async (tx) => {
    if (!(await consumeToken(tokenId, now, tx))) return false;
    await tx.user.update({ where: { id: userId }, data: { passwordHash, passwordChangedAt: now } });
    await tx.user.updateMany({
      where: { id: userId, emailVerifiedAt: null },
      data: { emailVerifiedAt: now },
    });
    await revokeAllUserSessions(userId, 'password_reset', now, tx);
    await invalidateVerificationTokens(userId, 'PASSWORD_RESET', now, tx);
    return true;
  });
}

export function completeEmailVerification(tokenId: string, userId: string, now: Date) {
  return withTransaction(async (tx) => {
    if (!(await consumeToken(tokenId, now, tx))) return false;
    await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: now } });
    await invalidateVerificationTokens(userId, 'EMAIL_VERIFICATION', now, tx);
    return true;
  });
}

/** Sets a new password and revokes every session of the user. */
export function changePassword(userId: string, passwordHash: string, now: Date) {
  return withTransaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash, passwordChangedAt: now } });
    await revokeAllUserSessions(userId, 'password_changed', now, tx);
    await invalidateVerificationTokens(userId, 'PASSWORD_RESET', now, tx);
  });
}

// ───────────────────────────── maintenance ─────────────────────────────

/**
 * Deletes refresh/verification tokens that expired, were revoked or were used before `cutoff`.
 * Recently revoked rows are kept until then so reuse detection still recognizes replays.
 */
export async function deleteStaleTokens(cutoff: Date) {
  const [refresh, verification] = await prisma.$transaction([
    prisma.refreshToken.deleteMany({
      where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] },
    }),
    prisma.verificationToken.deleteMany({
      where: { OR: [{ expiresAt: { lt: cutoff } }, { usedAt: { lt: cutoff } }] },
    }),
  ]);
  return { refreshTokens: refresh.count, verificationTokens: verification.count };
}
