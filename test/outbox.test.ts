import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readOutboxFiles } from '../src/attachments/outbox.js';
import { tempDir } from './helpers.js';

describe('readOutboxFiles', () => {
  let root: string;
  let outbox: string;
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    ({ dir: root, cleanup } = await tempDir());
    outbox = join(root, 'outbox');
    await mkdir(join(outbox, 'nested'), { recursive: true });
    await writeFile(join(outbox, 'guide.pdf'), '%PDF');
    await writeFile(join(outbox, 'nested', 'notes.txt'), 'hi');
    await writeFile(join(root, 'secret.txt'), 'do not leak');
  });

  afterEach(() => cleanup());

  it('reads files by name or by absolute path inside the outbox', async () => {
    const files = await readOutboxFiles(outbox, ['guide.pdf', join(outbox, 'nested', 'notes.txt')]);
    expect(files.map((file) => [file.filename, file.mimeType, file.content.toString()])).toEqual([
      ['guide.pdf', 'application/pdf', '%PDF'],
      ['notes.txt', 'text/plain', 'hi'],
    ]);
  });

  it('refuses paths that leave the outbox, whether or not the target exists', async () => {
    await expect(readOutboxFiles(outbox, ['../secret.txt'])).rejects.toThrow(/outside the outbox/);
    await expect(readOutboxFiles(outbox, ['../../no/such/file'])).rejects.toThrow(
      /outside the outbox/,
    );
    await expect(readOutboxFiles(outbox, [join(root, 'secret.txt')])).rejects.toThrow(
      /outside the outbox/,
    );
  });

  it('refuses symlinks that point outside the outbox', async () => {
    await symlink(join(root, 'secret.txt'), join(outbox, 'link.txt'));
    await expect(readOutboxFiles(outbox, ['link.txt'])).rejects.toThrow(/outside the outbox/);
  });

  it('reports missing files and folders', async () => {
    await expect(readOutboxFiles(outbox, ['nope.pdf'])).rejects.toThrow(/not found/);
    await expect(readOutboxFiles(outbox, ['nested'])).rejects.toThrow(/not a file/);
    await expect(readOutboxFiles(outbox, ['.'])).rejects.toThrow(/outside the outbox/);
  });
});
