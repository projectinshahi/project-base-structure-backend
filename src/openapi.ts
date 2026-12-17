import { readFileSync } from 'node:fs';
import { config } from './config/index.js';
import { buildOpenApiDocument, type DocumentedRouter } from './core/openapi/document.js';
import { healthRouter } from './modules/health/health.routes.js';
import { modules } from './modules/registry.js';
import { routeDocs } from './modules/shared/route.js';

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

/** Every documented router with its mount path (mirrors createApp). */
export function documentedRouters(): DocumentedRouter[] {
  return [
    { prefix: '/health', routes: routeDocs(healthRouter) },
    ...modules.flatMap((m) => {
      if (!m.router) return [];
      const path = m.path ?? m.name;
      return [
        { prefix: `${config.app.apiPrefix}${path ? `/${path}` : ''}`, routes: routeDocs(m.router) },
      ];
    }),
  ];
}

/** The OpenAPI 3.1 document for the whole API (served at /api/docs, exported by `npm run openapi:export`). */
export function buildApiDocument() {
  return buildOpenApiDocument(documentedRouters(), {
    title: `${config.app.name} API`,
    version,
    description:
      'Responses use the envelope `{ success: true, data }` (lists add `meta`) and errors ' +
      '`{ success: false, error: { code, message, details? }, requestId }`. ' +
      'Send the access token as `Authorization: Bearer <token>`.',
  });
}
