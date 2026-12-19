import { z } from 'zod';
import { DURATION_PATTERN, parseDuration } from '../core/utils/duration.js';

/**
 * The single place where process.env is read and validated.
 * App code must import `config` from `src/config/index.ts`, never process.env directly.
 * Every variable is documented in ENV_SETUP.md and .env.example.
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

/** Optional string where an empty value (KEY=) means "not set". */
const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined);

/** Image/document types the upload service can verify by content (magic bytes / UTF-8). */
export const SUPPORTED_UPLOAD_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/csv',
] as const;

const mimeList = z
  .string()
  .transform((v) => [
    ...new Set(
      v
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ])
  .pipe(z.array(z.enum(SUPPORTED_UPLOAD_TYPES)).min(1));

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
    FRONTEND_URL: z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' }),

    /** Runtime connection (pooled on Neon). */
    DATABASE_URL: postgresUrl,
    /** CLI/migration connection (direct on Neon). Optional: falls back to DATABASE_URL. */
    DIRECT_URL: optionalString.pipe(postgresUrl.optional()),
    DATABASE_POOL_MAX: int(10, 1, 100),

    // ── HTTP / security ──
    /** Allowed browser origins. Defaults to the FRONTEND_URL origin. */
    CORS_ORIGINS: originList,
    /**
     * Number of reverse proxies in front of the app; decides which address is "the client" for
     * rate limits and audit logs. Too low = all users share one limit; too high = spoofable.
     * See DEPLOYMENT.md → "TRUST_PROXY".
     */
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
    AUTH_DEFAULT_ROLE: z
      .string()
      .trim()
      .min(1)
      .refine(
        (v) => v !== 'admin',
        'must not be admin: everyone who signs up would get full access',
      )
      .default('user'),
    /** Lifetime of "set your password" links sent to users created by an administrator. */
    USER_INVITE_TOKEN_TTL: duration('72h'),
    /** Expired/used auth tokens are deleted this long after they stopped being valid. */
    AUTH_TOKEN_RETENTION: duration('7d'),

    // ── Mail ──
    /** log: never sends (dev-safe; bodies logged only outside production) · smtp · mailpit (local SMTP catcher). */
    MAIL_DRIVER: z.enum(['log', 'smtp', 'mailpit']).default('log'),
    /** Sender, e.g. "Acme <no-reply@acme.com>". Required for smtp in production. */
    MAIL_FROM: optionalString,
    MAIL_REPLY_TO: optionalString,
    /** Shown in email footers when set. */
    MAIL_SUPPORT_EMAIL: optionalString,
    /** Quote it in .env files ("#2563eb"): an unquoted # starts a comment. Empty = default. */
    MAIL_BRAND_COLOR: optionalString.pipe(
      z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, 'use a quoted hex color like "#2563eb"')
        .default('#2563eb'),
    ),
    /** Absolute https URL of a logo image for email headers (optional). */
    MAIL_LOGO_URL: optionalString.pipe(z.url().optional()),
    SMTP_HOST: optionalString,
    SMTP_PORT: optionalString.pipe(z.coerce.number<string>().int().min(1).max(65535).optional()),
    /** true = implicit TLS (port 465). false = STARTTLS when offered (587). */
    SMTP_SECURE: bool(false),
    SMTP_USER: optionalString,
    SMTP_PASSWORD: optionalString,

    // ── File storage & uploads ──
    /** Driver for new private uploads. Must keep bytes behind the API's authorization checks. */
    STORAGE_DRIVER: z
      .enum(['local', 's3'], {
        error:
          'must be local or s3 (Cloudinary delivery URLs are public: select it with STORAGE_PUBLIC_DRIVER)',
      })
      .default('local'),
    /** Driver for new public uploads (avatars). Empty = STORAGE_DRIVER. */
    STORAGE_PUBLIC_DRIVER: optionalString.pipe(z.enum(['local', 's3', 'cloudinary']).optional()),
    /** Local driver: directory for uploaded files (relative to the project root or absolute). */
    STORAGE_LOCAL_DIR: z.string().trim().min(1).default('storage/uploads'),
    S3_BUCKET: optionalString,
    /** AWS region, or "auto" for Cloudflare R2. */
    S3_REGION: optionalString,
    /** Custom endpoint for S3-compatible services (R2, MinIO, Spaces). Empty = AWS. */
    S3_ENDPOINT: optionalString.pipe(z.url().optional()),
    S3_ACCESS_KEY_ID: optionalString,
    S3_SECRET_ACCESS_KEY: optionalString,
    /** Use https://endpoint/bucket/key URLs (needed by MinIO). Default: virtual-hosted style. */
    S3_FORCE_PATH_STYLE: bool(false),
    /** Lifetime of pre-signed download URLs. */
    S3_SIGNED_URL_TTL: duration('5m'),
    CLOUDINARY_CLOUD_NAME: optionalString,
    CLOUDINARY_API_KEY: optionalString,
    CLOUDINARY_API_SECRET: optionalString,
    UPLOAD_MAX_FILE_SIZE_MB: int(10, 1, 100),
    UPLOAD_MAX_FILES: int(5, 1, 20),
    /** Allowed types (comma-separated). Only types the service can verify by content are accepted. */
    UPLOAD_ALLOWED_TYPES: mimeList.default([
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'application/pdf',
    ]),
    AVATAR_MAX_SIZE_MB: int(2, 1, 20),
    /** Uploads never attached to anything are deleted after this long. */
    FILE_ORPHAN_TTL: duration('24h'),

    // ── Background jobs ──
    /** inline: in-process (default, no setup) · pgboss: durable queue in PostgreSQL (uses DIRECT_URL). */
    JOBS_DRIVER: z.enum(['inline', 'pgboss']).default('inline'),
    JOBS_RETRY_LIMIT: int(3, 0, 20),
    /** First retry delay; doubles on each attempt. */
    JOBS_RETRY_DELAY: duration('30s'),
    /** Run scheduled maintenance (token + orphaned-file cleanup) in this process. */
    JOBS_SCHEDULER_ENABLED: bool(true),

    // ── API docs ──
    /** Serve Swagger UI at /api/docs. Defaults to false in production. */
    API_DOCS_ENABLED: optionalBool,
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
    const need = (key: keyof typeof env, when: string) => {
      if (!env[key])
        ctx.addIssue({ code: 'custom', path: [key], message: `required when ${when}` });
    };
    if (env.MAIL_DRIVER === 'smtp') need('SMTP_HOST', 'MAIL_DRIVER=smtp');
    const drivers = new Set([env.STORAGE_DRIVER, env.STORAGE_PUBLIC_DRIVER]);
    if (drivers.has('s3')) {
      for (const key of [
        'S3_BUCKET',
        'S3_REGION',
        'S3_ACCESS_KEY_ID',
        'S3_SECRET_ACCESS_KEY',
      ] as const) {
        need(key, 's3 storage is selected');
      }
    }
    if (drivers.has('cloudinary')) {
      for (const key of [
        'CLOUDINARY_CLOUD_NAME',
        'CLOUDINARY_API_KEY',
        'CLOUDINARY_API_SECRET',
      ] as const) {
        need(key, 'cloudinary storage is selected');
      }
    }
    if (env.NODE_ENV !== 'production') return;
    if (env.MAIL_DRIVER === 'mailpit') {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_DRIVER'],
        message: 'mailpit is for development only',
      });
    }
    if (env.MAIL_DRIVER === 'smtp') need('MAIL_FROM', 'MAIL_DRIVER=smtp in production');
    if (!secureCookies) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'must be true in production',
      });
    }
    // Production must never run with template/placeholder values.
    for (const key of [
      'JWT_ACCESS_SECRET',
      'DATABASE_URL',
      'DIRECT_URL',
      'SMTP_PASSWORD',
      'S3_SECRET_ACCESS_KEY',
      'CLOUDINARY_API_SECRET',
    ] as const) {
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
