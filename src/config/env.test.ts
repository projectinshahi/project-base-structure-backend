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
    expect(env.AUTH_EMAIL_VERIFICATION).toBe('optional');
    expect(env.COOKIE_SAMESITE).toBe('strict');
    expect(env.CORS_ORIGINS).toBeUndefined();
  });

  it('validates auth/session settings', () => {
    expect(() => parseEnv({ ...base, AUTH_EMAIL_VERIFICATION: 'maybe' })).toThrow(
      /AUTH_EMAIL_VERIFICATION/,
    );
    expect(() => parseEnv({ ...base, JWT_ACCESS_TTL: '15 minutes' })).toThrow(/JWT_ACCESS_TTL/);
    expect(() => parseEnv({ ...base, REFRESH_TOKEN_TTL: '60d', SESSION_MAX_AGE: '30d' })).toThrow(
      /REFRESH_TOKEN_TTL/,
    );
    expect(() => parseEnv({ ...base, COOKIE_SAMESITE: 'none' })).toThrow(/COOKIE_SAMESITE/);
    expect(() =>
      parseEnv({ ...base, COOKIE_SAMESITE: 'none', COOKIE_SECURE: 'true' }),
    ).not.toThrow();
  });

  it('treats an empty DIRECT_URL as not set', () => {
    expect(parseEnv({ ...base, DIRECT_URL: '' }).DIRECT_URL).toBeUndefined();
  });

  it('rejects values that would be dangerous', () => {
    expect(() => parseEnv({ ...base, AUTH_DEFAULT_ROLE: 'admin' })).toThrow(/AUTH_DEFAULT_ROLE/);
    expect(() => parseEnv({ ...base, FRONTEND_URL: 'javascript:alert(1)' })).toThrow(
      /FRONTEND_URL/,
    );
  });

  it('requires secure cookies in production', () => {
    const prod = { ...base, NODE_ENV: 'production', JWT_ACCESS_SECRET: 'k'.repeat(40) };
    expect(() => parseEnv(prod)).not.toThrow();
    expect(() => parseEnv({ ...prod, COOKIE_SECURE: 'false' })).toThrow(/COOKIE_SECURE/);
    expect(parseEnv({ ...prod, COOKIE_SECURE: '' }).COOKIE_SECURE).toBeUndefined();
  });

  it('normalizes CORS_ORIGINS and rejects invalid entries', () => {
    expect(
      parseEnv({ ...base, CORS_ORIGINS: 'https://a.example.com/, https://b.example.com:8443/x' })
        .CORS_ORIGINS,
    ).toEqual(['https://a.example.com', 'https://b.example.com:8443']);
    expect(() => parseEnv({ ...base, CORS_ORIGINS: 'not a url' })).toThrow(/CORS_ORIGINS/);
  });

  it('refuses the renamed AUTH_EMAIL_VERIFICATION_REQUIRED instead of ignoring it', () => {
    expect(() => parseEnv({ ...base, AUTH_EMAIL_VERIFICATION_REQUIRED: 'true' })).toThrow(
      /AUTH_EMAIL_VERIFICATION_REQUIRED: renamed/,
    );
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

  it('Phase 4 services work with no credentials while disabled (defaults)', () => {
    const env = parseEnv(base);
    expect(env).toMatchObject({
      MAIL_DRIVER: 'log',
      STORAGE_DRIVER: 'local',
      JOBS_DRIVER: 'inline',
      MAIL_BRAND_COLOR: '#2563eb',
      UPLOAD_MAX_FILE_SIZE_MB: 10,
    });
    // Empty template values mean "not set".
    const blank = parseEnv({ ...base, SMTP_PORT: '', MAIL_BRAND_COLOR: '', API_DOCS_ENABLED: '' });
    expect(blank.SMTP_PORT).toBeUndefined();
    expect(blank.MAIL_BRAND_COLOR).toBe('#2563eb');
    expect(blank.API_DOCS_ENABLED).toBeUndefined();
  });

  it('requires provider settings only for the selected driver', () => {
    expect(() => parseEnv({ ...base, MAIL_DRIVER: 'smtp' })).toThrow(/SMTP_HOST: required/);
    expect(() => parseEnv({ ...base, STORAGE_DRIVER: 's3', S3_BUCKET: 'b' })).toThrow(
      /S3_SECRET_ACCESS_KEY: required/,
    );
    expect(() => parseEnv({ ...base, STORAGE_PUBLIC_DRIVER: 'cloudinary' })).toThrow(
      /CLOUDINARY_API_SECRET: required/,
    );
    expect(() => parseEnv({ ...base, STORAGE_PUBLIC_DRIVER: 's3' })).toThrow(/S3_BUCKET: required/);
  });

  it('keeps private files off publicly delivered storage', () => {
    // Cloudinary delivery URLs are public, so it can only hold public files (avatars).
    expect(() => parseEnv({ ...base, STORAGE_DRIVER: 'cloudinary' })).toThrow(
      /STORAGE_DRIVER: must be local or s3/,
    );
    const env = parseEnv({
      ...base,
      STORAGE_PUBLIC_DRIVER: 'cloudinary',
      CLOUDINARY_CLOUD_NAME: 'demo',
      CLOUDINARY_API_KEY: 'key',
      CLOUDINARY_API_SECRET: 'secret',
    });
    expect(env).toMatchObject({ STORAGE_DRIVER: 'local', STORAGE_PUBLIC_DRIVER: 'cloudinary' });
    expect(parseEnv({ ...base, STORAGE_PUBLIC_DRIVER: '' }).STORAGE_PUBLIC_DRIVER).toBeUndefined();
    expect(() => parseEnv({ ...base, SMTP_PORT: '0' })).toThrow(/SMTP_PORT/);
    expect(() => parseEnv({ ...base, UPLOAD_ALLOWED_TYPES: 'image/svg+xml' })).toThrow(
      /UPLOAD_ALLOWED_TYPES/,
    );
    expect(() => parseEnv({ ...base, MAIL_BRAND_COLOR: 'blue' })).toThrow(/MAIL_BRAND_COLOR/);
  });

  it('production: no Mailpit, smtp needs MAIL_FROM', () => {
    const prod = { ...base, NODE_ENV: 'production', JWT_ACCESS_SECRET: 'k'.repeat(40) };
    expect(() => parseEnv({ ...prod, MAIL_DRIVER: 'mailpit' })).toThrow(/development only/);
    expect(() => parseEnv({ ...prod, MAIL_DRIVER: 'smtp', SMTP_HOST: 'smtp.example.com' })).toThrow(
      /MAIL_FROM/,
    );
  });
});
