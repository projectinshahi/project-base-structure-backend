import { type Request, type Response, Router } from 'express';
import { config } from '../../config/index.js';
import { sendNoContent, sendOk } from '../../core/http/api-response.js';
import { AppError } from '../../core/http/app-error.js';
import { handler } from '../../core/http/handler.js';
import { createRateLimiter, requireTrustedOrigin } from '../../core/middleware/security.js';
import type { RequestContext } from '../audit/audit.service.js';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from './auth.cookies.js';
import { authenticate, requireAuth } from './auth.middleware.js';
import {
  changePasswordSchema,
  emailOnlySchema,
  emptyBodySchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from './auth.schemas.js';
import * as auth from './auth.service.js';
import type { AuthResult } from './auth.types.js';

const context = (req: Request): RequestContext => ({
  ip: req.ip,
  userAgent: req.get('user-agent'),
  requestId: typeof req.id === 'string' ? req.id : undefined,
});

/** Token response: access token in the body, refresh token only in the httpOnly cookie. */
function sendAuthResult(res: Response, result: AuthResult) {
  if (result.refresh) setRefreshCookie(res, result.refresh);
  sendOk(res, {
    accessToken: result.accessToken,
    tokenType: 'Bearer',
    expiresIn: result.expiresIn,
    user: result.user,
  });
}

const ACCEPTED = { message: 'If the details are valid, you will receive an email shortly.' };

/** Strict per-route limiter keyed by client IP + submitted email (separate budget per route). */
const authLimit = (name: string) =>
  createRateLimiter({
    name: `auth-${name}`,
    windowMs: config.rateLimit.windowMs,
    limit: config.rateLimit.authMax,
    keyBy: (req) => {
      const email: unknown = (req.body as Record<string, unknown> | undefined)?.email;
      return typeof email === 'string' ? email.trim().toLowerCase().slice(0, 254) : undefined;
    },
    message: 'Too many attempts, please try again later',
  });

export const authRouter = Router();

authRouter.post(
  '/register',
  authLimit('register'),
  handler({ body: registerSchema }, async ({ body }, req, res) => {
    await auth.register(body, context(req));
    sendOk(res, ACCEPTED, 202);
  }),
);

authRouter.post(
  '/login',
  authLimit('login'),
  handler({ body: loginSchema }, async ({ body }, req, res) => {
    sendAuthResult(res, await auth.login(body, context(req)));
  }),
);

authRouter.post(
  '/refresh', // global limiter only: refresh runs on every page load
  requireTrustedOrigin,
  handler({ body: emptyBodySchema }, async (_input, req, res) => {
    const token = readRefreshCookie(req);
    if (!token) throw AppError.unauthenticated('No active session');
    try {
      sendAuthResult(res, await auth.refresh(token, context(req)));
    } catch (err) {
      clearRefreshCookie(res);
      throw err;
    }
  }),
);

authRouter.post(
  '/logout',
  requireTrustedOrigin,
  handler({ body: emptyBodySchema }, async (_input, req, res) => {
    await auth.logout(readRefreshCookie(req), context(req));
    clearRefreshCookie(res);
    sendNoContent(res);
  }),
);

authRouter.post(
  '/logout-all',
  authenticate,
  handler({ body: emptyBodySchema }, async (_input, req, res) => {
    await auth.logoutAll(requireAuth(req), context(req));
    clearRefreshCookie(res);
    sendNoContent(res);
  }),
);

authRouter.get('/me', authenticate, (req, res) => {
  sendOk(res, auth.currentUser(requireAuth(req)));
});

authRouter.post(
  '/forgot-password',
  authLimit('forgot-password'),
  handler({ body: emailOnlySchema }, async ({ body }, req, res) => {
    await auth.forgotPassword(body.email, context(req));
    sendOk(res, ACCEPTED, 202);
  }),
);

authRouter.post(
  '/reset-password',
  authLimit('reset-password'),
  handler({ body: resetPasswordSchema }, async ({ body }, req, res) => {
    await auth.resetPassword(body, context(req));
    clearRefreshCookie(res);
    sendNoContent(res);
  }),
);

authRouter.post(
  '/change-password',
  authenticate,
  authLimit('change-password'),
  handler({ body: changePasswordSchema }, async ({ body }, req, res) => {
    sendAuthResult(res, await auth.changePassword(requireAuth(req), body, context(req)));
  }),
);

authRouter.post(
  '/verify-email',
  authLimit('verify-email'),
  handler({ body: verifyEmailSchema }, async ({ body }, req, res) => {
    await auth.verifyEmail(body.token, context(req));
    sendNoContent(res);
  }),
);

authRouter.post(
  '/resend-verification',
  authLimit('resend-verification'),
  handler({ body: emailOnlySchema }, async ({ body }, _req, res) => {
    await auth.resendVerification(body.email);
    sendOk(res, ACCEPTED, 202);
  }),
);
