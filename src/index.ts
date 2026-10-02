#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadClientSecret } from './auth/clientSecret.js';
import { TokenStore } from './auth/tokenStore.js';
import { resolvePaths } from './config.js';
import { describeError } from './errors.js';
import { TokenStoreClientProvider } from './gmail/accounts.js';
import { GmailService } from './gmail/service.js';
import { createServer } from './server.js';
import { ensureFolders, loadSettings } from './settings.js';

// stdout carries the MCP protocol; all logging must go to stderr.
async function main(): Promise<void> {
  const paths = resolvePaths();
  const secret = await loadClientSecret(paths.clientSecret);
  const settings = await loadSettings(paths.settingsFile);
  await ensureFolders(settings);

  const clients = new TokenStoreClientProvider(secret, new TokenStore(paths.tokensDir));
  const server = createServer(new GmailService(clients, settings), settings);
  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  console.error(`gmail-mcp: ${describeError(error)}`);
  process.exit(1);
});
