import { definePermissions } from '../module.types.js';

export const ROLE_PERMISSIONS = definePermissions('roles', {
  read: { description: 'View roles and their permissions' },
  create: { description: 'Create custom roles' },
  update: { description: 'Rename custom roles and assign their permissions' },
  delete: { description: 'Delete unassigned custom roles' },
});
