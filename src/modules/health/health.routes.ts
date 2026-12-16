import { Router } from 'express';
import { AppError } from '../../core/http/app-error.js';
import { sendOk } from '../../core/http/api-response.js';
import { checkDatabase } from '../../infrastructure/database/health.js';

/**
 * Unversioned, unauthenticated probes for load balancers / Render health checks.
 *  GET /health        liveness  — the process is up (no dependencies checked)
 *  GET /health/ready  readiness — dependencies (database) are reachable
 */
export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  sendOk(res, {
    status: 'ok',
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

healthRouter.get('/ready', async (_req, res) => {
  const database = await checkDatabase();
  if (database.status !== 'up') throw AppError.serviceUnavailable('Database is unavailable');
  sendOk(res, { status: 'ready', checks: { database } });
});
