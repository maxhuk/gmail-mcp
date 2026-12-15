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

export interface BodyParts {
  readonly plain?: MessagePart;
  readonly html?: MessagePart;
}

/**
 * The first text/plain and first text/html part without a filename, in message order.
 * MIME types match case-insensitively. Single source for which parts form the message text.
 */
export function findBodyParts(payload: MessagePart | undefined): BodyParts {
  let plain: MessagePart | undefined;
  let html: MessagePart | undefined;
  const visit = (part: MessagePart): void => {
    if (!part.filename) {
      const mimeType = (part.mimeType ?? '').toLowerCase();
      if (mimeType === 'text/plain') plain ??= part;
      else if (mimeType === 'text/html') html ??= part;
    }
    part.parts?.forEach(visit);
  };
  if (payload) visit(payload);
  return { ...(plain ? { plain } : {}), ...(html ? { html } : {}) };
}

/** Decoded inline data of a part; '' if the part or its data is missing. */
export function partText(part: MessagePart | undefined): string {
  return part?.body?.data ? decodeBase64Url(part.body.data) : '';
}

/**
 * True when the text/plain part is missing, empty or blank, so the HTML part must be read.
 * Helpdesk mail often sends a blank text/plain alternative next to the real HTML body.
 */
export function needsHtml(plain: MessagePart | undefined): boolean {
  return partText(plain).trim() === '';
}

/** Readable text of a message: the text/plain part, or the converted HTML if the plain text is blank. */
export function extractBody(payload: MessagePart | undefined): MessageBody {
  const { plain, html } = findBodyParts(payload);
  const text = needsHtml(plain) ? (html ? htmlToText(partText(html)) : '') : partText(plain);
  return {
    text: text.trim(),
    attachments: attachmentParts(payload).map((part) => ({
      partId: part.partId ?? '',
      filename: part.filename ?? '',
      mimeType: part.mimeType ?? '',
      sizeBytes: part.body?.size ?? 0,
    })),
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
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/g, (entity) => HTML_ENTITIES[entity] ?? entity)
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}
