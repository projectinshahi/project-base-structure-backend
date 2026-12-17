import { config } from '../../config/index.js';
import { logger } from '../logger/logger.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Sends an email. Phase-3 driver: console.
 *  - development/test: logs the full message (so links can be followed locally)
 *  - production: logs only recipient + subject (bodies may contain single-use tokens)
 * SMTP / Mailpit drivers are added in Phase 4 behind this same function.
 */
export function sendMail(message: MailMessage): Promise<void> {
  if (config.isProduction) {
    logger.warn({ to: message.to, subject: message.subject }, 'Mail (console driver, body hidden)');
  } else {
    logger.info({ mail: { to: message.to, subject: message.subject } }, `\n${message.text}\n`);
  }
  return Promise.resolve();
}
