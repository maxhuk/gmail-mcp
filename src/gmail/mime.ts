import { randomBytes } from 'node:crypto';
import { encodeHeaderValue } from './addresses.js';

export interface OutgoingAttachment {
  /** Already sanitized: no path parts, no control characters. */
  readonly filename: string;
  readonly mimeType: string;
  readonly content: Buffer;
}

export interface OutgoingMessage {
  /** Already formatted, e.g. `"Support Team" <support@example.com>`. */
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  /** Plain text. Line endings are normalized to CRLF. */
  readonly body: string;
  readonly inReplyTo?: string;
  readonly references?: string;
  readonly attachments?: readonly OutgoingAttachment[];
}

const CRLF = '\r\n';
const BASE64_LINE_LENGTH = 76;
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/**
 * Builds an RFC 2822 message: plain text alone, or multipart/mixed when there are attachments.
 * The result is 7-bit ASCII (everything else is base64 or encoded-word), ready for media upload.
 */
export function buildMimeMessage(
  message: OutgoingMessage,
  boundary: string = `gmail-mcp-${randomBytes(12).toString('hex')}`,
): string {
  const lines = [...envelopeHeaders(message), 'MIME-Version: 1.0'];
  const textPart = [
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    ...base64Lines(Buffer.from(message.body.replace(/\r?\n/g, CRLF), 'utf8')),
  ];

  const attachments = message.attachments ?? [];
  if (attachments.length === 0) {
    lines.push(...textPart);
  } else {
    lines.push(`Content-Type: multipart/mixed; boundary="${boundary}"`, '');
    for (const part of [textPart, ...attachments.map(attachmentPart)]) {
      lines.push(`--${boundary}`, ...part);
    }
    lines.push(`--${boundary}--`);
  }

  return lines.join(CRLF) + CRLF;
}

function envelopeHeaders(message: OutgoingMessage): string[] {
  const headers: [string, string | undefined][] = [
    ['From', message.from],
    ['To', joinAddresses(message.to)],
    ['Cc', joinAddresses(message.cc)],
    ['Bcc', joinAddresses(message.bcc)],
    ['Subject', message.subject],
    ['In-Reply-To', message.inReplyTo],
    ['References', message.references],
  ];

  return headers
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([name, value]) => {
      assertSingleLine(name, value);
      return `${name}: ${name === 'Subject' ? encodeHeaderValue(value) : value}`;
    });
}

function attachmentPart(attachment: OutgoingAttachment): string[] {
  assertSingleLine('attachment filename', attachment.filename);
  assertSingleLine('attachment type', attachment.mimeType);
  return [
    `Content-Type: ${attachment.mimeType}; name="${quotedName(attachment.filename)}"`,
    `Content-Disposition: attachment; ${filenameParameter(attachment.filename)}`,
    'Content-Transfer-Encoding: base64',
    '',
    ...base64Lines(attachment.content),
  ];
}

/** `name="…"` uses an encoded word for non-ASCII names; older clients read only this one. */
function quotedName(filename: string): string {
  return PRINTABLE_ASCII.test(filename)
    ? filename.replace(/(["\\])/g, '\\$1')
    : encodeHeaderValue(filename).replace(/\r\n /g, ' ');
}

/** RFC 2231 `filename*=` for non-ASCII names; a plain quoted `filename=` otherwise. */
function filenameParameter(filename: string): string {
  if (PRINTABLE_ASCII.test(filename)) return `filename="${quotedName(filename)}"`;
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `filename*=UTF-8''${encoded}`;
}

function joinAddresses(addresses: readonly string[]): string | undefined {
  return addresses.length > 0 ? addresses.join(', ') : undefined;
}

/** Blocks header injection: a value with a line break could smuggle in extra headers. */
function assertSingleLine(name: string, value: string): void {
  if (/[\r\n]/.test(value)) {
    throw new Error(`Header ${name} must not contain line breaks.`);
  }
}

function base64Lines(content: Buffer): string[] {
  const encoded = content.toString('base64');
  const lines: string[] = [];
  for (let start = 0; start < encoded.length; start += BASE64_LINE_LENGTH) {
    lines.push(encoded.slice(start, start + BASE64_LINE_LENGTH));
  }
  return lines;
}
