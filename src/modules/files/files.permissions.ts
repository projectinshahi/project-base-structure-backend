import { definePermissions } from '../module.types.js';

export const FILE_PERMISSIONS = definePermissions('files', {
  upload: { description: 'Upload files and manage own files', defaultRoles: ['user'] },
  manage: { description: "View, replace and delete every user's files" },
});
