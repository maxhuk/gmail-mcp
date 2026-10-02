import { OAuth2Client, type Credentials } from 'google-auth-library';
import type { ClientSecret } from './clientSecret.js';
import type { TokenStore } from './tokenStore.js';

export function createOAuthClient(secret: ClientSecret, redirectUri?: string): OAuth2Client {
  return new OAuth2Client({
    clientId: secret.clientId,
    clientSecret: secret.clientSecret,
    ...(redirectUri === undefined ? {} : { redirectUri }),
  });
}

/**
 * Returns a client signed in as `email`. Access tokens refresh automatically;
 * refreshed credentials are written back so the next process start reuses them.
 */
export async function createAuthorizedClient(
  secret: ClientSecret,
  store: TokenStore,
  email: string,
): Promise<OAuth2Client> {
  const client = createOAuthClient(secret);
  let current: Credentials = await store.read(email);
  client.setCredentials(current);

  client.on('tokens', (fresh: Credentials) => {
    // Google omits refresh_token on refresh responses, so merge rather than replace.
    current = { ...current, ...fresh };
    store.write(email, current).catch((error: unknown) => {
      console.error(`gmail-mcp: failed to persist refreshed token for ${email}:`, error);
    });
  });

  return client;
}
