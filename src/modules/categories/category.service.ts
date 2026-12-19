import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import { AppError } from '../../core/http/app-error.js';
import { dateRange, orderBy, paging, search } from '../../core/http/list-query.js';
import { slugify } from '../../core/utils/slug.js';
import { recordAudit, type RequestContext } from '../audit/audit.service.js';
import * as repo from './category.repository.js';
import type {
  CreateCategoryInput,
  ListCategoriesQuery,
  UpdateCategoryInput,
} from './category.schemas.js';

/** Business rules. Knows nothing about Express; throws AppError for every expected failure. */

function toDto(row: repo.CategoryRow) {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The database's unique index decides (no check-then-insert race); this names the form field. */
function slugConflict(err: unknown, field: 'name' | 'slug'): never {
  if (err instanceof PrismaClientKnownRequestError && err.code === 'P2002') {
    const message =
      field === 'name'
        ? 'A category with this name already exists'
        : 'Another category already uses this slug';
    throw AppError.conflict(message, [{ field, message }]);
  }
  throw err;
}

export async function listCategories(query: ListCategoriesQuery) {
  const { items, total } = await repo.listCategories(
    {
      isActive: query.isActive,
      createdAt: dateRange(query.createdFrom, query.createdTo),
      ...search(query.q, ['name', 'slug', 'description']),
    },
    { orderBy: orderBy(query.sort), ...paging(query) },
  );
  return { items: items.map(toDto), total };
}

export async function getCategory(id: string) {
  const row = await repo.findCategory(id);
  if (!row) throw AppError.notFound('Category');
  return toDto(row);
}

export async function createCategory(
  input: CreateCategoryInput,
  actorId: string,
  ctx: RequestContext,
) {
  const slug = input.slug ?? slugify(input.name);
  if (!slug) {
    // e.g. a name written only in non-Latin script
    throw AppError.validation([
      { field: 'slug', message: 'Enter a slug: none can be derived from this name' },
    ]);
  }
  const row = await repo
    .createCategory({ ...input, slug, createdById: actorId, updatedById: actorId })
    .catch((err: unknown) => slugConflict(err, input.slug ? 'slug' : 'name'));
  await recordAudit({
    action: 'category.created',
    actorId,
    entityType: 'category',
    entityId: row.id,
    metadata: { name: row.name, slug: row.slug },
    context: ctx,
  });
  return toDto(row);
}

export async function updateCategory(
  id: string,
  input: UpdateCategoryInput,
  actorId: string,
  ctx: RequestContext,
) {
  await getCategory(id); // 404 before any write
  const row = await repo
    .updateCategory(id, { ...input, updatedById: actorId })
    .catch((err: unknown) => slugConflict(err, 'slug'));
  await recordAudit({
    action: 'category.updated',
    actorId,
    entityType: 'category',
    entityId: id,
    metadata: { name: row.name, fields: Object.keys(input) },
    context: ctx,
  });
  return toDto(row);
}

export async function deleteCategory(id: string, actorId: string, ctx: RequestContext) {
  await getCategory(id);
  const row = await repo.deleteCategory(id);
  await recordAudit({
    action: 'category.deleted',
    actorId,
    entityType: 'category',
    entityId: id,
    metadata: { name: row.name, slug: row.slug },
    context: ctx,
  });
}
