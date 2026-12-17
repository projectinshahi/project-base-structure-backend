import { config } from '../../config/index.js';
import { defineSchedule } from '../../infrastructure/jobs/jobs.js';
import { logger } from '../../infrastructure/logger/logger.js';
import type { AppModule } from '../module.types.js';
import { deleteStaleTokens } from './auth.repository.js';
import { authRouter } from './auth.routes.js';

/** Authentication: sessions, passwords, email verification. Mounted at /api/v1/auth. */
export const authModule: AppModule = {
  name: 'auth',
  router: authRouter,
};

/** Removes tokens that expired / were revoked or used more than AUTH_TOKEN_RETENTION ago. */
defineSchedule('auth.token-cleanup', { cron: '23 * * * *', intervalMs: 60 * 60_000 }, async () => {
  const removed = await deleteStaleTokens(new Date(Date.now() - config.auth.tokenRetentionMs));
  if (removed.refreshTokens || removed.verificationTokens) logger.info(removed, 'Token cleanup');
});

export { authenticate, authorize, hasPermission, requireAuth } from './auth.middleware.js';
export type { AuthContext } from './auth.types.js';
