import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configuredDrivers,
  type StorageDriver,
  storageDriver,
  StorageNotConfiguredError,
  uploadDriver,
} from '../../infrastructure/storage/storage.js';
import { recordAudit } from '../audit/audit.service.js';
import * as repo from './files.repository.js';
import * as files from './files.service.js';

// Isolated unit test: metadata repository, storage driver and audit are mocked.
vi.mock('./files.repository.js');
vi.mock('../audit/audit.service.js');
vi.mock('../../infrastructure/storage/storage.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  storageDriver: vi.fn(),
  uploadDriver: vi.fn(),
  configuredDrivers: vi.fn(),
}));

const fakeDriver = (name: 'local' | 's3') =>
  ({
    name,
    publicDelivery: false,
    put: vi.fn(),
    delete: vi.fn(),
    download: vi.fn(),
  }) satisfies StorageDriver;
const driver = fakeDriver('local');
const s3 = fakeDriver('s3');

// Uploads arrive as temporary files on disk (multer disk storage).
const dir = await mkdtemp(path.join(tmpdir(), 'files-service-test-'));
afterAll(() => rm(dir, { recursive: true, force: true }));
async function upload(name: string, bytes: Buffer, mimetype: string) {
  const file = path.join(dir, name);
  await writeFile(file, bytes);
  return { path: file, size: bytes.length, originalname: `../${name}`, mimetype };
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const png = await upload('me.png', PNG, 'image/png');
const pdfAsPng = await upload('fake.png', Buffer.from('%PDF-1.7\n'), 'image/png');
const binary = await upload('bin.png', Buffer.from([0, 1, 2]), 'image/png');
const ctx = {};
const owner = { userId: 'owner-1', permissions: new Set(['files:upload']) };
const other = { userId: 'other-1', permissions: new Set(['files:upload']) };
const manager = { userId: 'mgr-1', permissions: new Set(['files:upload', 'files:manage']) };

const row = (over: Partial<repo.FileRow> = {}): repo.FileRow => ({
  id: 'file-1',
  ownerId: 'owner-1',
  driver: 'local',
  key: 'uploads/old.png',
  originalName: 'me.png',
  mimeType: 'image/png',
  size: PNG.length,
  isPublic: false,
  attachedAt: null,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  ...over,
});

beforeEach(() => {
  // The registry: local is the default; s3 still holds older files; cloudinary is not configured.
  vi.mocked(storageDriver).mockImplementation((name) =>
    name === 'local'
      ? Promise.resolve(driver)
      : name === 's3'
        ? Promise.resolve(s3)
        : Promise.reject(new StorageNotConfiguredError(name)),
  );
  vi.mocked(uploadDriver).mockResolvedValue(driver);
  vi.mocked(configuredDrivers).mockReturnValue(['local', 's3']);
  for (const d of [driver, s3]) {
    d.put.mockResolvedValue(undefined);
    d.delete.mockResolvedValue(undefined);
  }
  vi.mocked(repo.createFile).mockImplementation((data) =>
    Promise.resolve(row({ id: 'new', key: data.key, ownerId: data.ownerId ?? null })),
  );
  vi.mocked(repo.findFile).mockResolvedValue(row());
});
afterEach(() => {
  vi.resetAllMocks();
});

describe('validation', () => {
  const rules = { allowedTypes: ['image/png'] as const, maxFileSize: 100 };

  it('accepts by content and sanitizes the display name', async () => {
    expect(await files.validateUpload(png, rules)).toEqual({
      type: 'image/png',
      originalName: 'me.png',
    });
  });

  it('rejects disallowed content even with an allowed declared type (415)', async () => {
    await expect(files.validateUpload(pdfAsPng, rules)).rejects.toMatchObject({ status: 415 });
  });

  it('rejects oversized files (413)', async () => {
    await expect(files.validateUpload({ ...png, size: 101 }, rules)).rejects.toMatchObject({
      status: 413,
    });
  });
});

describe('access rules', () => {
  it('owner or files:manage may read/modify; public files are readable by anyone', () => {
    const f = row();
    expect(files.canRead(f, owner)).toBe(true);
    expect(files.canRead(f, manager)).toBe(true);
    expect(files.canRead(f, other)).toBe(false);
    expect(files.canRead(f, undefined)).toBe(false);
    const pub = { ...f, isPublic: true };
    expect(files.canRead(pub, undefined)).toBe(true);
    expect(files.canModify(pub, other)).toBe(false);
  });

  it("someone else's private file is indistinguishable from a missing one (404)", async () => {
    await expect(files.getFile('file-1', other)).rejects.toMatchObject({ status: 404 });
  });

  it('a public file can be read but not deleted by others (403)', async () => {
    vi.mocked(repo.findFile).mockResolvedValue(row({ isPublic: true }));
    await expect(files.deleteFile('file-1', other, ctx)).rejects.toMatchObject({ status: 403 });
  });

  it('only files:manage lists other owners', async () => {
    vi.mocked(repo.listFiles).mockResolvedValue({ items: [], total: 0 });
    const query = {
      page: 1,
      pageSize: 20,
      sort: { field: 'createdAt', direction: 'desc' } as const,
      ownerId: 'x',
    };
    await files.listFiles(query, other);
    expect(vi.mocked(repo.listFiles).mock.calls[0]?.[0].ownerId).toBe('other-1');
    await files.listFiles(query, manager);
    expect(vi.mocked(repo.listFiles).mock.calls[1]?.[0].ownerId).toBe('x');
  });
});

describe('upload, replace, delete', () => {
  it('stores under a generated key, never the client filename', async () => {
    const [dto] = await files.uploadFiles([png], owner, ctx);
    const key = driver.put.mock.calls[0]?.[0] as string;
    expect(key).toMatch(/^uploads\/[0-9a-f-]{36}\.png$/);
    expect(driver.put.mock.calls[0]?.[1]).toBe(png); // streamed from the temp file
    expect(uploadDriver).toHaveBeenCalledWith(false);
    expect(vi.mocked(repo.createFile).mock.calls[0]?.[0]).toMatchObject({
      ownerId: 'owner-1',
      mimeType: 'image/png',
      originalName: 'me.png',
      attachedAt: null,
    });
    expect(dto?.url).toBe('/api/v1/files/new/content');
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({ action: 'file.uploaded' });
  });

  it('multi-upload is all-or-nothing: one invalid file stores nothing', async () => {
    await expect(files.uploadFiles([png, binary], owner, ctx)).rejects.toMatchObject({
      status: 415,
    });
    expect(driver.put).not.toHaveBeenCalled();
  });

  it('removes stored bytes when the metadata insert fails', async () => {
    vi.mocked(repo.createFile).mockRejectedValue(new Error('db down'));
    await expect(files.storeFile(png, { ownerId: 'owner-1' })).rejects.toThrow('db down');
    expect(driver.delete).toHaveBeenCalledWith(driver.put.mock.calls[0]?.[0], 'image/png');
  });

  it('replace keeps the id, stores a new key and deletes the old object', async () => {
    vi.mocked(repo.updateFile).mockResolvedValue(row({ key: 'uploads/new.png' }));
    await files.replaceFile('file-1', png, owner, ctx);
    expect(vi.mocked(repo.updateFile).mock.calls[0]?.[0]).toBe('file-1');
    expect(driver.delete).toHaveBeenCalledWith('uploads/old.png', 'image/png');
  });

  it('replace queues the old object for cleanup when its deletion fails', async () => {
    vi.mocked(repo.updateFile).mockResolvedValue(row({ key: 'uploads/new.png' }));
    driver.delete.mockRejectedValueOnce(new Error('storage down'));
    await files.replaceFile('file-1', png, owner, ctx);
    expect(vi.mocked(repo.createFile).mock.calls[0]?.[0]).toMatchObject({
      key: 'uploads/old.png',
      ownerId: null,
      deletedAt: expect.any(Date),
    });
  });

  it('public files (avatars) keep image-only rules on replace', async () => {
    vi.mocked(repo.findFile).mockResolvedValue(row({ isPublic: true }));
    await expect(files.replaceFile('file-1', pdfAsPng, owner, ctx)).rejects.toMatchObject({
      status: 415,
    });
  });

  it('delete hides the row first; a failed storage delete is left for the cleanup job', async () => {
    driver.delete.mockRejectedValueOnce(new Error('storage down'));
    await files.deleteFile('file-1', owner, ctx);
    expect(repo.markDeleted).toHaveBeenCalledWith('file-1', expect.any(Date));
    expect(repo.deleteRow).not.toHaveBeenCalled();
  });

  it('public files go to the public upload driver', async () => {
    await files.storeFile(png, { ownerId: 'owner-1', isPublic: true });
    expect(uploadDriver).toHaveBeenCalledWith(true);
    expect(vi.mocked(repo.createFile).mock.calls[0]?.[0]).toMatchObject({
      driver: 'local',
      isPublic: true,
    });
  });
});

describe('files on a previous storage provider', () => {
  it('are served and deleted by the driver that stored them, not the default', async () => {
    vi.mocked(repo.findFile).mockResolvedValue(row({ driver: 's3' }));
    s3.download.mockResolvedValue({ url: 'https://signed.example/x' });
    expect((await files.openFile('file-1', owner)).content).toEqual({
      url: 'https://signed.example/x',
    });
    await files.deleteFile('file-1', owner, ctx);
    expect(s3.delete).toHaveBeenCalledWith('uploads/old.png', 'image/png');
    expect(driver.delete).not.toHaveBeenCalled();
  });

  it('replace moves the file to the current driver and deletes the old object', async () => {
    vi.mocked(repo.findFile).mockResolvedValue(row({ driver: 's3' }));
    vi.mocked(repo.updateFile).mockResolvedValue(row({ key: 'uploads/new.png' }));
    await files.replaceFile('file-1', png, owner, ctx);
    expect(vi.mocked(repo.updateFile).mock.calls[0]?.[1]).toMatchObject({ driver: 'local' });
    expect(driver.put).toHaveBeenCalled();
    expect(s3.delete).toHaveBeenCalledWith('uploads/old.png', 'image/png');
  });

  it('report 503 when that driver is no longer configured', async () => {
    vi.mocked(repo.findFile).mockResolvedValue(row({ driver: 'cloudinary' }));
    await expect(files.openFile('file-1', owner)).rejects.toMatchObject({ status: 503 });
  });
});

describe('attach and cleanup', () => {
  it('only the owner can attach their upload', async () => {
    vi.mocked(repo.attach).mockResolvedValue(false);
    await expect(files.attachFile('file-1', 'other-1')).rejects.toMatchObject({ status: 400 });
  });

  it('expires orphans and purges marked files, counting failures', async () => {
    vi.mocked(repo.markOrphans).mockResolvedValue(2);
    vi.mocked(repo.findPendingDeletion).mockResolvedValue([row({ id: 'a' }), row({ id: 'b' })]);
    driver.delete.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('down'));
    const now = new Date('2026-12-17T12:00:00Z');
    expect(await files.cleanupFiles(now)).toEqual({ orphaned: 2, purged: 1, failed: 1 });
    const cutoff = vi.mocked(repo.markOrphans).mock.calls[0]?.[0];
    expect(cutoff?.toISOString()).toBe('2026-12-16T12:00:00.000Z'); // FILE_ORPHAN_TTL default 24h
    expect(repo.deleteRow).toHaveBeenCalledWith('a');
    // Every configured driver is cleaned, including providers that only hold older files.
    expect(repo.findPendingDeletion).toHaveBeenCalledWith(['local', 's3'], 200);
  });
});
