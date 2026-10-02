import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Read access plus drafting and sending.
 * Deliberately excludes `gmail.modify`: the server can't delete mail or change labels.
 */
export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
];

export interface Paths {
  /** Root folder for secrets and tokens. Lives outside the repo on purpose. */
  readonly home: string;
  /** The OAuth "Desktop app" client JSON downloaded from Google Cloud. */
  readonly clientSecret: string;
  /** One `<email>.json` refresh-token file per signed-in account. */
  readonly tokensDir: string;
  /** Optional user settings, see `settings.ts`. */
  readonly settingsFile: string;
}

export function resolvePaths(env: NodeJS.ProcessEnv = process.env): Paths {
  const home = env.GMAIL_MCP_HOME ?? join(homedir(), '.config', 'gmail-mcp');
  return {
    home,
    clientSecret: join(home, 'client_secret.json'),
    tokensDir: join(home, 'tokens'),
    settingsFile: join(home, 'config.json'),
  };
}
