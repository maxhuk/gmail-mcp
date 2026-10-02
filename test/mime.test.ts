import { describe, expect, it } from 'vitest';
import { buildMimeMessage, type OutgoingMessage } from '../src/gmail/mime.js';
import { parseMime } from './helpers.js';

const base: OutgoingMessage = {
  from: '"Support Team" <support@example.com>',
  to: ['customer@example.com'],
  cc: [],
  bcc: [],
  subject: 'Re: Subscription',
  body: 'Hi!\nThanks for writing.',
};

describe('buildMimeMessage', () => {
  it('writes headers, threading fields and a UTF-8 body', () => {
    const { headers, body, attachments } = parseMime(
      buildMimeMessage({ ...base, inReplyTo: '<a@x>', references: '<z@x> <a@x>' }),
    );
    expect(headers).toMatchObject({
      From: '"Support Team" <support@example.com>',
      To: 'customer@example.com',
      Subject: 'Re: Subscription',
      'In-Reply-To': '<a@x>',
      References: '<z@x> <a@x>',
      'Content-Type': 'text/plain; charset="UTF-8"',
    });
    expect(headers).not.toHaveProperty('Cc');
    expect(body).toBe('Hi!\r\nThanks for writing.');
    expect(attachments).toEqual([]);
  });

  it('builds multipart/mixed with the text first and each file after it', () => {
    const mime = buildMimeMessage(
      {
        ...base,
        attachments: [
          { filename: 'guide.pdf', mimeType: 'application/pdf', content: Buffer.from('%PDF-1') },
          { filename: 'Знімок.png', mimeType: 'image/png', content: Buffer.from([1, 2, 3]) },
        ],
      },
      'BOUNDARY',
    );
    const { headers, body, attachments } = parseMime(mime);

    expect(headers['Content-Type']).toBe('multipart/mixed; boundary="BOUNDARY"');
    expect(body).toBe('Hi!\r\nThanks for writing.');
    expect(attachments).toHaveLength(2);
    expect(attachments[0]?.headers['Content-Disposition']).toBe('attachment; filename="guide.pdf"');
    expect(attachments[0]?.content.toString()).toBe('%PDF-1');
    expect(attachments[1]?.headers['Content-Disposition']).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent('Знімок.png')}`,
    );
    expect([...(attachments[1]?.content ?? [])]).toEqual([1, 2, 3]);
    expect(Buffer.from(mime).every((byte) => byte < 0x80)).toBe(true);
  });

  it('encodes non-ASCII subjects', () => {
    const { headers } = parseMime(buildMimeMessage({ ...base, subject: 'Дякую' }));
    expect(headers.Subject).toBe(`=?UTF-8?B?${Buffer.from('Дякую').toString('base64')}?=`);
  });

  it('rejects header values containing line breaks', () => {
    expect(() => buildMimeMessage({ ...base, subject: 'Hi\r\nBcc: evil@x.com' })).toThrow(
      /line breaks/,
    );
    expect(() =>
      buildMimeMessage({
        ...base,
        attachments: [{ filename: 'a\r\nX: y', mimeType: 'text/plain', content: Buffer.from('') }],
      }),
    ).toThrow(/line breaks/);
  });
});
