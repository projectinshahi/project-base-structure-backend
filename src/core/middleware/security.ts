import cors from 'cors';
import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { config } from '../../config/index.js';
import { createRateLimitStore } from '../../infrastructure/rate-limit/store.js';
import { AppError, ErrorCode } from '../http/app-error.js';

/** Security headers. CSP stays strict: the API serves JSON only (Swagger gets its own policy later). */
export const securityHeaders: RequestHandler = helmet();

/**
 * CORS with an explicit allowlist (CORS_ORIGINS, default: FRONTEND_URL origin).
 * Credentials are allowed so the browser may send the refresh-token cookie cross-origin
 * when the frontend calls the API directly. Unknown origins simply get no CORS headers.
 */
export const corsPolicy: RequestHandler = cors({
  origin: (origin, callback) => {
    callback(null, origin === undefined || config.http.corsOrigins.includes(origin));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID'],
  exposedHeaders: ['X-Request-ID', 'RateLimit', 'RateLimit-Policy', 'Retry-After'],
  maxAge: 600,
});

function rateLimited(message: string): RequestHandler {
  return (_req, _res, next) => {
    next(new AppError(429, ErrorCode.RATE_LIMITED, message));
  };
}

export interface RateLimiterOptions {
  /** Unique, stable name: the counter namespace in a shared store (e.g. "auth-login"). */
  name: string;
  windowMs: number;
  limit: number;
  /** Extra key component (e.g. normalized email) combined with the client IP. */
  keyBy?: (req: Request) => string | undefined;
  message?: string;
}

/**
 * Builds a rate limiter that answers with the standard error envelope (429 RATE_LIMITED)
 * and IETF `RateLimit` headers. Keys are the client IP (IPv6 by /56 subnet), optionally
 * combined with a request-derived value.
 * Counters are kept by `createRateLimitStore` (in memory per instance unless replaced there).
 */
export function createRateLimiter({ name, windowMs, limit, keyBy, message }: RateLimiterOptions) {
  const store = createRateLimitStore(name);
  return rateLimit({
    ...(store ? { store } : {}),
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => {
      const ip = ipKeyGenerator(req.ip ?? 'unknown');
      const extra = keyBy?.(req);
      return extra ? `${ip}|${extra}` : ip;
    },
    handler: rateLimited(message ?? 'Too many requests, please try again later'),
  });
}

/** Whole-API limiter (health probes are mounted before it). */
export const globalRateLimit = createRateLimiter({
  name: 'global',
  windowMs: config.rateLimit.windowMs,
  limit: config.rateLimit.max,
});

/**
 * CSRF protection for endpoints authenticated by COOKIE (refresh, logout).
 * Bearer-token endpoints are not CSRF-prone: browsers never attach Authorization headers.
 * All of the following must hold:
 *  1. Content-Type is application/json → a cross-site HTML form cannot send it, and a
 *     cross-site fetch with it needs a CORS preflight that the allowlist rejects.
 *  2. The request proves where it comes from: `Origin` (or, when a browser omits it,
 *     `Referer`) must be present and in the CORS allowlist. Missing, `null` or unparsable
 *     values are rejected. Non-browser clients must send an allowlisted `Origin` header.
 *  3. The cookie itself is SameSite=Strict (default) and scoped to the auth path.
 */
export const requireTrustedOrigin: RequestHandler = (req, _res, next) => {
  // Header check (not req.is): a body-less POST with a JSON content type is legitimate.
  if (!/^application\/json\b/i.test(req.get('content-type') ?? '')) {
    next(
      new AppError(415, ErrorCode.UNSUPPORTED_MEDIA_TYPE, 'Content-Type must be application/json'),
    );
    return;
  }
  const origin = requestOrigin(req);
  if (origin === undefined || !config.http.corsOrigins.includes(origin)) {
    next(AppError.forbidden('Request origin is missing or not allowed'));
    return;
  }
  next();
};

/** Origin header, else the origin of Referer. `undefined` when neither yields an origin. */
export function requestOrigin(req: Request): string | undefined {
  const origin = req.get('origin');
  if (origin !== undefined) return origin === 'null' ? undefined : origin;
  const referer = req.get('referer');
  if (!referer) return undefined;
  try {
    const parsed = new URL(referer).origin;
    return parsed === 'null' ? undefined : parsed;
  } catch {
    return undefined;
  }
}
