import { setTimeout } from 'node:timers/promises';
import { config } from '../../config/index.js';
import { AppError } from '../../core/http/app-error.js';
import { hashPassword, verifyPassword } from '../../core/security/password.js';
import { generateOpaqueToken, hashToken } from '../../core/security/tokens.js';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import { logger } from '../../infrastructure/logger/logger.js';
import { type MailMessage, queueMail } from '../../infrastructure/mail/mail.service.js';
import * as emails from '../../infrastructure/mail/templates.js';
import { recordAudit, type RequestContext } from '../audit/audit.service.js';
import * as repo from './auth.repository.js';
import type {
  ChangePasswordInput,
  LoginInput,
  RegisterInput,
  ResetPasswordInput,
} from './auth.schemas.js';
import { type AuthContext, type AuthResult, toPublicUser } from './auth.types.js';
import * as sessions from './session.service.js';
import { signAccessToken } from './token.service.js';

/**
 * Authentication use cases. Project-agnostic: behavior is driven by `config.auth`
 * (registration, email verification mode, default role, token lifetimes).
 *
 * Enumeration safety: register, forgot-password and resend-verification return the same
 * response whether or not the email exists, and do comparable work in both cases. Login
 * failures always say "Invalid email or password" and verify against a dummy hash for
 * unknown emails so response times match.
 */

let dummyHashPromise: Promise<string> | undefined;
const dummyHash = () => (dummyHashPromise ??= hashPassword('timing-equalizer-not-a-real-password'));

/** Queued mail: delivery time/failure must not change the HTTP response. */
function deliver(message: MailMessage) {
  queueMail(message).catch((err: unknown) => {
    logger.error({ err, subject: message.subject }, 'Failed to queue email');
  });
}

const now = () => new Date();

async function issueAuthResult(
  userId: string,
  sessionId: string,
  refresh: AuthResult['refresh'],
): Promise<AuthResult> {
  const principal = await repo.loadPrincipal(userId, sessionId, now());
  if (!principal?.sessionActive) throw AppError.unauthenticated('Session is no longer valid');
  if (principal.user.status !== 'ACTIVE') throw AppError.accountDisabled();
  const access = await signAccessToken({ userId, sessionId });
  return {
    accessToken: access.token,
    expiresIn: access.expiresIn,
    user: toPublicUser(principal),
    refresh,
  };
}

/** Issues a fresh verification link (older ones stop working) and emails it to `user.email`. */
export async function sendVerification(user: { id: string; email: string; name: string }) {
  const token = generateOpaqueToken();
  await repo.issueVerificationToken({
    userId: user.id,
    type: 'EMAIL_VERIFICATION',
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + config.auth.emailVerificationTtlMs),
    now: now(),
  });
  deliver(emails.verificationEmail(user, token));
}

/**
 * Known and unknown addresses need different amounts of work. Answering after a fixed minimum time
 * keeps that difference out of the response, so it can't be used to find out who has an account.
 * ponytail: hides the difference only while the work takes less than the minimum (see SECURITY.md).
 */
const MIN_RESPONSE_MS = config.isTest ? 0 : 750;
async function withUniformTime(work: Promise<void>): Promise<void> {
  await Promise.all([work, setTimeout(MIN_RESPONSE_MS)]);
}

// ───────────────────────────── registration ─────────────────────────────

export async function register(input: RegisterInput, ctx: RequestContext): Promise<void> {
  if (!config.auth.registrationEnabled) throw AppError.forbidden('Registration is disabled');
  await withUniformTime(createAccount(input, ctx));
}

async function createAccount(input: RegisterInput, ctx: RequestContext): Promise<void> {
  const passwordHash = await hashPassword(input.password);
  const existing = await repo.findUserByEmail(input.email);
  if (existing) {
    deliver(emails.accountExistsEmail(existing));
    return;
  }

  const user = await repo
    .createUserWithRole(
      { email: input.email, name: input.name, passwordHash },
      config.auth.defaultRole,
    )
    .catch((err: unknown) => {
      // Lost a race against a concurrent registration of the same email: same generic outcome.
      if (err instanceof PrismaClientKnownRequestError && err.code === 'P2002') return null;
      throw err;
    });
  if (!user) return;
  await recordAudit({
    action: 'auth.registered',
    actorId: user.id,
    entityType: 'user',
    entityId: user.id,
    context: ctx,
  });
  if (config.auth.emailVerification === 'off') deliver(emails.welcomeEmail(user));
  else await sendVerification(user);
}

// ───────────────────────────── sessions ─────────────────────────────

export async function login(input: LoginInput, ctx: RequestContext): Promise<AuthResult> {
  const user = await repo.findUserByEmail(input.email);
  // Unknown email: still run a full Argon2 verification so timing does not reveal existence.
  const passwordOk = await verifyPassword(
    user?.passwordHash ?? (await dummyHash()),
    input.password,
  );

  if (!user || !passwordOk) {
    if (user) {
      await recordAudit({
        action: 'auth.login_failed',
        actorId: user.id,
        entityType: 'user',
        entityId: user.id,
        context: ctx,
      });
    }
    throw AppError.unauthenticated('Invalid email or password');
  }
  // Status details are revealed only to someone who proved knowledge of the password.
  if (user.status !== 'ACTIVE') throw AppError.accountDisabled();
  if (config.auth.emailVerification === 'required' && !user.emailVerifiedAt) {
    throw AppError.emailNotVerified();
  }

  const session = await sessions.startSession(user.id, ctx);
  await repo.updateLastLogin(user.id, now());
  await recordAudit({
    action: 'auth.login',
    actorId: user.id,
    entityType: 'session',
    entityId: session.sessionId,
    context: ctx,
  });
  return issueAuthResult(user.id, session.sessionId, session.refresh);
}

export async function refresh(rawRefreshToken: string, ctx: RequestContext): Promise<AuthResult> {
  const outcome = await sessions.refreshSession(rawRefreshToken, ctx);
  return issueAuthResult(outcome.userId, outcome.sessionId, outcome.refresh);
}

export async function logout(
  rawRefreshToken: string | undefined,
  ctx: RequestContext,
): Promise<void> {
  if (!rawRefreshToken) return;
  const userId = await sessions.endSession(rawRefreshToken);
  if (userId) await recordAudit({ action: 'auth.logout', actorId: userId, context: ctx });
}

export async function logoutAll(auth: AuthContext, ctx: RequestContext): Promise<void> {
  await sessions.endAllSessions(auth.userId);
  await recordAudit({ action: 'auth.logout_all', actorId: auth.userId, context: ctx });
}

// ───────────────────────────── passwords ─────────────────────────────

export function forgotPassword(email: string, ctx: RequestContext): Promise<void> {
  return withUniformTime(startPasswordReset(email, ctx));
}

async function startPasswordReset(email: string, ctx: RequestContext): Promise<void> {
  const user = await repo.findUserByEmail(email);
  if (user?.status !== 'ACTIVE') return; // same response; nothing to send

  const token = generateOpaqueToken();
  await repo.issueVerificationToken({
    userId: user.id,
    type: 'PASSWORD_RESET',
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + config.auth.passwordResetTtlMs),
    now: now(),
  });
  deliver(emails.passwordResetEmail(user, token));
  await recordAudit({ action: 'auth.password_reset_requested', actorId: user.id, context: ctx });
}

export async function resetPassword(input: ResetPasswordInput, ctx: RequestContext): Promise<void> {
  const stored = await repo.findVerificationToken(hashToken(input.token), 'PASSWORD_RESET');
  if (!stored || stored.usedAt || stored.expiresAt <= now() || stored.user.status !== 'ACTIVE') {
    throw AppError.invalidToken();
  }
  const passwordHash = await hashPassword(input.password);
  const completed = await repo.completePasswordReset(stored.id, stored.userId, passwordHash, now());
  if (!completed) throw AppError.invalidToken(); // consumed concurrently

  await recordAudit({ action: 'auth.password_reset', actorId: stored.userId, context: ctx });
  const user = await repo.findUserById(stored.userId);
  if (user) deliver(emails.passwordChangedEmail(user));
}

export async function changePassword(
  auth: AuthContext,
  input: ChangePasswordInput,
  ctx: RequestContext,
): Promise<AuthResult> {
  const user = await repo.findUserById(auth.userId);
  if (!user) throw AppError.unauthenticated();
  if (!(await verifyPassword(user.passwordHash, input.currentPassword))) {
    throw AppError.validation([
      { field: 'currentPassword', message: 'Current password is incorrect' },
    ]);
  }
  if (input.newPassword === input.currentPassword) {
    throw AppError.validation([
      { field: 'newPassword', message: 'New password must differ from the current one' },
    ]);
  }

  await repo.changePassword(user.id, await hashPassword(input.newPassword), now());
  // Every session (including this one) was revoked; continue on a fresh session here.
  const session = await sessions.startSession(user.id, ctx);
  await recordAudit({ action: 'auth.password_changed', actorId: user.id, context: ctx });
  deliver(emails.passwordChangedEmail(user));
  return issueAuthResult(user.id, session.sessionId, session.refresh);
}

// ───────────────────────────── email verification ─────────────────────────────

function assertVerificationEnabled() {
  if (config.auth.emailVerification === 'off')
    throw AppError.forbidden('Email verification is disabled');
}

export async function verifyEmail(token: string, ctx: RequestContext): Promise<void> {
  assertVerificationEnabled();
  const stored = await repo.findVerificationToken(hashToken(token), 'EMAIL_VERIFICATION');
  if (!stored || stored.usedAt || stored.expiresAt <= now() || stored.user.status !== 'ACTIVE') {
    throw AppError.invalidToken();
  }
  if (!(await repo.completeEmailVerification(stored.id, stored.userId, now()))) {
    throw AppError.invalidToken();
  }
  await recordAudit({ action: 'auth.email_verified', actorId: stored.userId, context: ctx });
}

export async function resendVerification(email: string): Promise<void> {
  assertVerificationEnabled();
  const sendIfNeeded = async () => {
    const user = await repo.findUserByEmail(email);
    if (user?.status !== 'ACTIVE' || user.emailVerifiedAt) return; // same response
    await sendVerification(user);
  };
  await withUniformTime(sendIfNeeded());
}

export function currentUser(auth: AuthContext) {
  return toPublicUser(auth);
}
