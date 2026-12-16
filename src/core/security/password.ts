import argon2 from 'argon2';

/** Password length policy shared by validation schemas and the seed. */
export const PASSWORD_MIN_LENGTH = 8;
/** Upper bound protects the hasher from oversized inputs (DoS). */
export const PASSWORD_MAX_LENGTH = 128;

/** Argon2id with library defaults (m=64 MiB, t=3, p=4), above the OWASP minimums. */
export function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, { type: argon2.argon2id });
}

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false; // malformed hash → treat as mismatch
  }
}
