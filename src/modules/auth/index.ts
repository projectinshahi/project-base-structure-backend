import type { AppModule } from '../module.types.js';
import { authRouter } from './auth.routes.js';

/** Authentication: sessions, passwords, email verification. Mounted at /api/v1/auth. */
export const authModule: AppModule = {
  name: 'auth',
  router: authRouter,
};

export { authenticate, authorize, hasPermission, requireAuth } from './auth.middleware.js';
export type { AuthContext } from './auth.types.js';
