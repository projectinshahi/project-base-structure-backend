import { createHash, randomBytes } from 'node:crypto';

/** 256-bit random, URL-safe token for refresh tokens and email links. */
export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * SHA-256 hex digest. Only the hash is stored: a database leak does not reveal usable tokens.
 * (A fast hash is appropriate here — the input is high-entropy random, unlike a password.)
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
