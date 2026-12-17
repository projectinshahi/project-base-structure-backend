import { Router } from 'express';
import { z } from 'zod';
import { sendOk } from '../../core/http/api-response.js';
import { AppError } from '../../core/http/app-error.js';
import { idParams, ok } from '../../core/http/schemas.js';
import { prisma } from '../../infrastructure/database/prisma.js';
import { route } from '../shared/route.js';
import { ROLE_PERMISSIONS } from './rbac.permissions.js';

export const permissionSchema = z
  .object({ id: z.uuid(), key: z.string(), description: z.string().nullable() })
  .meta({ id: 'Permission' });

export const roleSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    description: z.string().nullable(),
    isSystem: z.boolean(),
    userCount: z.int(),
    permissions: z.array(z.string()),
  })
  .meta({ id: 'Role' });

const roleSelect = {
  id: true,
  name: true,
  description: true,
  isSystem: true,
  _count: { select: { users: true } },
  permissions: { select: { permission: { select: { key: true } } } },
} as const;

type RoleRow = Awaited<ReturnType<typeof findRoles>>[number];
const findRoles = (id?: string) =>
  prisma.role.findMany({ where: { id }, select: roleSelect, orderBy: { name: 'asc' } });

const toRoleDto = ({ _count, permissions, ...role }: RoleRow) => ({
  ...role,
  userCount: _count.users,
  permissions: permissions.map((p) => p.permission.key).sort(),
});

const TAGS = ['Roles & permissions'];
const read = [ROLE_PERMISSIONS.keys.read];
/** Mounted at the API root: serves /roles and /permissions. */
export const rbacRouter = Router();

route(rbacRouter, {
  method: 'get',
  path: '/roles',
  summary: 'List roles with their permissions',
  tags: TAGS,
  auth: 'bearer',
  permissions: read,
  responses: { 200: { description: 'All roles', schema: ok(z.array(roleSchema)) } },
  handle: async (_input, _req, res) => {
    sendOk(res, (await findRoles()).map(toRoleDto));
  },
});

route(rbacRouter, {
  method: 'get',
  path: '/roles/:id',
  summary: 'Get a role',
  tags: TAGS,
  auth: 'bearer',
  permissions: read,
  request: { params: idParams },
  responses: { 200: { description: 'The role', schema: ok(roleSchema) } },
  errors: [404],
  handle: async ({ params }, _req, res) => {
    const [role] = await findRoles(params.id);
    if (!role) throw AppError.notFound('Role');
    sendOk(res, toRoleDto(role));
  },
});

route(rbacRouter, {
  method: 'get',
  path: '/permissions',
  summary: 'List every permission',
  tags: TAGS,
  auth: 'bearer',
  permissions: read,
  responses: { 200: { description: 'All permissions', schema: ok(z.array(permissionSchema)) } },
  handle: async (_input, _req, res) => {
    sendOk(
      res,
      await prisma.permission.findMany({
        select: { id: true, key: true, description: true },
        orderBy: { key: 'asc' },
      }),
    );
  },
});
