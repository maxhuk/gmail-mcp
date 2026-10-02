import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TokenStore } from '../src/auth/tokenStore.js';

describe('TokenStore', () => {
  let dir: string;
  let store: TokenStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gmail-mcp-'));
    store = new TokenStore(join(dir, 'tokens'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('lists nothing before the first sign-in', async () => {
    expect(await store.listEmails()).toEqual([]);
  });

  it('round-trips credentials in a private file named after the account', async () => {
    await store.write('Owner@Example.com', { refresh_token: 'r1' });
    expect(await store.listEmails()).toEqual(['owner@example.com']);
    expect(await store.read('owner@example.com')).toEqual({ refresh_token: 'r1' });

    const mode = (await stat(join(dir, 'tokens', 'owner@example.com.json'))).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('rejects addresses that could escape the token folder', async () => {
    await expect(store.write('../evil@x.com', {})).rejects.toThrow(/not a valid email/);
  });

  it('explains how to fix a missing sign-in', async () => {
    await expect(store.read('nobody@x.com')).rejects.toThrow(/npm run login/);
  });
});
