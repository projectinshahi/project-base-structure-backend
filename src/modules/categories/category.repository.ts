import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../infrastructure/database/prisma.js';

/** Database access only. Business rules live in category.service.ts. */

const select = {
  id: true,
  name: true,
  slug: true,
  description: true,
  isActive: true,
  createdBy: { select: { id: true, name: true } },
  createdAt: true,
  updatedAt: true,
} as const;

export type CategoryRow = Prisma.CategoryGetPayload<{ select: typeof select }>;

export async function listCategories(
  where: Prisma.CategoryWhereInput,
  page: { orderBy: Prisma.CategoryOrderByWithRelationInput[]; skip: number; take: number },
) {
  const [items, total] = await Promise.all([
    prisma.category.findMany({ where, select, ...page }),
    prisma.category.count({ where }),
  ]);
  return { items, total };
}

export function findCategory(id: string): Promise<CategoryRow | null> {
  return prisma.category.findUnique({ where: { id }, select });
}

export async function createCategory(
  data: Prisma.CategoryUncheckedCreateInput,
): Promise<CategoryRow> {
  return prisma.category.create({ data, select });
}

/** Throws Prisma P2025 (→ 404) when the category does not exist. */
export async function updateCategory(
  id: string,
  data: Prisma.CategoryUncheckedUpdateInput,
): Promise<CategoryRow> {
  return prisma.category.update({ where: { id }, data, select });
}

export async function deleteCategory(id: string): Promise<CategoryRow> {
  return prisma.category.delete({ where: { id }, select });
}
