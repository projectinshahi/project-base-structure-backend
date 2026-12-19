import { Router } from 'express';
import {
  paginationMeta,
  sendCreated,
  sendNoContent,
  sendOk,
  sendPaginated,
} from '../../core/http/api-response.js';
import { requestContext } from '../../core/http/request-context.js';
import { idParams, ok, paginated } from '../../core/http/schemas.js';
import { requireAuth } from '../auth/auth.middleware.js';
import { route } from '../shared/route.js';
import { CATEGORY_PERMISSIONS } from './category.permissions.js';
import {
  categorySchema,
  createCategorySchema,
  listCategoriesQuery,
  updateCategorySchema,
} from './category.schemas.js';
import * as categories from './category.service.js';

/**
 * HTTP layer: each `route()` declares authentication, permission, validation and documentation
 * once; `handle` only translates between HTTP and the service.
 */
const P = CATEGORY_PERMISSIONS.keys;
const TAGS = ['Categories (sample)'];
const one = { 200: { description: 'The category', schema: ok(categorySchema) } };
export const categoriesRouter = Router();

route(categoriesRouter, {
  method: 'get',
  path: '/',
  summary: 'List categories',
  tags: TAGS,
  auth: 'bearer',
  permissions: [P.read],
  request: { query: listCategoriesQuery },
  responses: { 200: { description: 'A page of categories', schema: paginated(categorySchema) } },
  handle: async ({ query }, _req, res) => {
    const { items, total } = await categories.listCategories(query);
    sendPaginated(res, items, paginationMeta(query.page, query.pageSize, total));
  },
});

route(categoriesRouter, {
  method: 'post',
  path: '/',
  summary: 'Create a category',
  description: 'The slug is derived from the name unless given. A duplicate slug is a 409.',
  tags: TAGS,
  auth: 'bearer',
  permissions: [P.create],
  request: { body: createCategorySchema },
  responses: { 201: { description: 'The created category', schema: ok(categorySchema) } },
  errors: [409],
  handle: async ({ body }, req, res) => {
    const { userId } = requireAuth(req);
    sendCreated(res, await categories.createCategory(body, userId, requestContext(req)));
  },
});

route(categoriesRouter, {
  method: 'get',
  path: '/:id',
  summary: 'Get a category',
  tags: TAGS,
  auth: 'bearer',
  permissions: [P.read],
  request: { params: idParams },
  responses: one,
  errors: [404],
  handle: async ({ params }, _req, res) => {
    sendOk(res, await categories.getCategory(params.id));
  },
});

route(categoriesRouter, {
  method: 'patch',
  path: '/:id',
  summary: 'Update a category',
  description: 'Only the fields sent change. Renaming keeps the slug unless a new one is sent.',
  tags: TAGS,
  auth: 'bearer',
  permissions: [P.update],
  request: { params: idParams, body: updateCategorySchema },
  responses: one,
  errors: [404, 409],
  handle: async ({ params, body }, req, res) => {
    const { userId } = requireAuth(req);
    sendOk(res, await categories.updateCategory(params.id, body, userId, requestContext(req)));
  },
});

route(categoriesRouter, {
  method: 'delete',
  path: '/:id',
  summary: 'Delete a category',
  tags: TAGS,
  auth: 'bearer',
  permissions: [P.delete],
  request: { params: idParams },
  responses: { 204: { description: 'Deleted' } },
  errors: [404],
  handle: async ({ params }, req, res) => {
    await categories.deleteCategory(params.id, requireAuth(req).userId, requestContext(req));
    sendNoContent(res);
  },
});
