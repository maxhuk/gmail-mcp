import { extname } from 'node:path';

const MAX_FILENAME_BYTES = 200;
// eslint-disable-next-line no-control-regex -- control characters are exactly what we strip
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f<>:"|?*]/g;
const FALLBACK_NAME = 'attachment';

/**
 * Makes an attachment name safe to write to disk and to put in a MIME header:
 * no folders, no control characters, no characters Windows/macOS reject.
 */
export function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? '';
  const cleaned = base.replace(UNSAFE_CHARACTERS, '_').replace(/^[\s.]+|[\s.]+$/g, '');
  return truncateUtf8(cleaned, MAX_FILENAME_BYTES) || FALLBACK_NAME;
}

/** Shortens the name part while keeping the extension, without splitting a multi-byte character. */
function truncateUtf8(name: string, maxBytes: number): string {
  if (Buffer.byteLength(name) <= maxBytes) return name;
  const extension = extname(name).slice(0, 20);
  const stem = name.slice(0, name.length - extension.length);
  // Cut whole graphemes so emoji and accented letters are never split.
  const graphemes = Array.from(new Intl.Segmenter().segment(stem), (part) => part.segment);
  while (graphemes.length > 0 && Buffer.byteLength(graphemes.join('') + extension) > maxBytes) {
    graphemes.pop();
  }
  return graphemes.join('') + extension;
}

const MIME_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
};

export function guessMimeType(filename: string): string {
  return MIME_TYPES[extname(filename).toLowerCase()] ?? 'application/octet-stream';
}

const MIME_TYPE_PATTERN = /^[\w.+-]+\/[\w.+-]+$/;

/** Accepts a MIME type from Gmail only if it is well-formed; it ends up in a header. */
export function safeMimeType(mimeType: string | null | undefined, filename: string): string {
  return mimeType && MIME_TYPE_PATTERN.test(mimeType) ? mimeType : guessMimeType(filename);
}
