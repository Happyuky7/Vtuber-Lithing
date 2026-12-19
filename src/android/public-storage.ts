import { invoke } from '@tauri-apps/api/core';
import { localSecretKeys } from '../app/secure-secrets';

/**
 * User-visible storage on Android (see src-tauri/src/public_storage.rs).
 *
 * - `Documents/Vtuber-Lithing`: avatars, sprites, profiles and a settings backup.
 * - `Documents/Vtuber-Lithing/Recordings`: scene recordings.
 * - `Documents/Vtuber-Lithing/Extensions`: installed extensions (written by Rust, not mirrored).
 *
 * The WebView copies (localStorage, IndexedDB) stay the source of truth; the public folder is a
 * mirror the owner can browse, copy to a PC or restore from after reinstalling. On desktop every
 * call resolves to undefined and nothing is written.
 */

export type PublicArea = 'data' | 'recordings';
export interface PublicPaths { dataDir: string; recordingsDir: string; }

const chunkBytes = 768 * 1024;
const backupFile = 'backup.json';
const backupIntervalMs = 15_000;
/** Secrets never leave the private WebView storage (app/secure-secrets.ts; the field is where the YouTube key was before 1.2.0). */
const privateKeys = new Set(Object.values(localSecretKeys));
const privateFields: Record<string, string[]> = { 'kyntrum-stream-integrations': ['youtubeApiKey'] };

let pathsRequest: Promise<PublicPaths | undefined> | undefined;

export function publicPaths(): Promise<PublicPaths | undefined> {
  pathsRequest ??= invoke<PublicPaths | null>('public_storage_paths').then((paths) => paths ?? undefined, () => undefined);
  return pathsRequest;
}

/** Streams a file in order. Writes are chained so chunks produced faster than IPC stay sequential. */
export class PublicFileWriter {
  private queue: Promise<void> = Promise.resolve();
  private failed?: unknown;

  private constructor(private readonly id: number) {}

  static async open(area: PublicArea, relativePath: string): Promise<PublicFileWriter | undefined> {
    if (!await publicPaths()) return undefined;
    try { return new PublicFileWriter(await invoke<number>('public_write_begin', { area, relativePath })); }
    catch (error) { console.warn('[storage] could not open', relativePath, error); return undefined; }
  }

  write(blob: Blob): void {
    this.queue = this.queue.then(async () => {
      if (this.failed) return;
      try {
        for (let offset = 0; offset < blob.size; offset += chunkBytes) {
          await invoke('public_write_chunk', { id: this.id, data: await toBase64(blob.slice(offset, offset + chunkBytes)) });
        }
      } catch (error) { this.failed = error; }
    });
  }

  /** Resolves to the absolute path of the finished file. */
  async finish(): Promise<string> {
    await this.queue;
    if (this.failed) { this.abort(); throw this.failed; }
    return invoke<string>('public_write_finish', { id: this.id });
  }

  abort(): void {
    void invoke('public_write_abort', { id: this.id }).catch(() => undefined);
  }
}

export async function writePublicFile(area: PublicArea, relativePath: string, data: Blob | string): Promise<string | undefined> {
  if (!await publicPaths()) return undefined;
  if (typeof data === 'string') return invoke<string>('public_write_text', { area, relativePath, contents: data });
  const writer = await PublicFileWriter.open(area, relativePath);
  if (!writer) return undefined;
  writer.write(data);
  return writer.finish();
}

/** Keeps a readable name while dropping characters the Rust side rejects. */
export function safeFileName(name: string, fallback: string): string {
  const cleaned = name.normalize('NFC').replace(/[^\p{L}\p{N} ._()-]+/gu, '_').replace(/^[. ]+/, '').slice(0, 120);
  return cleaned || fallback;
}

// ---- Settings backup -------------------------------------------------------

function snapshot(): string {
  const entries: Record<string, string> = {};
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (!key || privateKeys.has(key)) continue;
    let value = localStorage.getItem(key) ?? '';
    const fields = privateFields[key];
    if (fields) {
      try {
        const parsed = JSON.parse(value) as Record<string, unknown>;
        for (const field of fields) delete parsed[field];
        value = JSON.stringify(parsed);
      } catch { continue; }
    }
    entries[key] = value;
  }
  return JSON.stringify(Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))));
}

let lastBackup = '';
let backupTimer: number | undefined;

async function writeBackup(): Promise<void> {
  const current = snapshot();
  if (current === lastBackup) return;
  const document = { app: 'Vtuber-Lithing', kind: 'settings-backup', version: 1, createdAt: new Date().toISOString(), localStorage: JSON.parse(current) as Record<string, string> };
  try {
    await writePublicFile('data', backupFile, JSON.stringify(document, null, 2));
    lastBackup = current;
  } catch (error) { console.warn('[storage] backup failed', error); }
}

/** Every setting lives in localStorage; polling a snapshot avoids touching each save call site. */
export async function startBackups(): Promise<void> {
  if (backupTimer !== undefined || !await publicPaths()) return;
  void writePublicFile('data', 'LEEME.txt', readme).catch(() => undefined);
  void writeBackup();
  backupTimer = window.setInterval(() => void writeBackup(), backupIntervalMs);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void writeBackup(); });
}

/** Restores a backup.json picked by the user. Returns the number of restored entries. */
export async function restoreBackup(file: File): Promise<number> {
  const parsed = JSON.parse(await file.text()) as { kind?: string; localStorage?: Record<string, unknown> };
  if (parsed.kind !== 'settings-backup' || !parsed.localStorage || typeof parsed.localStorage !== 'object') throw new Error('Not a Vtuber-Lithing backup.');
  const entries = Object.entries(parsed.localStorage).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  for (const [key, value] of entries) {
    const fields = privateFields[key];
    const existing = fields ? localStorage.getItem(key) : null;
    // Keep secrets that exist on this device, since the backup never contains them.
    if (fields && existing) {
      try {
        const merged = { ...JSON.parse(value) as Record<string, unknown> };
        const kept = JSON.parse(existing) as Record<string, unknown>;
        for (const field of fields) if (field in kept) merged[field] = kept[field];
        localStorage.setItem(key, JSON.stringify(merged));
        continue;
      } catch { /* fall through to a plain restore */ }
    }
    localStorage.setItem(key, value);
  }
  return entries.length;
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.'));
    reader.readAsDataURL(blob);
  });
}

const readme = `Vtuber-Lithing · carpeta de datos / data folder

Avatars/    Copias de los archivos VRM que cargas en la app.
            Copies of the VRM files you load in the app.
Sprites/    Imágenes usadas por los PNGTuber.
            Images used by PNGTuber rigs.
Profiles/   Un JSON por perfil de avatar.
            One JSON file per avatar profile.
backup.json Copia de seguridad de los ajustes (sin tokens ni claves de API).
            Settings backup (without tokens or API keys).
Extensions/ Extensiones instaladas, una carpeta por extensión.
            Installed extensions, one folder each.

Recordings/ Grabaciones de la escena. Sin fondo: WebM con transparencia.
            Scene recordings. Without background: WebM with transparency.

Para restaurar tras reinstalar: Ajustes → Ubicaciones de almacenamiento → Restaurar copia.
To restore after reinstalling: Settings → Storage locations → Restore backup.
`;
