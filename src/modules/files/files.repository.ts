import type { Prisma } from '../../generated/prisma/client.js';
import { type DbClient, prisma } from '../../infrastructure/database/prisma.js';
import { withTransaction } from '../../infrastructure/database/transaction.js';

/** Database access for file metadata. Rows with `deletedAt` set are invisible to the API. */

export const fileSelect = {
  id: true,
  ownerId: true,
  driver: true,
  key: true,
  originalName: true,
  mimeType: true,
  size: true,
  isPublic: true,
  attachedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type FileRow = Prisma.FileGetPayload<{ select: typeof fileSelect }>;

export async function createFile(
  data: Prisma.FileUncheckedCreateInput,
  db: DbClient = prisma,
): Promise<FileRow> {
  return db.file.create({ data, select: fileSelect });
}

export function findFile(id: string) {
  return prisma.file.findFirst({ where: { id, deletedAt: null }, select: fileSelect });
}

export async function listFiles(
  where: Prisma.FileWhereInput,
  page: { orderBy: Prisma.FileOrderByWithRelationInput[]; skip: number; take: number },
) {
  const scoped = { ...where, deletedAt: null };
  const [items, total] = await Promise.all([
    prisma.file.findMany({ where: scoped, select: fileSelect, ...page }),
    prisma.file.count({ where: scoped }),
  ]);
  return { items, total };
}

export function updateFile(id: string, data: Prisma.FileUncheckedUpdateInput) {
  return prisma.file.update({ where: { id }, data, select: fileSelect });
}

/** Hides the file immediately (and unlinks it as an avatar); storage deletion follows. */
export function markDeleted(id: string, now: Date) {
  return withTransaction(async (tx) => {
    await tx.user.updateMany({ where: { avatarFileId: id }, data: { avatarFileId: null } });
    await tx.file.update({ where: { id }, data: { deletedAt: now }, select: { id: true } });
  });
}

export function deleteRow(id: string) {
  return prisma.file.deleteMany({ where: { id } });
}

/** Marks unattached uploads older than `cutoff` for deletion. */
export async function markOrphans(cutoff: Date, now: Date) {
  const { count } = await prisma.file.updateMany({
    where: { attachedAt: null, deletedAt: null, createdAt: { lt: cutoff } },
    data: { deletedAt: now },
  });
  return count;
}

export function findPendingDeletion(drivers: string[], take: number) {
  return prisma.file.findMany({
    where: { driver: { in: drivers }, deletedAt: { not: null } },
    select: fileSelect,
    orderBy: { deletedAt: 'asc' },
    take,
  });
}

/** Marks a file as attached, only if it belongs to `ownerId` (cannot claim others' uploads). */
export async function attach(id: string, ownerId: string, db: DbClient = prisma) {
  const { count } = await db.file.updateMany({
    where: { id, ownerId, deletedAt: null },
    data: { attachedAt: new Date() },
  });
  return count === 1;
}

export async function detach(id: string, db: DbClient = prisma) {
  await db.file.updateMany({ where: { id }, data: { attachedAt: null } });
}
