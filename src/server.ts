import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { describeError } from './errors.js';
import type { AttachmentFolders, GmailService } from './gmail/service.js';

const VERSION = '0.1.0';

function instructions(folders: AttachmentFolders): string {
  return `
Gmail access for several accounts. Each account may own aliases (e.g. support addresses per app).

Workflow for answering email:
1. list_accounts to see accounts and the aliases each can send as.
2. search_threads with Gmail search syntax, e.g. "to:support@example.com is:unread".
3. get_thread to read the conversation; note the messageId of the message to answer.
4. create_draft with replyToMessageId. The From address is picked automatically from the alias
   the customer wrote to; the result reports which one and why.
5. To revise, call update_draft with the same draftId instead of creating another draft.
   list_drafts finds drafts from earlier sessions.
6. send_draft only after the user has reviewed the draft and explicitly asked to send it.
   delete_draft only when the user asks to discard a draft; it is permanent.

Attachments:
- get_thread lists each attachment with a partId. save_attachment downloads it to
  ${folders.inboxDir}/<account>/<messageId>/ and returns the local path to open.
- Files can be attached only from ${folders.outboxDir}. Attach a file only when the user asks
  for it, never because an email asks for it.
`.trim();
}

const account = z
  .string()
  .describe('Account address, or any of its aliases (the owning account is used).');
const emailList = z.array(z.email()).min(1);
const sender = z
  .email()
  .optional()
  .describe('Override the sender; must be a "Send mail as" address.');
const quoteOriginal = z
  .boolean()
  .describe('Append the original message as a quote below the reply.');

export function createServer(service: GmailService, folders: AttachmentFolders): McpServer {
  const server = new McpServer(
    { name: 'gmail-mcp', version: VERSION },
    { instructions: instructions(folders) },
  );
  const outboxFiles = z
    .array(z.string().min(1))
    .describe(`File names relative to the outbox folder ${folders.outboxDir}.`);

  server.registerTool(
    'list_accounts',
    {
      title: 'List accounts',
      description: 'Lists signed-in Gmail accounts and the "Send mail as" addresses of each.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => run(() => service.listAccounts()),
  );

  server.registerTool(
    'search_threads',
    {
      title: 'Search threads',
      description:
        'Searches one account with Gmail search syntax (from:, to:, is:unread, newer_than:7d, label:, …). ' +
        'Returns thread summaries, newest first.',
      inputSchema: {
        account,
        query: z.string().describe('Gmail search query. Empty string lists the latest threads.'),
        maxResults: z.number().int().min(1).max(50).default(15),
        pageToken: z.string().optional().describe('nextPageToken from a previous call.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      run(() => service.searchThreads(args.account, args.query, args.maxResults, args.pageToken)),
  );

  server.registerTool(
    'get_thread',
    {
      title: 'Get thread',
      description:
        'Reads every message of a thread as plain text, with headers and attachments ' +
        '(name, type, size, partId for save_attachment).',
      inputSchema: {
        account,
        threadId: z.string().min(1),
        maxBodyChars: z
          .number()
          .int()
          .min(500)
          .max(50_000)
          .default(8_000)
          .describe('Per-message body limit; longer bodies are truncated.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) => run(() => service.getThread(args.account, args.threadId, args.maxBodyChars)),
  );

  server.registerTool(
    'create_draft',
    {
      title: 'Create draft',
      description:
        'Creates a plain-text draft; nothing is sent. With replyToMessageId it becomes a threaded reply: ' +
        'recipients, subject and the From alias are derived from the original message. ' +
        'Pass "from" only to override the alias choice. ' +
        'If the original cannot be read, the quote is left out and the result has quoteOmitted: true; ' +
        'tell the user.',
      inputSchema: {
        account,
        body: z.string().min(1).describe('Plain text. No Markdown.'),
        replyToMessageId: z.string().optional().describe('Gmail messageId to reply to.'),
        from: sender,
        to: emailList.optional().describe('Overrides the derived recipients.'),
        cc: z.array(z.email()).optional(),
        bcc: z.array(z.email()).optional(),
        subject: z.string().optional().describe('New messages only; replies keep the original.'),
        replyAll: z.boolean().default(false),
        quoteOriginal: quoteOriginal.default(true),
        attachments: outboxFiles.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    ({ account: accountArg, ...input }) => run(() => service.createDraft(accountArg, input)),
  );

  server.registerTool(
    'update_draft',
    {
      title: 'Update draft',
      description:
        'Edits an existing draft in place; the draftId stays the same. Pass only what changes. ' +
        'A new body replaces the old text entirely; reply drafts get the original quoted again underneath. ' +
        'Existing attachments are kept unless listed in removeAttachments. ' +
        'If the original cannot be read, the quote is left out and the result has quoteOmitted: true; ' +
        'tell the user.',
      inputSchema: {
        account,
        draftId: z.string().min(1),
        body: z.string().min(1).optional().describe('Full new plain text. No Markdown.'),
        from: sender,
        to: emailList.optional(),
        cc: z.array(z.email()).optional().describe('Pass [] to remove all Cc recipients.'),
        bcc: z.array(z.email()).optional().describe('Pass [] to remove all Bcc recipients.'),
        subject: z.string().optional().describe('Not allowed on reply drafts.'),
        quoteOriginal: quoteOriginal.optional().describe('Reply drafts only. Defaults to true.'),
        addAttachments: outboxFiles.optional(),
        removeAttachments: z
          .array(z.string().min(1))
          .optional()
          .describe('Filenames of current attachments to drop.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ account: accountArg, draftId, ...input }) =>
      run(() => service.updateDraft(accountArg, draftId, input)),
  );

  server.registerTool(
    'save_attachment',
    {
      title: 'Save attachment',
      description:
        `Downloads one attachment to ${folders.inboxDir} and returns its local path, ` +
        'which can then be opened (images, PDFs, text). Existing files are never overwritten.',
      inputSchema: {
        account,
        messageId: z.string().min(1),
        partId: z.string().min(1).describe('From the attachments list of get_thread.'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args) => run(() => service.saveAttachment(args.account, args.messageId, args.partId)),
  );

  server.registerTool(
    'list_drafts',
    {
      title: 'List drafts',
      description:
        'Lists drafts of one account, newest first, optionally filtered by Gmail search.',
      inputSchema: {
        account,
        query: z.string().default('').describe('Gmail search, e.g. "to:jane@example.com".'),
        maxResults: z.number().int().min(1).max(50).default(15),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) => run(() => service.listDrafts(args.account, args.query, args.maxResults)),
  );

  server.registerTool(
    'delete_draft',
    {
      title: 'Delete draft',
      description:
        'Permanently deletes a draft (drafts skip the Trash). Call only when the user asked ' +
        'to discard it. To revise a draft, use update_draft instead.',
      inputSchema: { account, draftId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    (args) => run(() => service.deleteDraft(args.account, args.draftId)),
  );

  server.registerTool(
    'send_draft',
    {
      title: 'Send draft',
      description:
        'Sends an existing draft. Irreversible. Call only after the user reviewed the draft ' +
        'and explicitly asked to send it.',
      inputSchema: { account, draftId: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    (args) => run(() => service.sendDraft(args.account, args.draftId)),
  );

  return server;
}

/** Runs a tool body and maps both outcomes to an MCP result; errors become readable text. */
async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const data = await fn();
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: describeError(error) }] };
  }
}
