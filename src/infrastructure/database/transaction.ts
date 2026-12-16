import type { Prisma } from '../../generated/prisma/client.js';
import { prisma } from './prisma.js';

export interface TransactionOptions {
  isolationLevel?: Prisma.TransactionIsolationLevel;
  /** Max time (ms) to wait for a connection from the pool. */
  maxWait?: number;
  /** Max time (ms) the transaction may run before it is rolled back. */
  timeout?: number;
}

const DEFAULTS = { maxWait: 5_000, timeout: 10_000 } satisfies TransactionOptions;

/**
 * Runs `fn` in one interactive transaction: everything commits together or rolls back together
 * when `fn` throws. Pass the `tx` client down to repositories.
 *
 * @example
 *   await withTransaction(async (tx) => {
 *     const user = await usersRepository.create(data, tx);
 *     await auditService.record({ action: 'user.created', entityId: user.id }, tx);
 *   });
 */
export function withTransaction<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  return prisma.$transaction(fn, { ...DEFAULTS, ...options });
}
