import { constants, createReadStream } from 'node:fs';
import { chmod, copyFile, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { type StorageDriver, StorageObjectNotFoundError } from '../storage.js';

/** Files on the local disk (development, single-server deployments with a persistent disk). */
export function createLocalDriver(dir: string): StorageDriver {
  const root = path.resolve(dir);

  /** Resolves a key inside the root; anything escaping it (../, absolute) is rejected. */
  const resolve = (key: string) => {
    const full = path.resolve(root, key);
    if (!full.startsWith(root + path.sep)) throw new Error('Invalid storage key');
    return full;
  };

  return {
    name: 'local',
    publicDelivery: false,
    async put(key, source) {
      const file = resolve(key);
      await mkdir(path.dirname(file), { recursive: true });
      await copyFile(source.path, file, constants.COPYFILE_EXCL); // never overwrite
      await chmod(file, 0o640);
    },
    async delete(key) {
      await rm(resolve(key), { force: true });
    },
    async download(key) {
      const file = resolve(key);
      try {
        await stat(file);
      } catch {
        throw new StorageObjectNotFoundError(key);
      }
      return { stream: createReadStream(file) };
    },
  };
}
