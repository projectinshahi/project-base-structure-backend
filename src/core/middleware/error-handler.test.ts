import { readdirSync, readFileSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PrismaClient } from '../../generated/prisma/client.js';
import { AppError } from '../http/app-error.js';
import { toAppError } from './error-handler.js';

const prismaError = (code: string, meta?: Record<string, unknown>) =>
  new PrismaClientKnownRequestError('db error', { code, clientVersion: 'test', meta });

describe('toAppError', () => {
  it('passes AppError through unchanged', () => {
    const e = AppError.forbidden();
    expect(toAppError(e)).toBe(e);
  });

  it('maps ZodError to VALIDATION_ERROR with field details', () => {
    const result = z.object({ name: z.string().min(2) }).safeParse({ name: 'x' });
    const e = toAppError(result.error);
    expect(e).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(e.details?.[0]?.field).toBe('name');
  });

  it('maps Prisma record-not-found to 404 and FK violation to 409', () => {
    expect(toAppError(prismaError('P2025')).status).toBe(404);
    expect(toAppError(prismaError('P2003')).status).toBe(409);
  });

  it('maps database connectivity failures to 503 SERVICE_UNAVAILABLE', () => {
    for (const code of ['P1001', 'P1002', 'P2024']) {
      expect(toAppError(prismaError(code))).toMatchObject({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
      });
    }
  });

  it('reports each unknown key of a strict object as its own field', () => {
    const result = z.strictObject({ a: z.string() }).safeParse({ a: 'x', role: 1, status: 2 });
    expect(toAppError(result.error).details).toEqual([
      { field: 'role', message: 'Unknown field' },
      { field: 'status', message: 'Unknown field' },
    ]);
  });

  it('maps body-parser errors', () => {
    const httpError = (status: number, type?: string) =>
      toAppError(Object.assign(new Error('raw detail'), { status, type }));
    expect(httpError(400, 'entity.parse.failed').message).toBe('Malformed JSON body');
    expect(httpError(413, 'entity.too.large').code).toBe('PAYLOAD_TOO_LARGE');
    expect(httpError(415, 'charset.unsupported').code).toBe('UNSUPPORTED_MEDIA_TYPE');
    // e.g. GET /users/%E0%A4%A
    expect(httpError(400)).toMatchObject({ status: 400, message: 'Malformed request' });
    expect(httpError(500).status).toBe(500);
  });

  it('maps an unreachable or overloaded database to 503', () => {
    for (const code of ['P1001', 'P1008', 'P1017', 'P2024', 'P2028', 'ECONNREFUSED']) {
      expect(toAppError(prismaError(code)).status).toBe(503);
    }
    expect(toAppError(Object.assign(new Error('x'), { code: 'ECONNRESET' })).status).toBe(503);
  });

  it('hides unknown errors behind a generic 500', () => {
    const e = toAppError(new Error('connection string postgres://secret@host'));
    expect(e).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
    expect(e.message).not.toContain('secret');
  });
});

describe('toAppError: unique violations', () => {
  /**
   * The error Prisma itself throws. Only the network is replaced: PostgreSQL's reply goes through
   * the real adapter and client, so a Prisma update that changes the metadata fails here, without
   * a database. Don't write the metadata by hand; a wrong guess once hid a bug.
   */
  async function violation(reply: { table?: string; constraint?: string; detail?: string }) {
    const pool = new pg.Pool();
    pool.query = () =>
      Promise.reject(
        Object.assign(new pg.DatabaseError('duplicate key value', 0, 'error'), {
          severity: 'ERROR',
          code: '23505',
          ...reply,
        }),
      );
    const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    // Which model is queried doesn't matter: in a nested write another table may be the one.
    return prisma.role.create({ data: { name: 'x' } }).then(
      () => expect.unreachable('the query must fail'),
      (err: unknown) => err,
    );
  }
  const fieldsOf = (err: unknown) => toAppError(err).details?.map((d) => d.field);

  it('is a 409 naming the field, without values or database names', async () => {
    const e = toAppError(
      await violation({
        table: 'users',
        constraint: 'users_avatar_file_id_key',
        detail: 'Key (avatar_file_id)=(secret-value) already exists.',
      }),
    );
    expect(e).toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(e.details).toEqual([{ field: 'avatarFileId', message: 'must be unique' }]);
    expect(JSON.stringify([e.message, e.details])).not.toMatch(/secret-value|avatar_file_id|_key/);
  });

  it('names every field of a composite constraint', async () => {
    const err = await violation({ table: 'files', constraint: 'files_driver_key_key' });
    expect(fieldsOf(err)).toEqual(['driver', 'key']);
  });

  it('names the right fields for every unique index in the migrations', async () => {
    const dir = new URL('../../../prisma/migrations/', import.meta.url);
    const sql = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => readFileSync(new URL(`${entry.name}/migration.sql`, dir), 'utf8'))
      .join('\n');
    const indexes = [...sql.matchAll(/CREATE UNIQUE INDEX "(.+?)" ON "(.+?)"\((.+?)\)/g)];
    expect(indexes.length).toBeGreaterThan(0);

    for (const [, constraint, table, columns = ''] of indexes) {
      const expected = columns
        .replaceAll('"', '')
        .split(', ')
        .map((column) => column.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase()));
      expect(fieldsOf(await violation({ table, constraint })), constraint).toEqual(expected);
    }
  });

  it('uses the column list when PostgreSQL gives no constraint name', async () => {
    // The adapter then has no table either, so Prisma reports the queried model (Role).
    expect(fieldsOf(await violation({ detail: 'Key (is_system, name)=(f, x) exists.' }))).toEqual([
      'isSystem',
      'name',
    ]);
    expect(
      fieldsOf(await violation({ detail: 'Key (name, internal_col)=(x, y) exists.' })),
    ).toEqual([]);
  });

  it('stays a 409 without fields when they cannot be told', async () => {
    const replies = [
      {}, // nothing but the error code
      { table: 'roles', constraint: 'roles_pkey' },
      { table: 'roles', constraint: 'custom_internal_name' },
      { table: 'roles', constraint: 'roles_lower_internal_key' },
      { table: 'unmanaged_table', constraint: 'unmanaged_table_email_key' },
    ];
    for (const reply of replies) {
      const e = toAppError(await violation(reply));
      expect(e, JSON.stringify(reply)).toMatchObject({ status: 409, details: [] });
    }
  });

  it('survives metadata of an unexpected shape', () => {
    const metas = [
      undefined,
      {},
      { modelName: 'Role' },
      { modelName: 7, driverAdapterError: null },
      { modelName: 'Role', driverAdapterError: { cause: 'text' } },
      { modelName: 'Role', driverAdapterError: { cause: { constraint: { fields: 'name' } } } },
      {
        modelName: 'NoSuchModel',
        driverAdapterError: { cause: { constraint: { fields: ['x'] } } },
      },
    ];
    for (const meta of metas) {
      expect(toAppError(prismaError('P2002', meta))).toMatchObject({ status: 409, details: [] });
    }
  });
});
