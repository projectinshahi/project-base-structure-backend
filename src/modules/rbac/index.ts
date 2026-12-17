import type { AppModule } from '../module.types.js';
import { ROLE_PERMISSIONS } from './rbac.permissions.js';
import { rbacRouter } from './rbac.routes.js';

/** Roles & permissions (read-only API; roles are assigned through /users/:id/roles). */
export const rbacModule: AppModule = {
  name: 'roles',
  path: '',
  router: rbacRouter,
  permissions: ROLE_PERMISSIONS.definitions,
};
