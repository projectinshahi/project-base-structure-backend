import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { z, ZodType } from 'zod';

export interface RequestSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

type Parsed<T> = T extends ZodType ? z.output<T> : undefined;

export interface ValidatedInput<S extends RequestSchemas> {
  body: Parsed<S['body']>;
  query: Parsed<S['query']>;
  params: Parsed<S['params']>;
}

/**
 * Wraps a controller with strict request validation.
 * Parsed values are passed in typed; the raw req.body/query/params are never trusted directly
 * (and Express 5's read-only req.query is never reassigned). Validation failures throw a
 * ZodError, which the central error handler turns into 400 VALIDATION_ERROR.
 *
 * @example
 *   router.post('/', handler({ body: createSchema }, async ({ body }, req, res) => {
 *     sendCreated(res, await service.create(body));
 *   }));
 */
export function handler<S extends RequestSchemas>(
  schemas: S,
  fn: (input: ValidatedInput<S>, req: Request, res: Response, next: NextFunction) => unknown,
): RequestHandler {
  return async (req, res, next) => {
    const input = {
      body: schemas.body ? await schemas.body.parseAsync(req.body ?? {}) : undefined,
      query: schemas.query ? await schemas.query.parseAsync(req.query) : undefined,
      params: schemas.params ? await schemas.params.parseAsync(req.params) : undefined,
    } as ValidatedInput<S>;
    await fn(input, req, res, next);
  };
}
