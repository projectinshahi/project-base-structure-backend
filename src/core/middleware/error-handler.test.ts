import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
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

  it('maps a unique violation to 409 naming the field, not the value', () => {
    // The shape @prisma/adapter-pg 7 really produces (adapter-pg convertDriverError, 23505).
    const violation = (table: string, constraint: object) =>
      prismaError('P2002', {
        table,
        driverAdapterError: { cause: { kind: 'UniqueConstraintViolation', constraint, table } },
      });
    const e = toAppError(violation('users', { index: 'users_email_key' }));
    expect(e).toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(e.details).toEqual([{ field: 'email', message: 'must be unique' }]);
    expect(
      toAppError(violation('users', { index: 'users_avatar_file_id_key' })).details?.[0]?.field,
    ).toBe('avatarFileId');
    expect(toAppError(violation('roles', { fields: ['name'] })).details?.[0]?.field).toBe('name');
    expect(toAppError(prismaError('P2002')).details).toEqual([]);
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
