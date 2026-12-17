import type { Readable } from 'node:stream';
import { config } from '../../config/index.js';

/**
 * Interchangeable storage providers (STORAGE_DRIVER): local | s3 | cloudinary.
 * Drivers only move bytes; metadata, ownership and authorization live in the files module.
 * A driver is created lazily on first use, so unselected providers need no credentials.
 */
export interface StorageDriver {
  readonly name: 'local' | 's3' | 'cloudinary';
  /** Stores bytes under `key` (keys are generated: never user input). */
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Removes the object. Missing objects are not an error (idempotent). */
  delete(key: string, contentType: string): Promise<void>;
  /** Local: a stream to send. Remote: a URL to redirect to (short-lived signed URL for S3). */
  download(key: string, contentType: string): Promise<{ stream: Readable } | { url: string }>;
}

export class StorageObjectNotFoundError extends Error {
  constructor(key: string) {
    super(`Stored object not found: ${key}`);
    this.name = 'StorageObjectNotFoundError';
  }
}

let driver: Promise<StorageDriver> | undefined;

export function storage(): Promise<StorageDriver> {
  driver ??= (async () => {
    switch (config.storage.driver) {
      case 's3':
        return (await import('./drivers/s3.js')).createS3Driver(config.storage.s3);
      case 'cloudinary':
        return (await import('./drivers/cloudinary.js')).createCloudinaryDriver(
          config.storage.cloudinary,
        );
      default:
        return (await import('./drivers/local.js')).createLocalDriver(config.storage.localDir);
    }
  })();
  return driver;
}
