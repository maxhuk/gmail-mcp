import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UserFacingError } from '../errors.js';
import { sanitizeFilename } from './filenames.js';

export interface SavedAttachment {
  readonly path: string;
  readonly sizeBytes: number;
  /** True when the file was already downloaded earlier; it is never overwritten. */
  readonly alreadySaved: boolean;
}

const GMAIL_ID = /^[A-Za-z0-9_-]+$/;

/** Saves to `<inboxDir>/<account>/<messageId>/<filename>`, readable only by the current user. */
export async function saveToInbox(
  inboxDir: string,
  account: string,
  messageId: string,
  filename: string,
  content: Buffer,
): Promise<SavedAttachment> {
  if (!GMAIL_ID.test(messageId)) {
    throw new UserFacingError(`"${messageId}" is not a valid Gmail message id.`);
  }

  const folder = join(inboxDir, account, messageId);
  const path = join(folder, sanitizeFilename(filename));
  await mkdir(folder, { recursive: true, mode: 0o700 });

  try {
    // "wx" fails if the file exists, so an existing download is never replaced.
    await writeFile(path, content, { flag: 'wx', mode: 0o600 });
    return { path, sizeBytes: content.length, alreadySaved: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return { path, sizeBytes: (await stat(path)).size, alreadySaved: true };
  }
}
