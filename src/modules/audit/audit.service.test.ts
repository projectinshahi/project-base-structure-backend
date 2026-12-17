import { describe, expect, it } from 'vitest';
import { sanitizeMetadata } from './audit.service.js';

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
