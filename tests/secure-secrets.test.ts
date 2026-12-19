import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installMemoryStorage, repoFile } from './helpers';

/**
 * secure-secrets.ts talks to the OS credential store only through Tauri's invoke. Here invoke is a
 * mock backed by a Map, so no test can reach the real store (Windows Credential Manager, Secret Service).
 */
const fakeStore = new Map<string, string>();
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

type Secrets = typeof import('../src/app/secure-secrets');
const names = ['twitch-auth', 'youtube-api-key', 'obs-websocket-password'] as const;

let storage: Map<string, string>;
let failSet = false;

/** A fresh copy of the module: it decides at import time whether it runs inside Tauri. */
async function load(inTauri: boolean, storeAvailable = true): Promise<Secrets> {
  vi.resetModules();
  vi.stubGlobal('window', inTauri ? { __TAURI_INTERNALS__: {} } : {});
  invoke.mockImplementation(async (command: string, args?: { name: string; value?: string }) => {
    switch (command) {
      case 'secure_store_available': return storeAvailable;
      case 'secure_secret_get': return fakeStore.get(args!.name) ?? null;
      case 'secure_secret_set':
        if (failSet) throw new Error('store locked');
        fakeStore.set(args!.name, args!.value!);
        return undefined;
      case 'secure_secret_delete': fakeStore.delete(args!.name); return undefined;
      default: throw new Error(`unexpected command ${command}`);
    }
  });
  return import('../src/app/secure-secrets');
}

beforeEach(() => {
  storage = installMemoryStorage();
  fakeStore.clear();
  invoke.mockReset();
  failSet = false;
});

describe('secret names', () => {
  it('the TS names are exactly the Rust allow-list (secure_store.rs ALLOWED)', async () => {
    const { localSecretKeys } = await load(false);
    const rust = repoFile('src-tauri/src/secure_store.rs');
    const allowed = JSON.parse(`[${rust.match(/const ALLOWED: \[&str; \d+\] = \[([^\]]*)\]/)![1]}]`) as string[];
    expect(Object.keys(localSecretKeys).sort()).toEqual([...allowed].sort());
    expect([...names].sort()).toEqual([...allowed].sort());
  });

  it('each name has its own local key, the ones older versions used', async () => {
    const { localSecretKeys } = await load(false);
    expect(localSecretKeys).toEqual({ 'twitch-auth': 'kyntrum-twitch-auth', 'youtube-api-key': 'kyntrum-youtube-api-key', 'obs-websocket-password': 'kyntrum-obs-websocket-password' });
    expect(new Set(Object.values(localSecretKeys)).size).toBe(names.length);
  });
});

describe('without a system store (browser, Android)', () => {
  it('reads, writes and deletes the private local copy, never calling the store', async () => {
    const secrets = await load(false);
    expect(await secrets.secretLocation()).toBe('local');
    expect(await secrets.writeSecret('obs-websocket-password', 'pw')).toBe('local');
    expect(storage.get('kyntrum-obs-websocket-password')).toBe('pw');
    expect(await secrets.readSecret('obs-websocket-password')).toBe('pw');
    // An empty value deletes it.
    expect(await secrets.writeSecret('obs-websocket-password', '')).toBe('local');
    expect(storage.has('kyntrum-obs-websocket-password')).toBe(false);
    expect(await secrets.readSecret('obs-websocket-password')).toBeUndefined();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('with a system store (desktop app)', () => {
  it('writes go to the store and leave no local copy', async () => {
    const secrets = await load(true);
    storage.set('kyntrum-twitch-auth', 'old');
    expect(await secrets.writeSecret('twitch-auth', 'token')).toBe('system');
    expect(fakeStore.get('twitch-auth')).toBe('token');
    expect(storage.has('kyntrum-twitch-auth')).toBe(false);
    expect(await secrets.readSecret('twitch-auth')).toBe('token');
  });

  it('a login saved by an older version moves into the store when first read', async () => {
    const secrets = await load(true);
    storage.set('kyntrum-youtube-api-key', 'legacy-key');
    expect(await secrets.readSecret('youtube-api-key')).toBe('legacy-key');
    expect(fakeStore.get('youtube-api-key')).toBe('legacy-key');
    expect(storage.has('kyntrum-youtube-api-key')).toBe(false);
  });

  it('the local copy is deleted only once the store has it', async () => {
    const secrets = await load(true);
    storage.set('kyntrum-youtube-api-key', 'legacy-key');
    failSet = true;
    expect(await secrets.readSecret('youtube-api-key')).toBe('legacy-key');
    expect(storage.get('kyntrum-youtube-api-key')).toBe('legacy-key');
    // A write that fails falls back to the private storage, so no login is lost.
    expect(await secrets.writeSecret('twitch-auth', 'token')).toBe('local');
    expect(storage.get('kyntrum-twitch-auth')).toBe('token');
  });

  it('a store that says it is unavailable (Linux without a Secret Service) keeps secrets local', async () => {
    const secrets = await load(true, false);
    expect(await secrets.writeSecret('twitch-auth', 'token')).toBe('local');
    expect(fakeStore.size).toBe(0);
  });

  it('delete removes both copies', async () => {
    const secrets = await load(true);
    await secrets.writeSecret('obs-websocket-password', 'pw');
    storage.set('kyntrum-obs-websocket-password', 'stale');
    await secrets.deleteSecret('obs-websocket-password');
    expect(fakeStore.has('obs-websocket-password')).toBe(false);
    expect(storage.has('kyntrum-obs-websocket-password')).toBe(false);
  });

  it('calls run in order: a sign-out cannot overtake the save before it', async () => {
    const secrets = await load(true);
    const save = secrets.writeSecret('twitch-auth', 'token');
    const signOut = secrets.deleteSecret('twitch-auth');
    await Promise.all([save, signOut]);
    expect(fakeStore.has('twitch-auth')).toBe(false);
  });

  it('only allowed names are ever sent to the store', async () => {
    const secrets = await load(true);
    for (const name of names) await secrets.writeSecret(name, 'v');
    const sent = invoke.mock.calls.filter(([command]) => command !== 'secure_store_available').map(([, args]) => (args as { name: string }).name);
    expect(sent.every((name) => (names as readonly string[]).includes(name))).toBe(true);
  });
});

describe('YouTube key inside the integrations config (before 1.2.0)', () => {
  it('moves to its own key and leaves the rest of the config', async () => {
    const secrets = await load(false);
    storage.set('kyntrum-stream-integrations', JSON.stringify({ youtubeApiKey: 'yt-key', rules: [1] }));
    secrets.adoptLegacySecrets();
    expect(storage.get('kyntrum-youtube-api-key')).toBe('yt-key');
    expect(JSON.parse(storage.get('kyntrum-stream-integrations')!)).toEqual({ rules: [1] });
  });

  it('a key already in its own place wins; an empty one is just removed from the config', async () => {
    const secrets = await load(false);
    storage.set('kyntrum-youtube-api-key', 'newer');
    storage.set('kyntrum-stream-integrations', JSON.stringify({ youtubeApiKey: 'older' }));
    secrets.adoptLegacySecrets();
    expect(storage.get('kyntrum-youtube-api-key')).toBe('newer');
    expect(JSON.parse(storage.get('kyntrum-stream-integrations')!)).toEqual({});
    storage.set('kyntrum-stream-integrations', JSON.stringify({ youtubeApiKey: '' }));
    storage.delete('kyntrum-youtube-api-key');
    secrets.adoptLegacySecrets();
    expect(storage.has('kyntrum-youtube-api-key')).toBe(false);
  });

  it('a missing or damaged config is left alone', async () => {
    const secrets = await load(false);
    expect(() => secrets.adoptLegacySecrets()).not.toThrow();
    storage.set('kyntrum-stream-integrations', '{oops');
    secrets.adoptLegacySecrets();
    expect(storage.get('kyntrum-stream-integrations')).toBe('{oops');
    storage.set('kyntrum-stream-integrations', JSON.stringify({ rules: [] }));
    secrets.adoptLegacySecrets();
    expect(storage.get('kyntrum-stream-integrations')).toBe(JSON.stringify({ rules: [] }));
  });
});
