import { z } from 'zod';
import { ErrorCode } from '../http/app-error.js';

/**
 * OpenAPI 3.1 document built from the SAME Zod schemas that validate requests, using Zod 4's
 * native JSON Schema output (OpenAPI 3.1 = JSON Schema 2020-12). Schemas with `.meta({ id })`
 * become reusable `components.schemas` entries — those names become the frontend's types.
 */

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';
export type RouteAuth = 'none' | 'bearer' | 'cookie' | 'optional';

export interface ResponseDoc {
  description: string;
  /** Response body schema (already wrapped in the envelope by the caller). Omit for 204/302. */
  schema?: z.ZodType;
  example?: unknown;
  contentType?: string;
}

export interface RouteDoc {
  method: HttpMethod;
  /** Express-style path relative to the router, e.g. "/:id". */
  path: string;
  summary: string;
  description?: string;
  tags: string[];
  auth: RouteAuth;
  permissions?: readonly string[];
  body?: z.ZodType;
  query?: z.ZodType;
  params?: z.ZodType;
  /** multipart/form-data upload: field name → single or multiple files (+ optional text fields). */
  multipart?: { files: Record<string, 'single' | 'multiple'>; description?: string };
  responses: Record<number, ResponseDoc>;
  /** Additional documented error statuses (400/401/403/429 are added automatically when applicable). */
  errors?: readonly number[];
  rateLimited?: boolean;
}

export interface DocumentedRouter {
  /** Mount path relative to the server root, e.g. "/api/v1/users". */
  prefix: string;
  routes: readonly RouteDoc[];
}

type JsonSchema = Record<string, unknown>;

const ERROR_DESCRIPTIONS: Record<number, [string, ErrorCode]> = {
  400: ['Validation failed or invalid request', ErrorCode.VALIDATION_ERROR],
  401: ['Missing, invalid or expired credentials', ErrorCode.UNAUTHENTICATED],
  403: ['Authenticated but not allowed', ErrorCode.FORBIDDEN],
  404: ['Resource not found', ErrorCode.NOT_FOUND],
  409: ['Conflict with existing data', ErrorCode.CONFLICT],
  413: ['Payload too large', ErrorCode.PAYLOAD_TOO_LARGE],
  415: ['Unsupported media type', ErrorCode.UNSUPPORTED_MEDIA_TYPE],
  429: ['Too many requests', ErrorCode.RATE_LIMITED],
  503: ['A dependency (database, storage) is unavailable', ErrorCode.SERVICE_UNAVAILABLE],
};

export const errorBodySchema = z
  .object({
    success: z.literal(false),
    error: z.object({
      code: z.enum(Object.values(ErrorCode) as [ErrorCode, ...ErrorCode[]]),
      message: z.string(),
      details: z.array(z.object({ field: z.string().optional(), message: z.string() })).optional(),
    }),
    requestId: z.string().optional(),
  })
  .meta({ id: 'ErrorResponse', description: 'Standard error envelope' });

function errorExample(status: number) {
  const [message, code] = ERROR_DESCRIPTIONS[status] ?? ['Error', ErrorCode.INTERNAL_ERROR];
  return {
    success: false,
    error: {
      code,
      message,
      ...(status === 400
        ? { details: [{ field: 'email', message: 'Enter a valid email address' }] }
        : {}),
    },
    requestId: '0193c1d2-7a5e-7c3b-9f00-123456789abc',
  };
}

/** Converts a Zod schema; named sub-schemas are moved to `components` and referenced. */
class SchemaCollector {
  readonly components: Record<string, JsonSchema> = {};

  convert(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
    const json = z.toJSONSchema(schema, {
      target: 'draft-2020-12',
      io,
      unrepresentable: 'any',
      reused: 'inline',
    }) as JsonSchema;
    const defs = (json.$defs ?? {}) as Record<string, JsonSchema>;
    delete json.$defs;
    delete json.$schema;
    for (const [id, def] of Object.entries(defs)) {
      this.components[this.name(id, io)] = this.rewrite(def, io) as JsonSchema;
    }
    // A named root schema is emitted by Zod as { $ref: '#/$defs/<id>' } and is rewritten too.
    return this.rewrite(json, io) as JsonSchema;
  }

  /** Request (input) variants of named schemas get an "Input" suffix (defaults/transforms can differ). */
  private name(id: string, io: 'input' | 'output') {
    return io === 'input' ? `${id}Input` : id;
  }

  private rewrite(node: unknown, io: 'input' | 'output'): unknown {
    if (Array.isArray(node)) return node.map((n) => this.rewrite(n, io));
    if (node && typeof node === 'object') {
      const out: JsonSchema = {};
      for (const [k, v] of Object.entries(node as JsonSchema)) {
        if (k === '$ref' && typeof v === 'string' && v.startsWith('#/$defs/')) {
          out[k] = `#/components/schemas/${this.name(v.slice('#/$defs/'.length), io)}`;
        } else if (k !== '$schema') {
          out[k] = this.rewrite(v, io);
        }
      }
      return out;
    }
    return node;
  }
}

const toOpenApiPath = (path: string) => path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');

function parameters(
  collector: SchemaCollector,
  schema: z.ZodType | undefined,
  where: 'query' | 'path',
) {
  if (!schema) return [];
  const json = collector.convert(schema, 'input');
  const props = (json.properties ?? {}) as Record<string, JsonSchema>;
  const required = new Set((json.required ?? []) as string[]);
  return Object.entries(props).map(([name, propSchema]) => {
    const { description, ...rest } = propSchema;
    return {
      name,
      in: where,
      required: where === 'path' || required.has(name),
      ...(typeof description === 'string' ? { description } : {}),
      schema: rest,
    };
  });
}

function operation(collector: SchemaCollector, route: RouteDoc, tagsSeen: Set<string>) {
  route.tags.forEach((t) => tagsSeen.add(t));
  const responses: Record<string, unknown> = {};
  for (const [status, res] of Object.entries(route.responses)) {
    responses[status] = {
      description: res.description,
      ...(res.schema
        ? {
            content: {
              [res.contentType ?? 'application/json']: {
                schema: collector.convert(res.schema, 'output'),
                ...(res.example === undefined ? {} : { example: res.example }),
              },
            },
          }
        : {}),
    };
  }
  const errors = new Set(route.errors ?? []);
  if (route.body || route.query || route.params || route.multipart) errors.add(400);
  // Cookie routes list 401 explicitly: refresh fails without a session, logout never does.
  if (route.auth === 'bearer') errors.add(401);
  if (route.permissions?.length || route.auth === 'cookie') errors.add(403);
  if (route.rateLimited) errors.add(429);
  for (const status of [...errors].sort()) {
    responses[String(status)] ??= {
      description: ERROR_DESCRIPTIONS[status]?.[0] ?? 'Error',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ErrorResponse' },
          example: errorExample(status),
        },
      },
    };
  }

  const notes = [
    route.description,
    route.permissions?.length
      ? `**Requires permission:** ${route.permissions.map((p) => `\`${p}\``).join(', ')}`
      : undefined,
    route.auth === 'cookie'
      ? '**Cookie endpoint:** requires the `refresh_token` cookie, `Content-Type: application/json` and an allowlisted `Origin` (CSRF protection).'
      : undefined,
  ].filter(Boolean);

  const requestBody = route.multipart
    ? {
        required: true,
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              properties: Object.fromEntries(
                Object.entries(route.multipart.files).map(([field, kind]) => [
                  field,
                  kind === 'multiple'
                    ? { type: 'array', items: { type: 'string', format: 'binary' } }
                    : { type: 'string', format: 'binary' },
                ]),
              ),
              required: Object.keys(route.multipart.files),
            },
          },
        },
      }
    : route.body
      ? {
          required: true,
          content: { 'application/json': { schema: collector.convert(route.body, 'input') } },
        }
      : undefined;

  return {
    summary: route.summary,
    ...(notes.length ? { description: notes.join('\n\n') } : {}),
    tags: route.tags,
    operationId: operationId(route),
    ...(route.auth === 'bearer'
      ? { security: [{ bearerAuth: [] }] }
      : route.auth === 'cookie'
        ? { security: [{ refreshCookie: [] }] }
        : route.auth === 'optional'
          ? { security: [{}, { bearerAuth: [] }] }
          : { security: [] }),
    ...(route.permissions?.length ? { 'x-permissions': route.permissions } : {}),
    parameters: [
      ...parameters(collector, route.params, 'path'),
      ...parameters(collector, route.query, 'query'),
    ],
    ...(requestBody ? { requestBody } : {}),
    responses,
  };
}

/** e.g. GET /users/:id → "getUsersById" (stable, used for generated client names). */
function operationId(route: RouteDoc & { fullPath?: string }) {
  const words = (route.fullPath ?? route.path)
    .replace(/^\/api\/v\d+/, '')
    .split(/[/-]/)
    .filter(Boolean)
    .map((w) => (w.startsWith(':') ? `By${cap(w.slice(1))}` : cap(w)));
  return `${route.method}${words.join('')}`;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function buildOpenApiDocument(
  routers: readonly DocumentedRouter[],
  info: { title: string; version: string; description?: string },
) {
  const collector = new SchemaCollector();
  collector.convert(errorBodySchema, 'output');
  const paths: Record<string, Record<string, unknown>> = {};
  const tags = new Set<string>();

  for (const { prefix, routes } of routers) {
    for (const route of routes) {
      const fullPath = `${prefix}${route.path === '/' ? '' : route.path}` || '/';
      const key = toOpenApiPath(fullPath);
      paths[key] ??= {};
      if (paths[key][route.method])
        throw new Error(`Duplicate OpenAPI operation ${route.method} ${key}`);
      paths[key][route.method] = operation(collector, { ...route, fullPath } as RouteDoc, tags);
    }
  }

  return {
    openapi: '3.1.0',
    info,
    tags: [...tags].sort().map((name) => ({ name })),
    paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b))),
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Access token from /auth/login or /auth/refresh. Keep it in memory only.',
        },
        refreshCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: 'refresh_token',
          description: 'httpOnly refresh-token cookie set by /auth/login (path /api/v1/auth).',
        },
      },
      schemas: Object.fromEntries(
        Object.entries(collector.components).sort(([a], [b]) => a.localeCompare(b)),
      ),
    },
  };
}

export type OpenApiDocument = ReturnType<typeof buildOpenApiDocument>;
