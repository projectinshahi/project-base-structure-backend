import { afterEach, describe, expect, it } from 'vitest';
import { config } from '../../config/index.js';
import {
  configuredDrivers,
  storageDriver,
  StorageNotConfiguredError,
  uploadDriver,
} from './storage.js';

// Real registry; only config values are changed (no network: drivers are created, never called).
const storageConfig = config.storage as { -readonly [K in keyof typeof config.storage]: unknown };
const original = { ...config.storage };
afterEach(() => Object.assign(storageConfig, original));

const withCloudinary = () => {
  storageConfig.cloudinary = { cloudName: 'demo', apiKey: 'key', apiSecret: 'secret' };
};

describe('storage registry', () => {
  it('resolves any configured driver by name, regardless of the default', async () => {
    expect(configuredDrivers()).toEqual(['local']);
    expect((await storageDriver('local')).name).toBe('local');
    withCloudinary();
    expect(configuredDrivers()).toEqual(['local', 'cloudinary']);
    expect((await storageDriver('cloudinary')).name).toBe('cloudinary');
  });

  it('rejects unconfigured or unknown drivers', async () => {
    await expect(storageDriver('s3')).rejects.toBeInstanceOf(StorageNotConfiguredError);
    await expect(storageDriver('__proto__')).rejects.toBeInstanceOf(StorageNotConfiguredError);
  });

  it('routes public uploads to STORAGE_PUBLIC_DRIVER and private ones to STORAGE_DRIVER', async () => {
    withCloudinary();
    storageConfig.publicDriver = 'cloudinary';
    expect((await uploadDriver(true)).name).toBe('cloudinary');
    expect((await uploadDriver(false)).name).toBe('local');
  });

  it('never stores a private file on public-delivery storage', async () => {
    withCloudinary();
    storageConfig.driver = 'cloudinary'; // rejected by the env schema; guarded here as well
    await expect(uploadDriver(false)).rejects.toThrow(/Refusing to store a private file/);
  });
});
