import { readFileSync } from 'node:fs';
import { vi } from 'vitest';

/** An in-memory localStorage installed on globalThis for one test file (vitest's unstubGlobals removes it). */
export function installMemoryStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() { return store.size; }
  });
  return store;
}

/** A file of the repository, read relative to its root. */
export function repoFile(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
}

export function repoJson<T = unknown>(path: string): T {
  return JSON.parse(repoFile(path)) as T;
}
