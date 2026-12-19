import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { toAppError } from '../../src/core/middleware/error-handler.js';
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

  // Probes use the core Role table, so these tests survive removal of the sample module.
  const probe = (kind: string) => `${kind}-${Date.now().toString()}`;
  afterAll(() => prisma.role.deleteMany({ where: { name: { startsWith: 'tx-' } } }));

  it('withTransaction rolls back every write when the callback throws', async () => {
    const name = probe('tx-rollback');
    await expect(
      withTransaction(async (tx) => {
        await tx.role.create({ data: { name } });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await prisma.role.findUnique({ where: { name } })).toBeNull();
  });

  it('withTransaction commits when the callback succeeds', async () => {
    const name = probe('tx-commit');
    await withTransaction((tx) => tx.role.create({ data: { name } }));
    expect(await prisma.role.findUnique({ where: { name } })).not.toBeNull();
  });

  it('a real unique violation maps to 409 naming the field', async () => {
    const name = probe('tx-dup');
    await prisma.role.create({ data: { name } });
    const error: unknown = await prisma.role.create({ data: { name } }).catch((e: unknown) => e);
    expect(toAppError(error)).toMatchObject({ status: 409, details: [{ field: 'name' }] });
  });

  it('a real composite unique violation names every field', async () => {
    const data = {
      driver: 'local',
      key: probe('tx-dup'),
      originalName: 'a.png',
      mimeType: 'image/png',
      size: 1,
    };
    const { id } = await prisma.file.create({ data });
    const error: unknown = await prisma.file.create({ data }).catch((e: unknown) => e);
    await prisma.file.delete({ where: { id } });
    expect(toAppError(error)).toMatchObject({
      status: 409,
      details: [{ field: 'driver' }, { field: 'key' }],
    });
  });
});
