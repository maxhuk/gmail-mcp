import { describe, expect, it } from 'vitest';
import { encodeHeaderValue, extractEmails, formatMailbox } from '../src/gmail/addresses.js';

describe('extractEmails', () => {
  it('extracts lowercase addresses from display-name lists without duplicates', () => {
    expect(
      extractEmails(
        '"Smith, Ann" <Ann@Example.com>, bob@x.io, "ann@example.com" <ann@example.com>',
      ),
    ).toEqual(['ann@example.com', 'bob@x.io']);
  });

  it('returns an empty list for missing headers', () => {
    expect(extractEmails(undefined)).toEqual([]);
  });
});

describe('formatMailbox', () => {
  it('returns the bare address without a display name', () => {
    expect(formatMailbox('a@b.com')).toBe('a@b.com');
  });

  it('quotes ASCII display names and escapes quotes', () => {
    expect(formatMailbox('a@b.com', 'Help "Desk"')).toBe('"Help \\"Desk\\"" <a@b.com>');
  });

  it('encodes non-ASCII display names per RFC 2047', () => {
    expect(formatMailbox('a@b.com', 'Макс')).toBe(
      `=?UTF-8?B?${Buffer.from('Макс').toString('base64')}?= <a@b.com>`,
    );
  });
});

describe('encodeHeaderValue', () => {
  it('splits long non-ASCII values into short encoded words', () => {
    const encoded = encodeHeaderValue('Привіт '.repeat(20));
    const words = encoded.split('\r\n ');
    expect(words.length).toBeGreaterThan(1);
    for (const word of words) expect(word.length).toBeLessThanOrEqual(75);
    const decoded = words
      .map((word) => Buffer.from(word.slice(10, -2), 'base64').toString('utf8'))
      .join('');
    expect(decoded).toBe('Привіт '.repeat(20));
  });
});
