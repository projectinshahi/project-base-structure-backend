import { parseDuration } from '../core/utils/duration.js';
import { slugify } from '../core/utils/slug.js';
import { parseEnv } from './env.js';

const env = parseEnv(process.env);
const API_PREFIX = '/api/v1';
const appSlug = slugify(env.APP_NAME) || 'app';

/**
 * Centralized, typed application configuration.
 * Project-specific values come from the environment; nothing here is client-specific.
 */
export const config = {
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  app: {
    name: env.APP_NAME,
    host: env.HOST,
    port: env.PORT,
    frontendUrl: env.FRONTEND_URL.replace(/\/+$/, ''),
    apiPrefix: API_PREFIX,
  },
  log: {
    level: env.LOG_LEVEL,
    pretty: env.NODE_ENV === 'development',
  },
  database: {
    url: env.DATABASE_URL,
    poolMax: env.DATABASE_POOL_MAX,
  },
  http: {
    corsOrigins: env.CORS_ORIGINS ?? [new URL(env.FRONTEND_URL).origin],
    trustProxy: env.TRUST_PROXY,
    jsonBodyLimit: '1mb',
  },
  rateLimit: {
    windowMs: parseDuration(env.RATE_LIMIT_WINDOW),
    max: env.RATE_LIMIT_MAX,
    authMax: env.AUTH_RATE_LIMIT_MAX,
  },
  auth: {
    accessToken: {
      secret: env.JWT_ACCESS_SECRET,
      ttlMs: parseDuration(env.JWT_ACCESS_TTL),
      issuer: `${appSlug}-api`,
      audience: `${appSlug}-app`,
    },
    refreshToken: {
      ttlMs: parseDuration(env.REFRESH_TOKEN_TTL),
      sessionMaxAgeMs: parseDuration(env.SESSION_MAX_AGE),
      reuseGraceMs: parseDuration(env.REFRESH_TOKEN_REUSE_GRACE),
    },
    passwordResetTtlMs: parseDuration(env.PASSWORD_RESET_TOKEN_TTL),
    emailVerificationTtlMs: parseDuration(env.EMAIL_VERIFICATION_TOKEN_TTL),
    registrationEnabled: env.AUTH_REGISTRATION_ENABLED,
    emailVerification: env.AUTH_EMAIL_VERIFICATION,
    defaultRole: env.AUTH_DEFAULT_ROLE,
  },
  cookies: {
    refreshTokenName: 'refresh_token',
    /** The refresh cookie is only ever sent to the auth endpoints. */
    refreshTokenPath: `${API_PREFIX}/auth`,
    secure: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    sameSite: env.COOKIE_SAMESITE,
    domain: env.COOKIE_DOMAIN || undefined,
  },
} as const;

export type AppConfig = typeof config;
