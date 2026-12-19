import type { ErrorRequestHandler } from 'express';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import { z, ZodError } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import type { Logger } from '../../infrastructure/logger/logger.js';
import type { ErrorBody } from '../http/api-response.js';
import { AppError, ErrorCode } from '../http/app-error.js';

/** The parts of a P2002 we rely on. Anything else Prisma may send is treated as "fields unknown". */
const uniqueViolationMeta = z.object({
  modelName: z.string(),
  driverAdapterError: z.object({
    cause: z.object({
      table: z.string().optional(),
      constraint: z.object({
        index: z.string().optional(),
        fields: z.array(z.string()).optional(),
      }),
    }),
  }),
});

/** "avatar_file_id" and "avatarFileId" become equal, so columns can be compared with fields. */
const normalize = (name: string) => name.replaceAll('_', '').toLowerCase();

/** Every way to write `target` as a sequence of different fields. */
function splitIntoFields(target: string, fields: string[]): string[][] {
  if (target === '') return [[]];
  return fields
    .filter((field) => target.startsWith(normalize(field)))
    .flatMap((field) =>
      splitIntoFields(
        target.slice(normalize(field).length),
        fields.filter((other) => other !== field),
      ).map((rest) => [field, ...rest]),
    );
}

/**
 * Application field names of a unique violation, or [] when they can't be told for certain.
 *
 * PostgreSQL reports the constraint's name, not its columns, and Prisma passes on just that:
 * `cause.table` ("files"), `cause.constraint.index` ("files_driver_key_key") and `modelName`, the
 * model owning the table (also in nested writes). Prisma names constraints <table>_<columns>_key,
 * so the columns are found by matching the middle part with the model's fields. Only names from
 * the model are ever returned: constraint, table and unmatched column names stay internal.
 */
function uniqueViolationFields(meta: unknown): string[] {
  const parsed = uniqueViolationMeta.safeParse(meta);
  if (!parsed.success) return [];
  const { modelName, driverAdapterError } = parsed.data;
  const { table, constraint } = driverAdapterError.cause;

  const fieldEnum = (Prisma as Record<string, unknown>)[`${modelName}ScalarFieldEnum`];
  const modelFields = Object.keys(fieldEnum ?? {});

  if (constraint.fields) {
    const found = constraint.fields.map((column) =>
      modelFields.find((field) => normalize(field) === normalize(column)),
    );
    return found.every((field) => field !== undefined) ? found : [];
  }

  const { index } = constraint;
  if (!table || !index?.startsWith(`${table}_`) || !index.endsWith('_key')) return [];
  const columns = index.slice(table.length + 1, -'_key'.length);
  const matches = splitIntoFields(normalize(columns), modelFields);
  // Two readings, e.g. "user_name" as userName or as user + name: naming none beats a wrong one.
  return matches.length === 1 ? (matches[0] ?? []) : [];
}

/** Converts any thrown value into an AppError. Pure — unit tested. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;

  if (err instanceof ZodError) {
    return AppError.validation(
      err.issues.flatMap((i) => {
        const prefix = i.path.join('.');
        // Strict objects: report each unknown key as its own field.
        if (i.code === 'unrecognized_keys') {
          return i.keys.map((key) => ({
            field: prefix ? `${prefix}.${key}` : key,
            message: 'Unknown field',
          }));
        }
        return [{ field: prefix || undefined, message: i.message }];
      }),
    );
  }

  if (err instanceof PrismaClientKnownRequestError) {
    switch (err.code) {
      case 'P2002': {
        // Unique constraint. Report which fields, never the conflicting values.
        const fields = uniqueViolationFields(err.meta);
        return AppError.conflict(
          'A record with the same unique value already exists',
          fields.map((field) => ({ field, message: 'must be unique' })),
        );
      }
      case 'P2025':
        return AppError.notFound('Record');
      case 'P2003':
        return AppError.conflict('Operation violates a related-record constraint');
      case 'P1001': // database unreachable
      case 'P1002': // database timed out
      case 'P1008': // operation timed out
      case 'P1017': // server closed the connection
      case 'P2024': // connection pool timeout
      case 'P2028': // transaction could not start or timed out
        return AppError.serviceUnavailable();
    }
  }

  // Raw network failures. Prisma passes some through as they are (e.g. a refused "localhost").
  if (
    err instanceof Error &&
    /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE)$/.test(
      String((err as { code?: unknown }).code),
    )
  ) {
    return AppError.serviceUnavailable();
  }

  // Multipart upload limits (multer): file too large → 413, anything else malformed → 400.
  if (err instanceof Error && err.name === 'MulterError') {
    const { code, field } = err as Error & { code?: string; field?: string };
    if (code === 'LIMIT_FILE_SIZE') {
      return new AppError(413, ErrorCode.PAYLOAD_TOO_LARGE, 'File is too large');
    }
    return AppError.badRequest(err.message, field ? [{ field, message: err.message }] : undefined);
  }

  // body-parser / express errors carry `status` and sometimes `type`.
  if (err instanceof Error && 'status' in err) {
    const { type, status } = err as Error & { type?: string; status: unknown };
    if (type === 'entity.parse.failed') return AppError.badRequest('Malformed JSON body');
    if (type === 'entity.too.large') {
      return new AppError(413, ErrorCode.PAYLOAD_TOO_LARGE, 'Request body too large');
    }
    if (status === 415) {
      return new AppError(
        415,
        ErrorCode.UNSUPPORTED_MEDIA_TYPE,
        'Unsupported content type, charset or encoding',
      );
    }
    // e.g. malformed percent-encoding in the URL: the client's mistake, not a server error
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return AppError.badRequest('Malformed request');
    }
  }

  return new AppError(500, ErrorCode.INTERNAL_ERROR, 'An unexpected error occurred');
}

/** Must be registered last. Produces the standard error envelope. */
export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    const appError = toAppError(err);
    if (!(err instanceof AppError) && appError.status >= 500) {
      // Unexpected failure: full details go to the log only, never to the client.
      logger.error({ err, requestId: req.id }, 'Unhandled error');
    } else if (appError.status >= 500) {
      logger.warn({ code: appError.code, requestId: req.id }, appError.message);
    } else {
      logger.debug({ code: appError.code, requestId: req.id }, appError.message);
    }

    const body: ErrorBody = {
      success: false,
      error: {
        code: appError.code,
        message: appError.message,
        ...(appError.details?.length ? { details: appError.details } : {}),
      },
      requestId: typeof req.id === 'string' ? req.id : undefined,
    };
    res.status(appError.status).json(body);
  };
}
