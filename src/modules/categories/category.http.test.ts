import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app.js';
import { buildApiDocument } from '../../openapi.js';
import { recordAudit } from '../audit/audit.service.js';
import * as authRepo from '../auth/auth.repository.js';
import { signAccessToken } from '../auth/token.service.js';
import * as repo from './category.repository.js';

// Real app, middleware, validation and service. Mocked: repositories (no database) and audit writer.
vi.mock('../auth/auth.repository.js');
vi.mock('../audit/audit.service.js');
vi.mock('./category.repository.js');

const app = createApp();
const URL = '/api/v1/categories';
const ID = '0193c1d2-7a5e-7c3b-9f00-123456789abc';
const row: repo.CategoryRow = {
  id: ID,
  name: 'Home & Garden',
  slug: 'home-garden',
  description: null,
  isActive: true,
  createdBy: null,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  updatedAt: new Date('2026-12-01T00:00:00Z'),
};
const ALL = ['categories:read', 'categories:create', 'categories:update', 'categories:delete'];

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

async function call(method: 'get' | 'post' | 'patch' | 'delete', url: string, body?: object) {
  const { token } = await signAccessToken({ userId: 'user-1', sessionId: 'fam-1' });
  const req = request(app)[method](url).set('Authorization', `Bearer ${token}`);
  return body ? req.send(body) : req;
}

const duplicateSlug = () =>
  new PrismaClientKnownRequestError('x', { code: 'P2002', clientVersion: '7' });

beforeEach(() => {
  vi.resetAllMocks();
  as(ALL);
  vi.mocked(repo.findCategory).mockResolvedValue(row);
  vi.mocked(repo.createCategory).mockImplementation((d) =>
    Promise.resolve({ ...row, name: d.name, slug: d.slug }),
  );
  vi.mocked(repo.updateCategory).mockResolvedValue(row);
  vi.mocked(repo.deleteCategory).mockResolvedValue(row);
  vi.mocked(repo.listCategories).mockResolvedValue({ items: [row], total: 41 });
});

describe('categories: access', () => {
  it.each([
    ['get', URL, 'categories:read'],
    ['get', `${URL}/${ID}`, 'categories:read'],
    ['post', URL, 'categories:create'],
    ['patch', `${URL}/${ID}`, 'categories:update'],
    ['delete', `${URL}/${ID}`, 'categories:delete'],
  ] as const)('%s %s needs a token and %s', async (method, url, needed) => {
    expect((await request(app)[method](url)).status).toBe(401);
    as(ALL.filter((p) => p !== needed));
    expect((await call(method, url)).status).toBe(403);
    expect(repo.createCategory).not.toHaveBeenCalled();
    expect(repo.updateCategory).not.toHaveBeenCalled();
    expect(repo.deleteCategory).not.toHaveBeenCalled();
  });
});

describe('categories: list', () => {
  it('translates search, filter, sort and page into the query', async () => {
    const res = await call('get', `${URL}?q=gar&isActive=false&sort=-createdAt&page=2&pageSize=20`);
    expect(res.status).toBe(200);
    expect(res.body.meta).toEqual({ page: 2, pageSize: 20, totalItems: 41, totalPages: 3 });
    expect(res.body.data[0]).toMatchObject({ id: ID, createdAt: '2026-12-01T00:00:00.000Z' });
    const [where, page] = vi.mocked(repo.listCategories).mock.calls[0] ?? [];
    expect(where).toMatchObject({ isActive: false });
    expect(JSON.stringify(where)).toContain('"gar"');
    expect(page).toMatchObject({ skip: 20, take: 20 });
    expect(JSON.stringify(page?.orderBy)).toContain('"createdAt":"desc"');
  });

  it.each(['sort=slug', 'pageSize=101', 'isActive=maybe', 'unknown=1'])(
    'rejects ?%s',
    async (query) => {
      expect((await call('get', `${URL}?${query}`)).status).toBe(400);
    },
  );
});

describe('categories: write', () => {
  it('creates with a slug derived from the name, and audits it', async () => {
    const res = await call('post', URL, { name: '  Café & Bar ' });
    expect(res.status).toBe(201);
    expect(repo.createCategory).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Café & Bar',
        slug: 'cafe-bar',
        isActive: true,
        createdById: 'user-1',
      }),
    );
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'category.created', actorId: 'user-1', entityId: ID }),
    );
  });

  it.each([
    [{ name: '' }, 'name'],
    [{ name: 'x', slug: 'Not A Slug' }, 'slug'],
    [{ name: '日本' }, 'slug'],
  ])('rejects %j with a message on %s', async (body, field) => {
    const res = await call('post', URL, body);
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].field).toBe(field);
    expect(repo.createCategory).not.toHaveBeenCalled();
  });

  it('rejects fields the client may not set', async () => {
    expect((await call('post', URL, { name: 'x', createdById: ID })).status).toBe(400);
    expect((await call('patch', `${URL}/${ID}`, {})).status).toBe(400);
  });

  it('reports a duplicate on the field the user filled in', async () => {
    vi.mocked(repo.createCategory).mockRejectedValue(duplicateSlug());
    const byName = await call('post', URL, { name: 'Garden' });
    expect(byName.status).toBe(409);
    expect(byName.body.error.details[0].field).toBe('name');
    const bySlug = await call('post', URL, { name: 'Garden', slug: 'garden' });
    expect(bySlug.body.error.details[0].field).toBe('slug');
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('updates only the fields sent: a rename keeps the slug', async () => {
    expect((await call('patch', `${URL}/${ID}`, { name: 'Outdoor' })).status).toBe(200);
    expect(repo.updateCategory).toHaveBeenCalledWith(ID, {
      name: 'Outdoor',
      updatedById: 'user-1',
    });
  });

  it('deletes and audits; a missing category is a 404 and writes nothing', async () => {
    expect((await call('delete', `${URL}/${ID}`)).status).toBe(204);
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'category.deleted', entityId: ID }),
    );
    vi.mocked(repo.deleteCategory).mockClear();
    vi.mocked(repo.findCategory).mockResolvedValue(null);
    expect((await call('delete', `${URL}/${ID}`)).status).toBe(404);
    expect((await call('patch', `${URL}/${ID}`, { name: 'x' })).status).toBe(404);
    expect(repo.deleteCategory).not.toHaveBeenCalled();
  });
});

it('is documented in OpenAPI with a named schema', () => {
  const doc = JSON.stringify(buildApiDocument());
  expect(doc).toContain('"/api/v1/categories/{id}"');
  expect(doc).toContain('#/components/schemas/Category"');
});
