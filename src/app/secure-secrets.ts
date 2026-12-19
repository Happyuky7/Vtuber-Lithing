import { invoke } from '@tauri-apps/api/core';

/**
 * The one place that reads and writes secrets: the Twitch sign-in tokens, the YouTube API key and
 * the OBS WebSocket password.
 *
 * On Windows and Linux they live in the system's credential store (src-tauri/src/secure_store.rs:
 * Windows Credential Manager, the Secret Service on Linux). Android, a browser build and a Linux
 * desktop without a Secret Service keep them in the web view's private localStorage, as before,
 * so nobody loses a login; Android's settings backup leaves those keys out (android/public-storage.ts).
 *
 * A copy found in localStorage is moved into the store the next time the secret is read, and is
 * deleted from localStorage only after the store confirmed the write.
 */

export type SecretName = 'twitch-auth' | 'youtube-api-key' | 'obs-websocket-password';
export type SecretLocation = 'system' | 'local';

/** Where each secret is kept when the system store cannot be used (and where older versions kept it). */
export const localSecretKeys: Record<SecretName, string> = {
  'twitch-auth': 'kyntrum-twitch-auth',
  'youtube-api-key': 'kyntrum-youtube-api-key',
  'obs-websocket-password': 'kyntrum-obs-websocket-password'
};

/** Before 1.2.0 the YouTube key was a field of the integrations config. */
const legacyYoutubeConfigKey = 'kyntrum-stream-integrations';
const legacyYoutubeField = 'youtubeApiKey';

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
let availability: Promise<boolean> | undefined;
let queue: Promise<unknown> = Promise.resolve();

/** Whether the system credential store works here (false on Android and in a browser). */
export function secureStoreAvailable(): Promise<boolean> {
  if (!inTauri) return Promise.resolve(false);
  return (availability ??= invoke<boolean>('secure_store_available').catch(() => false));
}

/** Where secrets written now end up. */
export async function secretLocation(): Promise<SecretLocation> {
  return await secureStoreAvailable() ? 'system' : 'local';
}

/** Store calls run one at a time, so a sign-out cannot overtake the save before it. */
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

export function readSecret(name: SecretName): Promise<string | undefined> {
  return serialized(async () => {
    const local = readLocal(name);
    if (!await secureStoreAvailable()) return local;
    try {
      const stored = await invoke<string | null>('secure_secret_get', { name });
      if (local === undefined) return stored ?? undefined;
      // A local copy is either from an older version or written while the store was unreachable:
      // either way it is the newest value. It is dropped only once the store holds it.
      await invoke('secure_secret_set', { name, value: local });
      removeLocal(name);
      return local;
    } catch {
      return local;
    }
  });
}

/** Saves the secret (an empty value deletes it) and says where it was kept. */
export function writeSecret(name: SecretName, value: string): Promise<SecretLocation> {
  if (!value) return deleteSecret(name).then(() => secretLocation());
  return serialized(async () => {
    if (await secureStoreAvailable()) {
      try {
        await invoke('secure_secret_set', { name, value });
        removeLocal(name);
        return 'system' as const;
      } catch { /* fall back to the private storage below */ }
    }
    writeLocal(name, value);
    return 'local' as const;
  });
}

export function deleteSecret(name: SecretName): Promise<void> {
  return serialized(async () => {
    removeLocal(name);
    if (await secureStoreAvailable()) await invoke('secure_secret_delete', { name }).catch(() => undefined);
  });
}

/**
 * Moves a YouTube key saved inside the integrations config (before 1.2.0) to its own key, so the
 * config can be saved without it. Synchronous and local only: call it before reading the config.
 */
export function adoptLegacySecrets(): void {
  try {
    const raw = localStorage.getItem(legacyYoutubeConfigKey);
    if (!raw) return;
    const config = JSON.parse(raw) as Record<string, unknown> | null;
    if (!config || typeof config !== 'object' || !(legacyYoutubeField in config)) return;
    const value = config[legacyYoutubeField];
    if (typeof value === 'string' && value && !localStorage.getItem(localSecretKeys['youtube-api-key'])) {
      localStorage.setItem(localSecretKeys['youtube-api-key'], value);
    }
    delete config[legacyYoutubeField];
    localStorage.setItem(legacyYoutubeConfigKey, JSON.stringify(config));
  } catch { /* a damaged config keeps whatever it has */ }
}

function readLocal(name: SecretName): string | undefined {
  try { return localStorage.getItem(localSecretKeys[name]) || undefined; } catch { return undefined; }
}

function writeLocal(name: SecretName, value: string): void {
  localStorage.setItem(localSecretKeys[name], value);
}

function removeLocal(name: SecretName): void {
  try { localStorage.removeItem(localSecretKeys[name]); } catch { /* nothing to remove */ }
}
