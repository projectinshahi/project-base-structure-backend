import { z } from 'zod';

/**
 * Reusable list-endpoint query handling: pagination, search, sorting, date range and filters,
 * validated strictly (unknown query parameters → 400).
 *
 * @example
 *   const listUsersQuery = listQuery({
 *     sortable: ['name', 'email', 'createdAt'],
 *     defaultSort: '-createdAt',
 *     filters: { status: z.enum(['ACTIVE', 'INACTIVE']).optional(), verified: queryBoolean.optional() },
 *   });
 *   // GET /users?page=2&pageSize=20&q=ada&sort=-createdAt&createdFrom=2026-01-01&status=ACTIVE
 *   const { page, pageSize, q, sort, createdFrom, createdTo, status } = listUsersQuery.parse(req.query);
 *   prisma.user.findMany({
 *     where: { status, ...search(q, ['name', 'email']), createdAt: dateRange(createdFrom, createdTo) },
 *     orderBy: orderBy(sort), ...paging({ page, pageSize }),
 *   });
 */

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/** "true" / "false" query values → boolean. */
export const queryBoolean = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Accepts `?x=a,b` and `?x=a&x=b` → ['a', 'b'], each validated by `item`. */
export function queryList<T extends z.ZodType<unknown, string>>(item: T) {
  return z
    .union([z.string(), z.array(z.string())])
    .transform((v) => (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(item).max(50));
}

/** ISO date (2026-12-17) or date-time; a bare date as an upper bound means "end of that day". */
const isoDate = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);

export interface SortSpec<F extends string> {
  field: F;
  direction: 'asc' | 'desc';
}

export function listQuery<
  const F extends readonly [string, ...string[]],
  // eslint-disable-next-line @typescript-eslint/no-generated-empty-object-type -- "no extra filters"
  E extends z.ZodRawShape = Record<never, never>,
>(options: {
  sortable: F;
  defaultSort: F[number] | `-${F[number]}`;
  filters?: E;
  maxPageSize?: number;
}) {
  const sortValues = options.sortable.flatMap((f) => [f, `-${f}`]) as [string, ...string[]];
  return z
    .strictObject({
      page: z.coerce.number().int().min(1).max(100_000).default(1),
      pageSize: z.coerce
        .number()
        .int()
        .min(1)
        .max(options.maxPageSize ?? MAX_PAGE_SIZE)
        .default(DEFAULT_PAGE_SIZE),
      /** Free-text search. */
      q: z
        .string()
        .trim()
        .max(100)
        .optional()
        .transform((v) => v || undefined),
      /** Field name, prefixed with "-" for descending. */
      sort: z
        .enum(sortValues)
        .default(options.defaultSort)
        .transform((v): SortSpec<F[number]> =>
          v.startsWith('-')
            ? { field: v.slice(1), direction: 'desc' }
            : { field: v, direction: 'asc' },
        ),
      createdFrom: isoDate.optional().transform((v) => (v ? new Date(v) : undefined)),
      createdTo: isoDate
        .optional()
        .transform((v) => (v ? new Date(v.length === 10 ? `${v}T23:59:59.999Z` : v) : undefined)),
      ...(options.filters ?? ({} as E)),
    })
    .refine(
      (v) => {
        const { createdFrom, createdTo } = v as { createdFrom?: Date; createdTo?: Date };
        return !createdFrom || !createdTo || createdFrom <= createdTo;
      },
      { path: ['createdTo'], error: 'createdTo must not be before createdFrom' },
    );
}

/** Prisma `skip`/`take` for a page. */
export function paging({ page, pageSize }: { page: number; pageSize: number }) {
  return { skip: (page - 1) * pageSize, take: pageSize };
}

/** Prisma `orderBy` with a stable tie-breaker on `id` (UUID v7 = creation order). */
export function orderBy<F extends string>(sort: SortSpec<F>) {
  return [{ [sort.field]: sort.direction }, { id: sort.direction }] as Record<
    string,
    'asc' | 'desc'
  >[];
}

/** Case-insensitive "contains" search over several string columns (Prisma `where` fragment). */
export function search(q: string | undefined, fields: readonly string[]) {
  if (!q) return {};
  return { OR: fields.map((f) => ({ [f]: { contains: q, mode: 'insensitive' as const } })) };
}

/** Prisma date filter, or undefined when no bound is given. */
export function dateRange(from: Date | undefined, to: Date | undefined) {
  if (!from && !to) return undefined;
  return { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
}
