import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config/index.js';
import { logger } from '../logger/logger.js';
import { queueMail, sendMail } from './mail.service.js';
import * as emails from './templates.js';
import { drainInlineJobs } from '../jobs/jobs.js';

const user = { email: 'ada@example.com', name: 'Ada <script>' };
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const runtime = config as Mutable<typeof config>;

afterEach(() => {
  runtime.isProduction = false;
  vi.restoreAllMocks();
});

describe('templates', () => {
  it('escape interpolated values in HTML and carry the branding', () => {
    const mail = emails.welcomeEmail(user);
    expect(mail.to).toBe('ada@example.com');
    expect(mail.subject).toContain(config.mail.brand.appName);
    expect(mail.html).toContain('Ada &#60;script&#62;');
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain(config.mail.brand.color);
    expect(mail.sensitive).toBeUndefined();
  });

  it('leave out a name that looks like a link', () => {
    expect(emails.greeting('Ada Lovelace')).toBe('Hi Ada Lovelace,');
    for (const name of ['Claim at https://evil.example/x', 'visit evil.example', 'a@evil.example'])
      expect(emails.greeting(name)).toBe('Hi,');
  });

  it('mark link-carrying emails sensitive and link to the frontend', () => {
    for (const mail of [
      emails.verificationEmail(user, 'tok_123'),
      emails.passwordResetEmail(user, 'tok_123'),
      emails.welcomeEmail(user, 'tok_123'),
    ]) {
      expect(mail.sensitive).toBe(true);
      expect(mail.text).toContain(`${config.mail.brand.frontendUrl}/`);
      expect(mail.text).toContain('token=tok_123');
    }
  });

  it.each([
    ['password changed', emails.passwordChangedEmail(user)],
    ['activated', emails.accountActivatedEmail(user)],
    ['deactivated', emails.accountDeactivatedEmail(user)],
    ['account exists', emails.accountExistsEmail(user)],
    ['notification', emails.notificationEmail(user, 'Invoice approved', 'Body', '/invoices/1')],
  ])('%s email has text and HTML and no secret', (_name, mail) => {
    expect(mail.text.length).toBeGreaterThan(10);
    expect(mail.html).toContain('<html>');
    expect(mail.sensitive).toBeUndefined();
  });

  it('humanizes durations', () => {
    expect(emails.humanizeDuration(30 * 60_000)).toBe('30 minutes');
    expect(emails.humanizeDuration(24 * 3_600_000)).toBe('24 hours');
    expect(emails.humanizeDuration(72 * 3_600_000)).toBe('3 days');
  });
});

describe('log driver (default, never sends)', () => {
  it('development: logs the message so links can be followed locally', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    await sendMail(emails.passwordResetEmail(user, 'tok_dev'));
    expect(JSON.stringify(info.mock.calls)).toContain('tok_dev');
  });

  it('production: logs recipient and subject only — never the body or link', async () => {
    runtime.isProduction = true;
    const calls: unknown[] = [];
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => void calls.push(args));
    }
    await queueMail(emails.passwordResetEmail(user, 'tok_prod_secret'));
    await drainInlineJobs();
    expect(JSON.stringify(calls)).toContain('ada@example.com');
    expect(JSON.stringify(calls)).not.toContain('tok_prod_secret');
  });
});
