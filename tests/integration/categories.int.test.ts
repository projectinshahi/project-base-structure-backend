import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { hashPassword } from '../../src/core/security/password.js';
import { prisma } from '../../src/infrastructure/database/prisma.js';

// Sample module against the real TEST database. NOT YET EXECUTED: pending a Neon TEST branch.
// Delete this file together with src/modules/categories.

const app = createApp();
const URL = '/api/v1/categories';
const PASSWORD = 'integration pass 1';
const run = Date.now().toString();
let admin: string;
let member: string;

async function login(roleName: string) {
  const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
  const email = `cat-${roleName}-${run}@example.test`;
  await prisma.user.create({
    data: {
      email,
      name: roleName,
      passwordHash: await hashPassword(PASSWORD),
      emailVerifiedAt: new Date(),
      roles: { create: { roleId: role.id } },
    },
  });
  const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
  return `Bearer ${res.body.data.accessToken as string}`;
}

beforeAll(async () => {
  admin = await login('admin');
  member = await login('user');
});
afterAll(() => prisma.$disconnect());

describe('categories (integration — requires TEST database)', () => {
  it('create → duplicate → search → rename → delete, with an audit trail', async () => {
    const name = `Garden ${run}`;
    const created = await request(app).post(URL).set('Authorization', admin).send({ name });
    expect(created.status).toBe(201);
    const { id, slug } = created.body.data as { id: string; slug: string };
    expect(slug).toBe(`garden-${run}`);

    const duplicate = await request(app).post(URL).set('Authorization', admin).send({ name });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.details[0].field).toBe('name');

    const found = await request(app)
      .get(`${URL}?q=GARDEN ${run}&isActive=true`)
      .set('Authorization', member);
    expect(found.body.data).toMatchObject([{ id }]);

    const renamed = await request(app)
      .patch(`${URL}/${id}`)
      .set('Authorization', admin)
      .send({ name: `Outdoor ${run}`, isActive: false });
    expect(renamed.body.data).toMatchObject({ slug, isActive: false });

    await request(app).delete(`${URL}/${id}`).set('Authorization', admin).expect(204);
    await request(app).get(`${URL}/${id}`).set('Authorization', admin).expect(404);
    const audit = await prisma.auditLog.findMany({
      where: { entityId: id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual([
      'category.created',
      'category.updated',
      'category.deleted',
    ]);
  });

  it('a member can read but not write', async () => {
    await request(app).get(URL).set('Authorization', member).expect(200);
    await request(app).post(URL).set('Authorization', member).send({ name: 'x' }).expect(403);
  });
});
