import { UserFacingError } from '../errors.js';
import { extractEmails, unique } from './addresses.js';
import { findSendAs, pickReplyAlias, type AliasChoice, type SendAsAddress } from './alias.js';

/** The parts of the message being answered that a reply depends on. */
export interface OriginalMessage {
  /** RFC 2822 Message-ID header, e.g. `<abc@mail.gmail.com>`. */
  readonly messageIdHeader?: string;
  readonly references?: string;
  readonly subject: string;
  /** Raw From header, kept for the quote line. */
  readonly fromHeader: string;
  readonly replyToHeader?: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly deliveredTo: readonly string[];
  readonly date?: string;
  readonly text: string;
}

export interface ReplyOptions {
  readonly replyAll: boolean;
  /** Explicit From; must be one of the account's send-as addresses. */
  readonly from?: string;
}

export interface ReplyPlan {
  readonly from: AliasChoice;
  readonly to: string[];
  readonly cc: string[];
  readonly subject: string;
  readonly inReplyTo?: string;
  readonly references?: string;
}

/** Works out sender, recipients and threading headers for a reply. Pure: no I/O. */
export function planReply(
  original: OriginalMessage,
  sendAs: readonly SendAsAddress[],
  options: ReplyOptions,
): ReplyPlan {
  const ownEmails = new Set(sendAs.map((address) => address.email));
  const originalSender = extractEmails(original.fromHeader)[0];
  const sentByUs = originalSender !== undefined && ownEmails.has(originalSender);

  const from = chooseFrom(original, sendAs, options.from, sentByUs ? originalSender : undefined);

  // Following up on our own message goes to its recipients, not back to ourselves.
  const replyTo = extractEmails(original.replyToHeader);
  const to = sentByUs
    ? [...original.to]
    : replyTo.length > 0
      ? replyTo
      : extractEmails(original.fromHeader);

  const cc = options.replyAll
    ? unique([...original.to, ...original.cc]).filter(
        (email) => !ownEmails.has(email) && !to.includes(email),
      )
    : [];

  const references = [original.references, original.messageIdHeader]
    .filter((value): value is string => Boolean(value))
    .join(' ');

  return {
    from,
    to,
    cc,
    subject: /^re:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`,
    ...(original.messageIdHeader ? { inReplyTo: original.messageIdHeader } : {}),
    ...(references ? { references } : {}),
  };
}

function chooseFrom(
  original: OriginalMessage,
  sendAs: readonly SendAsAddress[],
  explicitFrom: string | undefined,
  ownSender: string | undefined,
): AliasChoice {
  if (explicitFrom !== undefined) {
    return { address: requireSendAs(sendAs, explicitFrom), reason: 'explicitly requested' };
  }
  if (ownSender !== undefined) {
    const address = requireSendAs(sendAs, ownSender);
    return { address, reason: 'you sent the original message from this address' };
  }
  return pickReplyAlias(original, sendAs);
}

export function requireSendAs(sendAs: readonly SendAsAddress[], email: string): SendAsAddress {
  const match = findSendAs(sendAs, email);
  if (!match) {
    const allowed = sendAs.map((address) => address.email).join(', ');
    throw new UserFacingError(
      `${email} is not a "Send mail as" address of this account. Allowed: ${allowed}.`,
    );
  }
  return match;
}

/** Classic `On <date>, <sender> wrote:` block with `> ` prefixed lines. */
export function quoteOriginal(original: OriginalMessage): string {
  const intro = original.date
    ? `On ${original.date}, ${original.fromHeader} wrote:`
    : `${original.fromHeader} wrote:`;
  const quoted = original.text
    .split(/\r?\n/)
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');
  return `${intro}\n${quoted}`;
}
