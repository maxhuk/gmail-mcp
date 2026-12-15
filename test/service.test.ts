import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { gmail_v1 } from '@googleapis/gmail';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GmailClientProvider } from '../src/gmail/accounts.js';
import { GmailService, type AttachmentFolders } from '../src/gmail/service.js';
import { encode, message, messageWithAttachment, parseMime, tempDir } from './helpers.js';

const customerMessage = message(
  {
    From: 'Jane <jane@example.com>',
    To: 'support@example.com',
    'Delivered-To': 'owner@example.com',
    Subject: 'Cannot log in',
    'Message-ID': '<abc@mail.example.com>',
    Date: 'Wed, 1 Oct 2026 10:00:00 +0200',
  },
  'Help please',
  { labelIds: ['INBOX', 'UNREAD'] },
);

/** A reply draft as Gmail stores it after create_draft. */
const replyDraftMessage = message(
  {
    From: 'Support Team <support@example.com>',
    To: 'jane@example.com',
    Bcc: 'archive@example.com',
    Subject: 'Re: Cannot log in',
    'In-Reply-To': '<abc@mail.example.com>',
    References: '<abc@mail.example.com>',
  },
  'Old text\n\nOn Wed, 1 Oct 2026, Jane wrote:\n> Help please',
  { id: 'msg-2', labelIds: ['DRAFT'] },
);

/** The same reply draft after a file was attached in Gmail. */
const replyDraftWithFile = messageWithAttachment(
  {
    From: 'Support Team <support@example.com>',
    To: 'jane@example.com',
    Subject: 'Re: Cannot log in',
    'In-Reply-To': '<abc@mail.example.com>',
  },
  'Old text',
  {
    partId: '1',
    filename: 'manual.pdf',
    mimeType: 'application/pdf',
    body: { attachmentId: 'att-x' },
  },
  { id: 'msg-2', labelIds: ['DRAFT'] },
);

/** A customer message with a screenshot attached. */
const customerWithScreenshot = messageWithAttachment(
  { From: 'jane@example.com', To: 'support@example.com', Subject: 'Bug' },
  'See screenshot',
  {
    partId: '1',
    filename: 'screen.png',
    mimeType: 'image/png',
    body: { attachmentId: 'att-1', size: 3 },
  },
  { id: 'abc123' },
);

/** A message whose body parts Gmail may return by attachmentId instead of inline data. */
function multipart(
  id: string | undefined,
  parts: gmail_v1.Schema$MessagePart[],
  headers: Record<string, string> = {},
): gmail_v1.Schema$Message {
  return {
    ...(id ? { id } : {}),
    threadId: 'thread-1',
    labelIds: ['INBOX'],
    payload: {
      mimeType: 'multipart/alternative',
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      parts,
    },
  };
}

const bigPlain = (attachmentId: string): gmail_v1.Schema$MessagePart => ({
  mimeType: 'text/plain',
  body: { attachmentId, size: 9000 },
});
const bigHtml = (attachmentId: string): gmail_v1.Schema$MessagePart => ({
  mimeType: 'text/html',
  body: { attachmentId, size: 9000 },
});

interface UploadRequest {
  id?: string;
  requestBody: { id?: string; message: { threadId?: string } };
  media: { mimeType: string; body: string };
}

function fakeGmail() {
  const api = {
    users: {
      settings: {
        sendAs: {
          list: vi.fn().mockResolvedValue({
            data: {
              sendAs: [
                { sendAsEmail: 'owner@example.com', isDefault: true, isPrimary: true },
                {
                  sendAsEmail: 'support@example.com',
                  displayName: 'Support Team',
                  verificationStatus: 'accepted',
                },
                { sendAsEmail: 'pending@example.com', verificationStatus: 'pending' },
              ],
            },
          }),
        },
      },
      messages: {
        get: vi.fn().mockResolvedValue({ data: customerMessage }),
        attachments: {
          get: vi.fn().mockResolvedValue({ data: { data: encode('PNG') } }),
        },
      },
      threads: {
        list: vi.fn().mockResolvedValue({ data: { threads: [{ id: 'thread-1' }] } }),
        get: vi.fn().mockResolvedValue({ data: { id: 'thread-1', messages: [customerMessage] } }),
      },
      drafts: {
        create: vi.fn().mockResolvedValue({
          data: { id: 'draft-1', message: { id: 'msg-2', threadId: 'thread-1' } },
        }),
        send: vi.fn().mockResolvedValue({ data: { id: 'msg-2', threadId: 'thread-1' } }),
        get: vi.fn().mockResolvedValue({ data: { id: 'draft-1', message: replyDraftMessage } }),
        update: vi.fn().mockResolvedValue({ data: { id: 'draft-1' } }),
        delete: vi.fn().mockResolvedValue({ data: '' }),
        list: vi.fn().mockResolvedValue({
          data: { drafts: [{ id: 'draft-1', message: { id: 'msg-2', threadId: 'thread-1' } }] },
        }),
      },
    },
  };
  return api;
}

describe('GmailService', () => {
  let api: ReturnType<typeof fakeGmail>;
  let service: GmailService;
  let folders: AttachmentFolders;
  let cleanup: () => Promise<void>;

  const upload = (mock: { mock: { calls: unknown[][] } }) => {
    const request = mock.mock.calls[0]?.[0] as UploadRequest;
    expect(request.media.mimeType).toBe('message/rfc822');
    return { ...request, ...parseMime(request.media.body) };
  };

  beforeEach(async () => {
    const temp = await tempDir();
    cleanup = temp.cleanup;
    folders = { inboxDir: join(temp.dir, 'inbox'), outboxDir: join(temp.dir, 'outbox') };
    await mkdir(folders.outboxDir);
    await writeFile(join(folders.outboxDir, 'guide.pdf'), '%PDF-guide');

    api = fakeGmail();
    const clients: GmailClientProvider = {
      listEmails: () => Promise.resolve(['owner@example.com']),
      clientFor: () => Promise.resolve(api as unknown as gmail_v1.Gmail),
    };
    service = new GmailService(clients, folders);
  });

  afterEach(() => cleanup());

  const threadOf = (...messages: gmail_v1.Schema$Message[]) =>
    api.users.threads.get.mockResolvedValue({ data: { id: 'thread-1', messages } });
  const fetchedIds = () =>
    api.users.messages.attachments.get.mock.calls.map(
      (call: unknown[]) => (call[0] as { id: string }).id,
    );

  it('lists accounts with only usable send-as addresses', async () => {
    expect(await service.listAccounts()).toEqual([
      {
        email: 'owner@example.com',
        sendAs: [
          { email: 'owner@example.com', isDefault: true },
          { email: 'support@example.com', displayName: 'Support Team', isDefault: false },
        ],
      },
    ]);
  });

  it('resolves an alias to its owning account', async () => {
    expect(await service.resolveAccount('Support@example.com')).toBe('owner@example.com');
    await expect(service.resolveAccount('someone@else.com')).rejects.toThrow(/Unknown account/);
  });

  it('refuses to guess when an alias belongs to several accounts', async () => {
    const shared = new GmailService(
      {
        listEmails: () => Promise.resolve(['a@gmail.com', 'owner@example.com']),
        clientFor: () => Promise.resolve(api as unknown as gmail_v1.Gmail),
      },
      folders,
    );
    await expect(shared.resolveAccount('support@example.com')).rejects.toThrow(/several accounts/);
  });

  it('drafts a threaded reply from the alias the customer wrote to', async () => {
    const result = await service.createDraft('owner@example.com', {
      body: 'Try resetting your password.',
      replyToMessageId: 'msg-1',
    });

    expect(result).toMatchObject({
      draftId: 'draft-1',
      threadId: 'thread-1',
      from: 'support@example.com',
      to: ['jane@example.com'],
      subject: 'Re: Cannot log in',
    });

    const { requestBody, headers, body } = upload(api.users.drafts.create);
    expect(requestBody.message.threadId).toBe('thread-1');
    expect(headers.From).toBe('"Support Team" <support@example.com>');
    expect(headers['In-Reply-To']).toBe('<abc@mail.example.com>');
    expect(body).toContain('Try resetting your password.');
    expect(body).toContain('> Help please');
  });

  it('attaches files from the outbox', async () => {
    const result = await service.createDraft('owner@example.com', {
      body: 'Here is the guide.',
      replyToMessageId: 'msg-1',
      attachments: ['guide.pdf'],
    });

    expect(result.attachments).toEqual([{ filename: 'guide.pdf', sizeBytes: 10 }]);
    const { attachments } = upload(api.users.drafts.create);
    expect(attachments).toHaveLength(1);
    expect(attachments[0]?.headers['Content-Type']).toBe('application/pdf; name="guide.pdf"');
    expect(attachments[0]?.content.toString()).toBe('%PDF-guide');
  });

  it('sends a new message from the alias used as account', async () => {
    const viaAlias = await service.createDraft('Support@example.com', {
      body: 'Hello',
      to: ['jane@example.com'],
      subject: 'Welcome',
    });
    expect(viaAlias).toMatchObject({
      from: 'support@example.com',
      fromReason: 'account was given as this address',
    });

    const viaAccount = await service.createDraft('owner@example.com', {
      body: 'Hello',
      to: ['jane@example.com'],
      subject: 'Welcome',
    });
    expect(viaAccount.from).toBe('owner@example.com');
  });

  it('refuses attachments from outside the outbox', async () => {
    await expect(
      service.createDraft('owner@example.com', {
        body: 'x',
        replyToMessageId: 'msg-1',
        attachments: ['../outside.txt'],
      }),
    ).rejects.toThrow(/outside the outbox|not found/);
    expect(api.users.drafts.create).not.toHaveBeenCalled();
  });

  it('enforces the 25 MB attachment limit', async () => {
    await writeFile(join(folders.outboxDir, 'big.bin'), Buffer.alloc(26 * 1024 * 1024));
    await expect(
      service.createDraft('owner@example.com', {
        body: 'x',
        replyToMessageId: 'msg-1',
        attachments: ['big.bin'],
      }),
    ).rejects.toThrow(/Gmail allows 25.0 MB/);
  });

  it('refuses a subject on replies so threading stays intact', async () => {
    await expect(
      service.createDraft('owner@example.com', {
        body: 'x',
        replyToMessageId: 'msg-1',
        subject: 'New subject',
      }),
    ).rejects.toThrow(/Leave "subject" empty/);
  });

  it('requires recipients and a subject for new messages', async () => {
    await expect(
      service.createDraft('owner@example.com', { body: 'x', subject: 'Hi' }),
    ).rejects.toThrow(/recipient/);
    await expect(
      service.createDraft('owner@example.com', { body: 'x', to: ['a@b.com'] }),
    ).rejects.toThrow(/subject/);
  });

  describe('updateDraft', () => {
    const updateRequest = () => upload(api.users.drafts.update);

    it('replaces the body in place and re-quotes the original', async () => {
      const result = await service.updateDraft('support@example.com', 'draft-1', {
        body: 'New text',
      });

      expect(result).toMatchObject({
        draftId: 'draft-1',
        from: 'support@example.com',
        fromReason: 'kept from the existing draft',
        to: ['jane@example.com'],
        bcc: ['archive@example.com'],
      });

      const request = updateRequest();
      expect(request.id).toBe('draft-1');
      expect(request.requestBody.message.threadId).toBe('thread-1');
      expect(request.headers.From).toBe('"Support Team" <support@example.com>');
      expect(request.headers['In-Reply-To']).toBe('<abc@mail.example.com>');
      expect(request.headers.Subject).toBe('Re: Cannot log in');
      expect(request.body).toMatch(/^New text\r\n\r\nOn Wed, 1 Oct 2026 10:00:00 \+0200, Jane/);
      expect(request.body).not.toContain('Old text');
    });

    it('keeps the existing text when only recipients change', async () => {
      await service.updateDraft('owner@example.com', 'draft-1', { cc: ['boss@example.com'] });

      const request = updateRequest();
      expect(request.headers.Cc).toBe('boss@example.com');
      expect(request.body).toContain('Old text');
      expect(api.users.threads.get).not.toHaveBeenCalled();
    });

    it('can drop the quote', async () => {
      await service.updateDraft('owner@example.com', 'draft-1', {
        body: 'Short',
        quoteOriginal: false,
      });
      expect(updateRequest().body).toBe('Short');
    });

    it('refuses a subject change on a reply draft', async () => {
      await expect(
        service.updateDraft('owner@example.com', 'draft-1', { subject: 'Other' }),
      ).rejects.toThrow(/Leave "subject" empty/);
      expect(api.users.drafts.update).not.toHaveBeenCalled();
    });

    it('keeps existing attachments and adds new ones', async () => {
      api.users.drafts.get.mockResolvedValueOnce({
        data: { id: 'draft-1', message: replyDraftWithFile },
      });
      api.users.messages.attachments.get.mockResolvedValueOnce({
        data: { data: encode('%PDF-manual') },
      });

      const result = await service.updateDraft('owner@example.com', 'draft-1', {
        body: 'Updated',
        quoteOriginal: false,
        addAttachments: ['guide.pdf'],
      });

      expect(api.users.messages.attachments.get).toHaveBeenCalledWith({
        userId: 'me',
        messageId: 'msg-2',
        id: 'att-x',
      });
      expect(result.attachments.map((file) => file.filename)).toEqual(['manual.pdf', 'guide.pdf']);
      const { attachments } = updateRequest();
      expect(attachments.map((part) => part.content.toString())).toEqual([
        '%PDF-manual',
        '%PDF-guide',
      ]);
    });

    it('removes attachments by name and rejects unknown names', async () => {
      api.users.drafts.get.mockResolvedValue({
        data: { id: 'draft-1', message: replyDraftWithFile },
      });

      await expect(
        service.updateDraft('owner@example.com', 'draft-1', { removeAttachments: ['nope.pdf'] }),
      ).rejects.toThrow(/no attachment named nope.pdf. Current: manual.pdf/);

      const result = await service.updateDraft('owner@example.com', 'draft-1', {
        removeAttachments: ['manual.pdf'],
      });
      expect(result.attachments).toEqual([]);
      expect(updateRequest().attachments).toEqual([]);
      expect(api.users.messages.attachments.get).not.toHaveBeenCalled();
    });
  });

  describe('getThread', () => {
    it('fetches an HTML body that Gmail returns by attachmentId', async () => {
      const large: gmail_v1.Schema$Message = {
        id: 'big-1',
        threadId: 'thread-1',
        labelIds: ['INBOX'],
        payload: {
          mimeType: 'multipart/alternative',
          headers: [{ name: 'Subject', value: 'Rückfrage' }],
          parts: [
            { partId: '0', mimeType: 'TEXT/HTML', body: { attachmentId: 'body-1', size: 9000 } },
          ],
        },
      };
      api.users.threads.get.mockResolvedValue({ data: { id: 'thread-1', messages: [large] } });
      api.users.messages.attachments.get.mockResolvedValue({
        data: { data: encode('<p>Welche Gr&ouml;&szlig;e?</p><p>Danke</p>') },
      });

      const thread = await service.getThread('owner@example.com', 'thread-1', 8000);

      expect(api.users.messages.attachments.get).toHaveBeenCalledWith({
        userId: 'me',
        messageId: 'big-1',
        id: 'body-1',
      });
      expect(thread.messages[0]?.text).toContain('Danke');
      expect(thread.messages[0]?.attachments).toEqual([]);
    });

    it('does not fetch bodies that are already inline', async () => {
      await service.getThread('owner@example.com', 'thread-1', 8000);
      expect(api.users.messages.attachments.get).not.toHaveBeenCalled();
    });

    it('fetches only the text/plain part when it has text', async () => {
      threadOf(multipart('big-1', [bigPlain('plain-1'), bigHtml('html-1')]));
      api.users.messages.attachments.get.mockResolvedValue({ data: { data: encode('Plain') } });

      const thread = await service.getThread('owner@example.com', 'thread-1', 8000);

      expect(fetchedIds()).toEqual(['plain-1']);
      expect(thread.messages[0]?.text).toBe('Plain');
    });

    it('fetches the text/html part after a blank text/plain part', async () => {
      threadOf(multipart('big-1', [bigPlain('plain-1'), bigHtml('html-1')]));
      api.users.messages.attachments.get
        .mockResolvedValueOnce({ data: { data: encode(' \r\n ') } })
        .mockResolvedValueOnce({ data: { data: encode('<p>From HTML</p>') } });

      const thread = await service.getThread('owner@example.com', 'thread-1', 8000);

      expect(fetchedIds()).toEqual(['plain-1', 'html-1']);
      expect(thread.messages[0]?.text).toBe('From HTML');
    });

    it('returns an empty body instead of failing when a fetch is rejected', async () => {
      threadOf(multipart('big-1', [bigPlain('plain-1')]), customerMessage);
      api.users.messages.attachments.get.mockRejectedValue(new Error('429 Too Many Requests'));

      const thread = await service.getThread('owner@example.com', 'thread-1', 8000);

      expect(thread.messages.map((m) => m.text)).toEqual(['', 'Help please']);
    });

    it('does not mutate the message Gmail returned', async () => {
      const original = multipart('big-1', [bigPlain('plain-1'), bigHtml('html-1')]);
      const snapshot = structuredClone(original);
      threadOf(original);
      api.users.messages.attachments.get.mockResolvedValue({ data: { data: encode('Plain') } });

      await service.getThread('owner@example.com', 'thread-1', 8000);

      expect(original).toEqual(snapshot);
    });

    it('fetches a text part nested two levels deep', async () => {
      threadOf(
        multipart('big-1', [
          {
            mimeType: 'multipart/related',
            parts: [{ mimeType: 'multipart/alternative', parts: [bigPlain('deep-1')] }],
          },
        ]),
      );
      api.users.messages.attachments.get.mockResolvedValue({ data: { data: encode('Deep') } });

      const thread = await service.getThread('owner@example.com', 'thread-1', 8000);

      expect(fetchedIds()).toEqual(['deep-1']);
      expect(thread.messages[0]?.text).toBe('Deep');
    });

    it('does not fetch a part that has both data and an attachmentId', async () => {
      threadOf(
        multipart('big-1', [
          { mimeType: 'text/plain', body: { data: encode('Inline'), attachmentId: 'x' } },
        ]),
      );

      const thread = await service.getThread('owner@example.com', 'thread-1', 8000);

      expect(api.users.messages.attachments.get).not.toHaveBeenCalled();
      expect(thread.messages[0]?.text).toBe('Inline');
    });

    it('does not fetch a text part with a filename; it stays an attachment', async () => {
      threadOf(
        multipart('big-1', [
          { partId: '1', mimeType: 'text/plain', filename: 'log.txt', body: { attachmentId: 'f' } },
        ]),
      );

      const thread = await service.getThread('owner@example.com', 'thread-1', 8000);

      expect(api.users.messages.attachments.get).not.toHaveBeenCalled();
      expect(thread.messages[0]?.attachments.map((file) => file.filename)).toEqual(['log.txt']);
    });

    it('does not fetch for a message without an id', async () => {
      threadOf(multipart(undefined, [bigPlain('plain-1')]));

      const thread = await service.getThread('owner@example.com', 'thread-1', 8000);

      expect(api.users.messages.attachments.get).not.toHaveBeenCalled();
      expect(thread.messages[0]?.text).toBe('');
    });

    it('does not fetch text parts of a forwarded message after the body', async () => {
      threadOf(
        multipart('big-1', [
          bigPlain('plain-1'),
          { mimeType: 'message/rfc822', parts: [bigPlain('fwd-plain'), bigHtml('fwd-html')] },
        ]),
      );
      api.users.messages.attachments.get.mockResolvedValue({ data: { data: encode('Body') } });

      await service.getThread('owner@example.com', 'thread-1', 8000);

      expect(fetchedIds()).toEqual(['plain-1']);
    });

    it('fetches the bodies of at most 5 messages at a time', async () => {
      threadOf(...Array.from({ length: 12 }, (_, i) => multipart(`m-${i}`, [bigPlain(`p-${i}`)])));
      let inFlight = 0;
      let maxInFlight = 0;
      api.users.messages.attachments.get.mockImplementation(async () => {
        maxInFlight = Math.max(maxInFlight, ++inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight--;
        return { data: { data: encode('Text') } };
      });

      const thread = await service.getThread('owner@example.com', 'thread-1', 8000);

      expect(thread.messages).toHaveLength(12);
      expect(maxInFlight).toBe(5);
    });
  });

  describe('large bodies in replies and drafts', () => {
    const largeOriginal = multipart('msg-1', [bigPlain('orig-1')], {
      From: 'Jane <jane@example.com>',
      To: 'support@example.com',
      'Delivered-To': 'owner@example.com',
      Subject: 'Cannot log in',
      'Message-ID': '<abc@mail.example.com>',
      Date: 'Wed, 1 Oct 2026 10:00:00 +0200',
    });

    it('quotes a large original body in a new reply draft', async () => {
      api.users.messages.get.mockResolvedValue({ data: largeOriginal });
      api.users.messages.attachments.get.mockResolvedValue({ data: { data: encode('Big help') } });

      await service.createDraft('owner@example.com', { body: 'Hi', replyToMessageId: 'msg-1' });

      expect(fetchedIds()).toEqual(['orig-1']);
      expect(upload(api.users.drafts.create).body).toContain('> Big help');
    });

    it('leaves the quote out of a new reply draft when the fetch is rejected', async () => {
      api.users.messages.get.mockResolvedValue({ data: largeOriginal });
      api.users.messages.attachments.get.mockRejectedValue(new Error('503'));

      const result = await service.createDraft('owner@example.com', {
        body: 'Hi',
        replyToMessageId: 'msg-1',
      });

      expect(result).toMatchObject({ draftId: 'draft-1', to: ['jane@example.com'] });
      expect(result.quoteOmitted).toBe(true);
      expect(upload(api.users.drafts.create).body).toBe('Hi');
    });

    it('does not report an omitted quote when the reply asks for none', async () => {
      api.users.messages.get.mockResolvedValue({ data: largeOriginal });
      api.users.messages.attachments.get.mockRejectedValue(new Error('503'));

      const result = await service.createDraft('owner@example.com', {
        body: 'Hi',
        replyToMessageId: 'msg-1',
        quoteOriginal: false,
      });

      expect(result).not.toHaveProperty('quoteOmitted');
    });

    it('re-quotes a large original body when a draft gets a new body', async () => {
      threadOf(largeOriginal);
      api.users.messages.attachments.get.mockResolvedValue({ data: { data: encode('Big help') } });

      await service.updateDraft('owner@example.com', 'draft-1', { body: 'New text' });

      expect(fetchedIds()).toEqual(['orig-1']);
      expect(upload(api.users.drafts.update).body).toContain('> Big help');
    });

    it('leaves the quote out of an updated draft when the fetch is rejected', async () => {
      threadOf(largeOriginal);
      api.users.messages.attachments.get.mockRejectedValue(new Error('503'));

      const result = await service.updateDraft('owner@example.com', 'draft-1', {
        body: 'New text',
      });

      expect(result.quoteOmitted).toBe(true);
      expect(upload(api.users.drafts.update).body).toBe('New text');
    });

    it('keeps a large draft body when only recipients change', async () => {
      const largeDraft = multipart('msg-2', [bigPlain('draft-body')], {
        From: 'Support Team <support@example.com>',
        To: 'jane@example.com',
        Subject: 'Re: Cannot log in',
        'In-Reply-To': '<abc@mail.example.com>',
      });
      api.users.drafts.get.mockResolvedValue({ data: { id: 'draft-1', message: largeDraft } });
      api.users.messages.attachments.get.mockResolvedValue({
        data: { data: encode('Long draft text') },
      });

      await service.updateDraft('owner@example.com', 'draft-1', { cc: ['boss@example.com'] });

      expect(api.users.messages.attachments.get).toHaveBeenCalledWith({
        userId: 'me',
        messageId: 'msg-2',
        id: 'draft-body',
      });
      expect(upload(api.users.drafts.update).body).toBe('Long draft text');
    });

    it('refuses to change a draft whose large body cannot be read', async () => {
      const largeDraft = multipart('msg-2', [bigPlain('draft-body')], {
        From: 'Support Team <support@example.com>',
        To: 'jane@example.com',
      });
      api.users.drafts.get.mockResolvedValue({ data: { id: 'draft-1', message: largeDraft } });
      api.users.messages.attachments.get.mockRejectedValue(new Error('500'));

      await expect(
        service.updateDraft('owner@example.com', 'draft-1', { cc: ['boss@example.com'] }),
      ).rejects.toThrow('Could not read the draft body; the draft was not changed.');
      expect(api.users.drafts.update).not.toHaveBeenCalled();
    });
  });

  describe('saveAttachment', () => {
    beforeEach(() => {
      api.users.messages.get.mockResolvedValue({ data: customerWithScreenshot });
    });

    it('downloads into <inbox>/<account>/<messageId>/ and reuses the file next time', async () => {
      const saved = await service.saveAttachment('support@example.com', 'abc123', '1');
      const path = join(folders.inboxDir, 'owner@example.com', 'abc123', 'screen.png');
      expect(saved).toEqual({
        account: 'owner@example.com',
        messageId: 'abc123',
        partId: '1',
        filename: 'screen.png',
        mimeType: 'image/png',
        path,
        sizeBytes: 3,
        alreadySaved: false,
      });
      expect(await readFile(path, 'utf8')).toBe('PNG');

      const again = await service.saveAttachment('owner@example.com', 'abc123', '1');
      expect(again.alreadySaved).toBe(true);
    });

    it('lists the available parts when the partId is wrong', async () => {
      await expect(service.saveAttachment('owner@example.com', 'abc123', '9')).rejects.toThrow(
        /no attachment with partId "9". Attachments: 1: screen.png/,
      );
    });
  });

  it('deletes a draft', async () => {
    expect(await service.deleteDraft('support@example.com', 'draft-1')).toEqual({
      account: 'owner@example.com',
      draftId: 'draft-1',
      deleted: true,
    });
    expect(api.users.drafts.delete).toHaveBeenCalledWith({ userId: 'me', id: 'draft-1' });
  });

  it('lists drafts with their headers', async () => {
    api.users.messages.get.mockResolvedValueOnce({ data: replyDraftMessage });
    expect(await service.listDrafts('owner@example.com', '', 10)).toEqual([
      {
        draftId: 'draft-1',
        threadId: 'thread-1',
        from: 'Support Team <support@example.com>',
        to: 'jane@example.com',
        subject: 'Re: Cannot log in',
        date: '',
        snippet: '',
      },
    ]);
  });

  it('summarizes search results', async () => {
    const result = await service.searchThreads('owner@example.com', 'is:unread', 10);
    expect(result.threads).toEqual([
      {
        threadId: 'thread-1',
        subject: 'Cannot log in',
        lastFrom: 'Jane <jane@example.com>',
        firstTo: 'support@example.com',
        lastDate: 'Wed, 1 Oct 2026 10:00:00 +0200',
        messageCount: 1,
        unread: true,
        snippet: '',
      },
    ]);
  });
});
