import type { AppModule } from '../module.types.js';
import { ROLE_PERMISSIONS } from './rbac.permissions.js';

// Routes (GET /roles, GET /permissions) arrive in Phase 4.
export const rbacModule: AppModule = {
  name: 'roles',
  permissions: ROLE_PERMISSIONS.definitions,
};
