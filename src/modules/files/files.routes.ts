import { pipeline } from 'node:stream/promises';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { config } from '../../config/index.js';
import {
  paginationMeta,
  sendCreated,
  sendNoContent,
  sendOk,
  sendPaginated,
} from '../../core/http/api-response.js';
import { AppError } from '../../core/http/app-error.js';
import { listQuery, queryBoolean } from '../../core/http/list-query.js';
import { idParams, ok, paginated } from '../../core/http/schemas.js';
import { StorageObjectNotFoundError } from '../../infrastructure/storage/storage.js';
import { requestContext } from '../../core/http/request-context.js';
import { requireAuth } from '../auth/auth.middleware.js';
import { route } from '../shared/route.js';
import { FILE_PERMISSIONS } from './files.permissions.js';
import type { FileRow } from './files.repository.js';
import * as files from './files.service.js';
import { acceptUploads, uploadedFiles } from './upload.middleware.js';

export const fileSchema = z
  .object({
    id: z.uuid(),
    ownerId: z.uuid().nullable(),
    originalName: z.string(),
    mimeType: z.string(),
    size: z.int(),
    isPublic: z.boolean(),
    attached: z
      .boolean()
      .describe('False while the upload is pending (removed after FILE_ORPHAN_TTL)'),
    url: z.string().describe('Content URL, relative to the API origin'),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'File' });

const listFilesQuery = listQuery({
  sortable: ['createdAt', 'size', 'originalName'],
  defaultSort: '-createdAt',
  filters: {
    ownerId: z.uuid().optional().describe('Requires files:manage; ignored otherwise'),
    mimeType: z.string().trim().max(100).optional(),
    attached: queryBoolean.optional(),
  },
});

const TAGS = ['Files'];
const { upload } = FILE_PERMISSIONS.keys;
export const filesRouter = Router();

route(filesRouter, {
  method: 'post',
  path: '/',
  summary: 'Upload one or more files',
  description:
    'multipart/form-data with one or more `files` parts. Size, count and the real content type ' +
    '(magic bytes, not the extension) are validated; all files are rejected if any is invalid.',
  tags: TAGS,
  auth: 'bearer',
  permissions: [upload],
  multipart: { files: { files: 'multiple' } },
  middleware: acceptUploads({
    field: 'files',
    maxFiles: config.uploads.maxFiles,
    maxFileSize: config.uploads.maxFileSize,
  }),
  responses: { 201: { description: 'Stored files', schema: ok(z.array(fileSchema)) } },
  errors: [413, 415],
  handle: async (_input, req, res) => {
    sendCreated(
      res,
      await files.uploadFiles(uploadedFiles(req.files), requireAuth(req), requestContext(req)),
    );
  },
});

route(filesRouter, {
  method: 'get',
  path: '/',
  summary: 'List my files (everyone’s with files:manage)',
  tags: TAGS,
  auth: 'bearer',
  permissions: [upload],
  request: { query: listFilesQuery },
  responses: { 200: { description: 'A page of files', schema: paginated(fileSchema) } },
  handle: async ({ query }, req, res) => {
    const { items, total } = await files.listFiles(query, requireAuth(req));
    sendPaginated(res, items, paginationMeta(query.page, query.pageSize, total));
  },
});

route(filesRouter, {
  method: 'get',
  path: '/:id',
  summary: 'Get file metadata',
  tags: TAGS,
  auth: 'optional',
  request: { params: idParams },
  responses: { 200: { description: 'File metadata', schema: ok(fileSchema) } },
  errors: [401, 404],
  handle: async ({ params }, req, res) => {
    sendOk(res, files.toFileDto(await files.getFile(params.id, req.auth)));
  },
});

/** Hardened headers: never sniffed or rendered as a page; only images are shown inline. */
function setContentHeaders(res: Response, file: FileRow) {
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Content-Length', file.size.toString());
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', file.isPublic ? 'public, max-age=3600' : 'private, no-store');
  if (file.isPublic) res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  if (file.mimeType.startsWith('image/')) res.setHeader('Content-Disposition', 'inline');
  else res.attachment(file.originalName);
}

route(filesRouter, {
  method: 'get',
  path: '/:id/content',
  summary: 'Download file content',
  description:
    'Public files need no token. Local storage streams the bytes; S3 redirects (302) to a ' +
    'short-lived signed URL; Cloudinary redirects to its delivery URL.',
  tags: TAGS,
  auth: 'optional',
  request: { params: idParams },
  responses: {
    200: { description: 'File bytes', contentType: 'application/octet-stream' },
    302: { description: 'Redirect to the storage provider' },
  },
  errors: [401, 404],
  handle: async ({ params }, req, res) => {
    try {
      const { file, content } = await files.openFile(params.id, req.auth);
      if ('url' in content) {
        res.setHeader('Cache-Control', 'private, no-store');
        res.redirect(302, content.url);
        return;
      }
      setContentHeaders(res, file);
      await pipeline(content.stream, res);
    } catch (err) {
      if (err instanceof StorageObjectNotFoundError) throw AppError.notFound('File');
      if (res.destroyed) return; // the client cancelled the download
      throw err;
    }
  },
});

route(filesRouter, {
  method: 'put',
  path: '/:id/content',
  summary: 'Replace file content (same id)',
  tags: TAGS,
  auth: 'bearer',
  permissions: [upload],
  request: { params: idParams },
  multipart: { files: { file: 'single' } },
  middleware: acceptUploads({
    field: 'file',
    maxFiles: 1,
    maxFileSize: config.uploads.maxFileSize,
  }),
  responses: { 200: { description: 'Updated metadata', schema: ok(fileSchema) } },
  errors: [404, 413, 415],
  handle: async ({ params }, req, res) => {
    const [file] = uploadedFiles(req.files);
    if (!file) throw AppError.validation([{ field: 'file', message: 'No file uploaded' }]);
    sendOk(res, await files.replaceFile(params.id, file, requireAuth(req), requestContext(req)));
  },
});

route(filesRouter, {
  method: 'delete',
  path: '/:id',
  summary: 'Delete a file',
  tags: TAGS,
  auth: 'bearer',
  permissions: [upload],
  request: { params: idParams },
  responses: { 204: { description: 'Deleted' } },
  errors: [404],
  handle: async ({ params }, req, res) => {
    await files.deleteFile(params.id, requireAuth(req), requestContext(req));
    sendNoContent(res);
  },
});
