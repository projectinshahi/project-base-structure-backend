import { readFileSync } from 'node:fs';
import type { Router } from 'express';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildOpenApiDocument, type RouteDoc } from './core/openapi/document.js';
import { healthRouter } from './modules/health/health.routes.js';
import { modules } from './modules/registry.js';
import { routeDocs } from './modules/shared/route.js';
import { buildApiDocument } from './openapi.js';

const doc = buildApiDocument();
type Operation = {
  security: unknown[];
  responses: Record<string, unknown>;
  parameters: { name: string; in: string }[];
  operationId: string;
  'x-permissions'?: string[];
};
const operations = Object.entries(doc.paths).flatMap(([path, ops]) =>
  Object.entries(ops as Record<string, Operation>).map(([method, op]) => ({ path, method, op })),
);

/** Express routes actually registered on a router: "method path". */
function registered(router: Router) {
  return (router.stack as { route?: { path: string; methods: Record<string, boolean> } }[]).flatMap(
    (layer) =>
      layer.route
        ? Object.keys(layer.route.methods).map((m) => `${m} ${layer.route?.path ?? ''}`)
        : [],
  );
}

describe('OpenAPI document', () => {
  it('documents every registered route (nothing bypasses route())', () => {
    for (const router of [healthRouter, ...modules.flatMap((m) => (m.router ? [m.router] : []))]) {
      const documented = routeDocs(router).map((r) => `${r.method} ${r.path}`);
      expect(registered(router).sort()).toEqual(documented.sort());
    }
  });

  it('is valid OpenAPI 3.1 with unique operation ids and resolvable $refs', () => {
    expect(doc.openapi).toBe('3.1.0');
    const ids = operations.map((o) => o.op.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    const refs = [
      ...JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/schemas\/([^"]+)"/g),
    ].map((m) => m[1]);
    for (const ref of refs) expect(doc.components.schemas).toHaveProperty(ref ?? '');
  });

  it('marks security, permissions and error responses consistently', () => {
    const op = (method: string, path: string) =>
      operations.find((o) => o.method === method && o.path === path)?.op;
    expect(op('get', '/api/v1/users')).toMatchObject({
      security: [{ bearerAuth: [] }],
      'x-permissions': ['users:read'],
    });
    expect(Object.keys(op('get', '/api/v1/users')?.responses ?? {})).toEqual([
      '200',
      '400',
      '401',
      '403',
    ]);
    expect(op('post', '/api/v1/auth/refresh')?.security).toEqual([{ refreshCookie: [] }]);
    // Documented responses match the handlers: refresh can be 401, logout never is.
    expect(Object.keys(op('post', '/api/v1/auth/refresh')?.responses ?? {})).toEqual([
      '200',
      '400',
      '401',
      '403',
      '415',
    ]);
    expect(Object.keys(op('post', '/api/v1/auth/logout')?.responses ?? {})).toEqual([
      '204',
      '400',
      '403',
      '415',
    ]);
    expect(op('post', '/api/v1/auth/login')?.security).toEqual([]);
    expect(Object.keys(op('post', '/api/v1/auth/login')?.responses ?? {})).toContain('429');
    expect(op('get', '/api/v1/users/{id}')?.parameters).toEqual([
      expect.objectContaining({ name: 'id', in: 'path', required: true }),
    ]);
  });

  it('keeps named schemas as reusable components (frontend type names)', () => {
    for (const name of [
      'User',
      'CurrentUser',
      'AuthToken',
      'File',
      'Notification',
      'AuditLog',
      'Role',
      'Permission',
      'ErrorResponse',
      'PaginationMeta',
    ]) {
      expect(doc.components.schemas).toHaveProperty(name);
    }
    // Properties named "id" survive conversion.
    expect(JSON.stringify(doc.components.schemas.User)).toContain('"id"');
  });

  it('rejects duplicate operations', () => {
    const route: RouteDoc = {
      method: 'get',
      path: '/',
      summary: 's',
      tags: [],
      auth: 'none',
      responses: { 200: { description: 'ok', schema: z.object({}) } },
    };
    expect(() =>
      buildOpenApiDocument([{ prefix: '/a', routes: [route, route] }], {
        title: 't',
        version: '1',
      }),
    ).toThrow(/Duplicate/);
  });

  it('the committed openapi/openapi.json is up to date (npm run openapi:export)', () => {
    const committed = JSON.parse(
      readFileSync(new URL('../openapi/openapi.json', import.meta.url), 'utf8'),
    ) as typeof doc;
    // `info.title` comes from APP_NAME, which differs in the test environment.
    expect(committed.paths).toEqual(JSON.parse(JSON.stringify(doc.paths)));
    expect(committed.components).toEqual(JSON.parse(JSON.stringify(doc.components)));
  });
});
