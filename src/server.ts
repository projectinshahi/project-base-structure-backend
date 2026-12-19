import { createApp } from './app.js';
import { config } from './config/index.js';
import { disconnectDatabase } from './infrastructure/database/prisma.js';
import { startJobs, stopJobs } from './infrastructure/jobs/jobs.js';
import { logger } from './infrastructure/logger/logger.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

const server = createApp().listen(config.app.port, config.app.host, (listenError) => {
  if (listenError) {
    // Express 5 reports "port in use" and similar here instead of throwing.
    logger.fatal({ err: listenError }, 'Could not start the server');
    process.exitCode = 1;
    return;
  }
  logger.info(
    { port: config.app.port, env: config.env },
    `${config.app.name} API listening on http://${config.app.host}:${config.app.port}`,
  );
  // After listen: a slow/unavailable job backend must not block health checks.
  startJobs().catch((err: unknown) => {
    logger.error({ err }, 'Background jobs failed to start');
  });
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

  // Stop accepting connections, let in-flight requests and jobs finish, then release the DB pool.
  server.close((closeError) => {
    stopJobs()
      .catch((err: unknown) => {
        logger.error({ err }, 'Stopping jobs failed');
      })
      .then(disconnectDatabase)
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
