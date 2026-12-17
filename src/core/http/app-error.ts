/** Machine-readable error codes shared with the frontend (see README → API conventions, docs/AUTH.md). */
export const ErrorCode = {
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  INVALID_TOKEN: 'INVALID_TOKEN',
  FORBIDDEN: 'FORBIDDEN',
  ACCOUNT_DISABLED: 'ACCOUNT_DISABLED',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export interface ErrorDetail {
  field?: string;
  message: string;
}

/**
 * Throw an AppError for every expected failure. The error handler turns it into the
 * standard error envelope. Anything else becomes a 500 with no internals leaked.
 */
export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: ErrorDetail[] | undefined;

  constructor(status: number, code: ErrorCode, message: string, details?: ErrorDetail[]) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  static badRequest(message = 'Bad request', details?: ErrorDetail[]) {
    return new AppError(400, ErrorCode.BAD_REQUEST, message, details);
  }
  static validation(details: ErrorDetail[], message = 'Request validation failed') {
    return new AppError(400, ErrorCode.VALIDATION_ERROR, message, details);
  }
  static unauthenticated(message = 'Authentication required') {
    return new AppError(401, ErrorCode.UNAUTHENTICATED, message);
  }
  static tokenExpired(message = 'Access token expired') {
    return new AppError(401, ErrorCode.TOKEN_EXPIRED, message);
  }
  /** A single-use token (password reset, email verification) is unknown, used or expired. */
  static invalidToken(message = 'This link is invalid or has expired') {
    return new AppError(400, ErrorCode.INVALID_TOKEN, message);
  }
  static forbidden(message = 'You do not have permission to perform this action') {
    return new AppError(403, ErrorCode.FORBIDDEN, message);
  }
  static accountDisabled(message = 'This account has been deactivated') {
    return new AppError(403, ErrorCode.ACCOUNT_DISABLED, message);
  }
  static emailNotVerified(message = 'Please verify your email address before signing in') {
    return new AppError(403, ErrorCode.EMAIL_NOT_VERIFIED, message);
  }
  static notFound(resource = 'Resource') {
    return new AppError(404, ErrorCode.NOT_FOUND, `${resource} not found`);
  }
  static conflict(message = 'Resource already exists', details?: ErrorDetail[]) {
    return new AppError(409, ErrorCode.CONFLICT, message, details);
  }
  static serviceUnavailable(message = 'Service temporarily unavailable') {
    return new AppError(503, ErrorCode.SERVICE_UNAVAILABLE, message);
  }
}
