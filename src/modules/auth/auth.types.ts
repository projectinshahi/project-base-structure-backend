import type { UserStatus } from '../../generated/prisma/client.js';

/** The authenticated principal, attached to `req.auth` by the `authenticate` middleware. */
export interface AuthContext {
  userId: string;
  /** Login session (refresh-token family) the access token belongs to. */
  sessionId: string;
  user: AuthUser;
  roles: string[];
  permissions: ReadonlySet<string>;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  status: UserStatus;
  emailVerifiedAt: Date | null;
}

/** User representation returned by the API (never contains secrets). */
export interface PublicUser {
  id: string;
  email: string;
  name: string;
  status: UserStatus;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  roles: string[];
  permissions: string[];
}

export interface AuthResult {
  accessToken: string;
  /** Access-token lifetime in seconds. */
  expiresIn: number;
  user: PublicUser;
  /** New refresh token to set as cookie. Absent when the cookie must stay unchanged. */
  refresh?: { token: string; expiresAt: Date } | undefined;
}

export function toPublicUser(ctx: Pick<AuthContext, 'user' | 'roles' | 'permissions'>): PublicUser {
  return {
    id: ctx.user.id,
    email: ctx.user.email,
    name: ctx.user.name,
    status: ctx.user.status,
    emailVerified: ctx.user.emailVerifiedAt !== null,
    emailVerifiedAt: ctx.user.emailVerifiedAt?.toISOString() ?? null,
    roles: [...ctx.roles].sort(),
    permissions: [...ctx.permissions].sort(),
  };
}
