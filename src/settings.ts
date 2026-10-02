import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { UserFacingError } from './errors.js';

export interface Settings {
  /** Where downloaded attachments are saved: `<inboxDir>/<account>/<messageId>/<file>`. */
  readonly inboxDir: string;
  /** The only folder files may be attached from. Guards against leaking other local files. */
  readonly outboxDir: string;
}

const SettingsFileSchema = z
  .object({
    inboxDir: z.string().min(1).optional(),
    outboxDir: z.string().min(1).optional(),
  })
  .strict();

export function defaultSettings(home: string = homedir()): Settings {
  return {
    inboxDir: join(home, 'gmail-mcp', 'inbox'),
    outboxDir: join(home, 'gmail-mcp', 'outbox'),
  };
}

/** Reads the optional settings file; any missing value falls back to the default. */
export async function loadSettings(file: string): Promise<Settings> {
  const defaults = defaultSettings();

  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaults;
    throw error;
  }

  const parsed = SettingsFileSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new UserFacingError(
      `${file} is invalid: ${z.prettifyError(parsed.error)}. Allowed keys: inboxDir, outboxDir.`,
    );
  }

  return {
    inboxDir: resolveDir(parsed.data.inboxDir, defaults.inboxDir, 'inboxDir'),
    outboxDir: resolveDir(parsed.data.outboxDir, defaults.outboxDir, 'outboxDir'),
  };
}

/** Creates both folders, readable only by the current user. */
export async function ensureFolders(settings: Settings): Promise<void> {
  await mkdir(settings.inboxDir, { recursive: true, mode: 0o700 });
  await mkdir(settings.outboxDir, { recursive: true, mode: 0o700 });
}

export function expandHome(path: string, home: string = homedir()): string {
  if (path === '~') return home;
  return path.startsWith('~/') ? join(home, path.slice(2)) : path;
}

function resolveDir(value: string | undefined, fallback: string, key: string): string {
  if (value === undefined) return fallback;
  const expanded = expandHome(value);
  if (!isAbsolute(expanded)) {
    throw new UserFacingError(
      `"${key}" must be an absolute path or start with ~/ (got "${value}").`,
    );
  }
  return expanded;
}
