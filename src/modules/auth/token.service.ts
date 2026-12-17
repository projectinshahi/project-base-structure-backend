import { randomUUID } from 'node:crypto';
import { errors, jwtVerify, SignJWT } from 'jose';
import { config } from '../../config/index.js';
import { AppError } from '../../core/http/app-error.js';

/**
 * Short-lived JWT access tokens (HS256). Claims: sub = user id, sid = session (refresh-token
 * family) id, iss/aud bound to this app, jti for log correlation. They carry NO roles or
 * permissions — those are loaded per request, so changes apply immediately.
 */

const ALGORITHM = 'HS256';
const key = new TextEncoder().encode(config.auth.accessToken.secret);

export interface AccessTokenClaims {
  userId: string;
  sessionId: string;
}

export async function signAccessToken({ userId, sessionId }: AccessTokenClaims) {
  const { ttlMs, issuer, audience } = config.auth.accessToken;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expiresIn = Math.floor(ttlMs / 1000);
  const token = await new SignJWT({ sid: sessionId })
    .setProtectedHeader({ alg: ALGORITHM, typ: 'JWT' })
    .setSubject(userId)
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + expiresIn)
    .setJti(randomUUID())
    .sign(key);
  return { token, expiresIn };
}

/** Verifies signature, algorithm, issuer, audience and expiry. Expired → 401 TOKEN_EXPIRED. */
export async function verifyAccessToken(token: string): Promise<AccessTokenClaims> {
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: [ALGORITHM],
      issuer: config.auth.accessToken.issuer,
      audience: config.auth.accessToken.audience,
    });
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') {
      throw AppError.unauthenticated('Invalid access token');
    }
    return { userId: payload.sub, sessionId: payload.sid };
  } catch (err) {
    if (err instanceof errors.JWTExpired) throw AppError.tokenExpired();
    if (err instanceof AppError) throw err;
    throw AppError.unauthenticated('Invalid access token');
  }
}
