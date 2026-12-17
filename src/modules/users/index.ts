import type { AppModule } from '../module.types.js';
import { USER_PERMISSIONS } from './users.permissions.js';

// Routes (admin user management) arrive in Phase 4.
export const usersModule: AppModule = {
  name: 'users',
  permissions: USER_PERMISSIONS.definitions,
};
