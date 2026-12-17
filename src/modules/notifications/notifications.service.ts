import type { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../core/http/app-error.js';
import { dateRange, orderBy, paging, type SortSpec } from '../../core/http/list-query.js';
import { type DbClient, prisma } from '../../infrastructure/database/prisma.js';
import { logger } from '../../infrastructure/logger/logger.js';
import { queueMail } from '../../infrastructure/mail/mail.service.js';
import { notificationEmail } from '../../infrastructure/mail/templates.js';

/**
 * In-app notifications (+ optional email copy). Every read/write is scoped to the recipient:
 * another user's notification id behaves exactly like an unknown id (404).
 *
 * @example
 *   await notify(userId, {
 *     type: 'invoice.approved', title: 'Invoice #42 approved',
 *     data: { invoiceId }, email: { link: `/invoices/${invoiceId}` },
 *   });
 */

export interface NotificationInput {
  /** Application-defined, e.g. "account.roles_changed". */
  type: string;
  title: string;
  body?: string;
  /** Small JSON payload for the frontend (ids, links). Never secrets. */
  data?: Prisma.InputJsonValue;
  /** Also send an email (true, or a frontend path to link to). */
  email?: boolean | { link?: string };
}

const select = {
  id: true,
  type: true,
  title: true,
  body: true,
  data: true,
  readAt: true,
  createdAt: true,
} as const;

export async function notify(userId: string, input: NotificationInput, db: DbClient = prisma) {
  const { email, ...data } = input;
  const created = await db.notification.create({ data: { userId, ...data }, select });
  if (email) {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true },
    });
    if (user) {
      const link = typeof email === 'object' ? email.link : undefined;
      queueMail(notificationEmail(user, input.title, input.body, link)).catch((err: unknown) => {
        logger.error({ err, type: input.type }, 'Failed to queue notification email');
      });
    }
  }
  return created;
}

export interface ListNotificationsQuery {
  page: number;
  pageSize: number;
  sort: SortSpec<'createdAt'>;
  unread?: boolean | undefined;
  type?: string | undefined;
  createdFrom?: Date | undefined;
  createdTo?: Date | undefined;
}

export async function listNotifications(userId: string, query: ListNotificationsQuery) {
  const where: Prisma.NotificationWhereInput = {
    userId,
    type: query.type,
    createdAt: dateRange(query.createdFrom, query.createdTo),
    ...(query.unread === undefined ? {} : { readAt: query.unread ? null : { not: null } }),
  };
  const [items, total] = await Promise.all([
    prisma.notification.findMany({ where, select, orderBy: orderBy(query.sort), ...paging(query) }),
    prisma.notification.count({ where }),
  ]);
  return { items, total };
}

export function unreadCount(userId: string) {
  return prisma.notification.count({ where: { userId, readAt: null } });
}

export async function markRead(userId: string, id: string) {
  // Scoped by recipient: someone else's id matches nothing → 404.
  await prisma.notification.updateMany({
    where: { id, userId, readAt: null },
    data: { readAt: new Date() },
  });
  const row = await prisma.notification.findFirst({ where: { id, userId }, select });
  if (!row) throw AppError.notFound('Notification');
  return row;
}

export async function markAllRead(userId: string) {
  const { count } = await prisma.notification.updateMany({
    where: { userId, readAt: null },
    data: { readAt: new Date() },
  });
  return count;
}
