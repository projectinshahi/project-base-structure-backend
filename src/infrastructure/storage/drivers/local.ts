import { createReadStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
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
    async put(key, body) {
      const file = resolve(key);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, body, { flag: 'wx', mode: 0o640 }); // never overwrite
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
