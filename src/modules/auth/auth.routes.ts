import { type Response, Router } from 'express';
import { config } from '../../config/index.js';
import { sendNoContent, sendOk } from '../../core/http/api-response.js';
import { AppError } from '../../core/http/app-error.js';
import { messageSchema, ok } from '../../core/http/schemas.js';
import { createRateLimiter } from '../../core/middleware/security.js';
import { requestContext as context } from '../../core/http/request-context.js';
import { route } from '../shared/route.js';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from './auth.cookies.js';
import { requireAuth } from './auth.middleware.js';
import {
  authTokenSchema,
  changePasswordSchema,
  currentUserSchema,
  emailOnlySchema,
  emptyBodySchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from './auth.schemas.js';
import * as auth from './auth.service.js';
import type { AuthResult } from './auth.types.js';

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

const TAGS = ['Auth'];
const tokenResponse = {
  200: {
    description: 'Signed in. Sets the httpOnly `refresh_token` cookie.',
    schema: ok(authTokenSchema),
  },
};
const accepted = {
  202: {
    description: 'Accepted (same response whether or not the email exists)',
    schema: ok(messageSchema),
  },
};
const noContent = { 204: { description: 'Done' } };

route(authRouter, {
  method: 'post',
  path: '/register',
  summary: 'Register a new account',
  description:
    'Enumeration-safe: always 202 while enabled. 403 FORBIDDEN when AUTH_REGISTRATION_ENABLED=false.',
  tags: TAGS,
  auth: 'none',
  middleware: [authLimit('register')],
  rateLimited: true,
  request: { body: registerSchema },
  responses: accepted,
  errors: [403],
  handle: async ({ body }, req, res) => {
    await auth.register(body, context(req));
    sendOk(res, ACCEPTED, 202);
  },
});

route(authRouter, {
  method: 'post',
  path: '/login',
  summary: 'Sign in with email and password',
  tags: TAGS,
  auth: 'none',
  middleware: [authLimit('login')],
  rateLimited: true,
  request: { body: loginSchema },
  responses: tokenResponse,
  errors: [401, 403],
  handle: async ({ body }, req, res) => {
    sendAuthResult(res, await auth.login(body, context(req)));
  },
});

route(authRouter, {
  method: 'post',
  path: '/refresh',
  summary: 'Rotate the refresh cookie and get a new access token',
  description:
    'Send `{}` with credentials included. Global rate limit only (runs on every page load).',
  tags: TAGS,
  auth: 'cookie',
  request: { body: emptyBodySchema },
  responses: tokenResponse,
  errors: [401, 415],
  handle: async (_input, req, res) => {
    const token = readRefreshCookie(req);
    if (!token) throw AppError.unauthenticated('No active session');
    try {
      sendAuthResult(res, await auth.refresh(token, context(req)));
    } catch (err) {
      // Only when the session is really over. An outage (503) must not sign anyone out.
      if (err instanceof AppError && [401, 403].includes(err.status)) clearRefreshCookie(res);
      throw err;
    }
  },
});

route(authRouter, {
  method: 'post',
  path: '/logout',
  summary: 'Sign out this session',
  description:
    'Idempotent: always 204 and clears the cookie, also when the session is already gone or no cookie is sent.',
  tags: TAGS,
  auth: 'cookie',
  request: { body: emptyBodySchema },
  responses: noContent,
  errors: [415],
  handle: async (_input, req, res) => {
    await auth.logout(readRefreshCookie(req), context(req));
    clearRefreshCookie(res);
    sendNoContent(res);
  },
});

route(authRouter, {
  method: 'post',
  path: '/logout-all',
  summary: 'Sign out every session of the current user',
  tags: TAGS,
  auth: 'bearer',
  request: { body: emptyBodySchema },
  responses: noContent,
  handle: async (_input, req, res) => {
    await auth.logoutAll(requireAuth(req), context(req));
    clearRefreshCookie(res);
    sendNoContent(res);
  },
});

route(authRouter, {
  method: 'get',
  path: '/me',
  summary: 'Get the signed-in user',
  tags: TAGS,
  auth: 'bearer',
  responses: { 200: { description: 'The current user', schema: ok(currentUserSchema) } },
  handle: (_input, req, res) => {
    sendOk(res, auth.currentUser(requireAuth(req)));
  },
});

route(authRouter, {
  method: 'post',
  path: '/forgot-password',
  summary: 'Request a password reset email',
  tags: TAGS,
  auth: 'none',
  middleware: [authLimit('forgot-password')],
  rateLimited: true,
  request: { body: emailOnlySchema },
  responses: accepted,
  handle: async ({ body }, req, res) => {
    await auth.forgotPassword(body.email, context(req));
    sendOk(res, ACCEPTED, 202);
  },
});

route(authRouter, {
  method: 'post',
  path: '/reset-password',
  summary: 'Set a new password with a reset (or invitation) token',
  description: 'Signs out every session.',
  tags: TAGS,
  auth: 'none',
  middleware: [authLimit('reset-password')],
  rateLimited: true,
  request: { body: resetPasswordSchema },
  responses: noContent,
  handle: async ({ body }, req, res) => {
    await auth.resetPassword(body, context(req));
    clearRefreshCookie(res);
    sendNoContent(res);
  },
});

route(authRouter, {
  method: 'post',
  path: '/change-password',
  summary: 'Change my password',
  description: 'Signs out every other session and returns a fresh session.',
  tags: TAGS,
  auth: 'bearer',
  middleware: [authLimit('change-password')],
  rateLimited: true,
  request: { body: changePasswordSchema },
  responses: tokenResponse,
  handle: async ({ body }, req, res) => {
    sendAuthResult(res, await auth.changePassword(requireAuth(req), body, context(req)));
  },
});

route(authRouter, {
  method: 'post',
  path: '/verify-email',
  summary: 'Verify an email address with a token',
  tags: TAGS,
  auth: 'none',
  middleware: [authLimit('verify-email')],
  rateLimited: true,
  request: { body: verifyEmailSchema },
  responses: noContent,
  errors: [403],
  handle: async ({ body }, req, res) => {
    await auth.verifyEmail(body.token, context(req));
    sendNoContent(res);
  },
});

route(authRouter, {
  method: 'post',
  path: '/resend-verification',
  summary: 'Resend the verification email',
  tags: TAGS,
  auth: 'none',
  middleware: [authLimit('resend-verification')],
  rateLimited: true,
  request: { body: emailOnlySchema },
  responses: accepted,
  errors: [403],
  handle: async ({ body }, _req, res) => {
    await auth.resendVerification(body.email);
    sendOk(res, ACCEPTED, 202);
  },
});
