import cookieParser from 'cookie-parser';
import express from 'express';
import { pinoHttp } from 'pino-http';
import { config } from './config/index.js';
import { createErrorHandler } from './core/middleware/error-handler.js';
import { notFound } from './core/middleware/not-found.js';
import { corsPolicy, globalRateLimit, securityHeaders } from './core/middleware/security.js';
import { requestId } from './core/middleware/request-id.js';
import { httpLogSerializers, logger } from './infrastructure/logger/logger.js';
import { healthRouter } from './modules/health/health.routes.js';
import { modules } from './modules/registry.js';

/** Builds the Express app without listening — used by server.ts and by tests (supertest). */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Number of reverse proxies in front (Render: 1) so req.ip is the real client for rate limits.
  app.set('trust proxy', config.http.trustProxy);

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).id,
      autoLogging: { ignore: (req) => req.url.startsWith('/health') },
      // Never log token-like query values (e.g. links pasted with ?token=…).
      serializers: httpLogSerializers,
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
    }),
  );
  app.use(securityHeaders);
  app.use(corsPolicy);

  app.use('/health', healthRouter); // probes: no rate limit, no body parsing

  app.use(globalRateLimit);
  app.use(express.json({ limit: config.http.jsonBodyLimit }));
  app.use(cookieParser());

  const api = express.Router();
  for (const mod of modules) {
    if (mod.router) api.use(`/${mod.path ?? mod.name}`, mod.router);
  }
  app.use(config.app.apiPrefix, api);

  app.use(notFound);
  app.use(createErrorHandler(logger));
  return app;
}
