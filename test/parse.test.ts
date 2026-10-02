import { describe, expect, it } from 'vitest';
import { extractBody, headerValues, htmlToText } from '../src/gmail/parse.js';
import { encode } from './helpers.js';

describe('extractBody', () => {
  it('prefers text/plain and lists attachments', () => {
    const body = extractBody({
      mimeType: 'multipart/mixed',
      parts: [
        {
          mimeType: 'multipart/alternative',
          parts: [
            { mimeType: 'text/plain', body: { data: encode('plain text') } },
            { mimeType: 'text/html', body: { data: encode('<p>html</p>') } },
          ],
        },
        { partId: '1', mimeType: 'image/png', filename: 'screen.png', body: { size: 1234 } },
      ],
    });
    expect(body).toEqual({
      text: 'plain text',
      attachments: [
        { partId: '1', filename: 'screen.png', mimeType: 'image/png', sizeBytes: 1234 },
      ],
    });
  });

  it('falls back to converted HTML', () => {
    const body = extractBody({
      mimeType: 'text/html',
      body: { data: encode('<style>x{}</style><p>Hello&nbsp;there</p><p>Line 2<br>3</p>') },
    });
    expect(body.text).toBe('Hello there\nLine 2\n3');
  });

  it('handles a missing payload', () => {
    expect(extractBody(undefined)).toEqual({ text: '', attachments: [] });
  });
});

describe('headerValues', () => {
  it('matches names case-insensitively and keeps repeats', () => {
    const part = {
      headers: [
        { name: 'Delivered-To', value: 'a@x.com' },
        { name: 'delivered-to', value: 'b@x.com' },
      ],
    };
    expect(headerValues(part, 'DELIVERED-TO')).toEqual(['a@x.com', 'b@x.com']);
  });
});

describe('htmlToText', () => {
  it('decodes numeric entities', () => {
    expect(htmlToText('it&#39;s &#8364;5')).toBe("it's €5");
  });
});
