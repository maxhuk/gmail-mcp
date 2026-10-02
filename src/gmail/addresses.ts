const EMAIL_PATTERN = /[^\s<>,;:"()[\]]+@[^\s<>,;:"()[\]]+/g;
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
/** Keeps each RFC 2047 encoded word under the 75-character limit. */
const MAX_ENCODED_CHUNK_BYTES = 45;

/** Extracts lowercase addresses from a header like `"Ann" <ann@x.com>, bob@y.com`, without duplicates. */
export function extractEmails(headerValue: string | undefined): string[] {
  if (!headerValue) return [];
  const found = headerValue.match(EMAIL_PATTERN) ?? [];
  return unique(found.map((email) => email.toLowerCase()));
}

export function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

/** Formats `Display Name <email>`, encoding the name when it isn't plain ASCII. */
export function formatMailbox(email: string, displayName?: string): string {
  const name = displayName?.trim();
  if (!name) return email;
  const encodedName = PRINTABLE_ASCII.test(name)
    ? `"${name.replace(/(["\\])/g, '\\$1')}"`
    : encodeHeaderWords(name);
  return `${encodedName} <${email}>`;
}

/** Encodes a header value per RFC 2047 when needed; ASCII values pass through unchanged. */
export function encodeHeaderValue(value: string): string {
  return PRINTABLE_ASCII.test(value) ? value : encodeHeaderWords(value);
}

function encodeHeaderWords(value: string): string {
  const chunks: string[] = [];
  let current = '';
  for (const char of value) {
    if (Buffer.byteLength(current + char) > MAX_ENCODED_CHUNK_BYTES) {
      chunks.push(current);
      current = '';
    }
    current += char;
  }
  if (current) chunks.push(current);
  return chunks
    .map((chunk) => `=?UTF-8?B?${Buffer.from(chunk).toString('base64')}?=`)
    .join('\r\n ');
}
