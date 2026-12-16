import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

const base = {
  APP_NAME: 'Test',
  FRONTEND_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgresql://app:pw@db.internal:5432/app',
  JWT_ACCESS_SECRET: 'a'.repeat(16) + 'b'.repeat(16),
};

describe('parseEnv', () => {
  it('applies defaults', () => {
    const env = parseEnv(base);
    expect(env).toMatchObject({ NODE_ENV: 'development', PORT: 4000, JWT_ACCESS_TTL: '15m' });
    expect(env.AUTH_REGISTRATION_ENABLED).toBe(true);
    expect(env.AUTH_EMAIL_VERIFICATION_REQUIRED).toBe(false);
  });

  it('fails fast listing every invalid variable without echoing values', () => {
    const secret = 'short-secret';
    expect(() =>
      parseEnv({ ...base, JWT_ACCESS_SECRET: secret, DATABASE_URL: 'mysql://x' }),
    ).toThrow(/JWT_ACCESS_SECRET[\s\S]*DATABASE_URL|DATABASE_URL[\s\S]*JWT_ACCESS_SECRET/);
    try {
      parseEnv({ ...base, JWT_ACCESS_SECRET: secret });
    } catch (e) {
      expect((e as Error).message).not.toContain(secret);
    }
  });

  it('requires APP_NAME (no hardcoded product name)', () => {
    const { APP_NAME: _omit, ...rest } = base;
    expect(() => parseEnv(rest)).toThrow(/APP_NAME/);
  });

  it('rejects template placeholders in production only', () => {
    const template = { ...base, DATABASE_URL: 'postgresql://USER:PASSWORD@HOST/DATABASE' };
    expect(() => parseEnv(template)).not.toThrow();
    expect(() => parseEnv({ ...template, NODE_ENV: 'production' })).toThrow(/DATABASE_URL/);
    expect(() =>
      parseEnv({
        ...base,
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'change-me-change-me-change-me-1234',
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('parses boolean feature flags strictly', () => {
    expect(
      parseEnv({ ...base, AUTH_REGISTRATION_ENABLED: 'false' }).AUTH_REGISTRATION_ENABLED,
    ).toBe(false);
    expect(() => parseEnv({ ...base, AUTH_REGISTRATION_ENABLED: 'yes' })).toThrow(
      /AUTH_REGISTRATION_ENABLED/,
    );
  });
});
