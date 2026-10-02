import { gmail, type gmail_v1 } from '@googleapis/gmail';
import type { ClientSecret } from '../auth/clientSecret.js';
import { createAuthorizedClient } from '../auth/oauth.js';
import { normalizeEmail, type TokenStore } from '../auth/tokenStore.js';

/** Where the service gets an API client for each signed-in account. */
export interface GmailClientProvider {
  listEmails(): Promise<string[]>;
  clientFor(email: string): Promise<gmail_v1.Gmail>;
}

/** Builds one authorized Gmail client per account on first use and reuses it afterwards. */
export class TokenStoreClientProvider implements GmailClientProvider {
  private readonly clients = new Map<string, Promise<gmail_v1.Gmail>>();

  constructor(
    private readonly secret: ClientSecret,
    private readonly store: TokenStore,
  ) {}

  listEmails(): Promise<string[]> {
    return this.store.listEmails();
  }

  clientFor(email: string): Promise<gmail_v1.Gmail> {
    const key = normalizeEmail(email);
    let client = this.clients.get(key);
    if (!client) {
      client = createAuthorizedClient(this.secret, this.store, key).then((auth) =>
        gmail({ version: 'v1', auth }),
      );
      // Don't cache failures: a later `npm run login` should fix them without a restart.
      client.catch(() => this.clients.delete(key));
      this.clients.set(key, client);
    }
    return client;
  }
}
