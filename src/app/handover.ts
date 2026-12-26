import { invoke } from '@tauri-apps/api/core';
import { APP_VERSION } from './version';

/**
 * Keeps `handover.json` up to date: settings, "Your avatars" and PNGTuber rigs for the native app
 * that will replace this one, which offers to bring them over (native/docs/HANDOVER.md on its
 * branch). On Linux it is the only way it has to read them.
 *
 * Desktop only. The backend decides where the file goes (src-tauri/src/handover.rs). Nothing
 * waits for it, and a failure only leaves the file as it was.
 */

/** Written this long after the start, once the page is idle, and looked at again this often. */
const intervalMs = 15_000;
/** A write that keeps failing (a full disk) is left alone until the data changes. */
const maxAttempts = 3;

const settingsKey = 'vtuber-lite-settings';
const profilesKey = 'vtuber-lite-avatar-profiles';
export const PNG_RIG_PREFIX = 'vtuber-lite-pngtuber:';
/**
 * The localStorage keys the native app reads (KEYS in handover.rs has the same list). Only these
 * are written: the rest of the storage can hold tokens (secure-secrets.ts, plugins' own data).
 */
export const HANDOVER_KEYS: readonly string[] = [
  settingsKey,
  'vtuber-lite-settings-version',
  'vtuber-lite-application-settings',
  profilesKey,
  'vtuber-lite-avatar-profiles-version',
  'kyntrum-obs-websocket',
  'vtuber-lite-extensions',
  'kyntrum-throwable-library',
  'kyntrum-collision-limit',
  'kyntrum-stream-integrations'
];

/** Fields left out wherever they are: `vtubeStudioToken`, and `youtubeApiKey` from before 1.2.0. */
const secretField = /token|passw|secret|api[-_]?key|credential|oauth/i;

type Items = Record<string, string>;

/** The stored texts the file is made from, as they are. */
export function handoverItems(storage: Pick<Storage, 'length' | 'key' | 'getItem'>): Items {
  const items: Items = {};
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key === null || !(HANDOVER_KEYS.includes(key) || key.startsWith(PNG_RIG_PREFIX))) continue;
    const value = storage.getItem(key);
    if (value !== null) items[key] = value;
  }
  return items;
}

/** The text without secret fields; undefined when it is not JSON, so nobody could tell what is in it. */
export function withoutSecrets(text: string): string | undefined {
  try {
    let found = false;
    const parsed: unknown = JSON.parse(text, (key, value: unknown) => {
      if (!secretField.test(key)) return value;
      found = true;
      return undefined;
    });
    return found ? JSON.stringify(parsed) : text;
  } catch { return undefined; }
}

export function handoverDocument(items: Items, info: { appVersion: string; createdAt: string; libraryDir?: string }): string {
  const entries = Object.entries(items)
    .map(([key, text]) => [key, withoutSecrets(text)] as const)
    .filter((entry): entry is readonly [string, string] => entry[1] !== undefined)
    .sort(([a], [b]) => a < b ? -1 : 1);
  return JSON.stringify({
    app: 'Vtuber-Lithing',
    kind: 'handover',
    version: 1,
    appVersion: info.appVersion,
    createdAt: info.createdAt,
    ...(info.libraryDir ? { libraryDir: info.libraryDir } : {}),
    localStorage: Object.fromEntries(entries)
  }, null, 2);
}

function sameItems(a: Items, b: Items | undefined): boolean {
  if (!b) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** Writes the file when the stored data changed since the last time. Never throws. */
export class HandoverWriter {
  private written?: Items;
  private failed?: { items: Items; attempts: number };
  private busy = false;

  async update(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const items = handoverItems(localStorage);
      // Nothing saved yet (a new install, or storage that was just cleared): an earlier file is worth more.
      if (!(settingsKey in items) && !(profilesKey in items)) return;
      if (sameItems(items, this.written)) return;
      const attempts = this.failed && sameItems(items, this.failed.items) ? this.failed.attempts : 0;
      if (attempts >= maxAttempts) return;
      this.failed = { items, attempts: attempts + 1 };
      const libraryDir = await invoke<string>('library_root').catch(() => undefined);
      await invoke('write_handover', { json: handoverDocument(items, { appVersion: APP_VERSION, createdAt: new Date().toISOString(), libraryDir }) });
      this.written = items;
      this.failed = undefined;
    } catch (error) {
      console.warn('[handover] not written', error);
    } finally { this.busy = false; }
  }
}

/**
 * Once per start and after a save, at most every 15 seconds. Every setting lives in localStorage,
 * so comparing it avoids touching each place that saves.
 */
export function startHandover(): void {
  if (!('__TAURI_INTERNALS__' in window)) return;
  const writer = new HandoverWriter();
  const update = () => {
    // Between frames: reading and comparing must not cost the avatar one.
    if ('requestIdleCallback' in window) window.requestIdleCallback(() => void writer.update(), { timeout: 5000 });
    else void writer.update();
  };
  globalThis.setInterval(update, intervalMs);
}
