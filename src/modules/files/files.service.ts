import { randomUUID } from 'node:crypto';
import { config } from '../../config/index.js';
import { AppError, ErrorCode } from '../../core/http/app-error.js';
import type { SortSpec } from '../../core/http/list-query.js';
import { dateRange, orderBy, paging, search } from '../../core/http/list-query.js';
import type { DbClient } from '../../infrastructure/database/prisma.js';
import { logger } from '../../infrastructure/logger/logger.js';
import {
  detectFileType,
  EXTENSIONS,
  sanitizeFilename,
  type UploadType,
} from '../../infrastructure/storage/file-type.js';
import {
  configuredDrivers,
  type StorageDriver,
  storageDriver,
  StorageNotConfiguredError,
  uploadDriver,
} from '../../infrastructure/storage/storage.js';
import { recordAudit, type RequestContext } from '../audit/audit.service.js';
import { type AuthContext, fileContentUrl } from '../auth/auth.types.js';
import { FILE_PERMISSIONS } from './files.permissions.js';
import * as repo from './files.repository.js';
import type { FileRow } from './files.repository.js';

/**
 * Reusable file service: validation, storage, ownership and lifecycle.
 *
 * Lifecycle: an upload starts "pending" (attachedAt = null). The feature that uses it calls
 * `attachFile(id, ownerId)` (e.g. when the form referencing it is saved); pending uploads older
 * than FILE_ORPHAN_TTL are removed by the `files.cleanup` job. Deleting hides the row at once,
 * then deletes the bytes; failed storage deletions are retried by the same job.
 *
 * @example
 *   const file = await storeFile(upload, { ownerId: user.id, rules: imageRules() });
 *   await attachFile(file.id, user.id, tx);   // inside the transaction that references it
 */

export type Actor = Pick<AuthContext, 'userId' | 'permissions'>;
/** An upload as multer leaves it: a temporary file on disk (never held in memory). */
export interface Upload {
  path: string;
  size: number;
  originalname: string;
  mimetype: string;
}
export interface UploadRules {
  allowedTypes: readonly UploadType[];
  maxFileSize: number;
}

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
export const defaultRules = (): UploadRules => ({
  allowedTypes: config.uploads.allowedTypes,
  maxFileSize: config.uploads.maxFileSize,
});
export const avatarRules = (): UploadRules => ({
  allowedTypes: IMAGE_TYPES,
  maxFileSize: config.uploads.avatarMaxSize,
});

// ───────────────────────────── rules (pure) ─────────────────────────────

/** Validates size and the REAL content type. Returns the verified type and a safe display name. */
export async function validateUpload(file: Upload, rules: UploadRules) {
  if (file.size > rules.maxFileSize) {
    throw new AppError(413, ErrorCode.PAYLOAD_TOO_LARGE, 'File is too large');
  }
  const type = await detectFileType(file.path, file.mimetype);
  if (!type || !rules.allowedTypes.includes(type)) {
    throw new AppError(
      415,
      ErrorCode.UNSUPPORTED_MEDIA_TYPE,
      `Unsupported file type. Allowed: ${rules.allowedTypes.join(', ')}`,
    );
  }
  return { type, originalName: sanitizeFilename(file.originalname) };
}

const canManage = (actor: Actor | undefined) =>
  actor?.permissions.has(FILE_PERMISSIONS.keys.manage) === true;

export function canRead(file: Pick<FileRow, 'isPublic' | 'ownerId'>, actor: Actor | undefined) {
  return file.isPublic || canModify(file, actor);
}

export function canModify(file: Pick<FileRow, 'ownerId'>, actor: Actor | undefined) {
  return actor !== undefined && (file.ownerId === actor.userId || canManage(actor));
}

// ───────────────────────────── DTO ─────────────────────────────

export function toFileDto(f: FileRow) {
  return {
    id: f.id,
    ownerId: f.ownerId,
    originalName: f.originalName,
    mimeType: f.mimeType,
    size: f.size,
    isPublic: f.isPublic,
    attached: f.attachedAt !== null,
    url: fileContentUrl(f.id),
    createdAt: f.createdAt.toISOString(),
    updatedAt: f.updatedAt.toISOString(),
  };
}

// ───────────────────────────── storage helpers ─────────────────────────────

/**
 * The driver that stored this file — not necessarily today's default, so changing
 * STORAGE_DRIVER never strands existing files. 503 when that driver is no longer configured.
 */
async function driverFor(file: Pick<FileRow, 'driver'>): Promise<StorageDriver> {
  try {
    return await storageDriver(file.driver);
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) throw AppError.serviceUnavailable(err.message);
    throw err;
  }
}

const newKey = (type: UploadType) => `uploads/${randomUUID()}.${EXTENSIONS[type]}`;

/** Deletes bytes, then the row. On failure the row stays marked for the cleanup job. */
async function purge(file: FileRow): Promise<boolean> {
  try {
    await (await driverFor(file)).delete(file.key, file.mimeType);
    await repo.deleteRow(file.id);
    return true;
  } catch (err) {
    logger.warn({ err, fileId: file.id }, 'File storage deletion failed; will retry');
    return false;
  }
}

// ───────────────────────────── use cases ─────────────────────────────

export interface StoreOptions {
  ownerId: string | null;
  rules?: UploadRules;
  isPublic?: boolean;
  /** Attach immediately (exempt from orphan cleanup). */
  attached?: boolean;
}

/** Validates and stores one file. If the metadata write fails, the stored bytes are removed. */
export async function storeFile(file: Upload, options: StoreOptions, db?: DbClient) {
  const isPublic = options.isPublic ?? false;
  const { type, originalName } = await validateUpload(file, options.rules ?? defaultRules());
  const driver = await uploadDriver(isPublic);
  const key = newKey(type);
  await driver.put(key, file, type);
  try {
    return await repo.createFile(
      {
        ownerId: options.ownerId,
        driver: driver.name,
        key,
        originalName,
        mimeType: type,
        size: file.size,
        isPublic,
        attachedAt: options.attached ? new Date() : null,
      },
      db,
    );
  } catch (err) {
    await driver.delete(key, type).catch((e: unknown) => {
      logger.warn({ err: e }, 'Could not remove stored bytes after failed insert');
    });
    throw err;
  }
}

/** Uploads several files all-or-nothing: everything is validated before anything is stored. */
export async function uploadFiles(files: Upload[], actor: Actor, ctx: RequestContext) {
  const rules = defaultRules();
  for (const f of files) await validateUpload(f, rules);
  const stored: FileRow[] = [];
  try {
    for (const f of files) stored.push(await storeFile(f, { ownerId: actor.userId, rules }));
  } catch (err) {
    for (const f of stored) await discardFile(f.id);
    throw err;
  }
  for (const f of stored) {
    await recordAudit({
      action: 'file.uploaded',
      actorId: actor.userId,
      entityType: 'file',
      entityId: f.id,
      metadata: { name: f.originalName, mimeType: f.mimeType, size: f.size },
      context: ctx,
    });
  }
  return stored.map(toFileDto);
}

/** Readable file or 404 (existence of others' private files is not revealed). */
export async function getFile(id: string, actor: Actor | undefined) {
  const file = await repo.findFile(id);
  if (!file || !canRead(file, actor)) throw AppError.notFound('File');
  return file;
}

async function getModifiable(id: string, actor: Actor) {
  const file = await getFile(id, actor);
  if (!canModify(file, actor)) throw AppError.forbidden();
  return file;
}

export async function openFile(id: string, actor: Actor | undefined) {
  const file = await getFile(id, actor);
  // For drivers that redirect: the same inline/attachment rule the streaming route applies.
  const disposition = file.mimeType.startsWith('image/')
    ? 'inline'
    : `attachment; filename*=UTF-8''${encodeURIComponent(file.originalName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
  const driver = await driverFor(file);
  return { file, content: await driver.download(file.key, file.mimeType, disposition) };
}

export interface ListFilesQuery {
  page: number;
  pageSize: number;
  q?: string | undefined;
  sort: SortSpec<'createdAt' | 'size' | 'originalName'>;
  createdFrom?: Date | undefined;
  createdTo?: Date | undefined;
  ownerId?: string | undefined;
  mimeType?: string | undefined;
  attached?: boolean | undefined;
}

/** Own files; with files:manage, everyone's (optionally filtered by owner). */
export async function listFiles(query: ListFilesQuery, actor: Actor) {
  const ownerId = canManage(actor) ? query.ownerId : actor.userId;
  const { items, total } = await repo.listFiles(
    {
      ownerId,
      mimeType: query.mimeType,
      ...(query.attached === undefined
        ? {}
        : { attachedAt: query.attached ? { not: null } : null }),
      createdAt: dateRange(query.createdFrom, query.createdTo),
      ...search(query.q, ['originalName']),
    },
    { orderBy: orderBy(query.sort), ...paging(query) },
  );
  return { items: items.map(toFileDto), total };
}

/**
 * Replaces the bytes but keeps the id, so every reference stays valid. Public files (avatars)
 * keep the image-only rules. The new bytes go to the current upload driver (so replacing also
 * migrates a file off a previous provider). The old object is deleted by the driver that stored
 * it; if that fails it is queued for cleanup.
 */
export async function replaceFile(id: string, upload: Upload, actor: Actor, ctx: RequestContext) {
  const file = await getModifiable(id, actor);
  const { type, originalName } = await validateUpload(
    upload,
    file.isPublic ? avatarRules() : defaultRules(),
  );
  const driver = await uploadDriver(file.isPublic);
  const key = newKey(type);
  await driver.put(key, upload, type);
  const updated = await repo
    .updateFile(id, { driver: driver.name, key, mimeType: type, size: upload.size, originalName })
    .catch(async (err: unknown) => {
      await driver.delete(key, type).catch(() => undefined);
      throw err;
    });
  try {
    await (await driverFor(file)).delete(file.key, file.mimeType);
  } catch (err) {
    logger.warn({ err, fileId: id }, 'Old file version not deleted; queued for cleanup');
    await repo.createFile({ ...tombstone(file), deletedAt: new Date() });
  }
  await recordAudit({
    action: 'file.replaced',
    actorId: actor.userId,
    entityType: 'file',
    entityId: id,
    metadata: { name: originalName, mimeType: type, size: upload.size },
    context: ctx,
  });
  return toFileDto(updated);
}

const tombstone = (f: FileRow) => ({
  ownerId: null,
  driver: f.driver,
  key: f.key,
  originalName: f.originalName,
  mimeType: f.mimeType,
  size: f.size,
});

/** Hides a file immediately and deletes its bytes (retried by the cleanup job on failure). */
export async function discardFile(id: string) {
  const file = await repo.findFile(id);
  if (!file) return;
  await repo.markDeleted(id, new Date());
  await purge(file);
}

export async function deleteFile(id: string, actor: Actor, ctx: RequestContext) {
  const file = await getModifiable(id, actor);
  await discardFile(file.id);
  await recordAudit({
    action: 'file.deleted',
    actorId: actor.userId,
    entityType: 'file',
    entityId: id,
    metadata: { name: file.originalName, ownerId: file.ownerId },
    context: ctx,
  });
}

/** Marks an upload as in use. Only the owner's own uploads can be attached. */
export async function attachFile(id: string, ownerId: string, db?: DbClient) {
  if (!(await repo.attach(id, ownerId, db))) {
    throw AppError.validation([{ field: 'fileId', message: 'Unknown file' }]);
  }
}

/** Marks a file as no longer used; the cleanup job removes it. */
export const detachFile = repo.detach;

/**
 * Cleanup job: expire pending uploads, then (re)try deleting marked files in batches — on every
 * configured driver, so files left on a previous provider are cleaned up too. Files on a driver
 * that is no longer configured wait until it is configured again.
 */
export async function cleanupFiles(now = new Date()) {
  const orphaned = await repo.markOrphans(
    new Date(now.getTime() - config.uploads.orphanTtlMs),
    now,
  );
  const pending = await repo.findPendingDeletion(configuredDrivers(), 200);
  let purged = 0;
  for (const file of pending) if (await purge(file)) purged++;
  return { orphaned, purged, failed: pending.length - purged };
}
