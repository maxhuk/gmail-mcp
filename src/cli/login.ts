#!/usr/bin/env node
/**
 * Signs in one Google account and saves its refresh token.
 * Usage: npm run login [-- someone@example.com]   (the address only pre-selects the account)
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gmail } from '@googleapis/gmail';
import { CodeChallengeMethod } from 'google-auth-library';
import { loadClientSecret } from '../auth/clientSecret.js';
import { createOAuthClient } from '../auth/oauth.js';
import { TokenStore } from '../auth/tokenStore.js';
import { GMAIL_SCOPES, resolvePaths } from '../config.js';
import { describeError } from '../errors.js';

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

async function main(): Promise<void> {
  const loginHint = process.argv[2];
  const paths = resolvePaths();
  const secret = await loadClientSecret(paths.clientSecret);
  const store = new TokenStore(paths.tokensDir);

  // Desktop OAuth clients accept any loopback port, so let the OS pick a free one.
  const server = await listenOnLoopback();
  const redirectUri = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const client = createOAuthClient(secret, redirectUri);

  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  const state = randomBytes(16).toString('hex');
  const authUrl = client.generateAuthUrl({
    access_type: 'offline',
    // "consent" guarantees a refresh token even if this account signed in before.
    prompt: 'consent select_account',
    scope: GMAIL_SCOPES,
    state,
    ...(codeChallenge
      ? { code_challenge: codeChallenge, code_challenge_method: CodeChallengeMethod.S256 }
      : {}),
    ...(loginHint ? { login_hint: loginHint } : {}),
  });

  console.log(`Opening your browser to sign in. If it doesn't open, visit:\n\n${authUrl}\n`);
  openInBrowser(authUrl);

  const code = await waitForAuthorizationCode(server, state);
  const { tokens } = await client.getToken({ code, codeVerifier });
  if (!tokens.refresh_token) {
    throw new Error(
      'Google returned no refresh token. Remove the app at myaccount.google.com/permissions and retry.',
    );
  }

  client.setCredentials(tokens);
  const { data: profile } = await gmail({ version: 'v1', auth: client }).users.getProfile({
    userId: 'me',
  });
  if (!profile.emailAddress) throw new Error('Could not read the signed-in address.');

  await store.write(profile.emailAddress, tokens);
  console.log(`Signed in as ${profile.emailAddress}. Token saved in ${paths.tokensDir}.`);
}

function listenOnLoopback(): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve(server);
    });
  });
}

function waitForAuthorizationCode(server: Server, expectedState: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const finish = (outcome: () => void): void => {
      clearTimeout(timer);
      server.close();
      outcome();
    };
    const timer = setTimeout(() => {
      finish(() => {
        reject(new Error('Timed out waiting for the browser sign-in.'));
      });
    }, LOGIN_TIMEOUT_MS);

    server.on('request', (request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/') {
        response.writeHead(404).end();
        return;
      }

      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      const ok = !error && code !== null && url.searchParams.get('state') === expectedState;

      response
        .writeHead(ok ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end(ok ? 'Signed in. You can close this tab.' : 'Sign-in failed. Check the terminal.');

      finish(() => {
        if (ok) resolve(code);
        else reject(new Error(error ? `Google returned: ${error}` : 'Invalid sign-in response.'));
      });
    });
  });
}

function openInBrowser(url: string): void {
  const command =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  spawn(command, [url], { stdio: 'ignore', detached: true })
    .on('error', () => {
      // The URL is already printed; a missing opener isn't fatal.
    })
    .unref();
}

main().catch((error: unknown) => {
  console.error(`Login failed: ${describeError(error)}`);
  process.exit(1);
});
