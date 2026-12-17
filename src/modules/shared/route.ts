import type { Request, RequestHandler, Response, Router } from 'express';
import type { RequestSchemas, ValidatedInput } from '../../core/http/handler.js';
import { handler } from '../../core/http/handler.js';
import { requireTrustedOrigin } from '../../core/middleware/security.js';
import type { RouteDoc } from '../../core/openapi/document.js';
import { authenticate, authorize, optionalAuthenticate } from '../auth/auth.middleware.js';

/**
 * Declares an endpoint ONCE: Express route + enforcement + validation + OpenAPI documentation.
 * Because the same spec drives all four, the docs cannot drift from what is enforced:
 *  - auth 'bearer'  → `authenticate` is added (and 401 documented)
 *  - auth 'optional'→ authenticates only when a token is sent (public + private resources)
 *  - permissions    → `authorize(...)` is added (and 403 documented)
 *  - auth 'cookie'  → CSRF origin check is added
 *  - request        → bodies/queries/params validated by the same Zod schemas shown in the docs
 *
 * @example
 *   route(router, {
 *     method: 'get', path: '/:id', summary: 'Get an invoice', tags: ['Invoices'],
 *     auth: 'bearer', permissions: [INVOICE_PERMISSIONS.keys.read],
 *     request: { params: idParams },
 *     responses: { 200: { description: 'The invoice', schema: ok(invoiceSchema) } },
 *     errors: [404],
 *     handle: async ({ params }, req, res) => { sendOk(res, await service.get(params.id)); },
 *   });
 */
export interface RouteSpec<S extends RequestSchemas> extends Omit<
  RouteDoc,
  'body' | 'query' | 'params' | 'rateLimited'
> {
  request?: S;
  /** Runs after auth and before validation (rate limiters, multipart parsing, …). */
  middleware?: RequestHandler[];
  /** Set when `middleware` includes a rate limiter (documents 429). */
  rateLimited?: boolean;
  handle: (input: ValidatedInput<S>, req: Request, res: Response) => unknown;
}

const docs = new WeakMap<Router, RouteDoc[]>();

// eslint-disable-next-line @typescript-eslint/no-generated-empty-object-type -- "no request schemas"
export function route<S extends RequestSchemas = Record<never, never>>(
  router: Router,
  spec: RouteSpec<S>,
) {
  const { request, middleware = [], handle, ...doc } = spec;
  const chain: RequestHandler[] = [];
  if (spec.auth === 'bearer') chain.push(authenticate);
  if (spec.auth === 'optional') chain.push(optionalAuthenticate);
  if (spec.auth === 'cookie') chain.push(requireTrustedOrigin);
  if (spec.permissions?.length) chain.push(authorize(...spec.permissions));
  chain.push(...middleware);
  chain.push(handler((request ?? {}) as S, (input, req, res) => handle(input, req, res)));
  router[spec.method](spec.path, ...chain);

  const list = docs.get(router) ?? [];
  list.push({ ...doc, body: request?.body, query: request?.query, params: request?.params });
  docs.set(router, list);
}

/** Documentation recorded for a router (used to build the OpenAPI document). */
export function routeDocs(router: Router): readonly RouteDoc[] {
  return docs.get(router) ?? [];
}
