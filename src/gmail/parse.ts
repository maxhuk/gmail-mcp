import type { gmail_v1 } from '@googleapis/gmail';

type MessagePart = gmail_v1.Schema$MessagePart;

export interface AttachmentInfo {
  /** Stable id of the MIME part (e.g. "1.2"); Gmail's attachmentId changes on every request. */
  readonly partId: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export interface MessageBody {
  readonly text: string;
  readonly attachments: AttachmentInfo[];
}

/** All values of a header, matched case-insensitively (Delivered-To can repeat). */
export function headerValues(part: MessagePart | undefined, name: string): string[] {
  const wanted = name.toLowerCase();
  return (part?.headers ?? [])
    .filter((header) => header.name?.toLowerCase() === wanted)
    .map((header) => header.value ?? '');
}

export function headerValue(part: MessagePart | undefined, name: string): string | undefined {
  return headerValues(part, name)[0];
}

/** Returns the readable text of a message: text/plain if present, otherwise text/html converted to text. */
export function extractBody(payload: MessagePart | undefined): MessageBody {
  let plain: string | undefined;
  let html: string | undefined;
  const attachments: AttachmentInfo[] = [];

  const visit = (part: MessagePart): void => {
    const mimeType = part.mimeType ?? '';
    if (part.filename) {
      attachments.push({
        partId: part.partId ?? '',
        filename: part.filename,
        mimeType,
        sizeBytes: part.body?.size ?? 0,
      });
    } else if (mimeType === 'text/plain' && plain === undefined && part.body?.data) {
      plain = decodeBase64Url(part.body.data);
    } else if (mimeType === 'text/html' && html === undefined && part.body?.data) {
      html = decodeBase64Url(part.body.data);
    }
    part.parts?.forEach(visit);
  };

  if (payload) visit(payload);

  return {
    text: (plain ?? (html === undefined ? '' : htmlToText(html))).trim(),
    attachments,
  };
}

/** Every part that carries a file, in message order. */
export function attachmentParts(payload: MessagePart | undefined): MessagePart[] {
  const found: MessagePart[] = [];
  const visit = (part: MessagePart): void => {
    if (part.filename) found.push(part);
    part.parts?.forEach(visit);
  };
  if (payload) visit(payload);
  return found;
}

export function decodeBase64Url(data: string): string {
  return Buffer.from(data, 'base64url').toString('utf8');
}

const HTML_ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
};

/** A deliberately small HTML-to-text conversion: good enough to read an email, not a renderer. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/g, (entity) => HTML_ENTITIES[entity] ?? entity)
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}
