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

  it('maps Prisma unique violation to 409 CONFLICT naming fields, not values', () => {
    const e = toAppError(prismaError('P2002', { target: ['slug'] }));
    expect(e).toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(e.details).toEqual([{ field: 'slug', message: 'must be unique' }]);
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
    expect(toAppError({ type: 'entity.parse.failed' }).status).toBe(400);
    expect(toAppError({ type: 'entity.too.large' })).toMatchObject({
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
    });
  });

  it('hides unknown errors behind a generic 500', () => {
    const e = toAppError(new Error('connection string postgres://secret@host'));
    expect(e).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
    expect(e.message).not.toContain('secret');
  });
});
