import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { RequestHandler } from 'express';
import multer from 'multer';
import { AppError, ErrorCode } from '../../core/http/app-error.js';
import { logger } from '../../infrastructure/logger/logger.js';

/** Temporary upload files (random names). Removed when the response ends, success or not. */
const TMP_DIR = path.join(tmpdir(), 'api-uploads');

/**
 * Parses multipart/form-data with hard limits (size, count, text fields). Files are streamed to
 * temporary files on disk — memory use stays flat whatever the upload size — and an oversized
 * file is cut off while streaming (multer removes the partial file). Content validation (real
 * type from magic bytes) happens afterwards in the files service, which reads from disk.
 */
export function acceptUploads(options: {
  field: string;
  maxFiles: number;
  maxFileSize: number;
}): RequestHandler[] {
  mkdirSync(TMP_DIR, { recursive: true, mode: 0o700 });
  const parser = multer({
    storage: multer.diskStorage({ destination: TMP_DIR }),
    defParamCharset: 'utf8', // browsers send file names as UTF-8
    limits: {
      fileSize: options.maxFileSize,
      files: options.maxFiles,
      fields: 10,
      fieldSize: 10 * 1024,
      parts: options.maxFiles + 10,
    },
  }).array(options.field, options.maxFiles);

  const requireMultipart: RequestHandler = (req, res, next) => {
    if (!req.is('multipart/form-data')) {
      throw new AppError(415, ErrorCode.UNSUPPORTED_MEDIA_TYPE, 'Use multipart/form-data');
    }
    // Registered before parsing, so temp files are removed however the request ends.
    res.on('close', () => {
      for (const file of uploadedFiles(req.files)) {
        rm(file.path, { force: true }).catch((err: unknown) => {
          logger.warn({ err }, 'Could not remove temporary upload');
        });
      }
    });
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
