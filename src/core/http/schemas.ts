import { z } from 'zod';

/** Zod schemas for the standard envelopes (documentation + response-shape tests). */

export const paginationMetaSchema = z
  .object({
    page: z.int().min(1),
    pageSize: z.int().min(1),
    totalItems: z.int().min(0),
    totalPages: z.int().min(0),
  })
  .meta({ id: 'PaginationMeta' });

/** `{ success: true, data: <schema> }` */
export const ok = <T extends z.ZodType>(data: T) => z.object({ success: z.literal(true), data });

/** `{ success: true, data: <item>[], meta: PaginationMeta }` */
export const paginated = <T extends z.ZodType>(item: T) =>
  z.object({ success: z.literal(true), data: z.array(item), meta: paginationMetaSchema });

export const messageSchema = z.object({ message: z.string() }).meta({ id: 'Message' });

/** Path parameter `:id` as a UUID. */
export const idParams = z.strictObject({ id: z.uuid() });

export const isoDateTime = z.iso.datetime();
