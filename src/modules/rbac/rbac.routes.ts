import { Router } from 'express';
import { z } from 'zod';
import { sendCreated, sendNoContent, sendOk } from '../../core/http/api-response.js';
import { requestContext } from '../../core/http/request-context.js';
import { idParams, ok } from '../../core/http/schemas.js';
import { requireAuth } from '../auth/auth.middleware.js';
import { route } from '../shared/route.js';
import { ROLE_PERMISSIONS } from './rbac.permissions.js';
import * as rbac from './rbac.service.js';

export const permissionSchema = z
  .object({ id: z.uuid(), key: z.string(), description: z.string().nullable() })
  .meta({ id: 'Permission' });

export const roleSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    description: z.string().nullable(),
    isSystem: z.boolean().describe('System roles (admin, user) are read-only'),
    userCount: z.int(),
    permissions: z.array(z.string()),
  })
  .meta({ id: 'Role' });

const roleName = z
  .string()
  .trim()
  .regex(
    /^[a-z][a-z0-9-]{1,49}$/,
    '2–50 lowercase letters, digits or hyphens, starting with a letter',
  );
const description = z.string().trim().max(200).nullable().optional();
const permissionKeys = z.array(z.string().trim().min(1).max(100)).max(500);

const createRoleSchema = z.strictObject({
  name: roleName,
  description,
  permissions: permissionKeys,
});
const updateRoleSchema = z
  .strictObject({ name: roleName.optional(), description })
  .refine((v) => v.name !== undefined || v.description !== undefined, 'Nothing to update');
const setPermissionsSchema = z.strictObject({ permissions: permissionKeys });

const TAGS = ['Roles & permissions'];
const { keys } = ROLE_PERMISSIONS;
const roleResponse = { 200: { description: 'The role', schema: ok(roleSchema) } };
/** Mounted at the API root: serves /roles and /permissions. */
export const rbacRouter = Router();

route(rbacRouter, {
  method: 'get',
  path: '/roles',
  summary: 'List roles with their permissions',
  tags: TAGS,
  auth: 'bearer',
  permissions: [keys.read],
  responses: { 200: { description: 'All roles', schema: ok(z.array(roleSchema)) } },
  handle: async (_input, _req, res) => {
    sendOk(res, await rbac.listRoles());
  },
});

route(rbacRouter, {
  method: 'post',
  path: '/roles',
  summary: 'Create a custom role',
  description: 'Only permissions you hold can be granted. Duplicate names are rejected with 409.',
  tags: TAGS,
  auth: 'bearer',
  permissions: [keys.create],
  request: { body: createRoleSchema },
  responses: { 201: { description: 'The created role', schema: ok(roleSchema) } },
  errors: [409],
  handle: async ({ body }, req, res) => {
    sendCreated(res, await rbac.createRole(body, requireAuth(req), requestContext(req)));
  },
});

route(rbacRouter, {
  method: 'get',
  path: '/roles/:id',
  summary: 'Get a role',
  tags: TAGS,
  auth: 'bearer',
  permissions: [keys.read],
  request: { params: idParams },
  responses: roleResponse,
  errors: [404],
  handle: async ({ params }, _req, res) => {
    sendOk(res, await rbac.getRole(params.id));
  },
});

route(rbacRouter, {
  method: 'patch',
  path: '/roles/:id',
  summary: 'Rename a custom role or change its description',
  description:
    'System roles are read-only. You cannot change a role you hold, or one that has permissions you do not have.',
  tags: TAGS,
  auth: 'bearer',
  permissions: [keys.update],
  request: { params: idParams, body: updateRoleSchema },
  responses: roleResponse,
  errors: [404, 409],
  handle: async ({ params, body }, req, res) => {
    sendOk(res, await rbac.updateRole(params.id, body, requireAuth(req), requestContext(req)));
  },
});

route(rbacRouter, {
  method: 'put',
  path: '/roles/:id/permissions',
  summary: "Replace a custom role's permissions",
  description:
    'Takes effect on the next request of every user holding the role. Only permissions you hold can be granted.',
  tags: TAGS,
  auth: 'bearer',
  permissions: [keys.update],
  request: { params: idParams, body: setPermissionsSchema },
  responses: roleResponse,
  errors: [404],
  handle: async ({ params, body }, req, res) => {
    sendOk(
      res,
      await rbac.setRolePermissions(
        params.id,
        body.permissions,
        requireAuth(req),
        requestContext(req),
      ),
    );
  },
});

route(rbacRouter, {
  method: 'delete',
  path: '/roles/:id',
  summary: 'Delete a custom role',
  description: 'Only roles no user holds can be deleted (409 otherwise). System roles cannot.',
  tags: TAGS,
  auth: 'bearer',
  permissions: [keys.delete],
  request: { params: idParams },
  responses: { 204: { description: 'Deleted' } },
  errors: [404, 409],
  handle: async ({ params }, req, res) => {
    await rbac.deleteRole(params.id, requireAuth(req), requestContext(req));
    sendNoContent(res);
  },
});

route(rbacRouter, {
  method: 'get',
  path: '/permissions',
  summary: 'List every permission',
  tags: TAGS,
  auth: 'bearer',
  permissions: [keys.read],
  responses: { 200: { description: 'All permissions', schema: ok(z.array(permissionSchema)) } },
  handle: async (_input, _req, res) => {
    sendOk(res, await rbac.listPermissions());
  },
});
