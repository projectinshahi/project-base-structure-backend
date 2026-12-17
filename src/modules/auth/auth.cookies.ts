import type { CookieOptions, Request, Response } from 'express';
import { config } from '../../config/index.js';

const { refreshTokenName, refreshTokenPath, secure, sameSite, domain } = config.cookies;

const baseOptions: CookieOptions = {
  httpOnly: true,
  secure,
  sameSite,
  path: refreshTokenPath,
  ...(domain ? { domain } : {}),
};

/** The refresh token lives only in this httpOnly cookie, scoped to the auth routes. */
export function setRefreshCookie(res: Response, refresh: { token: string; expiresAt: Date }) {
  res.cookie(refreshTokenName, refresh.token, { ...baseOptions, expires: refresh.expiresAt });
}

export function clearRefreshCookie(res: Response) {
  res.clearCookie(refreshTokenName, baseOptions);
}

export function readRefreshCookie(req: Request): string | undefined {
  const value: unknown = (req.cookies as Record<string, unknown> | undefined)?.[refreshTokenName];
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : undefined;
}
