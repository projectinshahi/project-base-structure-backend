import { AwsClient } from 'aws4fetch';
import type { StorageDriver } from '../storage.js';

export interface S3Options {
  bucket: string;
  region: string;
  endpoint?: string | undefined;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  signedUrlTtlSeconds: number;
}

/**
 * S3-compatible object storage (AWS S3, Cloudflare R2, MinIO, DigitalOcean Spaces, …) using
 * SigV4 request signing (aws4fetch, zero dependencies). The bucket stays private: downloads
 * are short-lived pre-signed URLs (S3_SIGNED_URL_TTL).
 */
export function createS3Driver(options: S3Options, fetchImpl: typeof fetch = fetch): StorageDriver {
  const client = new AwsClient({
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    region: options.region,
    service: 's3',
  });
  const endpoint = new URL(options.endpoint ?? `https://s3.${options.region}.amazonaws.com`);
  const encodedKey = (key: string) => key.split('/').map(encodeURIComponent).join('/');

  const objectUrl = (key: string) =>
    options.forcePathStyle
      ? `${endpoint.origin}/${options.bucket}/${encodedKey(key)}`
      : `${endpoint.protocol}//${options.bucket}.${endpoint.host}/${encodedKey(key)}`;

  async function send(method: 'PUT' | 'DELETE', key: string, init: RequestInit = {}) {
    const signed = await client.sign(objectUrl(key), { method, ...init });
    const res = await fetchImpl(signed);
    // Status only: S3 error bodies can echo request details.
    if (!res.ok && !(method === 'DELETE' && res.status === 404)) {
      throw new Error(`S3 ${method} failed with status ${res.status.toString()}`);
    }
  }

  return {
    name: 's3',
    put: (key, body, contentType) =>
      send('PUT', key, { body, headers: { 'content-type': contentType } }),
    delete: (key) => send('DELETE', key),
    async download(key) {
      const url = new URL(objectUrl(key));
      url.searchParams.set('X-Amz-Expires', options.signedUrlTtlSeconds.toString());
      const signed = await client.sign(url.toString(), { method: 'GET', aws: { signQuery: true } });
      return { url: signed.url };
    },
  };
}
