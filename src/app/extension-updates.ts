import { invoke } from '@tauri-apps/api/core';
import type { ExtensionManifest } from './extensions';
import { compareVersions } from './update-checker';

/** A newer version of an installed extension, as listed on the website. */
export interface ExtensionUpdate {
  version: string;
  /** Where the user downloads it (GitHub, Booth…). */
  url: string;
}

interface CatalogEntry {
  id?: unknown;
  version?: unknown;
  url?: unknown;
}

/**
 * Reads the website's extensions.json (fetched by the backend, see
 * extension_net.rs) and returns, by extension id, the installed extensions
 * whose listed version is newer. Bundled modules are skipped: they update
 * with the application.
 */
export async function checkExtensionUpdates(installed: ExtensionManifest[]): Promise<Map<string, ExtensionUpdate>> {
  const updates = new Map<string, ExtensionUpdate>();
  const candidates = installed.filter((extension) => !extension.bundled);
  if (!candidates.length) return updates;
  const catalog = JSON.parse(await invoke<string>('extension_catalog')) as { extensions?: CatalogEntry[] };
  for (const entry of catalog.extensions ?? []) {
    if (typeof entry.id !== 'string' || typeof entry.version !== 'string' || typeof entry.url !== 'string') continue;
    if (!/^https:\/\//i.test(entry.url)) continue;
    const local = candidates.find((extension) => extension.id === entry.id);
    if (local && compareVersions(entry.version, local.version) > 0) updates.set(entry.id, { version: entry.version, url: entry.url });
  }
  return updates;
}
