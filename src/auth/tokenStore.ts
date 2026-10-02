import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Credentials } from 'google-auth-library';
import { UserFacingError } from '../errors.js';

const TOKEN_SUFFIX = '.json';
const SAFE_EMAIL = /^[^\s/\\@]+@[^\s/\\@]+$/;

export function normalizeEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!SAFE_EMAIL.test(normalized)) {
    throw new UserFacingError(`"${email}" is not a valid email address.`);
  }
  return normalized;
}

/**
 * Stores one OAuth credentials file per account, readable only by the current user.
 * The account list is simply the set of files, so signing in a new account needs no config edit.
 */
export class TokenStore {
  constructor(private readonly dir: string) {}

  async listEmails(): Promise<string[]> {
    try {
      const files = await readdir(this.dir);
      return files
        .filter((file) => file.endsWith(TOKEN_SUFFIX))
        .map((file) => file.slice(0, -TOKEN_SUFFIX.length))
        .sort();
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }
  }

  async read(email: string): Promise<Credentials> {
    try {
      return JSON.parse(await readFile(this.pathFor(email), 'utf8')) as Credentials;
    } catch (error) {
      if (isMissingFile(error)) {
        throw new UserFacingError(`No saved sign-in for ${email}. Run \`npm run login\`.`);
      }
      throw error;
    }
  }

  /** Writes atomically so a crash mid-write can't leave a corrupt token file. */
  async write(email: string, credentials: Credentials): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const target = this.pathFor(email);
    const temp = `${target}.${String(process.pid)}.tmp`;
    await writeFile(temp, JSON.stringify(credentials, null, 2), { mode: 0o600 });
    await rename(temp, target);
  }

  private pathFor(email: string): string {
    return join(this.dir, normalizeEmail(email) + TOKEN_SUFFIX);
  }
}

function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}
