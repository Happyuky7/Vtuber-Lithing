/**
 * Images and models of Hand Props, kept in IndexedDB on every platform.
 *
 * A profile is a localStorage snapshot of the settings, so it only stores the
 * asset id. Copying the bytes in (rather than keeping a path like avatars do
 * on desktop) means a label keeps working after the original file moves, and
 * Android's content:// URIs never have to be read twice. Images are scaled
 * down to 1024 px and re-encoded on the way in, which keeps the store small.
 */
import { convertFileSrc } from '@tauri-apps/api/core';
import { pickUserFile } from '../../app/file-access';
import { isMobile } from '../../android/platform';

const dbName = 'vtuber-lithing-props';
const storeName = 'assets';
const MAX_IMAGE_SIZE = 1024;
const MAX_MODEL_BYTES = 25 * 1024 * 1024;

interface StoredAsset {
  id: string;
  name: string;
  kind: 'image' | 'model';
  blob: Blob;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) request.result.createObjectStore(storeName, { keyPath: 'id' });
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

const images = new Map<string, Promise<HTMLImageElement | undefined>>();
const models = new Map<string, Promise<ArrayBuffer | undefined>>();

/** The decoded image of `id`, cached for the session; undefined when it is gone. */
export function loadPropImage(id: string): Promise<HTMLImageElement | undefined> {
  if (!id) return Promise.resolve(undefined);
  let pending = images.get(id);
  if (!pending) {
    pending = transact<StoredAsset | undefined>('readonly', (store) => store.get(id))
      .then((record) => record?.blob ? decodeImage(record.blob) : undefined)
      .catch(() => undefined);
    images.set(id, pending);
  }
  return pending;
}

export function loadPropModel(id: string): Promise<ArrayBuffer | undefined> {
  if (!id) return Promise.resolve(undefined);
  let pending = models.get(id);
  if (!pending) {
    pending = transact<StoredAsset | undefined>('readonly', (store) => store.get(id))
      .then((record) => record?.blob ? record.blob.arrayBuffer() : undefined)
      .catch(() => undefined);
    models.set(id, pending);
  }
  return pending;
}

export async function deletePropAssets(ids: Iterable<string>): Promise<void> {
  for (const id of ids) {
    images.delete(id);
    models.delete(id);
    try { await transact('readwrite', (store) => store.delete(id)); } catch { /* already gone */ }
  }
}

/** Lets the user pick a PNG, JPG or WebP and stores it. Returns the new asset id, or undefined when cancelled. */
export async function pickPropImage(filterName: string): Promise<string | undefined> {
  const file = await pickFile(['png', 'jpg', 'jpeg', 'webp'], 'image/png,image/jpeg,image/webp', filterName);
  if (!file) return undefined;
  const image = await decodeImage(file.blob);
  const scale = Math.min(1, MAX_IMAGE_SIZE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  // WebP keeps the alpha channel at a fraction of PNG's size; PNG when the webview cannot write it.
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.92))
    ?? await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('The image could not be encoded.');
  return storeAsset(file.name, 'image', blob);
}

/** Lets the user pick a .glb and stores it. */
export async function pickPropModel(filterName: string): Promise<string | undefined> {
  const file = await pickFile(['glb'], '.glb,model/gltf-binary', filterName);
  if (!file) return undefined;
  if (file.blob.size > MAX_MODEL_BYTES) throw new Error('The model is larger than 25 MB.');
  return storeAsset(file.name, 'model', file.blob);
}

async function storeAsset(name: string, kind: StoredAsset['kind'], blob: Blob): Promise<string> {
  const id = crypto.randomUUID();
  await transact('readwrite', (store) => store.put({ id, name: name.slice(0, 120), kind, blob } satisfies StoredAsset));
  return id;
}

/**
 * Desktop uses the native dialog and reads the file through the asset
 * protocol, like avatars; Android and a plain browser use the webview's own
 * file input (see android/avatar-files.ts for why).
 */
async function pickFile(extensions: string[], accept: string, filterName: string): Promise<{ name: string; blob: Blob } | undefined> {
  if ('__TAURI_INTERNALS__' in window && !isMobile()) {
    // Opened by the backend, which allows the file for this run only: the bytes are kept here.
    const path = await pickUserFile(extensions.includes('glb') ? 'model' : 'background', filterName, { once: true });
    if (!path) return undefined;
    const response = await fetch(convertFileSrc(path));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { name: path.split(/[\\/]/).pop() ?? 'file', blob: await response.blob() };
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    document.body.append(input);
    let settled = false;
    const finish = (file: File | undefined) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file ? { name: file.name, blob: file } : undefined);
    };
    input.addEventListener('change', () => finish(input.files?.[0]));
    input.addEventListener('cancel', () => finish(undefined));
    input.click();
  });
}

function decodeImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('The image could not be read.')); };
    image.src = url;
  });
}
