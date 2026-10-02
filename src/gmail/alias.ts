/** An address the account may send as (Gmail Settings → Accounts → "Send mail as"). */
export interface SendAsAddress {
  readonly email: string;
  readonly displayName?: string;
  readonly isDefault: boolean;
}

export interface AliasChoice {
  readonly address: SendAsAddress;
  /** Human-readable explanation, returned to the client so the choice is never silent. */
  readonly reason: string;
}

export interface IncomingRecipients {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly deliveredTo: readonly string[];
}

/**
 * Picks the "From" address for a reply: the first of our send-as addresses the customer
 * actually wrote to. To beats Cc beats Delivered-To; the account default is the fallback.
 */
export function pickReplyAlias(
  recipients: IncomingRecipients,
  sendAs: readonly SendAsAddress[],
): AliasChoice {
  const sources: [string, readonly string[]][] = [
    ['To', recipients.to],
    ['Cc', recipients.cc],
    ['Delivered-To', recipients.deliveredTo],
  ];

  for (const [header, emails] of sources) {
    for (const email of emails) {
      const match = findSendAs(sendAs, email);
      if (match) {
        return {
          address: match,
          reason: `original message was sent to ${match.email} (${header})`,
        };
      }
    }
  }

  return { address: defaultSendAs(sendAs), reason: 'no alias matched; using account default' };
}

export function findSendAs(
  sendAs: readonly SendAsAddress[],
  email: string,
): SendAsAddress | undefined {
  const wanted = email.toLowerCase();
  return sendAs.find((address) => address.email === wanted);
}

export function defaultSendAs(sendAs: readonly SendAsAddress[]): SendAsAddress {
  const fallback = sendAs.find((address) => address.isDefault) ?? sendAs[0];
  if (!fallback) throw new Error('Account has no send-as addresses.');
  return fallback;
}
