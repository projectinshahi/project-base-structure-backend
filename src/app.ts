import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { config } from './config/index.js';
import { createErrorHandler } from './core/middleware/error-handler.js';
import { notFound } from './core/middleware/not-found.js';
import { corsPolicy, globalRateLimit, securityHeaders } from './core/middleware/security.js';
import { requestId } from './core/middleware/request-id.js';
import { httpLogSerializers, logger } from './infrastructure/logger/logger.js';
import { healthRouter } from './modules/health/health.routes.js';
import { modules } from './modules/registry.js';
import { buildApiDocument } from './openapi.js';

/** Builds the Express app without listening — used by server.ts and by tests (supertest). */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Number of reverse proxies in front, so req.ip is the real client (DEPLOYMENT.md → "TRUST_PROXY").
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

  if (config.docs.enabled) mountApiDocs(app);

  const api = express.Router();
  for (const mod of modules) {
    if (mod.router) api.use(`/${mod.path ?? mod.name}`, mod.router);
  }
  app.use(config.app.apiPrefix, api);

  app.use(notFound);
  app.use(createErrorHandler(logger));
  return app;
}

/**
 * Swagger UI at /api/docs and the raw document at /api/docs/openapi.json (API_DOCS_ENABLED,
 * default: on outside production). The UI gets its own CSP; the API keeps the strict default.
 */
function mountApiDocs(app: express.Express) {
  const document = buildApiDocument();
  app.get('/api/docs/openapi.json', (_req, res) => {
    res.json(document);
  });
  app.use(
    '/api/docs',
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
        },
      },
    }),
    swaggerUi.serve,
    swaggerUi.setup(document, {
      customSiteTitle: document.info.title,
      swaggerOptions: { persistAuthorization: false, withCredentials: true },
    }),
  );
}
