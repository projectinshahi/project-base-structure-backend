import { parseEnv } from './env.js';

const env = parseEnv(process.env);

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
    frontendUrl: env.FRONTEND_URL,
    apiPrefix: '/api/v1',
  },
  log: {
    level: env.LOG_LEVEL,
    pretty: env.NODE_ENV === 'development',
  },
  database: {
    url: env.DATABASE_URL,
    poolMax: env.DATABASE_POOL_MAX,
  },
  auth: {
    accessSecret: env.JWT_ACCESS_SECRET,
    accessTtl: env.JWT_ACCESS_TTL,
  },
  features: {
    registration: env.AUTH_REGISTRATION_ENABLED,
    emailVerificationRequired: env.AUTH_EMAIL_VERIFICATION_REQUIRED,
  },
} as const;

export type AppConfig = typeof config;
