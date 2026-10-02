import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { gmail_v1 } from '@googleapis/gmail';

export function encode(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

export interface ParsedPart {
  readonly headers: Record<string, string>;
  readonly content: Buffer;
}

export interface ParsedMessage {
  readonly headers: Record<string, string>;
  /** Decoded text of the plain-text part. */
  readonly body: string;
  readonly attachments: ParsedPart[];
}

/** A minimal parser for the messages `buildMimeMessage` produces. Test use only. */
export function parseMime(mime: string): ParsedMessage {
  const top = parsePart(mime);
  const boundary = /boundary="([^"]+)"/.exec(top.headers['Content-Type'] ?? '')?.[1];
  if (!boundary)
    return { headers: top.headers, body: top.content.toString('utf8'), attachments: [] };

  const raw = mime.slice(mime.indexOf('\r\n\r\n') + 4);
  const parts = raw
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((part) => parsePart(part.replace(/^\r\n/, '')));
  const [text, ...attachments] = parts;
  return { headers: top.headers, body: text?.content.toString('utf8') ?? '', attachments };
}

function parsePart(part: string): ParsedPart {
  const split = part.indexOf('\r\n\r\n');
  const headers: Record<string, string> = {};
  for (const line of part.slice(0, split).replace(/\r\n /g, ' ').split('\r\n')) {
    const separator = line.indexOf(': ');
    headers[line.slice(0, separator)] = line.slice(separator + 2);
  }
  const encoded = part.slice(split + 4).replace(/\r\n/g, '');
  const isBase64 = headers['Content-Transfer-Encoding'] === 'base64';
  return { headers, content: isBase64 ? Buffer.from(encoded, 'base64') : Buffer.from('') };
}

export function message(
  headers: Record<string, string>,
  text: string,
  extra: Partial<gmail_v1.Schema$Message> = {},
): gmail_v1.Schema$Message {
  return {
    id: 'msg-1',
    threadId: 'thread-1',
    labelIds: ['INBOX'],
    payload: {
      mimeType: 'text/plain',
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      body: { data: encode(text) },
    },
    ...extra,
  };
}

/** Same as `message`, but multipart with one file part. */
export function messageWithAttachment(
  headers: Record<string, string>,
  text: string,
  file: {
    partId: string;
    filename: string;
    mimeType: string;
    body: gmail_v1.Schema$MessagePartBody;
  },
  extra: Partial<gmail_v1.Schema$Message> = {},
): gmail_v1.Schema$Message {
  return {
    id: 'msg-1',
    threadId: 'thread-1',
    labelIds: ['INBOX'],
    payload: {
      mimeType: 'multipart/mixed',
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      parts: [
        { partId: '0', mimeType: 'text/plain', body: { data: encode(text) } },
        { partId: file.partId, filename: file.filename, mimeType: file.mimeType, body: file.body },
      ],
    },
    ...extra,
  };
}

/** Creates a temporary folder and returns it plus a cleanup function. */
export async function tempDir(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'gmail-mcp-'));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
