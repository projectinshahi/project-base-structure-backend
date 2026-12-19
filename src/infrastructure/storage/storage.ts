import type { Readable } from 'node:stream';
import { config } from '../../config/index.js';

/**
 * Interchangeable storage providers: local | s3 | cloudinary.
 * Drivers only move bytes; metadata, ownership and authorization live in the files module.
 *
 * - New uploads go to STORAGE_DRIVER (private) or STORAGE_PUBLIC_DRIVER (public files).
 * - Existing files are always served and deleted by the driver recorded on their row, so
 *   switching providers never strands old files — as long as the old provider stays configured.
 * Drivers are created lazily on first use, so unused providers need no credentials or SDK.
 */
export type DriverName = 'local' | 's3' | 'cloudinary';

/** An upload already on local disk (multer's temporary file): streamed, never buffered whole. */
export interface StoredSource {
  path: string;
  size: number;
}

export interface StorageDriver {
  readonly name: DriverName;
  /** True when anyone with the URL can download (no API authorization): public files only. */
  readonly publicDelivery: boolean;
  /** Stores the file under `key` (keys are generated: never user input). Never overwrites. */
  put(key: string, source: StoredSource, contentType: string): Promise<void>;
  /** Removes the object. Missing objects are not an error (idempotent). */
  delete(key: string, contentType: string): Promise<void>;
  /** Local: a stream to send. Remote: a URL to redirect to (short-lived signed URL for S3). */
  download(
    key: string,
    contentType: string,
    /** Content-Disposition for drivers that redirect (S3); ignored by the others. */
    disposition?: string,
  ): Promise<{ stream: Readable } | { url: string }>;
}

export class StorageObjectNotFoundError extends Error {
  constructor(key: string) {
    super(`Stored object not found: ${key}`);
    this.name = 'StorageObjectNotFoundError';
  }
}

export class StorageNotConfiguredError extends Error {
  constructor(name: string) {
    super(`Storage driver "${name}" is not configured`);
    this.name = 'StorageNotConfiguredError';
  }
}

const isConfigured: Record<DriverName, () => boolean> = {
  local: () => true,
  s3: () => {
    const s = config.storage.s3;
    return Boolean(s.bucket && s.region && s.accessKeyId && s.secretAccessKey);
  },
  cloudinary: () => {
    const c = config.storage.cloudinary;
    return Boolean(c.cloudName && c.apiKey && c.apiSecret);
  },
};

/** Drivers whose settings are present (so their files can be served and deleted). */
export const configuredDrivers = (): DriverName[] =>
  (Object.keys(isConfigured) as DriverName[]).filter((name) => isConfigured[name]());

const create: Record<DriverName, () => Promise<StorageDriver>> = {
  local: async () =>
    (await import('./drivers/local.js')).createLocalDriver(config.storage.localDir),
  s3: async () => (await import('./drivers/s3.js')).createS3Driver(config.storage.s3),
  cloudinary: async () =>
    (await import('./drivers/cloudinary.js')).createCloudinaryDriver(config.storage.cloudinary),
};

const drivers = new Map<DriverName, Promise<StorageDriver>>();

/** The driver with this name (e.g. a file row's `driver`). Throws when it is not configured. */
export function storageDriver(name: string): Promise<StorageDriver> {
  if (!Object.hasOwn(isConfigured, name) || !isConfigured[name as DriverName]()) {
    return Promise.reject(new StorageNotConfiguredError(name));
  }
  const key = name as DriverName;
  let driver = drivers.get(key);
  if (!driver) {
    driver = create[key]();
    drivers.set(key, driver);
  }
  return driver;
}

/**
 * The driver for a new upload. A private file is never written to a driver with public delivery
 * (the environment schema already forbids that configuration; this is defense in depth).
 */
export async function uploadDriver(isPublic: boolean): Promise<StorageDriver> {
  const driver = await storageDriver(
    isPublic ? config.storage.publicDriver : config.storage.driver,
  );
  if (driver.publicDelivery && !isPublic) {
    throw new Error(`Refusing to store a private file on public storage ("${driver.name}")`);
  }
  return driver;
}
