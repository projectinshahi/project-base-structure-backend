import { type DestinationStream, pino, type LoggerOptions } from 'pino';
import { config } from '../../config/index.js';

/**
 * Paths removed from every log line. Extend here — never log secrets.
 * Rules that keep tokens and links out of logs (dev and production):
 *  - credentials/tokens/cookies are redacted by key wherever they appear (one level deep);
 *  - token-like query parameters are stripped from logged URLs (`redactUrl`);
 *  - email bodies are logged only by the development mail driver, never in production;
 *  - job failures log the job name/id, never its payload.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'req.headers.referer', // may be a page URL carrying a token
  'res.headers.location', // signed storage URLs
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.passwordHash',
  '*.token',
  '*.tokenHash',
  '*.refreshToken',
  '*.accessToken',
  '*.secret',
  '*.apiSecret',
  '*.authorization',
  '*.cookie',
];

const SENSITIVE_PARAM = /token|code|secret|password|signature|key|auth/i;

/** Masks values of token-like query parameters, e.g. `/x?token=abc` → `/x?token=[REDACTED]`. */
export function redactUrl(url: string): string {
  const q = url.indexOf('?');
  if (q === -1) return url;
  const params = new URLSearchParams(url.slice(q + 1));
  let changed = false;
  for (const name of [...params.keys()]) {
    if (SENSITIVE_PARAM.test(name)) {
      params.set(name, '[REDACTED]');
      changed = true;
    }
  }
  return changed ? `${url.slice(0, q)}?${params.toString()}` : url;
}

/**
 * Request serializer for pino-http: strips token-like query values from the logged URL and
 * drops the parsed `query` object (pino-http logs it raw; the redacted URL carries the same info).
 */
export const httpLogSerializers = {
  req: <T extends { url?: string; query?: unknown }>(req: T): Omit<T, 'query'> => {
    const { query: _query, ...rest } = req;
    return rest.url === undefined ? rest : { ...rest, url: redactUrl(rest.url) };
  },
};

export function loggerOptions(): LoggerOptions {
  return {
    level: config.isTest ? 'silent' : config.log.level,
    base: { app: config.app.name, env: config.env },
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
  };
}

/** `destination` is for tests (capture output); production writes JSON to stdout. */
export function createLogger(destination?: DestinationStream) {
  const options = loggerOptions();
  if (destination) return pino(options, destination);
  // pino-pretty is a devDependency: only referenced in development.
  return pino(
    config.log.pretty
      ? {
          ...options,
          transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss.l' } },
        }
      : options,
  );
}

export const logger = createLogger();

export type Logger = typeof logger;
