import type { RequestHandler } from 'express';
import multer from 'multer';
import { AppError, ErrorCode } from '../../core/http/app-error.js';

/**
 * Parses multipart/form-data into memory with hard limits (size, count, text fields), so an
 * oversized upload is cut off while streaming — never buffered whole. Content validation
 * (real type from magic bytes) happens afterwards in the files service.
 */
export function acceptUploads(options: {
  field: string;
  maxFiles: number;
  maxFileSize: number;
}): RequestHandler[] {
  const parser = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: options.maxFileSize,
      files: options.maxFiles,
      fields: 10,
      fieldSize: 10 * 1024,
      parts: options.maxFiles + 10,
    },
  }).array(options.field, options.maxFiles);

  const requireMultipart: RequestHandler = (req, _res, next) => {
    if (!req.is('multipart/form-data')) {
      throw new AppError(415, ErrorCode.UNSUPPORTED_MEDIA_TYPE, 'Use multipart/form-data');
    }
    next();
  };
  const requireFiles: RequestHandler = (req, _res, next) => {
    const files = req.files;
    if (!Array.isArray(files) || files.length === 0) {
      throw AppError.validation([{ field: options.field, message: 'No file uploaded' }]);
    }
    next();
  };
  return [requireMultipart, parser, requireFiles];
}

/** The uploaded files of a request that went through `acceptUploads`. */
export function uploadedFiles(files: unknown): Express.Multer.File[] {
  return Array.isArray(files) ? (files as Express.Multer.File[]) : [];
}
