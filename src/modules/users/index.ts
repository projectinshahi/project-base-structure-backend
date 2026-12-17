import type { AppModule } from '../module.types.js';
import { USER_PERMISSIONS } from './users.permissions.js';
import { usersRouter } from './users.routes.js';

/** User administration (/users) and the signed-in user's profile (/users/me). */
export const usersModule: AppModule = {
  name: 'users',
  router: usersRouter,
  permissions: USER_PERMISSIONS.definitions,
};
