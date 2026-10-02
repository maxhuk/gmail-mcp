import { describe, expect, it } from 'vitest';
import type { SendAsAddress } from '../src/gmail/alias.js';
import { planReply, quoteOriginal, type OriginalMessage } from '../src/gmail/reply.js';

const sendAs: SendAsAddress[] = [
  { email: 'owner@example.com', isDefault: true },
  { email: 'support@example.com', isDefault: false },
];

const customerMail: OriginalMessage = {
  messageIdHeader: '<m2@mail.example.com>',
  references: '<m1@mail.example.com>',
  subject: 'App crashes',
  fromHeader: 'Jane <jane@example.com>',
  to: ['support@example.com'],
  cc: ['friend@example.com', 'owner@example.com'],
  deliveredTo: ['owner@example.com'],
  date: 'Wed, 1 Oct 2026 10:00:00 +0200',
  text: 'It crashes.\n\nThanks',
};

describe('planReply', () => {
  it('answers the sender from the alias they wrote to, with threading headers', () => {
    const plan = planReply(customerMail, sendAs, { replyAll: false });
    expect(plan.from.address.email).toBe('support@example.com');
    expect(plan.to).toEqual(['jane@example.com']);
    expect(plan.cc).toEqual([]);
    expect(plan.subject).toBe('Re: App crashes');
    expect(plan.inReplyTo).toBe('<m2@mail.example.com>');
    expect(plan.references).toBe('<m1@mail.example.com> <m2@mail.example.com>');
  });

  it('honours Reply-To and does not double the Re: prefix', () => {
    const plan = planReply(
      { ...customerMail, subject: 'RE: App crashes', replyToHeader: 'help@example.com' },
      sendAs,
      { replyAll: false },
    );
    expect(plan.to).toEqual(['help@example.com']);
    expect(plan.subject).toBe('RE: App crashes');
  });

  it('reply-all copies other recipients but never our own addresses', () => {
    const plan = planReply(customerMail, sendAs, { replyAll: true });
    expect(plan.cc).toEqual(['friend@example.com']);
  });

  it('follow-up on our own message goes to its recipients from the same address', () => {
    const plan = planReply(
      { ...customerMail, fromHeader: 'support@example.com', to: ['jane@example.com'] },
      sendAs,
      { replyAll: false },
    );
    expect(plan.from.address.email).toBe('support@example.com');
    expect(plan.to).toEqual(['jane@example.com']);
  });

  it('rejects an explicit From that is not a send-as address', () => {
    expect(() =>
      planReply(customerMail, sendAs, { replyAll: false, from: 'sales@example.com' }),
    ).toThrow(/not a "Send mail as" address/);
  });
});

describe('quoteOriginal', () => {
  it('prefixes every line', () => {
    expect(quoteOriginal(customerMail)).toBe(
      'On Wed, 1 Oct 2026 10:00:00 +0200, Jane <jane@example.com> wrote:\n> It crashes.\n>\n> Thanks',
    );
  });
});
