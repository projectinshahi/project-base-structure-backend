import type { AppModule } from '../module.types.js';
import { USERS_PERMISSIONS } from './users.permissions.js';

// Routes (admin user management) arrive in Phase 4.
export const usersModule: AppModule = {
  name: 'users',
  permissions: USERS_PERMISSIONS,
};
