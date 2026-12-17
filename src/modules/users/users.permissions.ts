import { definePermissions } from '../module.types.js';

export const USER_PERMISSIONS = definePermissions('users', {
  read: { description: 'View users' },
  create: { description: 'Create users' },
  update: { description: 'Edit user details' },
  'update-status': { description: 'Activate or deactivate users' },
  'assign-roles': { description: 'Assign roles to users' },
  'reset-password': { description: 'Send password reset links to users' },
});
