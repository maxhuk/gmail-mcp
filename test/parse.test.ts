import { describe, expect, it } from 'vitest';
import { extractBody, findBodyParts, headerValues, htmlToText } from '../src/gmail/parse.js';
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

  it('reads the HTML when the text/plain part is blank', () => {
    const body = extractBody({
      mimeType: 'multipart/alternative',
      parts: [
        { mimeType: 'text/plain', body: { data: encode(' \r\n ') } },
        { mimeType: 'text/html', body: { data: encode('<p>Welche Größe?</p>') } },
      ],
    });
    expect(body.text).toBe('Welche Größe?');
  });

  it('reads the HTML, not a later text/plain part, when the first text/plain part is empty', () => {
    const body = extractBody({
      mimeType: 'multipart/mixed',
      parts: [
        {
          mimeType: 'multipart/alternative',
          parts: [
            { mimeType: 'text/plain', body: { size: 0 } },
            { mimeType: 'text/html', body: { data: encode('<p>Real message</p>') } },
          ],
        },
        { mimeType: 'text/plain', body: { data: encode('Mailing list footer') } },
      ],
    });
    expect(body.text).toBe('Real message');
  });

  it('finds a text part nested two levels deep', () => {
    const body = extractBody({
      mimeType: 'multipart/mixed',
      parts: [
        {
          mimeType: 'multipart/related',
          parts: [
            {
              mimeType: 'multipart/alternative',
              parts: [{ mimeType: 'Text/Plain', body: { data: encode('deep text') } }],
            },
          ],
        },
      ],
    });
    expect(body.text).toBe('deep text');
  });

  it('lists a named text part as an attachment with its original MIME type', () => {
    const body = extractBody({
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'text/plain', body: { data: encode('body') } },
        {
          partId: '1',
          mimeType: 'Text/Plain',
          filename: 'notes.txt',
          body: { data: encode('file'), size: 4 },
        },
      ],
    });
    expect(body).toEqual({
      text: 'body',
      attachments: [{ partId: '1', filename: 'notes.txt', mimeType: 'Text/Plain', sizeBytes: 4 }],
    });
  });

  it('handles a missing payload', () => {
    expect(extractBody(undefined)).toEqual({ text: '', attachments: [] });
  });
});

describe('findBodyParts', () => {
  it('picks the first text/plain and text/html parts that are not files', () => {
    const plain = { mimeType: 'text/plain', body: { size: 0 } };
    const html = { mimeType: 'TEXT/HTML', body: { attachmentId: 'a' } };
    const found = findBodyParts({
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'text/html', filename: 'page.html', body: { data: encode('file') } },
        { mimeType: 'multipart/alternative', parts: [plain, html] },
        { mimeType: 'text/plain', body: { data: encode('later') } },
      ],
    });
    expect(found.plain).toBe(plain);
    expect(found.html).toBe(html);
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
  it('keeps the content of <header> elements', () => {
    expect(htmlToText('<header>Hallo</header><p>Text</p>')).toContain('Hallo');
  });

  it('decodes numeric entities', () => {
    expect(htmlToText('it&#39;s &#8364;5')).toBe("it's €5");
  });
});
