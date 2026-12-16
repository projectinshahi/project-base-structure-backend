import express from 'express';
import { pinoHttp } from 'pino-http';
import { config } from './config/index.js';
import { createErrorHandler } from './core/middleware/error-handler.js';
import { notFound } from './core/middleware/not-found.js';
import { requestId } from './core/middleware/request-id.js';
import { logger } from './infrastructure/logger/logger.js';
import { healthRouter } from './modules/health/health.routes.js';
import { modules } from './modules/registry.js';

/** Builds the Express app without listening — used by server.ts and by tests (supertest). */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).id,
      autoLogging: { ignore: (req) => req.url.startsWith('/health') },
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  app.use('/health', healthRouter);

  const api = express.Router();
  for (const mod of modules) {
    if (mod.router) api.use(`/${mod.path ?? mod.name}`, mod.router);
  }
  app.use(config.app.apiPrefix, api);

  app.use(notFound);
  app.use(createErrorHandler(logger));
  return app;
}
