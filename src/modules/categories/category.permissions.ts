import { definePermissions } from '../module.types.js';

export const CATEGORY_PERMISSIONS = definePermissions('categories', {
  read: { description: 'View categories', defaultRoles: ['user'] },
  create: { description: 'Create categories' },
  update: { description: 'Edit categories' },
  delete: { description: 'Delete categories' },
});
