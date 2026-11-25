/**
 * Avatar files on Android.
 *
 * The desktop path is `dialog.open()` -> filesystem path -> `convertFileSrc()`
 * -> asset protocol. That chain breaks on Android: the picker hands back a
 * `content://` URI, which the asset protocol cannot resolve.
 *
 * Here the webview's own file input supplies the bytes directly, they are kept
 * in IndexedDB, and the avatar is handed to three.js as a blob URL. Persisting
 * the bytes matters because a blob URL dies with the session, while profiles
 * store a path and reload from it on the next launch.
 */

import { safeFileName, writePublicFile } from './public-storage';

const dbName = 'vtuber-lite-avatars';
const storeName = 'files';
const prefix = 'idb://';

interface StoredAvatar {
  id: string;
  name: string;
  blob: Blob;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) {
        request.result.createObjectStore(storeName, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB unavailable.'));
  });
}

function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDatabase().then((db) => new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const request = run(transaction.objectStore(storeName));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
    transaction.oncomplete = () => db.close();
  }));
}

export function isStoredAvatar(path: string): boolean {
  return path.startsWith(prefix);
}

function idFromPath(path: string): string {
  return path.slice(prefix.length).split('/')[0];
}

/** `idb://<id>/<file name>` so profileNameFromPath() still finds a readable name. */
function pathFor(id: string, name: string): string {
  return `${prefix}${id}/${name}`;
}

export async function storeAvatarFile(file: File, publicFolder?: string): Promise<string> {
  const id = crypto.randomUUID();
  const name = file.name.replace(/[\\/]/g, '_') || 'avatar.vrm';
  await transact('readwrite', (store) => store.put({ id, name, blob: file } satisfies StoredAvatar as StoredAvatar));
  // Visible copy in Documents/Vtuber-Lithing; IndexedDB stays the one the app reads.
  const folder = publicFolder ?? (/\.(png|webp|jpe?g|gif)$/i.test(name) ? 'Sprites' : 'Avatars');
  void writePublicFile('data', `${folder}/${safeFileName(name, 'avatar.vrm')}`, file).catch((error) => console.warn('[storage] avatar copy failed', error));
  return pathFor(id, name);
}

let activeUrl: string | undefined;

/**
 * Resolves a stored path to a blob URL, or returns undefined for anything the
 * desktop chain should keep handling.
 */
export async function resolveAvatarUrl(path: string): Promise<string | undefined> {
  if (!isStoredAvatar(path)) return undefined;
  const record = await transact<StoredAvatar | undefined>('readonly', (store) => store.get(idFromPath(path)));
  if (!record?.blob) throw new Error('This avatar is no longer stored on the device. Load the .vrm file again.');
  if (activeUrl) URL.revokeObjectURL(activeUrl);
  activeUrl = URL.createObjectURL(record.blob);
  return activeUrl;
}

/**
 * A blob URL of its own for a stored file (an accessory or throwable model), or undefined
 * for a path the desktop chain handles. Unlike resolveAvatarUrl it does not revoke the
 * previous URL, so several can load at once: the caller revokes it once loaded.
 */
export async function storedFileUrl(path: string): Promise<string | undefined> {
  if (!isStoredAvatar(path)) return undefined;
  const record = await transact<StoredAvatar | undefined>('readonly', (store) => store.get(idFromPath(path)));
  if (!record?.blob) throw new Error('This file is no longer stored on the device. Load it again.');
  return URL.createObjectURL(record.blob);
}

export async function deleteStoredAvatar(path: string): Promise<void> {
  if (!isStoredAvatar(path)) return;
  try { await transact('readwrite', (store) => store.delete(idFromPath(path))); }
  catch { /* nothing else to clean up */ }
}

/**
 * The webview's native picker. Returns undefined when the user backs out, so
 * the caller can treat it exactly like a cancelled dialog.
 */
export function pickAvatarFile(accept = '.vrm,model/gltf-binary,application/octet-stream', publicFolder?: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    document.body.append(input);

    let settled = false;
    const finish = (result: Promise<string | undefined>) => {
      if (settled) return;
      settled = true;
      input.remove();
      result.then(resolve, reject);
    };

    input.addEventListener('change', () => {
      const file = input.files?.[0];
      finish(file ? storeAvatarFile(file, publicFolder) : Promise.resolve(undefined));
    });
    // Chromium fires `cancel` when the picker is dismissed.
    input.addEventListener('cancel', () => finish(Promise.resolve(undefined)));
    input.click();
  });
}
