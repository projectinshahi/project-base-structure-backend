import { pino } from 'pino';
import { config } from '../../config/index.js';

/** Paths removed from every log line. Extend here — never log secrets. */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.refreshToken',
  '*.accessToken',
  '*.secret',
];

export const logger = pino({
  level: config.isTest ? 'silent' : config.log.level,
  base: { app: config.app.name, env: config.env },
  redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
  // pino-pretty is a devDependency: only referenced in development.
  ...(config.log.pretty
    ? { transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss.l' } } }
    : {}),
});

export type Logger = typeof logger;
