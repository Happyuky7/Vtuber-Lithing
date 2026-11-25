/**
 * Settings → Imported files: what the app library holds, how much space it takes, which items a
 * saved profile still uses, and buttons to free that space. Removal is done by the backend, which
 * only deletes inside the library folder (src-tauri/src/file_library.rs).
 */
import { invoke } from '@tauri-apps/api/core';
import type { Translate, TranslationKey } from '../locales';
import { LIBRARY_CHANGED_EVENT, normalizePath, savedFilePaths } from './file-access';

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
  background: 'fileKindBackground'
};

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
      row.append(text, remove);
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
