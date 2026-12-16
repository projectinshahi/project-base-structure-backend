import type { PermissionDefinition } from '../module.types.js';

export const CATEGORY_PERMISSIONS = [
  { key: 'categories:read', description: 'View categories', defaultRoles: ['user'] },
  { key: 'categories:create', description: 'Create categories' },
  { key: 'categories:update', description: 'Edit categories' },
  { key: 'categories:delete', description: 'Delete categories' },
] as const satisfies readonly PermissionDefinition[];
