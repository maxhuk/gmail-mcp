import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { UserFacingError } from '../errors.js';
import type { OutgoingAttachment } from '../gmail/mime.js';
import { guessMimeType, sanitizeFilename } from './filenames.js';

/**
 * Reads files to attach, refusing anything outside the outbox folder.
 * Symlinks are resolved first, so a link inside the outbox can't point elsewhere.
 */
export async function readOutboxFiles(
  outboxDir: string,
  paths: readonly string[],
): Promise<OutgoingAttachment[]> {
  if (paths.length === 0) return [];
  const root = await realpath(outboxDir);
  return Promise.all(paths.map((path) => readOutboxFile(root, outboxDir, path)));
}

async function readOutboxFile(
  root: string,
  outboxDir: string,
  path: string,
): Promise<OutgoingAttachment> {
  const outsideError = new UserFacingError(
    `"${path}" is outside the outbox folder. Only files in ${outboxDir} can be attached.`,
  );

  // Reject obvious escapes before touching the file system, then re-check after
  // resolving symlinks. Both the configured and the resolved folder path are accepted.
  const requested = resolve(root, path);
  if (!isInside(root, requested) && !isInside(resolve(outboxDir), requested)) throw outsideError;

  let real: string;
  try {
    real = await realpath(requested);
  } catch {
    throw new UserFacingError(`"${path}" was not found in the outbox folder ${outboxDir}.`);
  }
  if (!isInside(root, real)) throw outsideError;
  if (!(await stat(real)).isFile()) {
    throw new UserFacingError(`"${path}" is not a file.`);
  }

  const filename = sanitizeFilename(real);
  return { filename, mimeType: guessMimeType(filename), content: await readFile(real) };
}

/** True when `child` is strictly inside `parent` (the folder itself doesn't count). */
function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== '' && !path.startsWith('..') && !isAbsolute(path);
}
