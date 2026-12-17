import { Router } from 'express';
import { z } from 'zod';
import { paginationMeta, sendOk, sendPaginated } from '../../core/http/api-response.js';
import { listQuery, queryBoolean } from '../../core/http/list-query.js';
import { idParams, ok, paginated } from '../../core/http/schemas.js';
import { requireAuth } from '../auth/auth.middleware.js';
import { route } from '../shared/route.js';
import * as notifications from './notifications.service.js';

const listNotificationsQuery = listQuery({
  sortable: ['createdAt'],
  defaultSort: '-createdAt',
  filters: {
    unread: queryBoolean.optional(),
    type: z.string().trim().min(1).max(100).optional(),
  },
});

export const notificationSchema = z
  .object({
    id: z.uuid(),
    type: z.string(),
    title: z.string(),
    body: z.string().nullable(),
    data: z.unknown().nullable(),
    readAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'Notification' });

type Row = Awaited<ReturnType<typeof notifications.markRead>>;
const toDto = (n: Row) => ({
  ...n,
  readAt: n.readAt?.toISOString() ?? null,
  createdAt: n.createdAt.toISOString(),
});

const TAGS = ['Notifications'];
export const notificationsRouter = Router();

route(notificationsRouter, {
  method: 'get',
  path: '/',
  summary: 'List my notifications',
  tags: TAGS,
  auth: 'bearer',
  request: { query: listNotificationsQuery },
  responses: {
    200: { description: 'A page of notifications', schema: paginated(notificationSchema) },
  },
  handle: async ({ query }, req, res) => {
    const { items, total } = await notifications.listNotifications(requireAuth(req).userId, query);
    sendPaginated(res, items.map(toDto), paginationMeta(query.page, query.pageSize, total));
  },
});

route(notificationsRouter, {
  method: 'get',
  path: '/unread-count',
  summary: 'Count my unread notifications',
  tags: TAGS,
  auth: 'bearer',
  responses: {
    200: { description: 'Unread count', schema: ok(z.object({ count: z.int().min(0) })) },
  },
  handle: async (_input, req, res) => {
    sendOk(res, { count: await notifications.unreadCount(requireAuth(req).userId) });
  },
});

route(notificationsRouter, {
  method: 'post',
  path: '/read-all',
  summary: 'Mark all my notifications as read',
  tags: TAGS,
  auth: 'bearer',
  responses: {
    200: {
      description: 'Number of notifications updated',
      schema: ok(z.object({ updated: z.int().min(0) })),
    },
  },
  handle: async (_input, req, res) => {
    sendOk(res, { updated: await notifications.markAllRead(requireAuth(req).userId) });
  },
});

route(notificationsRouter, {
  method: 'patch',
  path: '/:id/read',
  summary: 'Mark one of my notifications as read',
  tags: TAGS,
  auth: 'bearer',
  request: { params: idParams },
  responses: { 200: { description: 'The notification', schema: ok(notificationSchema) } },
  errors: [404],
  handle: async ({ params }, req, res) => {
    sendOk(res, toDto(await notifications.markRead(requireAuth(req).userId, params.id)));
  },
});
