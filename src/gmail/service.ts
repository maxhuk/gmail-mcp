import type { gmail_v1 } from '@googleapis/gmail';
import { safeMimeType, sanitizeFilename } from '../attachments/filenames.js';
import { saveToInbox } from '../attachments/inbox.js';
import { readOutboxFiles } from '../attachments/outbox.js';
import { normalizeEmail } from '../auth/tokenStore.js';
import { UserFacingError } from '../errors.js';
import { extractEmails, formatMailbox } from './addresses.js';
import type { GmailClientProvider } from './accounts.js';
import { defaultSendAs, findSendAs, type AliasChoice, type SendAsAddress } from './alias.js';
import { mapWithConcurrency } from './concurrency.js';
import { buildMimeMessage, type OutgoingAttachment } from './mime.js';
import {
  attachmentParts,
  extractBody,
  headerValue,
  headerValues,
  findBodyParts,
  htmlToText,
  needsHtml,
  type AttachmentInfo,
} from './parse.js';
import { planReply, quoteOriginal, requireSendAs, type OriginalMessage } from './reply.js';

/** Aliases rarely change; re-read them now and then so a new alias works without a restart. */
const SEND_AS_TTL_MS = 10 * 60 * 1000;
/** threads.get costs 10 quota units; Gmail allows ~250 units per user per second. */
const SEARCH_CONCURRENCY = 5;
/** Messages whose bodies are fetched in parallel; bounds concurrent requests under Gmail's per-user limit. */
const BODY_FETCH_CONCURRENCY = 5;
const SUMMARY_HEADERS = ['From', 'To', 'Subject', 'Date'];
/** Gmail's limit for the combined size of a message's attachments. */
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** Local folders for attachments (see `settings.ts`). */
export interface AttachmentFolders {
  readonly inboxDir: string;
  readonly outboxDir: string;
}

export interface AccountInfo {
  readonly email: string;
  readonly sendAs: SendAsAddress[];
}

export interface ThreadSummary {
  readonly threadId: string;
  readonly subject: string;
  /** Sender of the latest message. */
  readonly lastFrom: string;
  /** Recipients of the first message: shows which alias the customer wrote to. */
  readonly firstTo: string;
  readonly lastDate: string;
  readonly messageCount: number;
  readonly unread: boolean;
  readonly snippet: string;
}

export interface SearchResult {
  readonly account: string;
  readonly threads: ThreadSummary[];
  readonly nextPageToken?: string;
}

export interface MessageView {
  readonly messageId: string;
  readonly date?: string;
  readonly from: string;
  readonly to: string[];
  readonly cc: string[];
  readonly replyTo?: string;
  readonly deliveredTo: string[];
  readonly subject: string;
  readonly unread: boolean;
  readonly text: string;
  readonly truncated: boolean;
  readonly attachments: AttachmentInfo[];
}

export interface ThreadView {
  readonly account: string;
  readonly threadId: string;
  readonly messages: MessageView[];
}

export interface DraftInput {
  readonly body: string;
  readonly from?: string;
  readonly to?: string[];
  readonly cc?: string[];
  readonly bcc?: string[];
  /** New messages only. Replies keep the original subject so Gmail threads them. */
  readonly subject?: string;
  readonly replyToMessageId?: string;
  readonly replyAll?: boolean;
  readonly quoteOriginal?: boolean;
  /** File paths relative to (or inside) the outbox folder. */
  readonly attachments?: string[];
}

export interface DraftResult {
  readonly account: string;
  readonly draftId: string;
  readonly threadId?: string;
  readonly from: string;
  readonly fromReason: string;
  readonly to: string[];
  readonly cc: string[];
  readonly bcc: string[];
  readonly subject: string;
  readonly attachments: { filename: string; sizeBytes: number }[];
  readonly reviewUrl: string;
  /** Set when the quote was left out because the original's text could not be read. */
  readonly quoteOmitted?: true;
}

/** Fields to change on an existing draft; anything omitted is kept. */
export interface DraftUpdate {
  /** Replaces the whole text. Reply drafts get the original quoted again underneath. */
  readonly body?: string;
  readonly from?: string;
  readonly to?: string[];
  readonly cc?: string[];
  readonly bcc?: string[];
  /** Not allowed on reply drafts (it would break threading). */
  readonly subject?: string;
  readonly quoteOriginal?: boolean;
  /** Outbox files to attach in addition to the draft's current attachments. */
  readonly addAttachments?: string[];
  /** Filenames of current attachments to drop. */
  readonly removeAttachments?: string[];
}

export interface SavedAttachmentResult {
  readonly account: string;
  readonly messageId: string;
  readonly partId: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly alreadySaved: boolean;
}

export interface DeletedDraftResult {
  readonly account: string;
  readonly draftId: string;
  readonly deleted: true;
}

export interface DraftSummary {
  readonly draftId: string;
  readonly threadId?: string;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly date: string;
  readonly snippet: string;
}

export interface SentResult {
  readonly account: string;
  readonly messageId: string;
  readonly threadId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly subject?: string;
}

interface Envelope {
  readonly from: AliasChoice;
  readonly to: string[];
  readonly cc: string[];
  readonly subject: string;
  readonly inReplyTo?: string;
  readonly references?: string;
  readonly threadId?: string;
}

interface Recipients {
  readonly to: string[];
  readonly cc: string[];
  readonly bcc: string[];
}

/** The headers and text of a draft as Gmail stores it. */
interface ExistingDraft extends Recipients {
  readonly fromEmail?: string;
  readonly subject: string;
  readonly inReplyTo?: string;
  readonly references?: string;
  readonly threadId?: string;
  readonly text: string;
}

/** All Gmail operations the MCP tools expose, across every signed-in account. */
export class GmailService {
  private readonly sendAsCache = new Map<
    string,
    { expiresAt: number; value: Promise<SendAsAddress[]> }
  >();

  constructor(
    private readonly clients: GmailClientProvider,
    private readonly folders: AttachmentFolders,
    private readonly now: () => number = Date.now,
  ) {}

  async listAccounts(): Promise<AccountInfo[]> {
    const emails = await this.clients.listEmails();
    return Promise.all(emails.map(async (email) => ({ email, sendAs: await this.sendAs(email) })));
  }

  /** Accepts an account address or any of its aliases, e.g. `support@…` → `owner@…`. */
  async resolveAccount(emailOrAlias: string): Promise<string> {
    const wanted = normalizeEmail(emailOrAlias);
    const emails = await this.clients.listEmails();
    if (emails.includes(wanted)) return wanted;

    const owners: string[] = [];
    for (const email of emails) {
      try {
        if (findSendAs(await this.sendAs(email), wanted)) owners.push(email);
      } catch {
        // An account with a broken sign-in can't own the alias we're looking for; keep going.
      }
    }

    const [owner, ...others] = owners;
    if (owner !== undefined && others.length === 0) return owner;
    if (owner !== undefined) {
      throw new UserFacingError(
        `${emailOrAlias} is an alias of several accounts (${owners.join(', ')}). Pass the account address instead.`,
      );
    }

    const known = emails.length > 0 ? emails.join(', ') : 'none (run `npm run login`)';
    throw new UserFacingError(`Unknown account ${emailOrAlias}. Signed-in accounts: ${known}.`);
  }

  async searchThreads(
    account: string,
    query: string,
    maxResults: number,
    pageToken?: string,
  ): Promise<SearchResult> {
    const email = await this.resolveAccount(account);
    const api = await this.clients.clientFor(email);
    const { data } = await api.users.threads.list({
      userId: 'me',
      q: query,
      maxResults,
      ...(pageToken ? { pageToken } : {}),
    });

    const ids = (data.threads ?? []).map((thread) => thread.id).filter(isPresent);
    const threads = await mapWithConcurrency(ids, SEARCH_CONCURRENCY, (id) =>
      summarizeThread(api, id),
    );

    return {
      account: email,
      threads,
      ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}),
    };
  }

  async getThread(account: string, threadId: string, maxBodyChars: number): Promise<ThreadView> {
    const email = await this.resolveAccount(account);
    const api = await this.clients.clientFor(email);
    const { data } = await api.users.threads.get({ userId: 'me', id: threadId, format: 'full' });
    const messages = await mapWithConcurrency(
      data.messages ?? [],
      BODY_FETCH_CONCURRENCY,
      async (message) => (await withFetchedBody(api, message)).message,
    );

    return {
      account: email,
      threadId,
      messages: messages.map((message) => toMessageView(message, maxBodyChars)),
    };
  }

  async createDraft(account: string, input: DraftInput): Promise<DraftResult> {
    const email = await this.resolveAccount(account);
    const api = await this.clients.clientFor(email);
    const sendAs = await this.sendAs(email);

    const { envelope, body, quoteOmitted } = input.replyToMessageId
      ? await this.replyEnvelope(api, sendAs, input.replyToMessageId, input)
      : {
          envelope: newMessageEnvelope(sendAs, input, account),
          body: input.body,
          quoteOmitted: false,
        };

    const recipients: Recipients = {
      to: input.to ?? envelope.to,
      cc: input.cc ?? envelope.cc,
      bcc: input.bcc ?? [],
    };
    const attachments = await readOutboxFiles(this.folders.outboxDir, input.attachments ?? []);

    const { data } = await api.users.drafts.create({
      userId: 'me',
      ...draftUpload(envelope, recipients, body, attachments),
    });
    if (!data.id) throw new Error('Gmail did not return a draft id.');

    return toDraftResult(email, data.id, envelope, recipients, attachments, quoteOmitted);
  }

  /** Edits a draft in place: the draft id stays the same, unspecified fields are kept. */
  async updateDraft(account: string, draftId: string, input: DraftUpdate): Promise<DraftResult> {
    const email = await this.resolveAccount(account);
    const api = await this.clients.clientFor(email);
    const sendAs = await this.sendAs(email);

    const { data } = await api.users.drafts.get({ userId: 'me', id: draftId, format: 'full' });
    const draftMessageId = data.message?.id;
    if (!data.message || !draftMessageId) {
      throw new UserFacingError(`Draft ${draftId} has no message.`);
    }
    const current = readDraft(
      input.body === undefined ? await draftWithBody(api, data.message) : data.message,
    );

    const isReply = current.inReplyTo !== undefined;
    if (isReply && input.subject !== undefined) throw subjectOnReplyError();

    const { body, quoteOmitted } =
      input.body === undefined
        ? { body: current.text, quoteOmitted: false }
        : await this.withQuote(api, current, input.body, isReply && (input.quoteOriginal ?? true));

    const envelope: Envelope = compact({
      from: keepOrOverrideFrom(sendAs, current.fromEmail, input.from),
      to: current.to,
      cc: current.cc,
      subject: input.subject ?? current.subject,
      inReplyTo: current.inReplyTo,
      references: current.references,
      threadId: current.threadId,
    });
    const recipients: Recipients = {
      to: input.to ?? current.to,
      cc: input.cc ?? current.cc,
      bcc: input.bcc ?? current.bcc,
    };
    // The draft is rebuilt from scratch, so its current files must be carried over explicitly.
    const attachments = [
      ...(await keptAttachments(
        api,
        draftMessageId,
        data.message.payload,
        input.removeAttachments ?? [],
      )),
      ...(await readOutboxFiles(this.folders.outboxDir, input.addAttachments ?? [])),
    ];

    const upload = draftUpload(envelope, recipients, body, attachments);
    await api.users.drafts.update({
      userId: 'me',
      id: draftId,
      requestBody: { id: draftId, ...upload.requestBody },
      media: upload.media,
    });

    return toDraftResult(email, draftId, envelope, recipients, attachments, quoteOmitted);
  }

  /** Downloads one attachment into the inbox folder and returns where it is. */
  async saveAttachment(
    account: string,
    messageId: string,
    partId: string,
  ): Promise<SavedAttachmentResult> {
    const email = await this.resolveAccount(account);
    const api = await this.clients.clientFor(email);
    const { data } = await api.users.messages.get({ userId: 'me', id: messageId, format: 'full' });

    const parts = attachmentParts(data.payload);
    const part = parts.find((candidate) => candidate.partId === partId);
    if (!part?.filename) {
      const available = parts.map((p) => `${p.partId ?? '?'}: ${p.filename ?? ''}`).join(', ');
      throw new UserFacingError(
        `Message ${messageId} has no attachment with partId "${partId}". Attachments: ${available || 'none'}.`,
      );
    }

    // Two files with the same name in one message get the partId as a prefix to stay apart.
    let filename = sanitizeFilename(part.filename);
    const sameName = parts.filter((p) => sanitizeFilename(p.filename ?? '') === filename);
    if (sameName.length > 1) filename = `${partId}-${filename}`;

    const content = await partContent(api, messageId, part);
    const saved = await saveToInbox(this.folders.inboxDir, email, messageId, filename, content);
    return {
      account: email,
      messageId,
      partId,
      filename,
      mimeType: safeMimeType(part.mimeType, filename),
      ...saved,
    };
  }

  /** Drafts don't go to Trash: deleting one is permanent. */
  async deleteDraft(account: string, draftId: string): Promise<DeletedDraftResult> {
    const email = await this.resolveAccount(account);
    const api = await this.clients.clientFor(email);
    await api.users.drafts.delete({ userId: 'me', id: draftId });
    return { account: email, draftId, deleted: true };
  }

  async listDrafts(account: string, query: string, maxResults: number): Promise<DraftSummary[]> {
    const email = await this.resolveAccount(account);
    const api = await this.clients.clientFor(email);
    const { data } = await api.users.drafts.list({
      userId: 'me',
      maxResults,
      ...(query ? { q: query } : {}),
    });

    const drafts = (data.drafts ?? []).filter(
      (draft): draft is { id: string; message: { id: string } } =>
        Boolean(draft.id && draft.message?.id),
    );
    return mapWithConcurrency(drafts, SEARCH_CONCURRENCY, (draft) =>
      summarizeDraft(api, draft.id, draft.message.id),
    );
  }

  async sendDraft(account: string, draftId: string): Promise<SentResult> {
    const email = await this.resolveAccount(account);
    const api = await this.clients.clientFor(email);
    const { data } = await api.users.drafts.send({ userId: 'me', requestBody: { id: draftId } });
    if (!data.id) throw new Error('Gmail did not return the sent message id.');

    // Read the headers back so the caller can confirm what actually went out.
    const { data: sent } = await api.users.messages.get({
      userId: 'me',
      id: data.id,
      format: 'metadata',
      metadataHeaders: ['From', 'To', 'Subject'],
    });

    return compact({
      account: email,
      messageId: data.id,
      threadId: data.threadId ?? undefined,
      from: headerValue(sent.payload, 'From'),
      to: headerValue(sent.payload, 'To'),
      subject: headerValue(sent.payload, 'Subject'),
    });
  }

  private async replyEnvelope(
    api: gmail_v1.Gmail,
    sendAs: readonly SendAsAddress[],
    messageId: string,
    input: DraftInput,
  ): Promise<{ envelope: Envelope; body: string; quoteOmitted: boolean }> {
    if (input.subject !== undefined) throw subjectOnReplyError();

    const { data } = await api.users.messages.get({ userId: 'me', id: messageId, format: 'full' });
    const { message, failed } = await withFetchedBody(api, data);
    const original = toOriginalMessage(message);
    const plan = planReply(original, sendAs, {
      replyAll: input.replyAll ?? false,
      ...(input.from ? { from: input.from } : {}),
    });

    // Headers are enough to plan the reply; only the quote needs the original's text.
    const wantsQuote = input.quoteOriginal ?? true;
    const quote = wantsQuote && !failed ? `\n\n${quoteOriginal(original)}` : '';
    return {
      envelope: { ...plan, ...(data.threadId ? { threadId: data.threadId } : {}) },
      body: input.body + quote,
      quoteOmitted: wantsQuote && failed,
    };
  }

  /**
   * Appends the quote of the message a reply draft answers, found by its Message-ID in the thread.
   * Omits the quote and sets `quoteOmitted` if the original's text cannot be read.
   */
  private async withQuote(
    api: gmail_v1.Gmail,
    draft: ExistingDraft,
    body: string,
    quote: boolean,
  ): Promise<{ body: string; quoteOmitted: boolean }> {
    if (!quote || !draft.threadId) return { body, quoteOmitted: false };

    const { data } = await api.users.threads.get({
      userId: 'me',
      id: draft.threadId,
      format: 'full',
    });
    const original = (data.messages ?? []).find(
      (message) => headerValue(message.payload, 'Message-ID') === draft.inReplyTo,
    );
    if (!original) return { body, quoteOmitted: false };
    const { message, failed } = await withFetchedBody(api, original);
    if (failed) return { body, quoteOmitted: true };
    return { body: `${body}\n\n${quoteOriginal(toOriginalMessage(message))}`, quoteOmitted: false };
  }

  private sendAs(email: string): Promise<SendAsAddress[]> {
    const cached = this.sendAsCache.get(email);
    if (cached && cached.expiresAt > this.now()) return cached.value;

    const value = this.fetchSendAs(email);
    value.catch(() => this.sendAsCache.delete(email));
    this.sendAsCache.set(email, { expiresAt: this.now() + SEND_AS_TTL_MS, value });
    return value;
  }

  private async fetchSendAs(email: string): Promise<SendAsAddress[]> {
    const api = await this.clients.clientFor(email);
    const { data } = await api.users.settings.sendAs.list({ userId: 'me' });

    // The primary address has no verificationStatus; aliases are usable once "accepted".
    return (data.sendAs ?? [])
      .filter((entry) => (entry.verificationStatus ?? 'accepted') === 'accepted')
      .flatMap((entry) =>
        entry.sendAsEmail
          ? [
              {
                email: entry.sendAsEmail.toLowerCase(),
                ...(entry.displayName ? { displayName: entry.displayName } : {}),
                isDefault: entry.isDefault ?? false,
              },
            ]
          : [],
      );
  }
}

/** A new message is sent from: explicit `from`, else the alias used as account, else the default. */
function newMessageEnvelope(
  sendAs: readonly SendAsAddress[],
  input: DraftInput,
  accountArgument: string,
): Envelope {
  if (!input.subject) throw new UserFacingError('A new message needs a "subject".');
  const alias = findSendAs(sendAs, accountArgument.trim());
  const from: AliasChoice = input.from
    ? { address: requireSendAs(sendAs, input.from), reason: 'explicitly requested' }
    : alias
      ? { address: alias, reason: 'account was given as this address' }
      : { address: defaultSendAs(sendAs), reason: 'account default' };
  return { from, to: [], cc: [], subject: input.subject };
}

function subjectOnReplyError(): UserFacingError {
  return new UserFacingError(
    'Leave "subject" empty when replying: Gmail threads replies by the original subject.',
  );
}

/**
 * Builds a drafts.create / drafts.update request. The message goes up as a media upload,
 * which allows attachments up to Gmail's 25 MB limit; JSON metadata only carries the thread.
 */
function draftUpload(
  envelope: Envelope,
  recipients: Recipients,
  body: string,
  attachments: readonly OutgoingAttachment[],
): {
  requestBody: { message: gmail_v1.Schema$Message };
  media: { mimeType: string; body: string };
} {
  if (recipients.to.length === 0) {
    throw new UserFacingError('A draft needs at least one "to" recipient.');
  }
  const totalBytes = attachments.reduce((sum, file) => sum + file.content.length, 0);
  if (totalBytes > MAX_ATTACHMENT_BYTES) {
    throw new UserFacingError(
      `Attachments total ${formatMegabytes(totalBytes)}; Gmail allows ${formatMegabytes(MAX_ATTACHMENT_BYTES)}.`,
    );
  }

  const mime = buildMimeMessage({
    from: formatMailbox(envelope.from.address.email, envelope.from.address.displayName),
    ...recipients,
    subject: envelope.subject,
    body,
    attachments,
    ...(envelope.inReplyTo ? { inReplyTo: envelope.inReplyTo } : {}),
    ...(envelope.references ? { references: envelope.references } : {}),
  });

  return {
    requestBody: { message: envelope.threadId ? { threadId: envelope.threadId } : {} },
    media: { mimeType: 'message/rfc822', body: mime },
  };
}

function toDraftResult(
  account: string,
  draftId: string,
  envelope: Envelope,
  recipients: Recipients,
  attachments: readonly OutgoingAttachment[],
  quoteOmitted: boolean,
): DraftResult {
  return {
    account,
    draftId,
    ...(envelope.threadId ? { threadId: envelope.threadId } : {}),
    from: envelope.from.address.email,
    fromReason: envelope.from.reason,
    ...recipients,
    subject: envelope.subject,
    attachments: attachments.map((file) => ({
      filename: file.filename,
      sizeBytes: file.content.length,
    })),
    reviewUrl: `https://mail.google.com/mail/u/${account}/#drafts`,
    ...(quoteOmitted ? { quoteOmitted: true as const } : {}),
  };
}

/** The draft's current files, minus the ones named in `remove`. */
async function keptAttachments(
  api: gmail_v1.Gmail,
  messageId: string,
  payload: gmail_v1.Schema$MessagePart | undefined,
  remove: readonly string[],
): Promise<OutgoingAttachment[]> {
  const parts = attachmentParts(payload);
  const names = parts.map((part) => part.filename ?? '');
  const unknown = remove.filter((name) => !names.includes(name));
  if (unknown.length > 0) {
    throw new UserFacingError(
      `Draft has no attachment named ${unknown.join(', ')}. Current: ${names.join(', ') || 'none'}.`,
    );
  }

  return Promise.all(
    parts
      .filter((part) => !remove.includes(part.filename ?? ''))
      .map(async (part) => {
        const filename = sanitizeFilename(part.filename ?? '');
        return {
          filename,
          mimeType: safeMimeType(part.mimeType, filename),
          content: await partContent(api, messageId, part),
        };
      }),
  );
}

/**
 * Loads body parts that Gmail returns by attachmentId instead of inline data (large bodies).
 * Fetches only what `findBodyParts` selects: text/plain, then text/html if the plain text is blank.
 * Returns a copy; the input is not mutated.
 * A failed fetch leaves its part unloaded and sets `failed`; the text may then be empty or incomplete.
 */
async function withFetchedBody(
  api: gmail_v1.Gmail,
  message: gmail_v1.Schema$Message,
): Promise<FetchedBody> {
  const messageId = message.id;
  if (!messageId || !message.payload) return { message, failed: false };

  let failed = false;
  const fetched = new Map<gmail_v1.Schema$MessagePart, gmail_v1.Schema$MessagePart>();
  const load = async (part: gmail_v1.Schema$MessagePart): Promise<gmail_v1.Schema$MessagePart> => {
    const attachmentId = part.body?.attachmentId;
    if (part.body?.data || !attachmentId) return part;
    try {
      const { data } = await api.users.messages.attachments.get({
        userId: 'me',
        messageId,
        id: attachmentId,
      });
      const loaded = { ...part, body: { ...part.body, data: data.data ?? '' } };
      fetched.set(part, loaded);
      return loaded;
    } catch {
      failed = true;
      return part;
    }
  };

  const { plain, html } = findBodyParts(message.payload);
  const plainPart = plain && (await load(plain));
  if (html && needsHtml(plainPart)) await load(html);

  if (fetched.size === 0) return { message, failed };
  return { message: { ...message, payload: replaceParts(message.payload, fetched) }, failed };
}

interface FetchedBody {
  readonly message: gmail_v1.Schema$Message;
  /** True when a body part could not be fetched. */
  readonly failed: boolean;
}

/**
 * Returns the draft with its body loaded.
 * Throws if the body cannot be read, so the draft is never saved with its text erased.
 */
async function draftWithBody(
  api: gmail_v1.Gmail,
  draft: gmail_v1.Schema$Message,
): Promise<gmail_v1.Schema$Message> {
  const { message, failed } = await withFetchedBody(api, draft);
  if (failed) {
    throw new UserFacingError('Could not read the draft body; the draft was not changed.');
  }
  return message;
}

/** Copies the part tree with some parts replaced; unchanged subtrees are shared. */
function replaceParts(
  part: gmail_v1.Schema$MessagePart,
  replacements: ReadonlyMap<gmail_v1.Schema$MessagePart, gmail_v1.Schema$MessagePart>,
): gmail_v1.Schema$MessagePart {
  const replaced = replacements.get(part);
  if (replaced) return replaced;
  if (!part.parts) return part;
  const parts = part.parts.map((child) => replaceParts(child, replacements));
  return parts.every((child, index) => child === part.parts?.[index]) ? part : { ...part, parts };
}

/** Returns the bytes of a file part: inline data, or fetched by attachmentId for larger files. */
async function partContent(
  api: gmail_v1.Gmail,
  messageId: string,
  part: gmail_v1.Schema$MessagePart,
): Promise<Buffer> {
  if (part.body?.data) return Buffer.from(part.body.data, 'base64url');

  const attachmentId = part.body?.attachmentId;
  if (!attachmentId) throw new Error(`Attachment ${part.filename ?? ''} has no content.`);
  const { data } = await api.users.messages.attachments.get({
    userId: 'me',
    messageId,
    id: attachmentId,
  });
  return Buffer.from(data.data ?? '', 'base64url');
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function readDraft(message: gmail_v1.Schema$Message): ExistingDraft {
  const { payload } = message;
  return compact({
    fromEmail: extractEmails(headerValue(payload, 'From'))[0],
    to: extractEmails(headerValue(payload, 'To')),
    cc: extractEmails(headerValue(payload, 'Cc')),
    bcc: extractEmails(headerValue(payload, 'Bcc')),
    subject: headerValue(payload, 'Subject') ?? '',
    inReplyTo: headerValue(payload, 'In-Reply-To'),
    references: headerValue(payload, 'References'),
    threadId: message.threadId ?? undefined,
    text: extractBody(payload).text,
  });
}

function keepOrOverrideFrom(
  sendAs: readonly SendAsAddress[],
  currentEmail: string | undefined,
  override: string | undefined,
): AliasChoice {
  if (override !== undefined) {
    return { address: requireSendAs(sendAs, override), reason: 'explicitly requested' };
  }
  const kept = currentEmail === undefined ? undefined : findSendAs(sendAs, currentEmail);
  return kept
    ? { address: kept, reason: 'kept from the existing draft' }
    : {
        address: defaultSendAs(sendAs),
        reason: 'previous sender is not a send-as address; using account default',
      };
}

async function summarizeDraft(
  api: gmail_v1.Gmail,
  draftId: string,
  messageId: string,
): Promise<DraftSummary> {
  const { data } = await api.users.messages.get({
    userId: 'me',
    id: messageId,
    format: 'metadata',
    metadataHeaders: SUMMARY_HEADERS,
  });
  return {
    draftId,
    ...(data.threadId ? { threadId: data.threadId } : {}),
    from: headerValue(data.payload, 'From') ?? '',
    to: headerValue(data.payload, 'To') ?? '',
    subject: headerValue(data.payload, 'Subject') ?? '',
    date: headerValue(data.payload, 'Date') ?? '',
    snippet: htmlToText(data.snippet ?? ''),
  };
}

async function summarizeThread(api: gmail_v1.Gmail, threadId: string): Promise<ThreadSummary> {
  const { data } = await api.users.threads.get({
    userId: 'me',
    id: threadId,
    format: 'metadata',
    metadataHeaders: SUMMARY_HEADERS,
  });
  const messages = data.messages ?? [];
  const first = messages[0];
  const last = messages.at(-1);

  return {
    threadId,
    subject: headerValue(first?.payload, 'Subject') ?? '',
    lastFrom: headerValue(last?.payload, 'From') ?? '',
    firstTo: headerValue(first?.payload, 'To') ?? '',
    lastDate: headerValue(last?.payload, 'Date') ?? '',
    messageCount: messages.length,
    unread: messages.some(isUnread),
    snippet: htmlToText(last?.snippet ?? ''),
  };
}

function toMessageView(message: gmail_v1.Schema$Message, maxBodyChars: number): MessageView {
  const { payload } = message;
  const { text, attachments } = extractBody(payload);
  const truncated = text.length > maxBodyChars;

  return compact({
    messageId: message.id ?? '',
    date: headerValue(payload, 'Date'),
    from: headerValue(payload, 'From') ?? '',
    to: extractEmails(headerValue(payload, 'To')),
    cc: extractEmails(headerValue(payload, 'Cc')),
    replyTo: headerValue(payload, 'Reply-To'),
    deliveredTo: headerValues(payload, 'Delivered-To').flatMap((value) => extractEmails(value)),
    subject: headerValue(payload, 'Subject') ?? '',
    unread: isUnread(message),
    text: truncated ? `${text.slice(0, maxBodyChars)}\n[…truncated]` : text,
    truncated,
    attachments,
  });
}

function toOriginalMessage(message: gmail_v1.Schema$Message): OriginalMessage {
  const { payload } = message;
  return compact({
    messageIdHeader: headerValue(payload, 'Message-ID'),
    references: headerValue(payload, 'References'),
    subject: headerValue(payload, 'Subject') ?? '',
    fromHeader: headerValue(payload, 'From') ?? '',
    replyToHeader: headerValue(payload, 'Reply-To'),
    to: extractEmails(headerValue(payload, 'To')),
    cc: extractEmails(headerValue(payload, 'Cc')),
    deliveredTo: headerValues(payload, 'Delivered-To').flatMap((value) => extractEmails(value)),
    date: headerValue(payload, 'Date'),
    text: extractBody(payload).text,
  });
}

function isUnread(message: gmail_v1.Schema$Message): boolean {
  return message.labelIds?.includes('UNREAD') ?? false;
}

function isPresent<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined;
}

/** Drops `undefined` fields so optional properties stay truly optional in the output. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}
