import { SignJWT, UnsecuredJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config/index.js';
import { signAccessToken, verifyAccessToken } from './token.service.js';

const { secret, issuer, audience } = config.auth.accessToken;
const key = new TextEncoder().encode(secret);
const claims = { userId: 'user-1', sessionId: 'fam-1' };

const forge = (over: { iss?: string; aud?: string; key?: Uint8Array } = {}) =>
  new SignJWT({ sid: 'fam-1' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('user-1')
    .setIssuer(over.iss ?? issuer)
    .setAudience(over.aud ?? audience)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(over.key ?? key);

afterEach(() => {
  vi.useRealTimers();
});

describe('access tokens', () => {
  it('round-trips user and session ids; lifetime follows JWT_ACCESS_TTL', async () => {
    const { token, expiresIn } = await signAccessToken(claims);
    expect(expiresIn).toBe(15 * 60);
    await expect(verifyAccessToken(token)).resolves.toEqual(claims);
  });

  it('carries no roles/permissions (they are loaded per request)', async () => {
    const { token } = await signAccessToken(claims);
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString());
    expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'jti', 'sid', 'sub']);
  });

  it('expired → 401 TOKEN_EXPIRED', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-17T12:00:00Z'), toFake: ['Date'] });
    const { token } = await signAccessToken(claims);
    vi.setSystemTime(new Date('2026-12-17T12:16:00Z'));
    await expect(verifyAccessToken(token)).rejects.toMatchObject({
      status: 401,
      code: 'TOKEN_EXPIRED',
    });
  });

  it.each([
    [
      'tampered payload',
      async () => {
        const [h, , s] = (await signAccessToken(claims)).token.split('.');
        const body = Buffer.from(JSON.stringify({ sub: 'admin', sid: 'x' })).toString('base64url');
        return `${h ?? ''}.${body}.${s ?? ''}`;
      },
    ],
    ['wrong secret', () => forge({ key: new TextEncoder().encode('x'.repeat(40)) })],
    ['wrong issuer', () => forge({ iss: 'other-api' })],
    ['wrong audience', () => forge({ aud: 'other-app' })],
    [
      'alg=none',
      () =>
        Promise.resolve(
          new UnsecuredJWT({ sid: 'fam-1' })
            .setSubject('user-1')
            .setIssuer(issuer)
            .setAudience(audience)
            .encode(),
        ),
    ],
    ['garbage', () => Promise.resolve('not.a.jwt')],
  ])('%s → 401 UNAUTHENTICATED', async (_name, make) => {
    await expect(verifyAccessToken(await make())).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
  });
});
