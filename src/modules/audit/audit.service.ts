import type { Prisma } from '../../generated/prisma/client.js';
import { type DbClient, prisma } from '../../infrastructure/database/prisma.js';
import { logger } from '../../infrastructure/logger/logger.js';

/** Who/where a request came from — passed from controllers to services for auditing. */
export interface RequestContext {
  ip?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
}

export interface AuditEntry {
  /** Dotted verb, e.g. "auth.login", "category.updated". */
  action: string;
  actorId?: string | null;
  entityType?: string;
  entityId?: string;
  /** Context only — never secrets, tokens or passwords. */
  metadata?: Prisma.InputJsonValue;
  context?: RequestContext;
}

/**
 * Appends an audit record. Failures are logged and swallowed so auditing can never break the
 * business operation (pass `db` = a transaction client to make the record part of it).
 * Listing/searching audit logs is added in Phase 4.
 */
export async function recordAudit(entry: AuditEntry, db: DbClient = prisma): Promise<void> {
  try {
    await db.auditLog.create({
      data: {
        action: entry.action,
        actorId: entry.actorId ?? null,
        entityType: entry.entityType ?? null,
        entityId: entry.entityId ?? null,
        ...(entry.metadata === undefined ? {} : { metadata: entry.metadata }),
        ip: entry.context?.ip ?? null,
        userAgent: entry.context?.userAgent?.slice(0, 500) ?? null,
        requestId: entry.context?.requestId ?? null,
      },
    });
  } catch (err) {
    logger.error({ err, action: entry.action }, 'Failed to write audit log');
  }
}
