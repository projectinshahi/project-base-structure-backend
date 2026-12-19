import type { RequestContext } from '../../core/http/request-context.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { type DbClient, prisma } from '../../infrastructure/database/prisma.js';
import { logger } from '../../infrastructure/logger/logger.js';

export type { RequestContext };

const SENSITIVE_KEY =
  /pass(word)?|token|secret|authorization|cookie|api_?key|signature|credential/i;
const MAX_DEPTH = 6;

/**
 * Defense in depth: even if a caller passes a secret in `metadata`, it is never stored.
 * Keys that look sensitive are replaced with "[REDACTED]" at any depth; overly deep values are cut.
 */
export function sanitizeMetadata(value: unknown, depth = 0): Prisma.InputJsonValue | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.map((v) => sanitizeMetadata(v, depth + 1));
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SENSITIVE_KEY.test(k) ? '[REDACTED]' : sanitizeMetadata(v, depth + 1),
      ]),
    );
  }
  return null; // functions, symbols, bigint: not auditable
}

export interface AuditEntry {
  /** Dotted verb, e.g. "auth.login", "category.updated". */
  action: string;
  actorId?: string | null;
  entityType?: string;
  entityId?: string;
  /** Context only. Sensitive-looking keys are redacted automatically (see sanitizeMetadata). */
  metadata?: Record<string, unknown>;
  context?: RequestContext;
}

/**
 * Appends an audit record. Failures are logged and swallowed so auditing can never break the
 * business operation. Pass `db` = a transaction client to make the record part of it: then a
 * failure rolls the whole transaction back, because PostgreSQL has already aborted it.
 */
export async function recordAudit(entry: AuditEntry, db: DbClient = prisma): Promise<void> {
  try {
    await db.auditLog.create({
      data: {
        action: entry.action,
        actorId: entry.actorId ?? null,
        entityType: entry.entityType ?? null,
        entityId: entry.entityId ?? null,
        ...(entry.metadata === undefined
          ? {}
          : { metadata: sanitizeMetadata(entry.metadata) ?? undefined }),
        ip: entry.context?.ip ?? null,
        userAgent: entry.context?.userAgent?.slice(0, 500) ?? null,
        requestId: entry.context?.requestId ?? null,
      },
    });
  } catch (err) {
    if (db !== prisma) throw err;
    logger.error({ err, action: entry.action }, 'Failed to write audit log');
  }
}
