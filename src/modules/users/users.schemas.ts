import { z } from 'zod';
import { listQuery, queryBoolean } from '../../core/http/list-query.js';
import { emailSchema, newPasswordSchema } from '../auth/auth.schemas.js';

const nameSchema = z.string().trim().min(1, 'Name is required').max(100, 'Name is too long');
const statusSchema = z.enum(['ACTIVE', 'INACTIVE']);
const roleIdsSchema = z
  .array(z.uuid())
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length, {
    error: 'Duplicate role ids',
  });

export const listUsersQuery = listQuery({
  sortable: ['name', 'email', 'createdAt', 'lastLoginAt'],
  defaultSort: '-createdAt',
  filters: {
    status: statusSchema.optional(),
    /** Role name, e.g. "admin". */
    role: z.string().trim().min(1).max(50).optional(),
    verified: queryBoolean.optional(),
  },
});

export const createUserSchema = z.strictObject({
  name: nameSchema,
  email: emailSchema,
  /** Omit to email an invitation link that lets the user choose a password. */
  password: newPasswordSchema.optional(),
  /** Defaults to the default role (AUTH_DEFAULT_ROLE). Non-default roles need users:assign-roles. */
  roleIds: roleIdsSchema.optional(),
  status: statusSchema.default('ACTIVE'),
  /** Mark the email as verified (e.g. the administrator confirmed it). */
  emailVerified: z.boolean().default(false),
});

export const updateUserSchema = z
  .strictObject({ name: nameSchema.optional(), email: emailSchema.optional() })
  .refine((v) => v.name !== undefined || v.email !== undefined, { error: 'Nothing to update' });

export const updateStatusSchema = z.strictObject({ status: statusSchema });
export const setRolesSchema = z.strictObject({
  roleIds: roleIdsSchema.min(1, 'At least one role'),
});
export const updateProfileSchema = z.strictObject({ name: nameSchema });

export const userSchema = z
  .object({
    id: z.uuid(),
    email: z.string(),
    name: z.string(),
    status: statusSchema,
    emailVerified: z.boolean(),
    emailVerifiedAt: z.iso.datetime().nullable(),
    lastLoginAt: z.iso.datetime().nullable(),
    avatarUrl: z.string().nullable(),
    roles: z.array(z.object({ id: z.uuid(), name: z.string() })),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'User', description: 'A user as seen by administrators' });

export type ListUsersQuery = z.output<typeof listUsersQuery>;
export type CreateUserInput = z.output<typeof createUserSchema>;
export type UpdateUserInput = z.output<typeof updateUserSchema>;
