import cors from 'cors';
import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { config } from '../../config/index.js';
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
 * ponytail: in-memory store = per instance; plug a shared store (Redis/Postgres) when scaling out.
 */
export function createRateLimiter({ windowMs, limit, keyBy, message }: RateLimiterOptions) {
  return rateLimit({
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
  windowMs: config.rateLimit.windowMs,
  limit: config.rateLimit.max,
});

/**
 * CSRF protection for endpoints authenticated by COOKIE (refresh, logout).
 * Bearer-token endpoints are not CSRF-prone: browsers never attach Authorization headers.
 *  1. Content-Type must be application/json → a cross-site HTML form cannot send it, and a
 *     cross-site fetch with it requires a CORS preflight that the allowlist rejects.
 *  2. If the browser sends Origin (or Referer), it must be in the CORS allowlist.
 *  3. The cookie itself is SameSite=Strict (default) and scoped to the auth path.
 * Non-browser clients that send neither Origin nor Referer are allowed (they cannot be CSRF'd).
 */
export const requireTrustedOrigin: RequestHandler = (req, _res, next) => {
  // Header check (not req.is): a body-less POST with a JSON content type is legitimate.
  if (!/^application\/json\b/i.test(req.get('content-type') ?? '')) {
    next(
      new AppError(415, ErrorCode.UNSUPPORTED_MEDIA_TYPE, 'Content-Type must be application/json'),
    );
    return;
  }
  const origin = req.get('origin') ?? refererOrigin(req.get('referer'));
  if (origin !== undefined && !config.http.corsOrigins.includes(origin)) {
    next(AppError.forbidden('Request origin is not allowed'));
    return;
  }
  next();
};

function refererOrigin(referer: string | undefined): string | undefined {
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return 'invalid';
  }
}
