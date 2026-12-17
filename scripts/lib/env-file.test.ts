import { describe, expect, it } from 'vitest';
import { formatValue, isPlaceholder, mergeEnvTemplate, parseEnvText } from './env-file.js';

const TEMPLATE = [
  '# App',
  'APP_NAME="My App"',
  'DATABASE_URL=postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require',
  'JWT_ACCESS_SECRET=',
  'PORT=4000',
  '',
].join('\n');

describe('mergeEnvTemplate', () => {
  it('creates a new file from the template with the given answers applied', () => {
    const r = mergeEnvTemplate(TEMPLATE, null, {
      JWT_ACCESS_SECRET: 'generated',
      DATABASE_URL: 'postgresql://u:p@db.example.net/app',
      APP_NAME: 'Acme Portal', // answers replace real defaults too
      PORT: '4000', // same as the template: untouched, not reported
    });
    const env = parseEnvText(r.text);
    expect(env.JWT_ACCESS_SECRET).toBe('generated');
    expect(env.DATABASE_URL).toBe('postgresql://u:p@db.example.net/app');
    expect(env.APP_NAME).toBe('Acme Portal');
    expect(env.PORT).toBe('4000');
    expect(r.text).toContain('# App');
    expect(r.written.sort()).toEqual(['APP_NAME', 'DATABASE_URL', 'JWT_ACCESS_SECRET']);
  });

  it('never modifies existing values — even empty ones — and appends only missing keys', () => {
    const existing = 'APP_NAME=Client Portal\nJWT_ACCESS_SECRET=\n';
    const r = mergeEnvTemplate(TEMPLATE, existing, { JWT_ACCESS_SECRET: 'new', PORT: '5000' });
    expect(r.text.startsWith(existing)).toBe(true);
    const env = parseEnvText(r.text);
    expect(env.APP_NAME).toBe('Client Portal');
    expect(env.JWT_ACCESS_SECRET).toBe('');
    expect(env.PORT).toBe('5000');
    expect(r.written.sort()).toEqual(['DATABASE_URL', 'PORT']);
  });

  it('is idempotent: a second run changes nothing', () => {
    const first = mergeEnvTemplate(TEMPLATE, null, { JWT_ACCESS_SECRET: 's' });
    const second = mergeEnvTemplate(TEMPLATE, first.text, { JWT_ACCESS_SECRET: 'other' });
    expect(second.changed).toBe(false);
    expect(second.text).toBe(first.text);
  });

  it('quotes values that contain spaces or special characters', () => {
    const r = mergeEnvTemplate('APP_NAME=\n', null, { APP_NAME: 'Acme "North" #1' });
    expect(parseEnvText(r.text).APP_NAME).toBe('Acme "North" #1');
  });
});

describe('formatValue', () => {
  it('round-trips values with quotes and hashes through the Node env parser', () => {
    for (const v of ['plain', 'two words', 'has #hash', `it's`, 'say "hi"', `both ' and "`]) {
      expect(parseEnvText(`K=${formatValue(v)}`).K).toBe(v);
    }
  });
  it('rejects values it cannot represent safely', () => {
    expect(() => formatValue('a\nb')).toThrow(/single-line/);
    expect(() => formatValue(`' " \``)).toThrow(/cannot be written/);
  });
});

describe('isPlaceholder', () => {
  it.each([undefined, '', '   ', 'postgresql://USER:PASSWORD@HOST/DATABASE', 'change-me'])(
    'treats %j as a placeholder',
    (v) => {
      expect(isPlaceholder(v)).toBe(true);
    },
  );
  it('accepts real values', () => {
    expect(isPlaceholder('postgresql://app:s3cret@ep-cool-1.eu.aws.neon.tech/app')).toBe(false);
  });
});
