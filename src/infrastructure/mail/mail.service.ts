import { config } from '../../config/index.js';
import { defineJob } from '../jobs/jobs.js';
import { logger } from '../logger/logger.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** True when the body contains a secret (reset/verification/invite link). See `queueMail`. */
  sensitive?: boolean;
}

/**
 * Mail drivers (MAIL_DRIVER):
 *  - log     (default) never sends. Development/test: logs the full message so links can be
 *            followed locally. Production: logs recipient + subject only — bodies may contain
 *            single-use links and never reach production logs.
 *  - smtp    any SMTP server (SMTP_HOST/PORT/SECURE/USER/PASSWORD) via nodemailer (lazy-loaded).
 *  - mailpit local Mailpit catcher (SMTP 127.0.0.1:1025, UI http://localhost:8025). Development only.
 */
export interface MailTransport {
  send(message: MailMessage): Promise<void>;
}

const logDriver: MailTransport = {
  send(message) {
    if (config.isProduction) {
      logger.warn(
        { to: message.to, subject: message.subject },
        'Mail not sent (MAIL_DRIVER=log); body hidden',
      );
    } else {
      logger.info({ mail: { to: message.to, subject: message.subject } }, `\n${message.text}\n`);
    }
    return Promise.resolve();
  },
};

let smtp: Promise<MailTransport> | undefined;
async function createSmtpDriver(): Promise<MailTransport> {
  const { createTransport } = await import('nodemailer');
  const { host, port, secure, user, password } = config.mail.smtp;
  const transport = createTransport({
    host,
    port,
    secure,
    ...(user ? { auth: { user, pass: password ?? '' } } : {}),
    // Mailpit speaks plain SMTP locally; real servers must offer STARTTLS when not `secure`.
    ...(config.mail.driver === 'mailpit' ? { ignoreTLS: true } : { requireTLS: !secure }),
  });
  return {
    async send(message) {
      await transport.sendMail({
        from: config.mail.from,
        ...(config.mail.replyTo ? { replyTo: config.mail.replyTo } : {}),
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
      });
    },
  };
}

function transport(): Promise<MailTransport> {
  if (config.mail.driver === 'log') return Promise.resolve(logDriver);
  smtp ??= createSmtpDriver();
  return smtp;
}

/** Sends now and throws on failure (use `queueMail` from request handlers). */
export async function sendMail(message: MailMessage): Promise<void> {
  await (await transport()).send(message);
}

/** Background delivery with retries (JOBS_RETRY_LIMIT / JOBS_RETRY_DELAY). */
export const sendMailJob = defineJob<MailMessage>('mail.send', sendMail);

/**
 * Queues an email so delivery time/failures never affect the HTTP response.
 * Messages marked `sensitive` (they contain a single-use link) always run in-process, so the
 * raw token is never persisted in the job table, even with JOBS_DRIVER=pgboss.
 */
export function queueMail(message: MailMessage): Promise<void> {
  return sendMailJob.dispatch(message, { inline: message.sensitive === true });
}
