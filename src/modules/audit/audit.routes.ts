import { Router } from 'express';
import { z } from 'zod';
import { paginationMeta, sendPaginated } from '../../core/http/api-response.js';
import { dateRange, listQuery, orderBy, paging, search } from '../../core/http/list-query.js';
import { paginated } from '../../core/http/schemas.js';
import { prisma } from '../../infrastructure/database/prisma.js';
import { route } from '../shared/route.js';
import { AUDIT_PERMISSIONS } from './audit.permissions.js';

export const auditLogQuery = listQuery({
  sortable: ['createdAt', 'action'],
  defaultSort: '-createdAt',
  filters: {
    actorId: z.uuid().optional(),
    /** Exact action, or a prefix ending in "." (e.g. "auth." for every auth event). */
    action: z.string().trim().min(1).max(100).optional(),
    entityType: z.string().trim().min(1).max(50).optional(),
    entityId: z.string().trim().min(1).max(100).optional(),
  },
});

export const auditLogSchema = z
  .object({
    id: z.uuid(),
    action: z.string(),
    actor: z.object({ id: z.uuid(), name: z.string(), email: z.string() }).nullable(),
    entityType: z.string().nullable(),
    entityId: z.string().nullable(),
    metadata: z.unknown().nullable(),
    ip: z.string().nullable(),
    userAgent: z.string().nullable(),
    requestId: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'AuditLog' });

export const auditRouter = Router();

route(auditRouter, {
  method: 'get',
  path: '/',
  summary: 'List activity and audit log entries',
  tags: ['Audit logs'],
  auth: 'bearer',
  permissions: [AUDIT_PERMISSIONS.keys.read],
  request: { query: auditLogQuery },
  responses: { 200: { description: 'A page of audit entries', schema: paginated(auditLogSchema) } },
  handle: async ({ query }, _req, res) => {
    const { action } = query;
    const where = {
      actorId: query.actorId,
      action: action?.endsWith('.') ? { startsWith: action } : action,
      entityType: query.entityType,
      entityId: query.entityId,
      createdAt: dateRange(query.createdFrom, query.createdTo),
      ...search(query.q, ['action', 'entityType', 'entityId']),
    };
    const [rows, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: orderBy(query.sort),
        ...paging(query),
        include: { actor: { select: { id: true, name: true, email: true } } },
      }),
      prisma.auditLog.count({ where }),
    ]);
    const items = rows.map(({ actorId: _actorId, createdAt, ...row }) => ({
      ...row,
      createdAt: createdAt.toISOString(),
    }));
    sendPaginated(res, items, paginationMeta(query.page, query.pageSize, total));
  },
});
