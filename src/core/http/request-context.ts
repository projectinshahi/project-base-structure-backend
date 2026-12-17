import type { Request } from 'express';

/** Who/where a request came from — passed from controllers to services for auditing and sessions. */
export interface RequestContext {
  ip?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
}

export function requestContext(req: Request): RequestContext {
  return {
    ip: req.ip,
    userAgent: req.get('user-agent'),
    requestId: typeof req.id === 'string' ? req.id : undefined,
  };
}
