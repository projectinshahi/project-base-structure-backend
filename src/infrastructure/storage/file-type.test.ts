import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { detectFileType as detectAt, sanitizeFilename } from './file-type.js';

const dir = await mkdtemp(path.join(tmpdir(), 'file-type-test-'));
afterAll(() => rm(dir, { recursive: true, force: true }));
let n = 0;
/** Writes the bytes to a temp file and detects its type (detection reads from disk). */
async function detectFileType(buf: Buffer, declared?: string) {
  const file = path.join(dir, (n++).toString());
  await writeFile(file, buf);
  return detectAt(file, declared);
}

const bytes = (...b: number[]) => Buffer.from(b);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);

describe('detectFileType (content, not the declared type)', () => {
  it.each([
    ['image/jpeg', bytes(0xff, 0xd8, 0xff, 0xe0)],
    ['image/png', PNG],
    ['image/gif', Buffer.from('GIF89a....')],
    [
      'image/webp',
      Buffer.concat([Buffer.from('RIFF'), bytes(0, 0, 0, 0), Buffer.from('WEBPVP8 ')]),
    ],
    ['application/pdf', Buffer.from('%PDF-1.7\n')],
    ['text/plain', Buffer.from('hello\tworld\r\n')],
  ])('detects %s', async (type, buf) => {
    expect(await detectFileType(buf)).toBe(type);
  });

  it('uses the declared type only to choose between text types', async () => {
    expect(await detectFileType(Buffer.from('a,b\n1,2\n'), 'text/csv')).toBe('text/csv');
    expect(await detectFileType(PNG, 'text/csv')).toBe('image/png');
  });

  it('rejects disguised or unknown content', async () => {
    expect(await detectFileType(Buffer.from('MZ\x90\x00binary'), 'image/png')).toBeUndefined(); // exe
    expect(await detectFileType(bytes(0xc3, 0x28))).toBeUndefined(); // invalid UTF-8
    expect(await detectFileType(Buffer.alloc(0))).toBeUndefined();
    // SVG is plain text by bytes but never declared as an image here: stored as text/plain at most.
    expect(await detectFileType(Buffer.from('<svg onload="alert(1)"/>'), 'image/svg+xml')).toBe(
      'text/plain',
    );
  });

  it('validates text across stream chunks', async () => {
    const big = Buffer.from('é'.repeat(100_000)); // multi-byte characters split across chunks
    expect(await detectFileType(big)).toBe('text/plain');
    expect(await detectFileType(Buffer.concat([big, Buffer.from([0])]))).toBeUndefined();
    expect(await detectFileType(Buffer.concat([big, bytes(0xc3)]))).toBeUndefined(); // truncated
  });
});

describe('sanitizeFilename', () => {
  it('strips paths, control and reserved characters', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Users\\me\\re"port<1>.pdf')).toBe('report1.pdf');
    expect(sanitizeFilename('a\u0000b\nc.txt')).toBe('abc.txt');
    expect(sanitizeFilename('')).toBe('file');
    expect(sanitizeFilename('x'.repeat(300))).toHaveLength(200);
  });
});
