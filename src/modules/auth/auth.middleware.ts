import type { Request, RequestHandler } from 'express';
import { config } from '../../config/index.js';
import { AppError } from '../../core/http/app-error.js';
import { loadPrincipal } from './auth.repository.js';
import type { AuthContext } from './auth.types.js';
import { verifyAccessToken } from './token.service.js';

const BEARER = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/;

/**
 * Requires a valid access token AND re-checks the principal in the database on every request:
 * a revoked session, deactivated account or changed permissions take effect immediately.
 * Sets `req.auth`.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  const match = BEARER.exec(req.get('authorization') ?? '');
  if (!match?.[1]) throw AppError.unauthenticated();

  const claims = await verifyAccessToken(match[1]);
  const principal = await loadPrincipal(claims.userId, claims.sessionId, new Date());
  if (!principal?.sessionActive) throw AppError.unauthenticated('Session is no longer valid');
  if (principal.user.status !== 'ACTIVE') throw AppError.accountDisabled();
  if (config.auth.emailVerification === 'required' && !principal.user.emailVerifiedAt) {
    throw AppError.emailNotVerified();
  }

  const { sessionActive: _sessionActive, ...auth } = principal;
  req.auth = { ...auth, sessionId: claims.sessionId };
  next();
};

/**
 * Authenticates when an Authorization header is present (same checks as `authenticate`),
 * otherwise continues anonymously. For endpoints that serve public AND private resources.
 */
export const optionalAuthenticate: RequestHandler = async (req, res, next) => {
  if (req.get('authorization') === undefined) {
    next();
    return;
  }
  await authenticate(req, res, next);
};

/** True when the principal holds every listed permission. */
export function hasPermission(auth: AuthContext, ...permissions: string[]): boolean {
  return permissions.every((p) => auth.permissions.has(p));
}

/**
 * Permission gate, used after `authenticate`. Authorization is permission-based: roles are
 * just named permission bundles, so business code never checks role names.
 *
 * @example router.post('/', authenticate, authorize(CATEGORY_PERMISSIONS.create), handler(...))
 */
export function authorize(...permissions: string[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) throw AppError.unauthenticated();
    if (!hasPermission(req.auth, ...permissions)) throw AppError.forbidden();
    next();
  };
}

/** Returns `req.auth` inside handlers mounted behind `authenticate`. */
export function requireAuth(req: Request): AuthContext {
  if (!req.auth) throw AppError.unauthenticated();
  return req.auth;
}
