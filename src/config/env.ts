import { z } from 'zod';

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

const postgresUrl = z
  .url()
  .refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgresql:// connection string');

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_NAME: z.string().trim().min(1),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    HOST: z.string().default('0.0.0.0'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    /** Public URL of the frontend; used in email links. */
    FRONTEND_URL: z.url(),

    /** Runtime connection (pooled on Neon). */
    DATABASE_URL: postgresUrl,
    /** CLI/migration connection (direct on Neon). Optional: falls back to DATABASE_URL. */
    DIRECT_URL: postgresUrl.optional(),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

    /** HMAC secret for access tokens. Generate with `npm run setup`. */
    JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
    JWT_ACCESS_TTL: z
      .string()
      .regex(/^\d+[smhd]$/, 'use a duration like 15m, 1h')
      .default('15m'),

    /** Feature flags (see docs/ENVIRONMENT.md). */
    AUTH_REGISTRATION_ENABLED: bool(true),
    AUTH_EMAIL_VERIFICATION_REQUIRED: bool(false),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    // Production must never run with template/placeholder values.
    for (const key of ['JWT_ACCESS_SECRET', 'DATABASE_URL', 'DIRECT_URL'] as const) {
      const value = env[key];
      if (value && PLACEHOLDER_PATTERN.test(value)) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'placeholder value in production' });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    // Never echo values: they may be secrets.
    throw new Error(
      `Invalid environment configuration:\n${problems}\nSee .env.example and docs/ENVIRONMENT.md.`,
    );
  }
  return result.data;
}
