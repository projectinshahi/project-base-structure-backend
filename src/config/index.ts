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
    inviteTtlMs: parseDuration(env.USER_INVITE_TOKEN_TTL),
    tokenRetentionMs: parseDuration(env.AUTH_TOKEN_RETENTION),
  },
  mail: {
    driver: env.MAIL_DRIVER,
    from: env.MAIL_FROM ?? `"${env.APP_NAME.replace(/"/g, '')}" <no-reply@localhost>`,
    replyTo: env.MAIL_REPLY_TO,
    smtp: {
      host: env.MAIL_DRIVER === 'mailpit' ? (env.SMTP_HOST ?? '127.0.0.1') : (env.SMTP_HOST ?? ''),
      port: env.SMTP_PORT ?? (env.MAIL_DRIVER === 'mailpit' ? 1025 : env.SMTP_SECURE ? 465 : 587),
      secure: env.SMTP_SECURE,
      user: env.SMTP_USER,
      password: env.SMTP_PASSWORD,
    },
    /** Branding shared by every email template. */
    brand: {
      appName: env.APP_NAME,
      frontendUrl: env.FRONTEND_URL.replace(/\/+$/, ''),
      color: env.MAIL_BRAND_COLOR,
      logoUrl: env.MAIL_LOGO_URL,
      supportEmail: env.MAIL_SUPPORT_EMAIL,
    },
  },
  storage: {
    driver: env.STORAGE_DRIVER,
    publicDriver: env.STORAGE_PUBLIC_DRIVER ?? env.STORAGE_DRIVER,
    localDir: env.STORAGE_LOCAL_DIR,
    s3: {
      bucket: env.S3_BUCKET ?? '',
      region: env.S3_REGION ?? '',
      endpoint: env.S3_ENDPOINT,
      accessKeyId: env.S3_ACCESS_KEY_ID ?? '',
      secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? '',
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      signedUrlTtlSeconds: Math.floor(parseDuration(env.S3_SIGNED_URL_TTL) / 1000),
    },
    cloudinary: {
      cloudName: env.CLOUDINARY_CLOUD_NAME ?? '',
      apiKey: env.CLOUDINARY_API_KEY ?? '',
      apiSecret: env.CLOUDINARY_API_SECRET ?? '',
    },
  },
  uploads: {
    maxFileSize: env.UPLOAD_MAX_FILE_SIZE_MB * 1024 * 1024,
    maxFiles: env.UPLOAD_MAX_FILES,
    allowedTypes: env.UPLOAD_ALLOWED_TYPES,
    avatarMaxSize: env.AVATAR_MAX_SIZE_MB * 1024 * 1024,
    orphanTtlMs: parseDuration(env.FILE_ORPHAN_TTL),
  },
  jobs: {
    driver: env.JOBS_DRIVER,
    retryLimit: env.JOBS_RETRY_LIMIT,
    retryDelayMs: parseDuration(env.JOBS_RETRY_DELAY),
    schedulerEnabled: env.JOBS_SCHEDULER_ENABLED,
    /** pg-boss needs a session connection: the DIRECT (non-pooled) URL on Neon. */
    databaseUrl: env.DIRECT_URL ?? env.DATABASE_URL,
  },
  docs: {
    enabled: env.API_DOCS_ENABLED ?? env.NODE_ENV !== 'production',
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
