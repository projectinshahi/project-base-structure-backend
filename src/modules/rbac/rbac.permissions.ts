import type { PermissionDefinition } from '../module.types.js';

export const RBAC_PERMISSIONS = [
  { key: 'roles:read', description: 'View roles and their permissions' },
] as const satisfies readonly PermissionDefinition[];
