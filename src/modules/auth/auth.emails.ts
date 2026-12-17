import { config } from '../../config/index.js';
import type { MailMessage } from '../../infrastructure/mail/mail.service.js';

/** Plain-text + minimal HTML templates. Branding comes from APP_NAME / FRONTEND_URL only. */

interface Recipient {
  email: string;
  name: string;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0).toString()};`);

function message(
  to: Recipient,
  subject: string,
  lines: string[],
  link?: { url: string; label: string },
): MailMessage {
  const app = config.app.name;
  const text = [
    `Hi ${to.name},`,
    '',
    ...lines,
    ...(link ? ['', `${link.label}: ${link.url}`] : []),
    '',
    `— ${app}`,
  ].join('\n');
  const html = [
    `<p>Hi ${escapeHtml(to.name)},</p>`,
    ...lines.map((l) => `<p>${escapeHtml(l)}</p>`),
    link ? `<p><a href="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a></p>` : '',
    `<p>— ${escapeHtml(app)}</p>`,
  ].join('\n');
  return { to: to.email, subject: `${subject} — ${app}`, text, html };
}

const frontendLink = (path: string, token?: string) =>
  `${config.app.frontendUrl}${path}${token ? `?token=${encodeURIComponent(token)}` : ''}`;

const hours = (ms: number) => Math.round(ms / 3_600_000);
const minutes = (ms: number) => Math.round(ms / 60_000);

export function verificationEmail(to: Recipient, token: string): MailMessage {
  return message(
    to,
    'Verify your email address',
    [
      'Please confirm your email address to finish setting up your account.',
      `This link expires in ${hours(config.auth.emailVerificationTtlMs).toString()} hours.`,
    ],
    { url: frontendLink('/verify-email', token), label: 'Verify email address' },
  );
}

export function passwordResetEmail(to: Recipient, token: string): MailMessage {
  return message(
    to,
    'Reset your password',
    [
      'We received a request to reset your password.',
      `This link expires in ${minutes(config.auth.passwordResetTtlMs).toString()} minutes and can be used once.`,
      'If you did not request this, you can ignore this email — your password stays unchanged.',
    ],
    { url: frontendLink('/reset-password', token), label: 'Reset password' },
  );
}

export function passwordChangedEmail(to: Recipient): MailMessage {
  return message(
    to,
    'Your password was changed',
    [
      'The password for your account was just changed and all sessions were signed out.',
      'If this was not you, reset your password immediately and contact support.',
    ],
    { url: frontendLink('/forgot-password'), label: 'Reset password' },
  );
}

/** Sent instead of revealing "email already registered" to whoever submitted the form. */
export function accountExistsEmail(to: Recipient): MailMessage {
  return message(
    to,
    'Sign-up attempt for your account',
    [
      'Someone tried to create an account with this email address, but you already have one.',
      'If it was you, sign in or reset your password. Otherwise you can ignore this email.',
    ],
    { url: frontendLink('/login'), label: 'Sign in' },
  );
}
