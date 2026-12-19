import { z } from 'zod';
import { listQuery, queryBoolean } from '../../core/http/list-query.js';

/** Request and response schemas. They validate requests AND generate the OpenAPI document. */

const name = z.string().trim().min(1, 'Name is required').max(100, 'Name is too long');
const slug = z
  .string()
  .trim()
  .max(100, 'Slug is too long')
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, digits and single hyphens');
const description = z
  .string()
  .trim()
  .max(500, 'Description is too long')
  .nullable()
  .transform((v) => v || null);

export const listCategoriesQuery = listQuery({
  sortable: ['name', 'createdAt', 'updatedAt'],
  defaultSort: 'name',
  filters: { isActive: queryBoolean.optional() },
});

export const createCategorySchema = z.strictObject({
  name,
  /** Omit to derive it from the name. */
  slug: slug.optional(),
  description: description.optional(),
  isActive: z.boolean().default(true),
});

export const updateCategorySchema = z
  .strictObject({
    name: name.optional(),
    /** Renaming keeps the slug (links stay valid) unless a new one is sent. */
    slug: slug.optional(),
    description: description.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { error: 'Nothing to update' });

export const categorySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    description: z.string().nullable(),
    isActive: z.boolean(),
    createdBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Category' });

export type ListCategoriesQuery = z.output<typeof listCategoriesQuery>;
export type CreateCategoryInput = z.output<typeof createCategorySchema>;
export type UpdateCategoryInput = z.output<typeof updateCategorySchema>;
