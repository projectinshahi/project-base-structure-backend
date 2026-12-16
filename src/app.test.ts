import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';

const app = createApp();

describe('app (no database required)', () => {
  it('GET /health → 200 liveness envelope', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, data: { status: 'ok' } });
  });

  it('GET /health/ready → 503 SERVICE_UNAVAILABLE when the database is unreachable', async () => {
    // Unit config points DATABASE_URL at a closed port: this is a real failed connection, not a mock.
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ success: false, error: { code: 'SERVICE_UNAVAILABLE' } });
    expect(res.body.requestId).toEqual(expect.any(String));
  });

  it('unknown routes → 404 NOT_FOUND envelope', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
  });

  it('malformed JSON → 400 BAD_REQUEST', async () => {
    const res = await request(app)
      .post('/api/v1/anything')
      .set('Content-Type', 'application/json')
      .send('{"broken"');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('echoes a safe incoming X-Request-ID and replaces unsafe ones', async () => {
    const ok = await request(app).get('/health').set('X-Request-ID', 'abc-123-def-456');
    expect(ok.headers['x-request-id']).toBe('abc-123-def-456');
    const bad = await request(app).get('/health').set('X-Request-ID', '<script>');
    expect(bad.headers['x-request-id']).not.toBe('<script>');
    expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('does not advertise the framework', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
