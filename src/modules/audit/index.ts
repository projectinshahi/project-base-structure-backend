import type { AppModule } from '../module.types.js';
import { AUDIT_PERMISSIONS } from './audit.permissions.js';
import { auditRouter } from './audit.routes.js';

/** Activity & audit trail. Write with `recordAudit`; read at GET /api/v1/audit-logs. */
export const auditModule: AppModule = {
  name: 'audit',
  path: 'audit-logs',
  router: auditRouter,
  permissions: AUDIT_PERMISSIONS.definitions,
};

export { recordAudit, type RequestContext } from './audit.service.js';
