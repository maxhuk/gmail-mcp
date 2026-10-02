import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveToInbox } from '../src/attachments/inbox.js';
import { tempDir } from './helpers.js';

describe('saveToInbox', () => {
  let inbox: string;
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    ({ dir: inbox, cleanup } = await tempDir());
  });

  afterEach(() => cleanup());

  it('saves under account and message id, privately, and never overwrites', async () => {
    const first = await saveToInbox(inbox, 'a@b.com', 'abc123', 'photo.png', Buffer.from('one'));
    expect(first).toEqual({
      path: join(inbox, 'a@b.com', 'abc123', 'photo.png'),
      sizeBytes: 3,
      alreadySaved: false,
    });
    expect((await stat(first.path)).mode & 0o777).toBe(0o600);

    const second = await saveToInbox(inbox, 'a@b.com', 'abc123', 'photo.png', Buffer.from('two!'));
    expect(second).toMatchObject({ alreadySaved: true, sizeBytes: 3 });
    expect(await readFile(first.path, 'utf8')).toBe('one');
  });

  it('cleans the file name and rejects odd message ids', async () => {
    const saved = await saveToInbox(inbox, 'a@b.com', 'abc', '../../evil.sh', Buffer.from(''));
    expect(saved.path).toBe(join(inbox, 'a@b.com', 'abc', 'evil.sh'));
    await expect(saveToInbox(inbox, 'a@b.com', '../x', 'f', Buffer.from(''))).rejects.toThrow(
      /not a valid Gmail message id/,
    );
  });
});
