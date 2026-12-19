import { Writable } from 'node:stream';
import express from 'express';
import { pino } from 'pino';
import { pinoHttp } from 'pino-http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { httpLogSerializers, loggerOptions, redactUrl } from './logger.js';

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  // Same options as production, but not silent.
  return {
    logger: pino({ ...loggerOptions(), level: 'info' }, stream),
    output: () => lines.join(''),
  };
}

describe('log redaction', () => {
  it('redacts credentials, tokens and cookies by key', () => {
    const { logger, output } = capture();
    logger.info(
      {
        body: { password: 'hunter2-secret', token: 'raw-reset-token-123', newPassword: 'np-456' },
        result: { accessToken: 'eyJ.access.tok', refreshToken: 'refresh-789', tokenHash: 'abcdef' },
        smtp: { secret: 's3cr3t' },
      },
      'event',
    );
    const out = output();
    for (const secret of [
      'hunter2-secret',
      'raw-reset-token-123',
      'np-456',
      'eyJ.access.tok',
      'refresh-789',
      'abcdef',
      's3cr3t',
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('[REDACTED]');
  });

  it('strips token-like query parameters from URLs', () => {
    expect(redactUrl('/reset-password?token=abc123&lang=en')).toBe(
      '/reset-password?token=%5BREDACTED%5D&lang=en',
    );
    expect(redactUrl('/cb?code=xyz&state=1')).not.toContain('xyz');
    expect(redactUrl('/plain/path')).toBe('/plain/path');
    expect(redactUrl('/list?page=2')).toBe('/list?page=2');
  });

  it('request logs (pino-http) never contain auth headers, cookies or token query values', async () => {
    const { logger, output } = capture();
    const app = express();
    app.use(pinoHttp({ logger, serializers: httpLogSerializers }));
    app.get('/verify', (_req, res) => {
      res
        .cookie('refresh_token', 'set-cookie-value-1')
        .redirect('https://bucket.example/x?X-Amz-Signature=signed-url-333');
    });
    await request(app)
      .get('/verify?token=link-token-999')
      .set('Authorization', 'Bearer header-token-555')
      .set('Referer', 'https://app.example/reset-password?token=referer-token-444')
      .set('Cookie', 'refresh_token=cookie-value-777');
    const out = output();
    expect(out).toContain('/verify?token=');
    for (const secret of [
      'link-token-999',
      'header-token-555',
      'cookie-value-777',
      'set-cookie-value-1',
      'referer-token-444',
      'signed-url-333',
    ]) {
      expect(out).not.toContain(secret);
    }
  });
});
