import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { StorageObjectNotFoundError } from '../storage.js';
import { cloudinarySignature, createCloudinaryDriver } from './cloudinary.js';
import { createLocalDriver } from './local.js';
import { createS3Driver } from './s3.js';

// No network: remote drivers get an isolated fake `fetch` (or a loopback server) instead.
const tmp = await mkdtemp(path.join(tmpdir(), 'storage-src-'));
afterAll(() => rm(tmp, { recursive: true, force: true }));
/** Drivers read uploads from disk (multer's temporary files). */
async function source(content: string | Buffer, name = Math.random().toString(36).slice(2)) {
  const file = path.join(tmp, name);
  await writeFile(file, content);
  return { path: file, size: (await stat(file)).size };
}

const fakeFetch = (status = 200, json: unknown = { result: 'ok' }) =>
  vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(json), { status })));

describe('local driver', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'storage-test-'));
  afterAll(() => rm(dir, { recursive: true, force: true }));
  const driver = createLocalDriver(dir);

  it('stores, streams and deletes (idempotently)', async () => {
    await driver.put('uploads/a.txt', await source('hello'), 'text/plain');
    expect(await readFile(path.join(dir, 'uploads/a.txt'), 'utf8')).toBe('hello');
    expect((await stat(path.join(dir, 'uploads/a.txt'))).mode & 0o777).toBe(0o640);
    const content = await driver.download('uploads/a.txt', 'text/plain');
    expect('stream' in content && (await text(content.stream))).toBe('hello');
    await driver.delete('uploads/a.txt', 'text/plain');
    await driver.delete('uploads/a.txt', 'text/plain');
    await expect(driver.download('uploads/a.txt', 'text/plain')).rejects.toBeInstanceOf(
      StorageObjectNotFoundError,
    );
  });

  it('never overwrites an existing object', async () => {
    await driver.put('uploads/b.txt', await source('1'), 'text/plain');
    await expect(driver.put('uploads/b.txt', await source('2'), 'text/plain')).rejects.toThrow();
    expect(await readFile(path.join(dir, 'uploads/b.txt'), 'utf8')).toBe('1');
  });

  it.each(['../escape.txt', '/etc/passwd', 'uploads/../../x'])('rejects key %s', async (key) => {
    await expect(driver.put(key, await source('x'), 'text/plain')).rejects.toThrow(
      /Invalid storage key/,
    );
  });
});

describe('S3 driver', () => {
  const options = {
    bucket: 'bucket',
    region: 'eu-central-1',
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'test-secret',
    forcePathStyle: false,
    signedUrlTtlSeconds: 300,
  };

  it('signs PUT and DELETE requests (virtual-hosted URLs)', async () => {
    const fetchImpl = fakeFetch();
    const driver = createS3Driver(options, fetchImpl);
    await driver.put('uploads/a b.png', await source('x'), 'image/png');
    const req = fetchImpl.mock.calls[0]?.[0] as Request;
    expect(req.method).toBe('PUT');
    expect(req.url).toBe('https://bucket.s3.eu-central-1.amazonaws.com/uploads/a%20b.png');
    expect(req.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
    expect(req.headers.get('content-type')).toBe('image/png');
  });

  it('uses path-style URLs for custom endpoints (MinIO, R2)', async () => {
    const fetchImpl = fakeFetch();
    const driver = createS3Driver(
      { ...options, endpoint: 'https://minio.example.com', forcePathStyle: true },
      fetchImpl,
    );
    await driver.delete('uploads/a.png', 'image/png');
    expect((fetchImpl.mock.calls[0]?.[0] as Request).url).toBe(
      'https://minio.example.com/bucket/uploads/a.png',
    );
  });

  it('treats a missing object on delete as success and reports other failures by status only', async () => {
    await createS3Driver(options, fakeFetch(404)).delete('k', 'image/png');
    await expect(
      createS3Driver(options, fakeFetch(403)).put('k', await source('x'), 'image/png'),
    ).rejects.toThrow('S3 PUT failed with status 403');
  });

  it('streams the upload from disk with an explicit Content-Length (real fetch, loopback)', async () => {
    const received: { headers: Record<string, unknown>; body: Buffer }[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push({ headers: req.headers, body: Buffer.concat(chunks) });
        res.end();
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const { port } = server.address() as AddressInfo;
      const driver = createS3Driver({
        ...options,
        endpoint: `http://127.0.0.1:${port.toString()}`,
        forcePathStyle: true,
      });
      const content = Buffer.alloc(3 * 1024 * 1024, 7); // several stream chunks
      await driver.put('uploads/big.pdf', await source(content), 'application/pdf');
      const [req] = received;
      expect(req?.body.equals(content)).toBe(true);
      expect(req?.headers['content-length']).toBe(String(content.length));
      expect(req?.headers['transfer-encoding']).toBeUndefined();
      expect(req?.headers['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD');
      expect(req?.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 /);
    } finally {
      server.close();
    }
  });

  it('downloads through a short-lived pre-signed URL', async () => {
    const content = await createS3Driver(options, fakeFetch()).download(
      'uploads/a.pdf',
      'application/pdf',
      "attachment; filename*=UTF-8''report.pdf",
    );
    const url = new URL('url' in content ? content.url : '');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get('X-Amz-Credential')).toContain('AKIDEXAMPLE');
    // Keeps the original name and forces a download, like the streaming route.
    expect(url.searchParams.get('response-content-disposition')).toContain('report.pdf');
    expect(url.searchParams.get('response-content-type')).toBe('application/pdf');
  });
});

describe('Cloudinary driver', () => {
  it('signature matches the example in the Cloudinary documentation', () => {
    expect(
      cloudinarySignature(
        {
          eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop',
          public_id: 'sample_image',
          timestamp: '1315060510',
        },
        'abcd',
      ),
    ).toBe('bfd09f95f331f558cbd1320e67aa8d488770583e');
  });

  const driver = (fetchImpl: typeof fetch) =>
    createCloudinaryDriver({ cloudName: 'demo', apiKey: 'key', apiSecret: 'secret' }, fetchImpl);

  it('uploads images as signed "image" resources without the extension', async () => {
    const fetchImpl = fakeFetch();
    await driver(fetchImpl).put('uploads/abc.png', await source('x'), 'image/png');
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('https://api.cloudinary.com/v1_1/demo/image/upload');
    const form = init?.body as FormData;
    expect(form.get('public_id')).toBe('uploads/abc');
    expect(form.get('overwrite')).toBe('false');
    expect(form.get('api_key')).toBe('key');
    const signed = {
      public_id: 'uploads/abc',
      overwrite: 'false',
      timestamp: form.get('timestamp') as string,
    };
    expect(form.get('signature')).toBe(cloudinarySignature(signed, 'secret'));
    expect(form.get('api_secret')).toBeNull(); // the secret is never sent
    const file = form.get('file') as Blob;
    expect(file.type).toBe('image/png');
    expect(await file.text()).toBe('x');
  });

  it('stores other types as "raw" and maps destroy results', async () => {
    const fetchImpl = fakeFetch(200, { result: 'not found' });
    await driver(fetchImpl).delete('uploads/doc.pdf', 'application/pdf');
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://api.cloudinary.com/v1_1/demo/raw/destroy');
    await expect(
      driver(fakeFetch(200, { result: 'error' })).delete('k.pdf', 'application/pdf'),
    ).rejects.toThrow();
  });

  it('is marked as public delivery (only public files may be stored there)', () => {
    expect(driver(fakeFetch()).publicDelivery).toBe(true);
    expect(createLocalDriver(tmp).publicDelivery).toBe(false);
  });

  it('downloads via the delivery URL', async () => {
    expect(await driver(fakeFetch()).download('uploads/abc.png', 'image/png')).toEqual({
      url: 'https://res.cloudinary.com/demo/image/upload/uploads/abc',
    });
  });
});
