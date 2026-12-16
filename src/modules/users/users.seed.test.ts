import { describe, expect, it } from 'vitest';
import { seedEnvSchema } from './users.seed.js';

describe('seedEnvSchema (no default admin credentials)', () => {
  it('allows no admin at all', () => {
    expect(seedEnvSchema.parse({}).SEED_ADMIN_EMAIL).toBeUndefined();
    expect(
      seedEnvSchema.parse({ SEED_ADMIN_EMAIL: '', SEED_ADMIN_PASSWORD: '' }).SEED_ADMIN_PASSWORD,
    ).toBeUndefined();
  });
  it('requires email and password together', () => {
    expect(() => seedEnvSchema.parse({ SEED_ADMIN_EMAIL: 'a@b.co' })).toThrow(/set together/);
    expect(() => seedEnvSchema.parse({ SEED_ADMIN_PASSWORD: 'Very-Long-Pass-123' })).toThrow(
      /set together/,
    );
  });
  it('rejects short or obviously weak admin passwords', () => {
    expect(() =>
      seedEnvSchema.parse({ SEED_ADMIN_EMAIL: 'a@b.co', SEED_ADMIN_PASSWORD: 'short' }),
    ).toThrow();
    expect(() =>
      seedEnvSchema.parse({ SEED_ADMIN_EMAIL: 'a@b.co', SEED_ADMIN_PASSWORD: 'password12345' }),
    ).toThrow(/weak/);
  });
  it('accepts an explicit strong admin', () => {
    const env = seedEnvSchema.parse({
      SEED_ADMIN_EMAIL: 'a@b.co',
      SEED_ADMIN_PASSWORD: 'kT9#vQ2!xLm8@pZ',
    });
    expect(env.SEED_ADMIN_EMAIL).toBe('a@b.co');
  });
});
