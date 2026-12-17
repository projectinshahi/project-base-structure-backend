import { definePermissions } from '../module.types.js';

export const AUDIT_PERMISSIONS = definePermissions('audit', {
  read: { description: 'View activity and audit logs' },
});
