import { describe, expect, it } from 'vitest';
import { detectFileType, sanitizeFilename } from './file-type.js';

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
  ])('detects %s', (type, buf) => {
    expect(detectFileType(buf)).toBe(type);
  });

  it('uses the declared type only to choose between text types', () => {
    expect(detectFileType(Buffer.from('a,b\n1,2\n'), 'text/csv')).toBe('text/csv');
    expect(detectFileType(PNG, 'text/csv')).toBe('image/png');
  });

  it('rejects disguised or unknown content', () => {
    expect(detectFileType(Buffer.from('MZ\x90\x00binary'), 'image/png')).toBeUndefined(); // exe
    expect(detectFileType(bytes(0xc3, 0x28))).toBeUndefined(); // invalid UTF-8
    expect(detectFileType(Buffer.alloc(0))).toBeUndefined();
    // SVG is plain text by bytes but never declared as an image here: stored as text/plain at most.
    expect(detectFileType(Buffer.from('<svg onload="alert(1)"/>'), 'image/svg+xml')).toBe(
      'text/plain',
    );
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
