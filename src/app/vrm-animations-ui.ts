/**
 * The "Animations" section of the Expressions tab: import .vrma clips, play them, bind keys.
 *
 * Keys work while the window has focus, like the expression keys. On the desktop a key with
 * Ctrl, Alt, Shift or Super is also registered as a global shortcut (the same native path as
 * the extensions' hotkeys, see extension-hotkeys.ts), so it plays while another app has focus.
 */
import type { Translate } from '../locales';
import { isMobile } from '../android/platform';
import { deleteStoredAvatar, pickAvatarFile, storedFileUrl } from '../android/avatar-files';
import { fileUrl, pickUserFile, usableFilePath } from './file-access';
import { hotkeysSupported, registerHotkey, unregisterHotkeys } from './extension-hotkeys';
import { animationNameFromPath, type VrmAnimationEntry } from './vrm-animation-list';
import { allKeyUses, keyTakenBy, keyTakenMessage, provideKeyUses } from './key-registry';
import { VrmAnimationPlayer } from './vrm-animations';
import type { VRM } from '@pixiv/three-vrm';
import './vrm-animations.css';

const HOTKEY_OWNER = 'host:vrm-animations';

export interface VrmAnimationsDeps {
  /** The current translator (the interface is redrawn on a language change). */
  t(): Translate;
  getVrm(): VRM | undefined;
  getEntries(): VrmAnimationEntry[];
  setEntries(entries: VrmAnimationEntry[]): void;
  /** False while the stage shows no VRM avatar (PNGTuber, VTube Studio, the home screen). */
  canPlay(): boolean;
  status(message: string, error?: boolean): void;
  onImportProgress?(percent: number, name: string): void;
}

export interface VrmAnimationsView {
  readonly player: VrmAnimationPlayer;
  /** Draws the section into `host` (again after the interface was rebuilt). */
  mount(host: HTMLElement | null): void;
  /** Redraws the list and re-registers the keys (another profile's settings). */
  refresh(): void;
  /** Before vrm.update(): see VrmAnimationPlayer. */
  beginFrame(): void;
  update(delta: number): void;
  /** Names of the saved animations, for extensions. */
  names(): string[];
  /** Plays the animation named `name` (case-insensitive); false when there is none. */
  playByName(name: string, loop?: boolean): boolean;
  /** Plays the saved animation with this id (Stream Integrations rules); false when there is none or no VRM is on stage. */
  playById(id: string): boolean;
  stop(): void;
}

export function createVrmAnimations(deps: VrmAnimationsDeps): VrmAnimationsView {
  const t: Translate = (key) => deps.t()(key);
  let host: HTMLElement | null = null;
  const player = new VrmAnimationPlayer({
    getVrm: deps.getVrm,
    resolveUrl: resolveUrl,
    onChange: () => renderList()
  });
  let pendingKey: string | undefined;
  /** Entry id → its global shortcut. */
  const globalKeys = new Map<string, string>();
  let hotkeySync = Promise.resolve();
  provideKeyUses('vrm-animations', () => deps.getEntries().map((item) => ({ id: `vrma:${item.id}`, key: item.hotkey, name: `${t('animationsTitle')}: ${item.name}` })));

  function mount(next: HTMLElement | null): void {
    host = next;
    if (!host) return;
    host.innerHTML = `<p class="hint">${t('animationsHint')}</p>
      <div class="vrm-animation-list" data-anim-list></div>
      <button type="button" class="secondary" data-anim-import>${t('animationsImport')}</button>
      <p class="hint">${t(hotkeysSupported() ? 'animationsHotkeyHint' : 'animationsHotkeyHintLocal')}</p>`;
    host.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      if (target.closest('[data-anim-import]')) { void importFile(); return; }
      const play = target.closest<HTMLElement>('[data-anim-play]')?.dataset.animPlay;
      if (play) { toggle(play, 'button'); return; }
      const key = target.closest<HTMLElement>('[data-anim-key]');
      if (key?.dataset.animKey) {
        pendingKey = key.dataset.animKey;
        host?.querySelectorAll('[data-anim-key]').forEach((button) => button.classList.remove('listening'));
        key.classList.add('listening');
        key.textContent = t('pressKey');
        return;
      }
      const remove = target.closest<HTMLElement>('[data-anim-delete]')?.dataset.animDelete;
      if (remove) removeEntry(remove);
    });
    host.addEventListener('change', (event) => {
      const input = event.target as HTMLInputElement;
      if (input.dataset.animLoop) updateEntry(input.dataset.animLoop, { loop: input.checked });
      if (input.dataset.animName) updateEntry(input.dataset.animName, { name: input.value.trim().slice(0, 80) || animationNameFromPath(entry(input.dataset.animName)?.path ?? '') });
    });
    refresh();
  }

  // Capture: a key being bound must not also reach the app's own shortcuts.
  window.addEventListener('keydown', (event) => {
    if (!pendingKey) return;
    const combo = hotkeyFromEvent(event);
    if (combo === undefined) return; // A modifier alone: keep listening.
    event.preventDefault();
    event.stopImmediatePropagation();
    const id = pendingKey;
    pendingKey = undefined;
    if (event.key === 'Escape' || event.key === 'Delete' || event.key === 'Backspace') updateEntry(id, { hotkey: '' });
    else {
      const owner = keyTakenBy(combo, `vrma:${id}`);
      if (owner) { deps.status(keyTakenMessage(t, owner), true); renderList(); }
      else updateEntry(id, { hotkey: combo });
    }
  }, true);
  window.addEventListener('keydown', (event) => {
    if (pendingKey || event.repeat) return;
    const target = event.target as HTMLElement | null;
    if (target?.matches('input, select, textarea')) return;
    const combo = hotkeyFromEvent(event);
    if (!combo) return;
    const match = deps.getEntries().find((item) => item.hotkey && sameKey(item.hotkey, combo));
    // A global shortcut already fires for this press.
    if (!match || globalKeys.has(match.id)) return;
    event.preventDefault();
    toggle(match.id, 'key');
  });

  function entry(id: string): VrmAnimationEntry | undefined {
    return deps.getEntries().find((item) => item.id === id);
  }

  function updateEntry(id: string, patch: Partial<VrmAnimationEntry>): void {
    const entries = deps.getEntries().map((item) => item.id === id ? { ...item, ...patch } : item);
    deps.setEntries(entries);
    refresh();
  }

  function removeEntry(id: string): void {
    const removed = entry(id);
    if (!removed) return;
    player.forget(removed.path);
    deps.setEntries(deps.getEntries().filter((item) => item.id !== id));
    // Android keeps the bytes in the web view's storage: drop them with the entry.
    if (removed.path.startsWith('idb://') && !deps.getEntries().some((item) => item.path === removed.path)) {
      void deleteStoredAvatar(removed.path);
    }
    refresh();
  }

  async function importFile(): Promise<void> {
    try {
      const path = isMobile()
        ? await pickAvatarFile('.vrma,application/octet-stream', 'Animations')
        : await pickUserFile('animation', t('animationsFile'), { onProgress: deps.onImportProgress });
      if (!path) return;
      const entries = deps.getEntries();
      if (entries.some((item) => item.path === path)) { deps.status(t('animationsAlreadyAdded')); return; }
      const added: VrmAnimationEntry = { id: crypto.randomUUID(), name: uniqueName(animationNameFromPath(path), entries), path, hotkey: '', loop: false };
      deps.setEntries([...entries, added]);
      refresh();
      deps.status(t('animationsImported').replace('{name}', added.name));
    } catch (error) {
      deps.status(`${t('animationsLoadError')}: ${error instanceof Error ? error.message : String(error)}`, true);
    }
  }

  /** The button stops the playing clip; a key stops a looping one and restarts a one-shot. */
  function toggle(id: string, source: 'button' | 'key'): void {
    const item = entry(id);
    if (!item) return;
    if (player.playing?.id === id && (source === 'button' || item.loop)) {
      player.stop();
      return;
    }
    play(item);
  }

  function play(item: VrmAnimationEntry): boolean {
    if (!deps.canPlay() || !deps.getVrm()) { deps.status(t('animationsNoAvatar'), true); return false; }
    player.play(item).catch((error: unknown) => {
      deps.status(`${t('animationsLoadError')}: ${error instanceof Error ? error.message : String(error)}`, true);
      renderList();
    });
    return true;
  }

  async function resolveUrl(path: string): Promise<{ url: string; release?: () => void }> {
    if (path.startsWith('idb://')) {
      const url = await storedFileUrl(path);
      if (!url) throw new Error(t('fileAccessUnavailable'));
      return { url, release: () => URL.revokeObjectURL(url) };
    }
    const usable = await usableFilePath(path, 'animation', t, { label: t('animationsFile') });
    if (!usable) throw new Error(t('fileAccessUnavailable'));
    if (usable !== path) {
      // Picked again: keep the new path for next time.
      deps.setEntries(deps.getEntries().map((item) => item.path === path ? { ...item, path: usable } : item));
      queueMicrotask(refresh);
    }
    return { url: await fileUrl(usable) };
  }

  function renderList(): void {
    const list = host?.querySelector<HTMLElement>('[data-anim-list]');
    if (!list) return;
    const entries = deps.getEntries();
    const playing = player.playing?.id;
    list.innerHTML = entries.length
      ? entries.map((item) => `<div class="vrm-animation-item${item.id === playing ? ' playing' : ''}">
          <button type="button" class="vrm-animation-play" data-anim-play="${escapeHtml(item.id)}" title="${t(item.id === playing ? 'animationsStop' : 'animationsPlay')}" aria-label="${t(item.id === playing ? 'animationsStop' : 'animationsPlay')}">${item.id === playing ? '■' : '▶'}</button>
          <input type="text" class="vrm-animation-name" data-anim-name="${escapeHtml(item.id)}" value="${escapeHtml(item.name)}" maxlength="80" title="${t('animationsName')}" aria-label="${t('animationsName')}" />
          <label class="vrm-animation-loop" title="${t('animationsLoopHint')}"><input type="checkbox" data-anim-loop="${escapeHtml(item.id)}" ${item.loop ? 'checked' : ''} /> ${t('animationsLoop')}</label>
          <button type="button" class="hotkey" data-anim-key="${escapeHtml(item.id)}" title="${t('assignKeyTitle')}">${escapeHtml(item.hotkey || t('unassignedKey'))}</button>
          <button type="button" class="vrm-animation-delete" data-anim-delete="${escapeHtml(item.id)}" title="${t('animationsDelete')}" aria-label="${t('animationsDelete')}">✕</button>
        </div>`).join('')
      : `<span class="empty-state">${t('animationsEmpty')}</span>`;
  }

  /** Global shortcuts for the keys with a modifier (desktop only). */
  function syncGlobalKeys(): void {
    if (!hotkeysSupported()) return;
    hotkeySync = hotkeySync.then(async () => {
      await unregisterHotkeys(HOTKEY_OWNER);
      globalKeys.clear();
      for (const item of deps.getEntries()) {
        if (!item.hotkey || !/[+]/.test(item.hotkey)) continue;
        const result = await registerHotkey(HOTKEY_OWNER, item.hotkey, () => toggle(item.id, 'key'), undefined, otherKeys);
        if (result.ok) globalKeys.set(item.id, result.accelerator);
      }
    }).catch((error) => console.warn('[animations] hotkeys', error));
  }

  /** Every in-window key but the animations' own (a global shortcut may not take one). */
  function otherKeys(): string[] {
    return allKeyUses().filter((use) => !use.id.startsWith('vrma:')).map((use) => use.key);
  }

  function refresh(): void {
    pendingKey = undefined;
    renderList();
    syncGlobalKeys();
  }

  return {
    player,
    mount,
    refresh,
    beginFrame: () => player.beginFrame(),
    update: (delta) => player.update(delta),
    names: () => deps.getEntries().map((item) => item.name),
    playByName: (name, loop) => {
      const wanted = String(name).trim().toLowerCase();
      const item = deps.getEntries().find((candidate) => candidate.name.toLowerCase() === wanted);
      if (!item || !deps.canPlay() || !deps.getVrm()) return false;
      return play(loop === undefined ? item : { ...item, loop: Boolean(loop) });
    },
    playById: (id) => {
      const item = entry(id);
      if (!item || !deps.canPlay() || !deps.getVrm()) return false;
      return play(item);
    },
    stop: () => player.stop()
  };
}

/** "Ctrl+Shift+1", "A", "F5", "Space"; undefined for a modifier key alone. */
export function hotkeyFromEvent(event: KeyboardEvent): string | undefined {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS'].includes(event.key)) return undefined;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Super');
  // With a modifier the key's own name is stable (Shift+1 is "1", not "!").
  const code = /^Key([A-Z])$/.exec(event.code)?.[1] ?? /^Digit(\d)$/.exec(event.code)?.[1];
  const key = parts.length && code ? code : event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key;
  return [...parts, key].join('+');
}

function sameKey(a: string, b: string): boolean {
  const normal = (value: string) => value.split('+').map((part) => part.trim().toLowerCase()).filter(Boolean).sort().join('+');
  return normal(a) === normal(b);
}

function uniqueName(name: string, entries: readonly VrmAnimationEntry[]): string {
  const taken = new Set(entries.map((item) => item.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let index = 2; ; index++) if (!taken.has(`${name} ${index}`.toLowerCase())) return `${name} ${index}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}
