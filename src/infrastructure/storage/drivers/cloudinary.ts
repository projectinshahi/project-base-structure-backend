import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import type { StorageDriver } from '../storage.js';

export interface CloudinaryOptions {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

/**
 * Signed request parameters (Cloudinary "authentication signatures"): the parameters sorted by
 * name, joined as `a=1&b=2`, the API secret appended, SHA-1 hex.
 */
export function cloudinarySignature(params: Record<string, string>, apiSecret: string): string {
  const payload = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k] ?? ''}`)
    .join('&');
  return createHash('sha1')
    .update(payload + apiSecret)
    .digest('hex');
}

/**
 * Cloudinary via its REST upload API (no SDK). Images are stored as "image" resources (public id
 * without extension); everything else as "raw" (public id keeps the extension).
 * Delivery URLs are public (unguessable, but not authorized): this driver only ever receives
 * public files (STORAGE_PUBLIC_DRIVER); private files stay on local or S3 storage.
 */
export function createCloudinaryDriver(
  options: CloudinaryOptions,
  fetchImpl: typeof fetch = fetch,
): StorageDriver {
  const resource = (key: string, contentType: string) =>
    contentType.startsWith('image/')
      ? { type: 'image', publicId: key.replace(/\.[a-z0-9]+$/i, '') }
      : { type: 'raw', publicId: key };

  async function call(path: string, params: Record<string, string>, file?: Blob) {
    const signed = { ...params, timestamp: Math.floor(Date.now() / 1000).toString() };
    const form = new FormData();
    for (const [k, v] of Object.entries(signed)) form.set(k, v);
    form.set('api_key', options.apiKey);
    form.set('signature', cloudinarySignature(signed, options.apiSecret));
    if (file) form.set('file', file);
    const res = await fetchImpl(`https://api.cloudinary.com/v1_1/${options.cloudName}/${path}`, {
      method: 'POST',
      body: form,
    });
    if (!res.ok) throw new Error(`Cloudinary ${path} failed with status ${res.status.toString()}`);
    return (await res.json()) as { result?: string };
  }

  return {
    name: 'cloudinary',
    publicDelivery: true,
    async put(key, source, contentType) {
      const { type, publicId } = resource(key, contentType);
      // A file-backed Blob: read lazily while the request is sent, never loaded whole.
      const file = await openAsBlob(source.path, { type: contentType });
      await call(`${type}/upload`, { public_id: publicId, overwrite: 'false' }, file);
    },
    async delete(key, contentType) {
      const { type, publicId } = resource(key, contentType);
      const { result } = await call(`${type}/destroy`, { public_id: publicId, invalidate: 'true' });
      if (result !== 'ok' && result !== 'not found') throw new Error('Cloudinary destroy failed');
    },
    download(key, contentType) {
      const { type, publicId } = resource(key, contentType);
      const path = publicId.split('/').map(encodeURIComponent).join('/');
      return Promise.resolve({
        url: `https://res.cloudinary.com/${options.cloudName}/${type}/upload/${path}`,
      });
    },
  };
}
