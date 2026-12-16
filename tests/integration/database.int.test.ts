import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infrastructure/database/prisma.js';
import { withTransaction } from '../../src/infrastructure/database/transaction.js';
import { collectPermissions } from '../../src/modules/registry.js';

afterAll(() => prisma.$disconnect());

describe('database (integration — requires TEST database)', () => {
  it('readiness probe reports the database as up', async () => {
    const res = await request(createApp()).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.data.checks.database.status).toBe('up');
  });

  it('seed synchronized every permission declared in code and the system roles', async () => {
    const keys = collectPermissions()
      .map((p) => p.key)
      .sort();
    const stored = (await prisma.permission.findMany({ select: { key: true } }))
      .map((p) => p.key)
      .sort();
    expect(stored).toEqual(keys);
    const admin = await prisma.role.findUniqueOrThrow({
      where: { name: 'admin' },
      include: { _count: { select: { permissions: true } } },
    });
    expect(admin._count.permissions).toBe(keys.length);
  });

  it('withTransaction rolls back every write when the callback throws', async () => {
    const slug = `tx-rollback-${Date.now()}`;
    await expect(
      withTransaction(async (tx) => {
        await tx.category.create({ data: { name: 'Rollback probe', slug } });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await prisma.category.findUnique({ where: { slug } })).toBeNull();
  });

  it('withTransaction commits when the callback succeeds', async () => {
    const slug = `tx-commit-${Date.now()}`;
    await withTransaction((tx) => tx.category.create({ data: { name: 'Commit probe', slug } }));
    expect(await prisma.category.findUnique({ where: { slug } })).not.toBeNull();
  });

  it('unique violations surface as 409-mappable Prisma errors', async () => {
    const slug = `dup-${Date.now()}`;
    await prisma.category.create({ data: { name: 'Dup', slug } });
    await expect(prisma.category.create({ data: { name: 'Dup', slug } })).rejects.toMatchObject({
      code: 'P2002',
    });
  });
});
