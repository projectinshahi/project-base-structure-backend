import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../core/http/app-error.js';
import { sendOk } from '../../core/http/api-response.js';
import { ok } from '../../core/http/schemas.js';
import { checkDatabase } from '../../infrastructure/database/health.js';
import { route } from '../shared/route.js';

/**
 * Unversioned, unauthenticated probes for load balancers / Render health checks.
 *  GET /health        liveness  — the process is up (no dependencies checked)
 *  GET /health/ready  readiness — dependencies (database) are reachable
 */
export const healthRouter = Router();
const TAGS = ['Health'];

route(healthRouter, {
  method: 'get',
  path: '/',
  summary: 'Liveness probe',
  tags: TAGS,
  auth: 'none',
  responses: {
    200: {
      description: 'The process is up',
      schema: ok(
        z.object({ status: z.literal('ok'), uptimeSeconds: z.int(), timestamp: z.iso.datetime() }),
      ),
    },
  },
  handle: (_input, _req, res) => {
    sendOk(res, {
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  },
});

route(healthRouter, {
  method: 'get',
  path: '/ready',
  summary: 'Readiness probe (database reachable)',
  tags: TAGS,
  auth: 'none',
  responses: {
    200: {
      description: 'Ready to serve traffic',
      schema: ok(
        z.object({
          status: z.literal('ready'),
          checks: z.object({ database: z.object({ status: z.string() }).loose() }),
        }),
      ),
    },
  },
  errors: [503],
  handle: async (_input, _req, res) => {
    const database = await checkDatabase();
    if (database.status !== 'up') throw AppError.serviceUnavailable('Database is unavailable');
    sendOk(res, { status: 'ready', checks: { database } });
  },
});
