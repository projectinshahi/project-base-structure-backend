import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { config } from '../config/index.js';
import * as authRepo from './auth/auth.repository.js';
import { signAccessToken } from './auth/token.service.js';
import * as filesRepo from './files/files.repository.js';
import * as usersRepo from './users/users.repository.js';

// HTTP-level unit tests for the Phase 4 endpoints: real app, middleware, validation and services.
// Mocked: repositories / Prisma (no database), audit writer and mail transport. Local storage
// writes to a temporary directory.
vi.mock('./auth/auth.repository.js');
vi.mock('./files/files.repository.js');
vi.mock('./users/users.repository.js');
vi.mock('./audit/audit.service.js');
vi.mock('../infrastructure/mail/mail.service.js', () => ({
  queueMail: vi.fn(() => Promise.resolve()),
}));
const notification = vi.hoisted(() => ({ updateMany: vi.fn(), findFirst: vi.fn() }));
vi.mock('../infrastructure/database/prisma.js', () => ({ prisma: { notification } }));

const dir = await mkdtemp(path.join(tmpdir(), 'api-files-'));
(config.storage as { localDir: string }).localDir = dir;
afterAll(() => rm(dir, { recursive: true, force: true }));

const app = createApp();
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const ID = '0193c1d2-7a5e-7c3b-9f00-123456789abc';

function as(permissions: string[]) {
  vi.mocked(authRepo.loadPrincipal).mockResolvedValue({
    userId: 'user-1',
    user: {
      id: 'user-1',
      email: 'ada@example.com',
      name: 'Ada',
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
      avatarFileId: null,
    },
    roles: ['user'],
    permissions: new Set(permissions),
    sessionActive: true,
  });
}
const bearer = async () =>
  `Bearer ${(await signAccessToken({ userId: 'user-1', sessionId: 'fam-1' })).token}`;

const fileRow = (over: Partial<filesRepo.FileRow> = {}): filesRepo.FileRow => ({
  id: ID,
  ownerId: 'someone-else',
  driver: 'local',
  key: 'uploads/x.png',
  originalName: 'x.png',
  mimeType: 'image/png',
  size: PNG.length,
  isPublic: false,
  attachedAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
  ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  as(['files:upload']);
  vi.mocked(filesRepo.createFile).mockImplementation((data) =>
    Promise.resolve(
      fileRow({
        key: data.key,
        ownerId: data.ownerId ?? null,
        mimeType: data.mimeType,
        attachedAt: (data.attachedAt as Date | null | undefined) ?? null,
      }),
    ),
  );
});

describe('authentication and permissions are enforced on every new endpoint', () => {
  it.each([
    ['get', '/api/v1/users'],
    ['post', '/api/v1/files'],
    ['get', '/api/v1/notifications'],
    ['get', '/api/v1/audit-logs'],
    ['get', '/api/v1/roles'],
    ['get', '/api/v1/permissions'],
    ['patch', '/api/v1/users/me'],
    ['post', '/api/v1/roles'],
    ['patch', `/api/v1/roles/${ID}`],
    ['put', `/api/v1/roles/${ID}/permissions`],
    ['delete', `/api/v1/roles/${ID}`],
  ] as const)('%s %s without a token → 401', async (method, url) => {
    const res = await request(app)[method](url);
    expect(res.status).toBe(401);
  });

  it.each([
    ['get', '/api/v1/users'],
    ['post', '/api/v1/users'],
    ['patch', `/api/v1/users/${ID}/status`],
    ['put', `/api/v1/users/${ID}/roles`],
    ['post', `/api/v1/users/${ID}/password-reset`],
    ['get', '/api/v1/audit-logs'],
    ['get', '/api/v1/roles'],
    ['post', '/api/v1/roles'],
    ['patch', `/api/v1/roles/${ID}`],
    ['put', `/api/v1/roles/${ID}/permissions`],
    ['delete', `/api/v1/roles/${ID}`],
  ] as const)('%s %s without the permission → 403', async (method, url) => {
    const res = await request(app)
      [method](url)
      .set('Authorization', await bearer())
      .send({});
    expect(res.status).toBe(403);
    expect(usersRepo.setStatus).not.toHaveBeenCalled();
    expect(usersRepo.replaceRoles).not.toHaveBeenCalled();
  });

  it('validates params and rejects unknown query parameters', async () => {
    as(['users:read']);
    const auth = await bearer();
    expect(
      (await request(app).get('/api/v1/users/not-a-uuid').set('Authorization', auth)).status,
    ).toBe(400);
    const res = await request(app).get('/api/v1/users?isAdmin=true').set('Authorization', auth);
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual([{ field: 'isAdmin', message: 'Unknown field' }]);
  });

  it('validates role names and rejects unexpected fields on role management', async () => {
    as(['roles:create', 'roles:update']);
    const auth = await bearer();
    for (const body of [
      { name: 'Admin Team', permissions: [] }, // not a slug
      { name: 'editors', permissions: [], isSystem: true }, // cannot create system roles
    ]) {
      const res = await request(app).post('/api/v1/roles').set('Authorization', auth).send(body);
      expect(res.status).toBe(400);
    }
    const empty = await request(app)
      .patch(`/api/v1/roles/${ID}`)
      .set('Authorization', auth)
      .send({});
    expect(empty.status).toBe(400);
  });

  it('rejects mass assignment on role changes', async () => {
    as(['users:assign-roles']);
    const res = await request(app)
      .put(`/api/v1/users/${ID}/roles`)
      .set('Authorization', await bearer())
      .send({ roleIds: [ID], permissions: ['*'] });
    expect(res.status).toBe(400);
  });
});

describe('uploads', () => {
  it('stores a valid image in local storage under a generated key', async () => {
    const res = await request(app)
      .post('/api/v1/files')
      .set('Authorization', await bearer())
      .attach('files', PNG, { filename: '../../evil.png', contentType: 'image/png' });
    expect(res.status).toBe(201);
    expect(res.body.data[0]).toMatchObject({ mimeType: 'image/png', attached: false });
    const created = vi.mocked(filesRepo.createFile).mock.calls[0]?.[0];
    expect(created?.key).toMatch(/^uploads\/[0-9a-f-]{36}\.png$/);
    expect(created?.originalName).toBe('evil.png');
  });

  it('rejects content that does not match an allowed type (415)', async () => {
    const res = await request(app)
      .post('/api/v1/files')
      .set('Authorization', await bearer())
      .attach('files', Buffer.from('MZ\x90\x00\x03'), {
        filename: 'cat.png',
        contentType: 'image/png',
      });
    expect(res.status).toBe(415);
    expect(filesRepo.createFile).not.toHaveBeenCalled();
  });

  it('streams uploads to temporary files and removes them when the response ends', async () => {
    const tmp = path.join(tmpdir(), 'api-uploads');
    for (const content of [PNG, Buffer.from('MZ\x90\x00\x03')]) {
      await request(app)
        .post('/api/v1/files')
        .set('Authorization', await bearer())
        .attach('files', content, { filename: 'a.png', contentType: 'image/png' });
    }
    await vi.waitFor(async () => {
      expect(await readdir(tmp)).toEqual([]);
    });
  });

  it('requires multipart (415) and at least one file (400)', async () => {
    const auth = await bearer();
    expect(
      (await request(app).post('/api/v1/files').set('Authorization', auth).send({})).status,
    ).toBe(415);
    const empty = await request(app)
      .post('/api/v1/files')
      .set('Authorization', auth)
      .field('x', '1');
    expect(empty.status).toBe(400);
  });

  it('cuts off an oversized avatar while streaming (413)', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(config.uploads.avatarMaxSize)]);
    const res = await request(app)
      .put('/api/v1/users/me/avatar')
      .set('Authorization', await bearer())
      .attach('file', big, { filename: 'big.png', contentType: 'image/png' });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('rejects too many files (400)', async () => {
    let req = request(app)
      .post('/api/v1/files')
      .set('Authorization', await bearer());
    for (let i = 0; i <= config.uploads.maxFiles; i++)
      req = req.attach('files', PNG, `f${i.toString()}.png`);
    expect((await req).status).toBe(400);
  });
});

describe('downloads', () => {
  it('serves public files without a token, with hardened headers', async () => {
    const upload = await request(app)
      .post('/api/v1/files')
      .set('Authorization', await bearer())
      .attach('files', PNG, 'a.png');
    const key = vi.mocked(filesRepo.createFile).mock.calls[0]?.[0].key ?? '';
    vi.mocked(filesRepo.findFile).mockResolvedValue(fileRow({ key, isPublic: true }));

    const res = await request(app).get(`/api/v1/files/${String(upload.body.data[0].id)}/content`);
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body as Buffer, PNG)).toBe(0);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
  });

  it("hides other users' private files (404, with or without a token)", async () => {
    vi.mocked(filesRepo.findFile).mockResolvedValue(fileRow());
    expect((await request(app).get(`/api/v1/files/${ID}/content`)).status).toBe(404);
    const res = await request(app)
      .get(`/api/v1/files/${ID}`)
      .set('Authorization', await bearer());
    expect(res.status).toBe(404);
  });

  it('keeps non-ASCII file names intact', async () => {
    await request(app)
      .post('/api/v1/files')
      .set('Authorization', await bearer())
      .attach('files', PNG, 'résumé-日本.png');
    expect(vi.mocked(filesRepo.createFile).mock.calls[0]?.[0].originalName).toBe('résumé-日本.png');
  });

  it('downloads non-images as attachments', async () => {
    await request(app)
      .post('/api/v1/files')
      .set('Authorization', await bearer())
      .attach('files', Buffer.from('%PDF-1.7\n'), 'report.pdf');
    const key = vi.mocked(filesRepo.createFile).mock.calls[0]?.[0].key ?? '';
    vi.mocked(filesRepo.findFile).mockResolvedValue(
      fileRow({
        key,
        ownerId: 'user-1',
        mimeType: 'application/pdf',
        size: 9,
        originalName: 'report.pdf',
      }),
    );
    const res = await request(app)
      .get(`/api/v1/files/${ID}/content`)
      .set('Authorization', await bearer());
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename=report.pdf');
    expect(res.headers['cache-control']).toBe('private, no-store');
  });
});

describe('notifications are scoped to the recipient', () => {
  it("another user's notification id → 404, and the update is filtered by recipient", async () => {
    notification.findFirst.mockResolvedValue(null);
    const res = await request(app)
      .patch(`/api/v1/notifications/${ID}/read`)
      .set('Authorization', await bearer());
    expect(res.status).toBe(404);
    expect((notification.updateMany.mock.calls[0]?.[0] as { where: object }).where).toMatchObject({
      id: ID,
      userId: 'user-1',
    });
  });
});

describe('API documentation', () => {
  it('serves the OpenAPI document and Swagger UI outside production', async () => {
    const doc = await request(app).get('/api/docs/openapi.json');
    expect(doc.status).toBe(200);
    expect(doc.body.openapi).toBe('3.1.0');
    const ui = await request(app).get('/api/docs/');
    expect(ui.status).toBe(200);
    expect(ui.text).toContain('swagger-ui');
  });
});
