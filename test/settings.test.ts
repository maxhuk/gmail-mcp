import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultSettings, loadSettings } from '../src/settings.js';
import { tempDir } from './helpers.js';

describe('loadSettings', () => {
  let dir: string;
  let cleanup: () => Promise<void>;

  beforeEach(async () => {
    ({ dir, cleanup } = await tempDir());
  });

  afterEach(() => cleanup());

  it('uses ~/gmail-mcp/inbox and ~/gmail-mcp/outbox without a settings file', async () => {
    expect(await loadSettings(join(dir, 'missing.json'))).toEqual({
      inboxDir: join(homedir(), 'gmail-mcp', 'inbox'),
      outboxDir: join(homedir(), 'gmail-mcp', 'outbox'),
    });
  });

  it('expands ~ and keeps defaults for missing keys', async () => {
    const file = join(dir, 'config.json');
    await writeFile(file, JSON.stringify({ outboxDir: '~/Mail/out' }));
    expect(await loadSettings(file)).toEqual({
      inboxDir: defaultSettings().inboxDir,
      outboxDir: join(homedir(), 'Mail', 'out'),
    });
  });

  it('rejects unknown keys and relative paths', async () => {
    const file = join(dir, 'config.json');
    await writeFile(file, JSON.stringify({ inbox: '/tmp' }));
    await expect(loadSettings(file)).rejects.toThrow(/Allowed keys/);

    await writeFile(file, JSON.stringify({ inboxDir: 'relative/path' }));
    await expect(loadSettings(file)).rejects.toThrow(/absolute path/);
  });
});
