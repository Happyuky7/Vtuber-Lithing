/**
 * Settings → Imported files: what the app library holds, how much space it takes, which items a
 * saved profile still uses, and buttons to free that space. Removal is done by the backend, which
 * only deletes inside the library folder (src-tauri/src/file_library.rs).
 */
import { invoke } from '@tauri-apps/api/core';
import type { Translate, TranslationKey } from '../locales';
import { fileUrl, LIBRARY_CHANGED_EVENT, normalizePath, savedFilePaths } from './file-access';
import { loadProfiles } from './profiles';

interface LibraryEntry {
  id: string;
  kind: string;
  name: string;
  path: string;
  originalPath: string;
  size: number;
  importedAt: number;
  missing: boolean;
}

interface LibraryListing { root: string; items: LibraryEntry[]; totalBytes: number }

export interface FileLibraryDeps {
  t: Translate;
  copyImportedFiles: () => boolean;
  setCopyImportedFiles: (value: boolean) => void;
  confirm: (message: string, button: string) => Promise<boolean>;
  /** Paths in use that saved data does not show yet (the open, unsaved profile). */
  extraInUse: () => Array<string | undefined>;
}

export interface FileLibraryView {
  refresh(): Promise<void>;
  dispose(): void;
}

const kindKeys: Record<string, TranslationKey> = {
  avatar: 'fileKindAvatar',
  model: 'fileKindModel',
  image: 'fileKindImage',
  background: 'fileKindBackground',
  animation: 'fileKindAnimation'
};

const kindIcons: Record<string, string> = {
  avatar: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20c1.4-3.6 4.2-5.5 7.5-5.5s6.1 1.9 7.5 5.5"/>',
  model: '<path d="M12 2.8l8 4.6v9.2l-8 4.6-8-4.6V7.4z"/><path d="M4 7.4l8 4.6 8-4.6M12 12v9.2"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
  animation: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.2v5.6l4.8-2.8z"/>'
};
const pictureFile = /\.(png|jpe?g|webp|gif|bmp)$/i;

/** Which icon a library item shows: VRMA clips are filed as models but read better as animations. */
function iconKind(item: LibraryEntry): string {
  if (/\.vrma$/i.test(item.name)) return 'animation';
  if (item.kind === 'background' || pictureFile.test(item.name)) return 'image';
  return kindIcons[item.kind] ? item.kind : 'model';
}

/**
 * A small square at the start of a row: the picture itself for images, the saved preview of a
 * profile that uses an avatar file, otherwise an icon for the kind. Pictures load lazily.
 */
function thumbnail(item: LibraryEntry, previews: Map<string, string>): HTMLElement {
  const box = document.createElement('span');
  const kind = iconKind(item);
  box.className = `file-library-thumb kind-${kind}`;
  box.setAttribute('aria-hidden', 'true');
  box.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${kindIcons[kind]}</svg>`;
  if (item.missing) return box;
  const preview = item.kind === 'avatar' ? previews.get(normalizePath(item.path)) : undefined;
  if (!preview && kind !== 'image') return box;
  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.addEventListener('load', () => box.classList.add('has-image'));
  image.addEventListener('error', () => image.remove());
  box.append(image);
  if (preview) image.src = preview;
  else fileUrl(item.path).then((url) => { image.src = url; }).catch(() => image.remove());
  return box;
}

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value.toLocaleString(undefined, { maximumFractionDigits: unit === 0 ? 0 : 1 })} ${units[unit]}`;
}

export function mountFileLibrary(host: HTMLElement, deps: FileLibraryDeps): FileLibraryView {
  const { t } = deps;
  host.hidden = false;
  host.innerHTML = `<h2>${t('fileLibraryTitle')}</h2><p class="hint">${t('fileLibraryInfo')}</p>
    <label class="check"><input type="checkbox" data-library-copy ${deps.copyImportedFiles() ? 'checked' : ''} /> ${t('fileLibraryCopy')}</label>
    <p class="hint">${t('fileLibraryCopyHint')}</p>
    <p class="file-library-total" data-library-total>${t('loading')}</p>
    <ul class="file-library-list" data-library-list></ul>
    <button type="button" class="secondary" data-library-unused hidden>${t('fileLibraryRemoveUnused')}</button>
    <p class="hint error" data-library-error hidden></p>`;
  const list = host.querySelector<HTMLUListElement>('[data-library-list]')!;
  const total = host.querySelector<HTMLElement>('[data-library-total]')!;
  const unusedButton = host.querySelector<HTMLButtonElement>('[data-library-unused]')!;
  const error = host.querySelector<HTMLElement>('[data-library-error]')!;
  let items: LibraryEntry[] = [];
  let used = new Set<string>();
  let disposed = false;

  host.querySelector<HTMLInputElement>('[data-library-copy]')!.addEventListener('change', (event) => {
    deps.setCopyImportedFiles((event.target as HTMLInputElement).checked);
  });

  const showError = (message: string | undefined) => {
    error.hidden = !message;
    error.textContent = message ?? '';
  };

  const inUse = (item: LibraryEntry) => used.has(normalizePath(item.path));

  const render = () => {
    const present = items.filter((item) => !item.missing);
    const bytes = present.reduce((sum, item) => sum + item.size, 0);
    total.textContent = present.length
      ? t('fileLibraryTotal').replace('{count}', String(present.length)).replace('{size}', formatBytes(bytes))
      : t('fileLibraryEmpty');
    // Saved profiles carry a preview picture; an avatar file shows the one of a profile using it.
    const previews = new Map<string, string>();
    for (const profile of loadProfiles()) if (profile.preview && profile.path) previews.set(normalizePath(profile.path), profile.preview);
    list.replaceChildren(...items.map((item) => {
      const row = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = item.name;
      name.title = item.originalPath;
      const details = document.createElement('small');
      const kind = kindKeys[item.kind] ? t(kindKeys[item.kind]) : item.kind;
      details.textContent = `${kind} · ${formatBytes(item.size)} · ${t(inUse(item) ? 'fileLibraryInUse' : 'fileLibraryUnused')}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'secondary';
      remove.textContent = t('fileLibraryRemove');
      remove.addEventListener('click', () => void removeOne(item));
      const text = document.createElement('span');
      text.append(name, details);
      const actions = document.createElement('span');
      actions.className = 'file-library-actions';
      if (!item.missing) {
        const reveal = document.createElement('button');
        reveal.type = 'button';
        reveal.className = 'secondary icon-button';
        reveal.title = t('fileLibraryReveal');
        reveal.setAttribute('aria-label', t('fileLibraryReveal'));
        reveal.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2h8.8A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>';
        reveal.addEventListener('click', () => void invoke('library_reveal', { id: item.id }).catch((failure) => showError(String(failure))));
        actions.append(reveal);
      }
      actions.append(remove);
      row.append(thumbnail(item, previews), text, actions);
      row.classList.toggle('in-use', inUse(item));
      return row;
    }));
    const unused = items.filter((item) => !inUse(item));
    unusedButton.hidden = unused.length === 0;
  };

  const refresh = async () => {
    try {
      const listing = await invoke<LibraryListing>('library_list');
      if (disposed) return;
      items = listing.items.sort((a, b) => b.importedAt - a.importedAt);
      used = new Set([...savedFilePaths(), ...deps.extraInUse()].filter((path): path is string => !!path).map(normalizePath));
      showError(undefined);
      render();
    } catch (failure) {
      if (!disposed) showError(String(failure));
    }
  };

  const remove = async (ids: string[]) => {
    try {
      await invoke<number>('library_remove', { ids });
      showError(undefined);
    } catch (failure) {
      showError(t('fileLibraryRemoveFailed').replace('{error}', String(failure)));
    }
    window.dispatchEvent(new Event(LIBRARY_CHANGED_EVENT));
  };

  const removeOne = async (item: LibraryEntry) => {
    await refresh();
    const message = t(inUse(item) ? 'fileLibraryRemoveInUseConfirm' : 'fileLibraryRemoveConfirm').replace('{name}', item.name);
    if (await deps.confirm(message, t('fileLibraryRemove'))) await remove([item.id]);
  };

  unusedButton.addEventListener('click', async () => {
    await refresh();
    const unused = items.filter((item) => !inUse(item));
    if (!unused.length) return;
    const size = formatBytes(unused.reduce((sum, item) => sum + (item.missing ? 0 : item.size), 0));
    const message = t('fileLibraryRemoveUnusedConfirm').replace('{count}', String(unused.length)).replace('{size}', size);
    if (await deps.confirm(message, t('fileLibraryRemove'))) await remove(unused.map((item) => item.id));
  });

  const onChanged = () => void refresh();
  window.addEventListener(LIBRARY_CHANGED_EVENT, onChanged);
  // Profiles change while Settings is closed; look again whenever the section comes into view.
  const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) void refresh();
  });
  observer?.observe(host);
  void refresh();

  return {
    refresh,
    dispose() {
      disposed = true;
      window.removeEventListener(LIBRARY_CHANGED_EVENT, onChanged);
      observer?.disconnect();
    }
  };
}
