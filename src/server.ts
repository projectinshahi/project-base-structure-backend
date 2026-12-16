import { createApp } from './app.js';
import { config } from './config/index.js';
import { disconnectDatabase } from './infrastructure/database/prisma.js';
import { logger } from './infrastructure/logger/logger.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

const server = createApp().listen(config.app.port, config.app.host, () => {
  logger.info(
    { port: config.app.port, env: config.env },
    `${config.app.name} API listening on http://${config.app.host}:${config.app.port}`,
  );
});

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  const force = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  force.unref();

  // Stop accepting connections, let in-flight requests finish, then release the DB pool.
  server.close((closeError) => {
    disconnectDatabase()
      .catch((err: unknown) => {
        logger.error({ err }, 'Database disconnect failed');
      })
      .finally(() => process.exit(closeError ? 1 : 0));
  });
}

process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  shutdown('SIGINT');
});
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  shutdown('unhandledRejection');
});
