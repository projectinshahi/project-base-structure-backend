import type { RequestHandler } from 'express';
import { AppError } from '../http/app-error.js';

export const notFound: RequestHandler = (req, _res, next) => {
  next(AppError.notFound(`Route ${req.method} ${req.path}`));
};
