import { z } from 'zod';
import { hashPassword, PASSWORD_MAX_LENGTH } from '../../core/security/password.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { Logger } from '../../infrastructure/logger/logger.js';

const ADMIN_PASSWORD_MIN_LENGTH = 12;

/**
 * Seed-only settings. There are NO default credentials: the initial admin is created only when
 * both SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are explicitly provided.
 */
export const seedEnvSchema = z
  .object({
    SEED_ADMIN_EMAIL: z
      .email()
      .optional()
      .or(z.literal('').transform(() => undefined)),
    SEED_ADMIN_PASSWORD: z
      .string()
      .min(ADMIN_PASSWORD_MIN_LENGTH, `must be at least ${ADMIN_PASSWORD_MIN_LENGTH} characters`)
      .max(PASSWORD_MAX_LENGTH)
      .refine((v) => !/change[-_ ]?me|password|placeholder|admin123/i.test(v), 'is too weak')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    SEED_ADMIN_NAME: z.string().trim().min(1).default('Administrator'),
    SEED_SAMPLE_DATA: z.enum(['true', 'false']).default('true'),
  })
  .refine((v) => Boolean(v.SEED_ADMIN_EMAIL) === Boolean(v.SEED_ADMIN_PASSWORD), {
    error: 'SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD must be set together (or both left empty)',
  });

export type SeedEnv = z.infer<typeof seedEnvSchema>;

/**
 * Creates the initial admin if it does not exist, and ensures it has the admin role.
 * An existing user's password is NEVER changed by the seed.
 */
export async function ensureInitialAdmin(db: PrismaClient, env: SeedEnv, logger: Logger) {
  if (!env.SEED_ADMIN_EMAIL || !env.SEED_ADMIN_PASSWORD) {
    logger.info('No SEED_ADMIN_EMAIL/SEED_ADMIN_PASSWORD provided — skipping initial admin');
    return;
  }
  const email = env.SEED_ADMIN_EMAIL.trim().toLowerCase();
  const adminRole = await db.role.findUniqueOrThrow({ where: { name: 'admin' } });

  const existing = await db.user.findUnique({
    where: { email },
    select: {
      id: true,
      emailVerifiedAt: true,
      roles: { where: { roleId: adminRole.id }, select: { roleId: true } },
    },
  });
  // Sign-up is open to anyone: an unverified account may not belong to the address's owner.
  if (existing && !existing.emailVerifiedAt && !existing.roles.length) {
    throw new Error(
      'An account with SEED_ADMIN_EMAIL already exists but its email is not verified, so it was not ' +
        'made an administrator. Verify or delete that account, or use another SEED_ADMIN_EMAIL.',
    );
  }
  const user =
    existing ??
    (await db.user.create({
      data: {
        email,
        name: env.SEED_ADMIN_NAME,
        passwordHash: await hashPassword(env.SEED_ADMIN_PASSWORD),
        emailVerifiedAt: new Date(),
      },
      select: { id: true },
    }));

  await db.userRole.upsert({
    where: { userId_roleId: { userId: user.id, roleId: adminRole.id } },
    update: {},
    create: { userId: user.id, roleId: adminRole.id },
  });
  logger.info({ email, created: !existing }, 'Initial admin ensured');
}
