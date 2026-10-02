import { describe, expect, it } from 'vitest';
import { guessMimeType, safeMimeType, sanitizeFilename } from '../src/attachments/filenames.js';

describe('sanitizeFilename', () => {
  it('keeps only the last path segment', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Users\\x\\report.pdf')).toBe('report.pdf');
  });

  it('replaces control and reserved characters and trims dots', () => {
    expect(sanitizeFilename('a\u0000b<c>:d?.txt')).toBe('a_b_c__d_.txt');
    expect(sanitizeFilename('..')).toBe('attachment');
    expect(sanitizeFilename('  .hidden.  ')).toBe('hidden');
  });

  it('shortens long names but keeps the extension and whole characters', () => {
    const name = sanitizeFilename(`${'й'.repeat(300)}.pdf`);
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
    expect(name.endsWith('й.pdf')).toBe(true);
  });
});

describe('MIME types', () => {
  it('guesses from the extension', () => {
    expect(guessMimeType('Guide.PDF')).toBe('application/pdf');
    expect(guessMimeType('file.unknown')).toBe('application/octet-stream');
  });

  it('accepts only well-formed types from Gmail', () => {
    expect(safeMimeType('image/png', 'x.bin')).toBe('image/png');
    expect(safeMimeType('image/png\r\nX: y', 'x.pdf')).toBe('application/pdf');
    expect(safeMimeType(undefined, 'x.txt')).toBe('text/plain');
  });
});
