import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { Logger } from '../../infrastructure/logger/logger.js';
import { ensureInitialAdmin, seedEnvSchema } from './users.seed.js';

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

describe('ensureInitialAdmin', () => {
  const env = seedEnvSchema.parse({
    SEED_ADMIN_EMAIL: 'Boss@Example.com',
    SEED_ADMIN_PASSWORD: 'kT9#vQ2!xLm8@pZ',
  });
  const run = async (existing: object | null) => {
    const create = vi.fn().mockResolvedValue({ id: 'new' });
    const grant = vi.fn();
    const db = {
      role: { findUniqueOrThrow: () => Promise.resolve({ id: 'admin-role' }) },
      user: { findUnique: () => Promise.resolve(existing), create },
      userRole: { upsert: grant },
    } as unknown as PrismaClient;
    const error: unknown = await ensureInitialAdmin(db, env, {
      info: vi.fn(),
    } as unknown as Logger).catch((e: unknown) => e);
    return { create, grant, error };
  };

  it('creates the admin once, with a verified and normalized email', async () => {
    const { create, grant } = await run(null);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ email: 'boss@example.com' }) }),
    );
    expect(grant).toHaveBeenCalledOnce();
  });

  it('never promotes an account whose owner did not confirm the address', async () => {
    const squatter = await run({ id: 'u', emailVerifiedAt: null, roles: [] });
    expect(squatter.error).toBeInstanceOf(Error);
    expect(squatter.grant).not.toHaveBeenCalled();

    const owner = await run({ id: 'u', emailVerifiedAt: new Date(), roles: [] });
    expect(owner.create).not.toHaveBeenCalled(); // password untouched
    expect(owner.grant).toHaveBeenCalledOnce();
  });
});
