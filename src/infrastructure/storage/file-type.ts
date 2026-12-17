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

/**
 * Detects the real type from the file CONTENT (magic bytes), ignoring the client-declared
 * MIME type and extension. Returns undefined for anything unrecognized.
 * Text types are accepted only for valid UTF-8 without NUL/control bytes; the declared type
 * then decides between text/plain and text/csv.
 * SVG is deliberately unsupported (it can carry scripts).
 */
export function detectFileType(buf: Buffer, declared?: string): UploadType | undefined {
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (
    startsWith(buf, [0x47, 0x49, 0x46, 0x38]) &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif';
  }
  if (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && startsWith(buf, [0x57, 0x45, 0x42, 0x50], 8))
    return 'image/webp';
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  if (isPlainText(buf)) return declared === 'text/csv' ? 'text/csv' : 'text/plain';
  return undefined;
}

function isPlainText(buf: Buffer): boolean {
  if (buf.length === 0) return false;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return false; // invalid UTF-8
  }
  // Allow tab, LF, CR; reject other control characters (binary content).
  return !/\p{Cc}/u.test(text.replace(/[\t\n\r]/g, ''));
}

/** Safe display name: no path, no control characters, bounded length. */
export function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? '';
  const clean = base.replace(/[\p{Cc}"<>|*?:]/gu, '').trim();
  return (clean || 'file').slice(0, 200);
}
