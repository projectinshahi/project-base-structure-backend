import type { PermissionDefinition } from '../module.types.js';

export const USERS_PERMISSIONS = [
  { key: 'users:read', description: 'View users' },
  { key: 'users:create', description: 'Create users' },
  { key: 'users:update', description: 'Edit user details' },
  { key: 'users:update-status', description: 'Activate or deactivate users' },
  { key: 'users:assign-roles', description: 'Assign roles to users' },
  { key: 'users:reset-password', description: 'Send password reset links to users' },
] as const satisfies readonly PermissionDefinition[];
