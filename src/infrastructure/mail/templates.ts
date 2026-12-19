import { config } from '../../config/index.js';
import type { MailMessage } from './mail.service.js';

/**
 * Reusable email templates. Branding is centralized in `config.mail.brand`
 * (APP_NAME, FRONTEND_URL, MAIL_BRAND_COLOR, MAIL_LOGO_URL, MAIL_SUPPORT_EMAIL).
 * Every template returns plain text + simple, inline-styled HTML (email-client safe).
 * All interpolated values are HTML-escaped.
 */

export interface Recipient {
  email: string;
  name: string;
}

interface Content {
  subject: string;
  /** Paragraphs of plain text. */
  lines: string[];
  action?: { url: string; label: string };
  /** Contains a single-use secret link (kept out of job storage and production logs). */
  sensitive?: boolean;
}

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0).toString()};`);

/** "30 minutes", "24 hours", "3 days". */
export function humanizeDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 120) return `${minutes.toString()} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.round(minutes / 60);
  if (hours < 72 || hours % 24 !== 0) return `${hours.toString()} hours`;
  return `${(hours / 24).toString()} days`;
}

export const frontendLink = (path: string, token?: string) =>
  `${config.mail.brand.frontendUrl}${path}${token ? `?token=${encodeURIComponent(token)}` : ''}`;

/**
 * Names are typed by whoever signs up, and mail goes to an address nobody confirmed yet: a "name"
 * that looks like a link or address is left out, so our emails can't carry someone's phishing link.
 */
export const greeting = (name: string) =>
  /[/\\@:]|\.[a-z]{2,}/i.test(name) ? 'Hi,' : `Hi ${name},`;

/** Shared layout: every email looks the same and carries the same footer. */
export function renderEmail(to: Recipient, content: Content): MailMessage {
  const { appName, color, logoUrl, supportEmail } = config.mail.brand;
  const footer = supportEmail ? `Questions? Contact ${supportEmail}.` : undefined;
  const text = [
    greeting(to.name),
    '',
    ...content.lines.flatMap((l) => [l, '']),
    ...(content.action ? [`${content.action.label}: ${content.action.url}`, ''] : []),
    `— ${appName}`,
    ...(footer ? ['', footer] : []),
  ].join('\n');

  const button = content.action
    ? `<p style="margin:24px 0"><a href="${escapeHtml(content.action.url)}" style="background:${color};color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;display:inline-block;font-weight:600">${escapeHtml(content.action.label)}</a></p>
<p style="font-size:12px;color:#6b7280">If the button does not work, copy this link: ${escapeHtml(content.action.url)}</p>`
    : '';
  const html = `<!doctype html>
<html><body style="margin:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#111827">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">
<table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:8px;border-top:4px solid ${color}" cellpadding="0" cellspacing="0"><tr><td style="padding:32px">
${logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(appName)}" height="32" style="margin-bottom:24px">` : `<p style="font-size:18px;font-weight:700;margin:0 0 24px">${escapeHtml(appName)}</p>`}
<p>${escapeHtml(greeting(to.name))}</p>
${content.lines.map((l) => `<p style="line-height:1.5">${escapeHtml(l)}</p>`).join('\n')}
${button}
<p style="color:#6b7280">— ${escapeHtml(appName)}</p>
${footer ? `<p style="font-size:12px;color:#9ca3af">${escapeHtml(footer)}</p>` : ''}
</td></tr></table></td></tr></table></body></html>`;

  return {
    to: to.email,
    subject: `${content.subject} — ${appName}`,
    text,
    html,
    ...(content.sensitive ? { sensitive: true } : {}),
  };
}

// ───────────────────────────── account templates ─────────────────────────────

/** Welcome. With `setPasswordToken` (account created by an administrator) it links to "set password". */
export function welcomeEmail(to: Recipient, setPasswordToken?: string): MailMessage {
  const { appName } = config.mail.brand;
  return renderEmail(to, {
    subject: `Welcome to ${appName}`,
    lines: setPasswordToken
      ? [
          `An account has been created for you in ${appName}.`,
          `Choose a password to get started. This link expires in ${humanizeDuration(config.auth.inviteTtlMs)} and can be used once.`,
        ]
      : [`Your ${appName} account is ready.`],
    action: setPasswordToken
      ? { url: frontendLink('/reset-password', setPasswordToken), label: 'Set your password' }
      : { url: frontendLink('/login'), label: 'Sign in' },
    sensitive: setPasswordToken !== undefined,
  });
}

export function verificationEmail(to: Recipient, token: string): MailMessage {
  return renderEmail(to, {
    subject: 'Verify your email address',
    lines: [
      'Please confirm your email address to finish setting up your account.',
      `This link expires in ${humanizeDuration(config.auth.emailVerificationTtlMs)}.`,
    ],
    action: { url: frontendLink('/verify-email', token), label: 'Verify email address' },
    sensitive: true,
  });
}

export function passwordResetEmail(
  to: Recipient,
  token: string,
  ttlMs = config.auth.passwordResetTtlMs,
): MailMessage {
  return renderEmail(to, {
    subject: 'Reset your password',
    lines: [
      'We received a request to reset your password.',
      `This link expires in ${humanizeDuration(ttlMs)} and can be used once.`,
      'If you did not request this, you can ignore this email — your password stays unchanged.',
    ],
    action: { url: frontendLink('/reset-password', token), label: 'Reset password' },
    sensitive: true,
  });
}

export function passwordChangedEmail(to: Recipient): MailMessage {
  return renderEmail(to, {
    subject: 'Your password was changed',
    lines: [
      'The password for your account was just changed and all sessions were signed out.',
      'If this was not you, reset your password immediately and contact support.',
    ],
    action: { url: frontendLink('/forgot-password'), label: 'Reset password' },
  });
}

/** Sent to the PREVIOUS address after an administrator changes it (the new one is not shown). */
export function emailChangedEmail(to: Recipient): MailMessage {
  return renderEmail(to, {
    subject: 'Your account email was changed',
    lines: [
      'An administrator changed the email address of your account. Emails now go to the new address.',
      'If you did not expect this, contact your administrator or support.',
    ],
  });
}

/** Sent instead of revealing "email already registered" to whoever submitted the form. */
export function accountExistsEmail(to: Recipient): MailMessage {
  return renderEmail(to, {
    subject: 'Sign-up attempt for your account',
    lines: [
      'Someone tried to create an account with this email address, but you already have one.',
      'If it was you, sign in or reset your password. Otherwise you can ignore this email.',
    ],
    action: { url: frontendLink('/login'), label: 'Sign in' },
  });
}

export function accountActivatedEmail(to: Recipient): MailMessage {
  return renderEmail(to, {
    subject: 'Your account was activated',
    lines: ['An administrator activated your account. You can sign in again.'],
    action: { url: frontendLink('/login'), label: 'Sign in' },
  });
}

export function accountDeactivatedEmail(to: Recipient): MailMessage {
  return renderEmail(to, {
    subject: 'Your account was deactivated',
    lines: [
      'An administrator deactivated your account and signed out all of your sessions.',
      'If you think this is a mistake, contact your administrator.',
    ],
  });
}

/** Email channel of the notification service. */
export function notificationEmail(
  to: Recipient,
  title: string,
  body?: string,
  link?: string,
): MailMessage {
  return renderEmail(to, {
    subject: title,
    lines: [title, ...(body ? [body] : [])],
    ...(link
      ? { action: { url: link.startsWith('http') ? link : frontendLink(link), label: 'Open' } }
      : {}),
  });
}
