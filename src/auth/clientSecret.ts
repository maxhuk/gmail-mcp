import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { UserFacingError } from '../errors.js';

const InstalledClientSchema = z.object({
  installed: z.object({
    client_id: z.string().min(1),
    client_secret: z.string().min(1),
  }),
});

export interface ClientSecret {
  readonly clientId: string;
  readonly clientSecret: string;
}

/** Loads the "Desktop app" OAuth client JSON downloaded from Google Cloud Console. */
export async function loadClientSecret(path: string): Promise<ClientSecret> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    throw new UserFacingError(
      `OAuth client file not found at ${path}. Download the Desktop app client JSON from Google Cloud and save it there.`,
    );
  }

  const parsed = InstalledClientSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new UserFacingError(
      `${path} is not a Desktop app OAuth client (expected an "installed" section). Create the client with type "Desktop app".`,
    );
  }

  return {
    clientId: parsed.data.installed.client_id,
    clientSecret: parsed.data.installed.client_secret,
  };
}
