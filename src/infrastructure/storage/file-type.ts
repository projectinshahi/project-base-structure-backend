import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import type { SUPPORTED_UPLOAD_TYPES } from '../../config/env.js';

export type UploadType = (typeof SUPPORTED_UPLOAD_TYPES)[number];

/** Canonical extension per verified type (generated filenames never reuse the client's). */
export const EXTENSIONS: Record<UploadType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/csv': 'csv',
};

const startsWith = (buf: Buffer, bytes: number[], offset = 0) =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

/** Bytes needed to recognize every supported binary signature. */
const HEAD_SIZE = 16;

/** Binary formats by their signature (magic bytes). */
export function sniffBinaryType(head: Buffer): UploadType | undefined {
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (
    startsWith(head, [0x47, 0x49, 0x46, 0x38]) &&
    (head[4] === 0x37 || head[4] === 0x39) &&
    head[5] === 0x61
  ) {
    return 'image/gif';
  }
  if (startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8))
    return 'image/webp';
  if (startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  return undefined;
}

/**
 * Detects the real type of a file on disk from its CONTENT, ignoring the client-declared MIME
 * type and extension. Returns undefined for anything unrecognized. Only the first bytes are read
 * for binary formats; text is validated in a streaming pass (memory stays bounded).
 * Text types are accepted only for valid UTF-8 without NUL/control bytes; the declared type
 * then decides between text/plain and text/csv.
 * SVG is deliberately unsupported (it can carry scripts).
 */
export async function detectFileType(
  file: string,
  declared?: string,
): Promise<UploadType | undefined> {
  const handle = await open(file, 'r');
  let head: Buffer;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_SIZE), 0, HEAD_SIZE, 0);
    head = buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  const binary = sniffBinaryType(head);
  if (binary) return binary;
  if (!(await isPlainText(file))) return undefined;
  return declared === 'text/csv' ? 'text/csv' : 'text/plain';
}

// Control characters other than tab, LF and CR mean binary content.
const CONTROL = /[^\P{Cc}\t\n\r]/u;

async function isPlainText(file: string): Promise<boolean> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let empty = true;
  try {
    for await (const chunk of createReadStream(file, { highWaterMark: 64 * 1024 })) {
      empty = false;
      if (CONTROL.test(decoder.decode(chunk as Buffer, { stream: true }))) return false;
    }
    decoder.decode(); // throws on a truncated multi-byte sequence at the end
  } catch {
    return false; // invalid UTF-8
  }
  return !empty;
}

/** Safe display name: no path, no control characters, bounded length. */
export function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? '';
  const clean = base.replace(/[\p{Cc}"<>|*?:]/gu, '').trim();
  return (clean || 'file').slice(0, 200);
}
