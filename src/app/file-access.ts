/**
 * Files the user picks (avatars, accessory and throwable models, PNGTuber sprites, the virtual
 * camera background) and how the page loads them.
 *
 * The asset protocol only serves the app's own folders and files the user allowed in a native
 * dialog (see src-tauri/src/file_library.rs). Picking goes through the backend, which opens the
 * dialog itself and either copies the file into the app library (a `library://` path) or
 * remembers the original path. Paths saved before that existed are confirmed once, in one
 * native dialog listing them (`runFileAccessMigration`); a file that is still not loadable
 * asks to be picked again (`usableFilePath`).
 *
 * Android and the mobile layout keep their own path: the web view's file input and IndexedDB
 * (android/avatar-files.ts), which never touches the asset protocol.
 */
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Translate } from '../locales';
import { loadApplicationSettings } from './app-settings';
import { loadProfiles } from './profiles';
import { loadSettings, type AppSettings } from './settings';
import { askConfirm } from './notice';
import { configFilePaths } from '../pngtuber/sprite-set';

export type FileKind = 'avatar' | 'model' | 'image' | 'background' | 'animation';
export type FileStatus = 'ok' | 'missing' | 'unknown';

export const LIBRARY_PREFIX = 'library://';
/** Fired on window after the library changed (an import, a removal). */
export const LIBRARY_CHANGED_EVENT = 'vtuber-lithing-library-changed';
const migrationKey = 'vtuber-lithing-file-access-migrated';
const throwablesKey = 'kyntrum-throwable-library';
const pngTuberConfigPrefix = 'vtuber-lite-pngtuber:';

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
let rootRequest: Promise<string | undefined> | undefined;
let cachedRoot: string | undefined;
let migration: Promise<void> | undefined;
const declined = new Set<string>();

export function isLibraryPath(path: string): boolean {
  return path.startsWith(LIBRARY_PREFIX);
}

/** A path on disk (as opposed to `idb://`, `png://`, a VTube Studio profile, a URL). */
export function isDiskPath(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('\\\\') || path.startsWith('/');
}

/** Whether `path` is one this module handles (a library item or a file on disk). */
export function isUserFilePath(path: string | undefined): path is string {
  return !!path && (isLibraryPath(path) || isDiskPath(path));
}

/** The library folder; asked once. */
function libraryRoot(): Promise<string | undefined> {
  if (!inTauri) return Promise.resolve(undefined);
  return (rootRequest ??= invoke<string>('library_root').then((root) => (cachedRoot = root)).catch(() => {
    rootRequest = undefined;
    return undefined;
  }));
}

function joinLibrary(root: string, path: string): string {
  const separator = root.includes('\\') ? '\\' : '/';
  return `${root.replace(/[\\/]+$/, '')}${separator}${path.slice(LIBRARY_PREFIX.length).split('/').join(separator)}`;
}

/** The asset URL for a library item or a file on disk. */
export async function fileUrl(path: string): Promise<string> {
  if (!isLibraryPath(path)) return convertFileSrc(path);
  const root = await libraryRoot();
  if (!root) throw new Error('The app library is not available.');
  return convertFileSrc(joinLibrary(root, path));
}

/** fileUrl() for callers that cannot wait; '' while the library folder is not known yet. */
export function fileUrlSync(path: string): string {
  if (!isLibraryPath(path)) return convertFileSrc(path);
  void libraryRoot();
  return cachedRoot ? convertFileSrc(joinLibrary(cachedRoot, path)) : '';
}

/** The file name a path ends in, for labels. */
export function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export interface PickOptions {
  /** Allow it for this run only (the caller copies the bytes somewhere itself). */
  once?: boolean;
  onProgress?: (percent: number, name: string) => void;
}

/**
 * The native file dialog, opened by the backend. Answers the path to save (a `library://` path
 * when the file was copied), or undefined when the dialog was closed.
 */
export async function pickUserFile(kind: FileKind, label: string, options: PickOptions = {}): Promise<string | undefined> {
  const mode = options.once ? 'once' : loadApplicationSettings().copyImportedFiles ? 'copy' : 'reference';
  const unlisten = options.onProgress
    ? await listen<{ name: string; done: number; total: number }>('library-import-progress', (event) => {
      const { done, total, name } = event.payload;
      options.onProgress?.(total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100, name);
    })
    : undefined;
  try {
    const picked = await invoke<{ path: string; name: string } | null>('pick_user_file', { kind, label, mode });
    if (picked && mode === 'copy') window.dispatchEvent(new Event(LIBRARY_CHANGED_EVENT));
    return picked?.path;
  } finally {
    unlisten?.();
  }
}

export async function fileAccessStatus(paths: string[]): Promise<Map<string, FileStatus>> {
  const result = new Map<string, FileStatus>();
  if (!paths.length) return result;
  const statuses = await invoke<FileStatus[]>('file_access_status', { paths });
  paths.forEach((path, index) => result.set(path, statuses[index] ?? 'unknown'));
  return result;
}

/**
 * The backend's native confirmation listing `paths`. Answers the ones allowed. The text here is
 * only the question; the backend lists the paths itself.
 */
export async function requestFileAccess(paths: string[], t: Translate, single = false): Promise<Set<string>> {
  const allowed = new Set<string>();
  for (let start = 0; start < paths.length; start += 40) {
    const batch = paths.slice(start, start + 40);
    try {
      const granted = await invoke<string[]>('confirm_file_access', {
        paths: batch,
        title: t('fileAccessTitle'),
        message: t(single ? 'fileAccessMessage' : 'fileAccessMigrateMessage'),
        allow: t('fileAccessAllow'),
        deny: t('fileAccessDeny')
      });
      const normalized = new Set(granted.map(normalizePath));
      for (const path of batch) if (normalized.has(normalizePath(path))) allowed.add(path);
    } catch (error) {
      console.warn('[files] access request failed', error);
    }
  }
  return allowed;
}

/**
 * Makes a saved path loadable, asking when it has to: an unknown file gets the native
 * confirmation, and a file that cannot be used (gone, or not allowed) can be picked again.
 * Answers the path to load (a new one after a re-pick), or undefined.
 */
export async function usableFilePath(path: string, kind: FileKind, t: Translate, options: { repick?: boolean; label?: string; onProgress?: PickOptions['onProgress'] } = {}): Promise<string | undefined> {
  if (!inTauri || !isUserFilePath(path)) return path;
  await migration;
  let status: FileStatus = 'unknown';
  try { status = (await fileAccessStatus([path])).get(path) ?? 'unknown'; }
  catch { return path; }
  if (status === 'ok') return path;
  if (status === 'unknown' && isDiskPath(path) && !declined.has(path)) {
    if ((await requestFileAccess([path], t, true)).has(path)) return path;
    // Asked once per run: a profile with several declined files does not ask on every load.
    declined.add(path);
  }
  if (options.repick === false) return undefined;
  const message = t('fileAccessRepick').replace('{name}', fileNameOf(path));
  if (!await askConfirm(t, message, t('fileAccessRepickButton'))) return undefined;
  return pickUserFile(kind, options.label ?? t(kind === 'avatar' ? 'vrmAvatarFile' : kind === 'model' ? 'model3dFile' : 'imageFile'), { onProgress: options.onProgress });
}

/** Every user file the saved data points at: profiles, settings, throwables, PNGTuber rigs. */
export function savedFilePaths(): string[] {
  const paths = new Set<string>();
  const add = (path: unknown) => { if (typeof path === 'string' && isUserFilePath(path)) paths.add(path); };
  const fromSettings = (settings: Partial<AppSettings> | undefined) => {
    if (!settings) return;
    add(settings.virtualCameraBackgroundImage);
    for (const accessory of Array.isArray(settings.accessories) ? settings.accessories : []) add(accessory?.path);
    for (const animation of Array.isArray(settings.vrmAnimations) ? settings.vrmAnimations : []) add(animation?.path);
  };
  for (const profile of loadProfiles()) {
    add(profile.path);
    fromSettings(profile.settings);
  }
  fromSettings(loadSettings());
  try {
    const throwables = JSON.parse(localStorage.getItem(throwablesKey) ?? '[]') as Array<{ path?: string }>;
    if (Array.isArray(throwables)) for (const entry of throwables) add(entry?.path);
  } catch { /* a damaged list has no paths */ }
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(pngTuberConfigPrefix)) continue;
      // Expression sets and accessories (1.2.0) point at files too.
      for (const path of configFilePaths(JSON.parse(localStorage.getItem(key) ?? '{}') ?? {})) add(path);
    }
  } catch { /* same */ }
  return [...paths];
}

/** Comparable form of a path (separators, case on Windows). */
export function normalizePath(path: string): string {
  const text = path.replace(/\\/g, '/');
  return /^[a-zA-Z]:\//.test(text) || text.startsWith('//') ? text.toLowerCase() : text;
}

/**
 * Once, after the update that narrowed the asset protocol: the files saved profiles point at
 * are listed in one native dialog, and allowed when the user says yes. Files already in the
 * library or allowed are not asked about. Later loads wait for this to finish.
 */
export function runFileAccessMigration(t: Translate): Promise<void> {
  if (!inTauri) return Promise.resolve();
  void libraryRoot();
  return (migration ??= (async () => {
    try { if (localStorage.getItem(migrationKey)) return; } catch { return; }
    try {
      const disk = savedFilePaths().filter(isDiskPath);
      if (disk.length) {
        const statuses = await fileAccessStatus(disk);
        const unknown = disk.filter((path) => statuses.get(path) === 'unknown');
        if (unknown.length) await requestFileAccess(unknown, t);
      }
      localStorage.setItem(migrationKey, String(Date.now()));
    } catch (error) {
      console.warn('[files] migration failed', error);
    }
  })());
}
