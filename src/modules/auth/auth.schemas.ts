import { z } from 'zod';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../core/security/password.js';

/**
 * Strict request schemas: unknown fields are rejected (prevents mass assignment such as
 * sending `role` or `status` on registration). Emails are trimmed and lower-cased.
 */

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Email is too long')
  .pipe(z.email('Enter a valid email address'));

export const newPasswordSchema = z
  .string()
  .min(
    PASSWORD_MIN_LENGTH,
    `Password must be at least ${PASSWORD_MIN_LENGTH.toString()} characters`,
  )
  .max(
    PASSWORD_MAX_LENGTH,
    `Password must be at most ${PASSWORD_MAX_LENGTH.toString()} characters`,
  );

/** Existing passwords are only length-bounded (policy may have changed since they were set). */
const currentPasswordSchema = z.string().min(1, 'Password is required').max(PASSWORD_MAX_LENGTH);

const singleUseTokenSchema = z
  .string()
  .trim()
  .min(20, 'Invalid token')
  .max(256, 'Invalid token')
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid token');

export const registerSchema = z.strictObject({
  name: z.string().trim().min(1, 'Name is required').max(100, 'Name is too long'),
  email: emailSchema,
  password: newPasswordSchema,
});

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: currentPasswordSchema,
});

export const emailOnlySchema = z.strictObject({ email: emailSchema });

export const resetPasswordSchema = z.strictObject({
  token: singleUseTokenSchema,
  password: newPasswordSchema,
});

export const verifyEmailSchema = z.strictObject({ token: singleUseTokenSchema });

export const changePasswordSchema = z.strictObject({
  currentPassword: currentPasswordSchema,
  newPassword: newPasswordSchema,
});

/** Cookie-authenticated endpoints accept an empty JSON object only. */
export const emptyBodySchema = z.strictObject({});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
