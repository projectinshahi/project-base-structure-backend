import type { AppModule } from '../module.types.js';
import { RBAC_PERMISSIONS } from './rbac.permissions.js';

// Routes (GET /roles, GET /permissions) arrive in Phase 4.
export const rbacModule: AppModule = {
  name: 'roles',
  permissions: RBAC_PERMISSIONS,
};
