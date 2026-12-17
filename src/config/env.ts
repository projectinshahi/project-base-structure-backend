import { z } from 'zod';
import { DURATION_PATTERN, parseDuration } from '../core/utils/duration.js';

/**
 * The single place where process.env is read and validated.
 * App code must import `config` from `src/config/index.ts`, never process.env directly.
 * Every variable is documented in docs/ENVIRONMENT.md and .env.example.
 */

const PLACEHOLDER_PATTERN =
  /USER:PASSWORD@HOST|change[-_ ]?me|placeholder|replace[-_ ]?me|your[-_]|example|^x+$/i;

const bool = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .default(fallback ? 'true' : 'false')
    .transform((v) => v === 'true' || v === '1');

/** Empty or unset = undefined (use the computed default). */
const optionalBool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => (v ? v === 'true' || v === '1' : undefined));

const duration = (fallback: string) =>
  z.string().regex(DURATION_PATTERN, 'use a duration like 30s, 15m, 12h, 7d').default(fallback);

const int = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const postgresUrl = z
  .url()
  .refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgresql:// connection string');

/** Comma-separated list of origins, e.g. "https://app.example.com,https://admin.example.com". */
const originList = z
  .string()
  .optional()
  .transform((v, ctx) => {
    if (!v?.trim()) return undefined;
    const origins: string[] = [];
    for (const raw of v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)) {
      try {
        origins.push(new URL(raw).origin);
      } catch {
        ctx.addIssue({ code: 'custom', message: `"${raw}" is not a valid origin` });
        return z.NEVER;
      }
    }
    return origins;
  });

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_NAME: z.string().trim().min(1),
    PORT: int(4000, 1, 65535),
    HOST: z.string().default('0.0.0.0'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    /** Public URL of the frontend; used in email links and as the default CORS origin. */
    FRONTEND_URL: z.url(),

    /** Runtime connection (pooled on Neon). */
    DATABASE_URL: postgresUrl,
    /** CLI/migration connection (direct on Neon). Optional: falls back to DATABASE_URL. */
    DIRECT_URL: postgresUrl.optional(),
    DATABASE_POOL_MAX: int(10, 1, 100),

    // ── HTTP / security ──
    /** Allowed browser origins. Defaults to the FRONTEND_URL origin. */
    CORS_ORIGINS: originList,
    /** Number of reverse proxies in front of the app (Render/Vercel rewrites: 1). */
    TRUST_PROXY: int(0, 0, 10),
    RATE_LIMIT_WINDOW: duration('15m'),
    /** Requests per window per client IP, across the whole API. */
    RATE_LIMIT_MAX: int(300, 1, 100_000),
    /** Requests per window per IP + email on sensitive auth endpoints. */
    AUTH_RATE_LIMIT_MAX: int(10, 1, 10_000),

    // ── Tokens & sessions ──
    /** HMAC secret for access tokens. Generate with `npm run setup`. */
    JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
    JWT_ACCESS_TTL: duration('15m'),
    /** Sliding lifetime of a refresh token; every refresh issues a new one. */
    REFRESH_TOKEN_TTL: duration('7d'),
    /** Absolute maximum length of a login session, regardless of activity. */
    SESSION_MAX_AGE: duration('30d'),
    /**
     * Window in which a just-rotated refresh token, presented again by the SAME client while
     * its successor is unused, is treated as a concurrent request (two tabs), not theft. 0s disables.
     */
    REFRESH_TOKEN_REUSE_GRACE: duration('5s'),
    PASSWORD_RESET_TOKEN_TTL: duration('30m'),
    EMAIL_VERIFICATION_TOKEN_TTL: duration('24h'),

    // ── Cookies (refresh token) ──
    /** Defaults to true in production. Must be true when COOKIE_SAMESITE=none. */
    COOKIE_SECURE: optionalBool,
    COOKIE_SAMESITE: z.enum(['strict', 'lax', 'none']).default('strict'),
    /** Only for cross-subdomain setups (e.g. ".example.com"). Leave empty for same-origin. */
    COOKIE_DOMAIN: z.string().trim().optional(),

    // ── Feature flags ──
    AUTH_REGISTRATION_ENABLED: bool(true),
    /** off: no verification emails · optional: verify, but login allowed · required: login blocked until verified. */
    AUTH_EMAIL_VERIFICATION: z.enum(['off', 'optional', 'required']).default('optional'),
    /** Role given to self-registered users (must exist; the seed creates "user"). */
    AUTH_DEFAULT_ROLE: z.string().trim().min(1).default('user'),
  })
  .superRefine((env, ctx) => {
    const secureCookies = env.COOKIE_SECURE ?? env.NODE_ENV === 'production';
    if (env.COOKIE_SAMESITE === 'none' && !secureCookies) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SAMESITE'],
        message: 'SameSite=None requires COOKIE_SECURE=true',
      });
    }
    if (parseDuration(env.REFRESH_TOKEN_TTL) > parseDuration(env.SESSION_MAX_AGE)) {
      ctx.addIssue({
        code: 'custom',
        path: ['REFRESH_TOKEN_TTL'],
        message: 'must not exceed SESSION_MAX_AGE',
      });
    }
    if (env.NODE_ENV !== 'production') return;
    if (!secureCookies) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'must be true in production',
      });
    }
    // Production must never run with template/placeholder values.
    for (const key of ['JWT_ACCESS_SECRET', 'DATABASE_URL', 'DIRECT_URL'] as const) {
      const value = env[key];
      if (value && PLACEHOLDER_PATTERN.test(value)) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'placeholder value in production' });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Renamed variables: fail loudly instead of silently ignoring a security-relevant setting. */
const RENAMED: Record<string, string> = {
  AUTH_EMAIL_VERIFICATION_REQUIRED: 'AUTH_EMAIL_VERIFICATION (off | optional | required)',
};

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  const renamed = Object.keys(RENAMED).filter((key) => source[key] !== undefined);
  if (!result.success || renamed.length > 0) {
    const problems = [
      ...(result.success ? [] : result.error.issues).map(
        (i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`,
      ),
      ...renamed.map((key) => `  - ${key}: renamed to ${RENAMED[key] ?? ''}`),
    ].join('\n');
    // Never echo values: they may be secrets.
    throw new Error(
      `Invalid environment configuration:\n${problems}\nSee .env.example and docs/ENVIRONMENT.md.`,
    );
  }
  return result.data;
}
