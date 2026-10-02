import { describe, expect, it } from 'vitest';
import { pickReplyAlias, type SendAsAddress } from '../src/gmail/alias.js';

const sendAs: SendAsAddress[] = [
  { email: 'owner@example.com', isDefault: true },
  { email: 'support@example.com', displayName: 'Support Team', isDefault: false },
  { email: 'sales@example.com', isDefault: false },
];

describe('pickReplyAlias', () => {
  it('uses the alias the customer wrote to', () => {
    const choice = pickReplyAlias(
      { to: ['support@example.com'], cc: [], deliveredTo: ['owner@example.com'] },
      sendAs,
    );
    expect(choice.address.email).toBe('support@example.com');
    expect(choice.reason).toContain('(To)');
  });

  it('prefers To over Cc', () => {
    const choice = pickReplyAlias(
      { to: ['sales@example.com'], cc: ['support@example.com'], deliveredTo: [] },
      sendAs,
    );
    expect(choice.address.email).toBe('sales@example.com');
  });

  it('falls back to Delivered-To, then to the default', () => {
    expect(
      pickReplyAlias({ to: ['list@lists.io'], cc: [], deliveredTo: ['sales@example.com'] }, sendAs)
        .address.email,
    ).toBe('sales@example.com');

    const fallback = pickReplyAlias({ to: ['list@lists.io'], cc: [], deliveredTo: [] }, sendAs);
    expect(fallback.address.email).toBe('owner@example.com');
    expect(fallback.reason).toContain('default');
  });
});
