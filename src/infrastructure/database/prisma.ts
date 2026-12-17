import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../../generated/prisma/client.js';
import { config } from '../../config/index.js';
import { logger } from '../logger/logger.js';

/**
 * Creates a Prisma client on the `pg` driver adapter. Works with Neon, any hosted PostgreSQL,
 * or a local server; only the connection string differs.
 * The pool connects lazily: creating the client never opens a connection, so the app boots
 * (and DB-independent tests run) without a reachable database.
 */
export function createPrismaClient(connectionString: string = config.database.url) {
  const adapter = new PrismaPg({
    connectionString,
    max: config.database.poolMax,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
  // Query errors are thrown and logged once by the error handler; warnings go through pino
  // (structured + redacted) instead of Prisma's own stdout printer.
  const client = new PrismaClient({ adapter, log: [{ emit: 'event', level: 'warn' }] });
  client.$on('warn', (event) => {
    logger.warn({ target: event.target }, `prisma: ${event.message}`);
  });
  return client;
}

/** Application-wide client. Import this; do not construct new clients in modules. */
export const prisma = createPrismaClient();

/** A client or an interactive-transaction client. Repositories accept either. */
export type DbClient = PrismaClient | Prisma.TransactionClient;

export async function disconnectDatabase(): Promise<void> {
  await prisma.$disconnect();
}
