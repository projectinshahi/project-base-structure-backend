import { config } from '../../config/index.js';
import type { Prisma, UserStatus } from '../../generated/prisma/client.js';
import { AppError } from '../../core/http/app-error.js';
import { dateRange, orderBy, paging, search } from '../../core/http/list-query.js';
import { hashPassword } from '../../core/security/password.js';
import { generateOpaqueToken, hashToken } from '../../core/security/tokens.js';
import { logger } from '../../infrastructure/logger/logger.js';
import { type MailMessage, queueMail } from '../../infrastructure/mail/mail.service.js';
import * as emails from '../../infrastructure/mail/templates.js';
import { recordAudit, type RequestContext } from '../audit/audit.service.js';
import { issueVerificationToken } from '../auth/auth.repository.js';
import { sendVerification } from '../auth/auth.service.js';
import { type AuthContext, fileContentUrl, toPublicUser } from '../auth/auth.types.js';
import { avatarRules, discardFile, storeFile, type Upload } from '../files/files.service.js';
import { notify } from '../notifications/notifications.service.js';
import {
  assertCanAssignRoles,
  assertCanManageUser,
  findManageViolations,
} from '../rbac/rbac.guards.js';
import { ADMIN_ROLE } from '../rbac/rbac.seed.js';
import { USER_PERMISSIONS } from './users.permissions.js';
import * as repo from './users.repository.js';
import type { CreateUserInput, ListUsersQuery, UpdateUserInput } from './users.schemas.js';

/**
 * User management. Every administrative action enforces, in order:
 *  1. the route permission (users:*), checked by `authorize` before this code runs;
 *  2. no self-administration (status, roles, admin password reset);
 *  3. the actor must hold every permission the target holds (cannot touch someone more privileged);
 *  4. for roles: only roles whose permissions the actor holds can be granted (escalation guard);
 *  5. the last active administrator can never be deactivated or lose the admin role.
 */

type Actor = Pick<AuthContext, 'userId' | 'permissions'>;
const now = () => new Date();

function deliver(message: MailMessage) {
  queueMail(message).catch((err: unknown) => {
    logger.error({ err, subject: message.subject }, 'Failed to queue email');
  });
}

export function toUserDto(u: repo.UserRow) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    status: u.status,
    emailVerified: u.emailVerifiedAt !== null,
    emailVerifiedAt: u.emailVerifiedAt?.toISOString() ?? null,
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    avatarUrl: u.avatarFileId ? fileContentUrl(u.avatarFileId) : null,
    roles: u.roles.map((r) => r.role).sort((a, b) => a.name.localeCompare(b.name)),
    createdAt: u.createdAt.toISOString(),
    updatedAt: u.updatedAt.toISOString(),
  };
}

async function loadUser(id: string) {
  const user = await repo.findUser(id);
  if (!user) throw AppError.notFound('User');
  return user;
}

async function targetPermissions(id: string) {
  const target = await repo.findUserPermissions(id);
  if (!target) throw AppError.notFound('User');
  return target;
}

/** Resolves role ids, failing with a field error when any is unknown. */
async function resolveRoles(roleIds: string[]) {
  const roles = await repo.findRolesWithPermissions({ id: { in: roleIds } });
  if (roles.length !== roleIds.length) {
    throw AppError.validation([{ field: 'roleIds', message: 'One or more roles do not exist' }]);
  }
  return roles;
}

// ───────────────────────────── queries ─────────────────────────────

export async function listUsers(query: ListUsersQuery) {
  const where: Prisma.UserWhereInput = {
    status: query.status,
    ...(query.role ? { roles: { some: { role: { name: query.role } } } } : {}),
    ...(query.verified === undefined
      ? {}
      : { emailVerifiedAt: query.verified ? { not: null } : null }),
    createdAt: dateRange(query.createdFrom, query.createdTo),
    ...search(query.q, ['name', 'email']),
  };
  const { items, total } = await repo.listUsers(where, {
    orderBy: orderBy(query.sort),
    ...paging(query),
  });
  return { items: items.map(toUserDto), total };
}

export async function getUser(id: string) {
  return toUserDto(await loadUser(id));
}

// ───────────────────────────── administration ─────────────────────────────

export async function createUser(input: CreateUserInput, actor: Actor, ctx: RequestContext) {
  let roles;
  if (input.roleIds?.length) {
    if (!actor.permissions.has(USER_PERMISSIONS.keys['assign-roles'])) {
      throw AppError.forbidden('Assigning roles requires the users:assign-roles permission');
    }
    roles = await resolveRoles(input.roleIds);
  } else {
    roles = await repo.findRolesWithPermissions({ name: config.auth.defaultRole });
    if (!roles.length) throw new Error(`Default role "${config.auth.defaultRole}" does not exist`);
  }
  assertCanAssignRoles({ actor, targetUserId: '', targetCurrentPermissions: [], nextRoles: roles });

  // Without a password the account gets an unusable random one until the invitation is accepted.
  const passwordHash = await hashPassword(input.password ?? generateOpaqueToken());
  const user = await repo.createUser({
    email: input.email,
    name: input.name,
    passwordHash,
    status: input.status,
    emailVerifiedAt: input.emailVerified ? now() : null,
    roleIds: roles.map((r) => r.id),
  });
  await recordAudit({
    action: 'user.created',
    actorId: actor.userId,
    entityType: 'user',
    entityId: user.id,
    metadata: { roles: roles.map((r) => r.name), invited: !input.password },
    context: ctx,
  });

  if (input.password) {
    deliver(emails.welcomeEmail(user));
    if (!input.emailVerified && config.auth.emailVerification !== 'off') {
      await sendVerification(user);
    }
  } else {
    const token = generateOpaqueToken();
    await issueVerificationToken({
      userId: user.id,
      type: 'PASSWORD_RESET',
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + config.auth.inviteTtlMs),
      now: now(),
    });
    deliver(emails.welcomeEmail(user, token));
  }
  return toUserDto(user);
}

export async function updateUser(
  id: string,
  input: UpdateUserInput,
  actor: Actor,
  ctx: RequestContext,
) {
  const before = await loadUser(id);
  const [violation] = findManageViolations(actor, (await targetPermissions(id)).permissions);
  if (violation) throw AppError.forbidden(violation);

  const emailChanged = input.email !== undefined && input.email !== before.email;
  const user = await repo.updateUser(id, {
    name: input.name,
    // A new address is unverified until the user verifies it.
    ...(emailChanged ? { email: input.email, emailVerifiedAt: null } : {}),
  });
  if (emailChanged) {
    // The old address learns about the change; the new one gets a verification link unless
    // AUTH_EMAIL_VERIFICATION=off. Links previously sent to the old address no longer work.
    deliver(emails.emailChangedEmail({ name: before.name, email: before.email }));
    if (config.auth.emailVerification !== 'off') await sendVerification(user);
  }
  await recordAudit({
    action: 'user.updated',
    actorId: actor.userId,
    entityType: 'user',
    entityId: id,
    metadata: { fields: Object.keys(input), emailChanged },
    context: ctx,
  });
  return toUserDto(user);
}

export async function setStatus(id: string, status: UserStatus, actor: Actor, ctx: RequestContext) {
  const user = await loadUser(id);
  assertCanManageUser(
    actor,
    { userId: id, ...(await targetPermissions(id)) },
    'change the status of',
  );
  if (user.status === status) return toUserDto(user);

  if (!(await repo.setStatus(id, status, now()))) {
    throw AppError.conflict('The last active administrator cannot be deactivated');
  }
  const active = status === 'ACTIVE';
  await recordAudit({
    action: active ? 'user.activated' : 'user.deactivated',
    actorId: actor.userId,
    entityType: 'user',
    entityId: id,
    context: ctx,
  });
  deliver(active ? emails.accountActivatedEmail(user) : emails.accountDeactivatedEmail(user));
  return toUserDto({ ...user, status });
}

export async function setRoles(id: string, roleIds: string[], actor: Actor, ctx: RequestContext) {
  const target = await targetPermissions(id);
  const nextRoles = await resolveRoles(roleIds);
  assertCanAssignRoles({
    actor,
    targetUserId: id,
    targetCurrentPermissions: target.permissions,
    nextRoles,
  });

  const next = nextRoles.map((r) => r.name).sort();
  const removesAdmin = target.roles.includes(ADMIN_ROLE) && !next.includes(ADMIN_ROLE);
  if (!(await repo.replaceRoles(id, roleIds, removesAdmin))) {
    throw AppError.conflict('The last active administrator cannot lose the administrator role');
  }
  await recordAudit({
    action: 'user.roles_changed',
    actorId: actor.userId,
    entityType: 'user',
    entityId: id,
    metadata: { from: [...target.roles].sort(), to: next },
    context: ctx,
  });
  await notify(id, {
    type: 'account.roles_changed',
    title: 'Your access was updated',
    body: `Your roles are now: ${next.join(', ')}.`,
  });
  return toUserDto(await loadUser(id));
}

/** Emails the user a password reset link (the administrator never sees or sets the password). */
export async function sendPasswordReset(id: string, actor: Actor, ctx: RequestContext) {
  const user = await loadUser(id);
  assertCanManageUser(
    actor,
    { userId: id, ...(await targetPermissions(id)) },
    'reset the password of',
  );
  if (user.status !== 'ACTIVE') throw AppError.conflict('The user is deactivated');

  const token = generateOpaqueToken();
  await issueVerificationToken({
    userId: id,
    type: 'PASSWORD_RESET',
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + config.auth.passwordResetTtlMs),
    now: now(),
  });
  deliver(emails.passwordResetEmail(user, token));
  await recordAudit({
    action: 'user.password_reset_sent',
    actorId: actor.userId,
    entityType: 'user',
    entityId: id,
    context: ctx,
  });
}

// ───────────────────────────── own profile ─────────────────────────────

export async function updateProfile(auth: AuthContext, name: string, ctx: RequestContext) {
  await repo.updateUser(auth.userId, { name });
  await recordAudit({
    action: 'user.profile_updated',
    actorId: auth.userId,
    entityType: 'user',
    entityId: auth.userId,
    context: ctx,
  });
  return toPublicUser({ ...auth, user: { ...auth.user, name } });
}

/** Stores a new public avatar image and discards the previous one. */
export async function setAvatar(auth: AuthContext, upload: Upload, ctx: RequestContext) {
  const file = await storeFile(upload, {
    ownerId: auth.userId,
    rules: avatarRules(),
    isPublic: true,
    attached: true,
  });
  const previous = await repo.setAvatar(auth.userId, file.id).catch(async (err: unknown) => {
    await discardFile(file.id);
    throw err;
  });
  if (previous) await discardFile(previous);
  await recordAudit({
    action: 'user.avatar_updated',
    actorId: auth.userId,
    entityType: 'file',
    entityId: file.id,
    context: ctx,
  });
  return toPublicUser({ ...auth, user: { ...auth.user, avatarFileId: file.id } });
}

export async function removeAvatar(auth: AuthContext, ctx: RequestContext) {
  const previous = await repo.setAvatar(auth.userId, null);
  if (previous) {
    await discardFile(previous);
    await recordAudit({
      action: 'user.avatar_removed',
      actorId: auth.userId,
      entityType: 'file',
      entityId: previous,
      context: ctx,
    });
  }
  return toPublicUser({ ...auth, user: { ...auth.user, avatarFileId: null } });
}
