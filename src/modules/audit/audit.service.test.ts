import { describe, expect, it, vi } from 'vitest';
import type { DbClient } from '../../infrastructure/database/prisma.js';
import { recordAudit, sanitizeMetadata } from './audit.service.js';

const prisma = vi.hoisted(() => ({
  auditLog: { create: vi.fn().mockRejectedValue(new Error('db down')) },
}));
vi.mock('../../infrastructure/database/prisma.js', () => ({ prisma }));

describe('recordAudit failures', () => {
  it('never break the operation, unless the record is part of a transaction', async () => {
    await expect(recordAudit({ action: 'x.y' })).resolves.toBeUndefined();
    const tx = { ...prisma } as unknown as DbClient;
    await expect(recordAudit({ action: 'x.y' }, tx)).rejects.toThrow('db down');
  });
});

describe('sanitizeMetadata (audit logs never store credentials or raw tokens)', () => {
  it('redacts sensitive keys at any depth and keeps the rest', () => {
    const at = new Date('2026-12-17T10:00:00Z');
    expect(
      sanitizeMetadata({
        email: 'ada@example.com',
        password: 'p',
        newPassword: 'p',
        refreshToken: 't',
        nested: {
          apiKey: 'k',
          api_key: 'k',
          clientSecret: 's',
          Authorization: 'Bearer x',
          ok: [1, { cookie: 'c' }],
        },
        at,
      }),
    ).toEqual({
      email: 'ada@example.com',
      password: '[REDACTED]',
      newPassword: '[REDACTED]',
      refreshToken: '[REDACTED]',
      nested: {
        apiKey: '[REDACTED]',
        api_key: '[REDACTED]',
        clientSecret: '[REDACTED]',
        Authorization: '[REDACTED]',
        ok: [1, { cookie: '[REDACTED]' }],
      },
      at: '2026-12-17T10:00:00.000Z',
    });
  });

  it('bounds depth and drops non-JSON values', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    expect(JSON.stringify(sanitizeMetadata(deep))).toContain('[TRUNCATED]');
    expect(sanitizeMetadata({ fn: () => 1 })).toEqual({ fn: null });
  });
});
