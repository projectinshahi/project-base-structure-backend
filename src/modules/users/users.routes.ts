import { Router } from 'express';
import { config } from '../../config/index.js';
import {
  paginationMeta,
  sendCreated,
  sendOk,
  sendPaginated,
} from '../../core/http/api-response.js';
import { AppError } from '../../core/http/app-error.js';
import { idParams, messageSchema, ok, paginated } from '../../core/http/schemas.js';
import { requestContext } from '../../core/http/request-context.js';
import { requireAuth } from '../auth/auth.middleware.js';
import { currentUserSchema } from '../auth/auth.schemas.js';
import { acceptUploads, uploadedFiles } from '../files/upload.middleware.js';
import { route } from '../shared/route.js';
import { USER_PERMISSIONS } from './users.permissions.js';
import {
  createUserSchema,
  listUsersQuery,
  setRolesSchema,
  updateProfileSchema,
  updateStatusSchema,
  updateUserSchema,
  userSchema,
} from './users.schemas.js';
import * as users from './users.service.js';

const P = USER_PERMISSIONS.keys;
const ADMIN = ['Users'];
const PROFILE = ['Profile'];
export const usersRouter = Router();

// ───────────── own profile (registered before "/:id") ─────────────

route(usersRouter, {
  method: 'patch',
  path: '/me',
  summary: 'Update my profile',
  tags: PROFILE,
  auth: 'bearer',
  request: { body: updateProfileSchema },
  responses: { 200: { description: 'The current user', schema: ok(currentUserSchema) } },
  handle: async ({ body }, req, res) => {
    sendOk(res, await users.updateProfile(requireAuth(req), body.name, requestContext(req)));
  },
});

route(usersRouter, {
  method: 'put',
  path: '/me/avatar',
  summary: 'Upload or replace my avatar',
  description:
    'multipart/form-data with one `file` part: JPEG, PNG, WebP or GIF up to AVATAR_MAX_SIZE_MB.',
  tags: PROFILE,
  auth: 'bearer',
  multipart: { files: { file: 'single' } },
  middleware: acceptUploads({
    field: 'file',
    maxFiles: 1,
    maxFileSize: config.uploads.avatarMaxSize,
  }),
  responses: { 200: { description: 'The current user', schema: ok(currentUserSchema) } },
  errors: [413, 415],
  handle: async (_input, req, res) => {
    const [file] = uploadedFiles(req.files);
    if (!file) throw AppError.validation([{ field: 'file', message: 'No file uploaded' }]);
    sendOk(res, await users.setAvatar(requireAuth(req), file, requestContext(req)));
  },
});

route(usersRouter, {
  method: 'delete',
  path: '/me/avatar',
  summary: 'Remove my avatar',
  tags: PROFILE,
  auth: 'bearer',
  responses: { 200: { description: 'The current user', schema: ok(currentUserSchema) } },
  handle: async (_input, req, res) => {
    sendOk(res, await users.removeAvatar(requireAuth(req), requestContext(req)));
  },
});

// ───────────── administration ─────────────

route(usersRouter, {
  method: 'get',
  path: '/',
  summary: 'List users',
  tags: ADMIN,
  auth: 'bearer',
  permissions: [P.read],
  request: { query: listUsersQuery },
  responses: { 200: { description: 'A page of users', schema: paginated(userSchema) } },
  handle: async ({ query }, _req, res) => {
    const { items, total } = await users.listUsers(query);
    sendPaginated(res, items, paginationMeta(query.page, query.pageSize, total));
  },
});

route(usersRouter, {
  method: 'post',
  path: '/',
  summary: 'Create a user',
  description:
    'Without `password` the user receives an invitation email to choose one ' +
    '(link valid for USER_INVITE_TOKEN_TTL). `roleIds` requires users:assign-roles and may only ' +
    'contain roles whose permissions you hold.',
  tags: ADMIN,
  auth: 'bearer',
  permissions: [P.create],
  request: { body: createUserSchema },
  responses: { 201: { description: 'The created user', schema: ok(userSchema) } },
  errors: [409],
  handle: async ({ body }, req, res) => {
    sendCreated(res, await users.createUser(body, requireAuth(req), requestContext(req)));
  },
});

route(usersRouter, {
  method: 'get',
  path: '/:id',
  summary: 'Get a user',
  tags: ADMIN,
  auth: 'bearer',
  permissions: [P.read],
  request: { params: idParams },
  responses: { 200: { description: 'The user', schema: ok(userSchema) } },
  errors: [404],
  handle: async ({ params }, _req, res) => {
    sendOk(res, await users.getUser(params.id));
  },
});

route(usersRouter, {
  method: 'patch',
  path: '/:id',
  summary: 'Update a user',
  description: 'Changing the email marks it unverified.',
  tags: ADMIN,
  auth: 'bearer',
  permissions: [P.update],
  request: { params: idParams, body: updateUserSchema },
  responses: { 200: { description: 'The updated user', schema: ok(userSchema) } },
  errors: [404, 409],
  handle: async ({ params, body }, req, res) => {
    sendOk(res, await users.updateUser(params.id, body, requireAuth(req), requestContext(req)));
  },
});

route(usersRouter, {
  method: 'patch',
  path: '/:id/status',
  summary: 'Activate or deactivate a user',
  description:
    'Deactivation signs the user out everywhere. Not allowed on yourself or on the last active administrator (409).',
  tags: ADMIN,
  auth: 'bearer',
  permissions: [P['update-status']],
  request: { params: idParams, body: updateStatusSchema },
  responses: { 200: { description: 'The updated user', schema: ok(userSchema) } },
  errors: [404, 409],
  handle: async ({ params, body }, req, res) => {
    sendOk(
      res,
      await users.setStatus(params.id, body.status, requireAuth(req), requestContext(req)),
    );
  },
});

route(usersRouter, {
  method: 'put',
  path: '/:id/roles',
  summary: "Replace a user's roles",
  description:
    'Escalation guard: not on yourself, not on someone holding permissions you lack, and only ' +
    'roles whose permissions you hold. The last active administrator keeps the admin role (409).',
  tags: ADMIN,
  auth: 'bearer',
  permissions: [P['assign-roles']],
  request: { params: idParams, body: setRolesSchema },
  responses: { 200: { description: 'The updated user', schema: ok(userSchema) } },
  errors: [404, 409],
  handle: async ({ params, body }, req, res) => {
    sendOk(
      res,
      await users.setRoles(params.id, body.roleIds, requireAuth(req), requestContext(req)),
    );
  },
});

route(usersRouter, {
  method: 'post',
  path: '/:id/password-reset',
  summary: 'Email a user a password reset link',
  tags: ADMIN,
  auth: 'bearer',
  permissions: [P['reset-password']],
  request: { params: idParams },
  responses: { 202: { description: 'Reset link sent', schema: ok(messageSchema) } },
  errors: [404, 409],
  handle: async ({ params }, req, res) => {
    await users.sendPasswordReset(params.id, requireAuth(req), requestContext(req));
    sendOk(res, { message: 'A password reset link was sent to the user.' }, 202);
  },
});
