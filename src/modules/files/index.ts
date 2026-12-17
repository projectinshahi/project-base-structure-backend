import { defineSchedule } from '../../infrastructure/jobs/jobs.js';
import { logger } from '../../infrastructure/logger/logger.js';
import type { AppModule } from '../module.types.js';
import { FILE_PERMISSIONS } from './files.permissions.js';
import { filesRouter } from './files.routes.js';
import { cleanupFiles } from './files.service.js';

/** Uploads, downloads and file lifecycle. Mounted at /api/v1/files. */
export const filesModule: AppModule = {
  name: 'files',
  router: filesRouter,
  permissions: FILE_PERMISSIONS.definitions,
};

defineSchedule('files.cleanup', { cron: '7 * * * *', intervalMs: 60 * 60_000 }, async () => {
  const result = await cleanupFiles();
  if (result.orphaned || result.purged || result.failed) logger.info(result, 'File cleanup');
});

export {
  attachFile,
  avatarRules,
  defaultRules,
  detachFile,
  discardFile,
  storeFile,
  type UploadRules,
} from './files.service.js';
