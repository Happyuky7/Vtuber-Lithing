/**
 * Avatar tab → Outfits (experimental, 1.2.0): group the parts of the VRM into named outfits and
 * wear one with a click or a key. Data and rules: outfit-sets.ts; the parts and how they are
 * hidden: outfit-parts.ts.
 *
 * Keys are in-window, like the 3D expression keys: they work while the app has focus (also in
 * Stream mode) and never while typing in a field. A key may not be one already in use anywhere
 * in the app (key-registry.ts: its own keys, expression, animation, PNGTuber, OBS or another outfit's).
 */
import type { VRM } from '@pixiv/three-vrm';
import type { Translate, TranslationKey } from '../locales';
import { applyOutfit, indexOutfitParts, outfitParts, type OutfitPart } from './outfit-parts';
import { MAX_OUTFITS, MAX_OUTFIT_NAME, newOutfit, normalizeOutfitKey, outfitForKey, toggledActive, type OutfitSet, type OutfitSettings } from './outfit-sets';
import { keyTakenBy, keyTakenMessage, provideKeyUses } from './key-registry';
import './outfits.css';

export interface OutfitsDeps {
  /** The current translator (the interface is redrawn on a language change). */
  t(): Translate;
  getVrm(): VRM | undefined;
  get(): OutfitSettings;
  /** Saves the outfits with the avatar profile. */
  set(outfits: OutfitSettings): void;
  /** False while the stage shows no VRM avatar of the editor (home, preview, PNGTuber, VTube Studio). */
  canSwitch(): boolean;
  status(message: string, error?: boolean): void;
}

export interface OutfitsView {
  /** Draws the section into `host` (again after the interface was rebuilt). */
  mount(host: HTMLElement | null): void;
  /** After an avatar is loaded: reads its parts and puts on the saved outfit. */
  onAvatarLoaded(): void;
  /** Redraws and re-applies (another profile's settings, an imported file). */
  refresh(): void;
  /**
   * Wears outfit `id` ('' takes the outfit off) for extensions and stream rules. Unlike a click it never
   * toggles. False while no VRM avatar of the editor is on stage, or when the avatar has no such outfit.
   */
  wear(id: string): boolean;
  /** The name an outfit's button shows: its own, or "Outfit N". */
  displayName(set: OutfitSet): string;
}

export function createOutfits(deps: OutfitsDeps): OutfitsView {
  const t: Translate = (key) => deps.t()(key);
  let host: HTMLElement | null = null;
  /** Outfit whose parts are being edited. */
  let editing = '';
  /** Outfit waiting for its key. */
  let pendingKey = '';

  const clone = (): OutfitSettings => structuredClone(deps.get());
  const save = (outfits: OutfitSettings) => {
    deps.set(outfits);
    applyOutfit(deps.getVrm(), outfits);
    render();
  };
  const displayName = (outfits: OutfitSettings, set: OutfitSet) => set.name || t('outfitDefaultName').replace('{n}', String(outfits.sets.indexOf(set) + 1));
  provideKeyUses('outfits', () => {
    const outfits = deps.get();
    return outfits.sets.map((set) => ({ id: `outfit:${set.id}`, key: set.key, name: `${t('outfitsTitle')}: ${displayName(outfits, set)}` }));
  });

  function mount(next: HTMLElement | null): void {
    host = next;
    pendingKey = '';
    render();
  }

  function render(): void {
    if (!host) return;
    const outfits = deps.get();
    if (editing && !outfits.sets.some((set) => set.id === editing)) editing = '';
    const notice = document.createElement('div');
    notice.className = 'experimental-notice';
    const title = document.createElement('strong');
    title.textContent = t('experimentalFeature');
    const hint = document.createElement('span');
    hint.textContent = t('outfitsHint');
    notice.append(title, hint);

    const none = button(t('outfitNone'), 'outfit-wear outfit-none', () => wear(''));
    none.classList.toggle('active', !outfits.active);

    const list = document.createElement('div');
    list.className = 'outfit-list';
    if (!outfits.sets.length) list.append(paragraph('outfitEmpty'));
    for (const set of outfits.sets) {
      const row = document.createElement('div');
      row.className = 'outfit-item';
      row.dataset.outfit = set.id;
      const use = button(displayName(outfits, set), 'outfit-wear', () => wear(set.id));
      use.classList.toggle('active', outfits.active === set.id);
      const key = button(pendingKey === set.id ? t('pressKey') : set.key || t('unassignedKey'), 'hotkey outfit-key', () => {
        pendingKey = pendingKey === set.id ? '' : set.id;
        render();
      });
      key.title = t('assignKeyTitle');
      key.classList.toggle('listening', pendingKey === set.id);
      const edit = button(t(editing === set.id ? 'outfitDone' : 'outfitEdit'), 'outfit-edit', () => {
        editing = editing === set.id ? '' : set.id;
        // Editing wears the outfit, so every change shows on the avatar straight away.
        if (editing && deps.get().active !== set.id) { const next = clone(); next.active = set.id; save(next); } else render();
      });
      edit.classList.toggle('active', editing === set.id);
      const remove = button('×', 'outfit-remove', () => {
        const next = clone();
        next.sets = next.sets.filter((item) => item.id !== set.id);
        if (next.active === set.id) next.active = '';
        if (editing === set.id) editing = '';
        save(next);
      });
      remove.title = t('delete');
      row.append(use, key, edit, remove);
      list.append(row);
      if (editing === set.id) list.append(editor(set.id));
    }

    const add = button(t('outfitNew'), 'secondary outfit-add', () => {
      const current = clone();
      const set = newOutfit(current, '');
      current.sets.push(set);
      current.active = set.id;
      editing = set.id;
      save(current);
    });
    add.disabled = outfits.sets.length >= MAX_OUTFITS;
    host.replaceChildren(notice, none, list, add);
  }

  function editor(id: string): HTMLElement {
    const outfits = deps.get();
    const set = outfits.sets.find((item) => item.id === id)!;
    const box = document.createElement('div');
    box.className = 'outfit-editor';
    const nameLabel = document.createElement('label');
    nameLabel.textContent = `${t('name')} `;
    const name = document.createElement('input');
    name.type = 'text';
    name.className = 'text-input';
    name.maxLength = MAX_OUTFIT_NAME;
    name.spellcheck = false;
    name.value = set.name;
    name.placeholder = displayName(outfits, set);
    name.addEventListener('change', () => update(id, (item) => { item.name = name.value.trim().slice(0, MAX_OUTFIT_NAME); }));
    nameLabel.append(name);
    box.append(nameLabel);

    const parts = outfitParts(deps.getVrm());
    if (!parts.length) { box.append(paragraph('outfitNoParts')); return box; }
    const meshes = parts.filter((part) => part.kind === 'mesh');
    const shapes = parts.filter((part) => part.kind === 'shape');
    const hidden = new Set(set.hidden);
    const on = new Set(set.shapes);

    const heading = document.createElement('p');
    heading.className = 'subheading';
    heading.textContent = t('outfitParts');
    const bulk = document.createElement('div');
    bulk.className = 'outfit-bulk';
    bulk.append(
      button(t('outfitShowAll'), 'secondary', () => update(id, (item) => { item.hidden = item.hidden.filter((part) => !meshes.some((mesh) => mesh.id === part)); })),
      button(t('outfitHideAll'), 'secondary', () => update(id, (item) => { item.hidden = [...new Set([...item.hidden, ...meshes.map((mesh) => mesh.id)])]; }))
    );
    box.append(heading, bulk, partList(meshes, (part) => !hidden.has(part.id), (part, checked) => update(id, (item) => {
      item.hidden = checked ? item.hidden.filter((entry) => entry !== part.id) : [...item.hidden, part.id];
    })));
    if (shapes.length) {
      const shapeHeading = document.createElement('p');
      shapeHeading.className = 'subheading';
      shapeHeading.textContent = t('outfitToggles');
      box.append(shapeHeading, partList(shapes, (part) => on.has(part.id), (part, checked) => update(id, (item) => {
        item.shapes = checked ? [...item.shapes, part.id] : item.shapes.filter((entry) => entry !== part.id);
      })));
    }
    return box;
  }

  function partList(parts: OutfitPart[], checked: (part: OutfitPart) => boolean, change: (part: OutfitPart, checked: boolean) => void): HTMLElement {
    const list = document.createElement('div');
    list.className = 'outfit-parts';
    for (const part of parts) {
      const label = document.createElement('label');
      label.className = 'check outfit-part';
      label.title = part.detail ? `${part.label} (${part.detail})` : part.label;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = checked(part);
      input.addEventListener('change', () => change(part, input.checked));
      const text = document.createElement('span');
      text.textContent = part.label;
      label.append(input, text);
      list.append(label);
    }
    return list;
  }

  function update(id: string, change: (set: OutfitSet) => void): void {
    const next = clone();
    const set = next.sets.find((item) => item.id === id);
    if (!set) return;
    change(set);
    save(next);
  }

  function wear(id: string): void {
    const next = clone();
    next.active = id ? toggledActive(next, id) : '';
    // The editor follows what is worn, so its changes always show on the avatar.
    if (editing && editing !== next.active) editing = '';
    save(next);
  }

  function button(text: string, className: string, onClick: () => void): HTMLButtonElement {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = className;
    element.textContent = text;
    element.addEventListener('click', onClick);
    return element;
  }

  function paragraph(key: TranslationKey): HTMLElement {
    const element = document.createElement('p');
    element.className = 'hint';
    element.textContent = t(key);
    return element;
  }

  // Capture: a key being assigned must not also reach the app's own shortcuts.
  window.addEventListener('keydown', (event) => {
    if (!pendingKey) return;
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const id = pendingKey;
    pendingKey = '';
    const clear = event.key === 'Escape' || event.key === 'Delete' || event.key === 'Backspace';
    const key = clear ? '' : normalizeOutfitKey(event.key);
    const owner = keyTakenBy(key, `outfit:${id}`);
    if (owner) { deps.status(keyTakenMessage(t, owner), true); render(); return; }
    update(id, (set) => { set.key = key; });
  }, true);

  // Bubble, like the expression keys: typing in a field never switches an outfit.
  window.addEventListener('keydown', (event) => {
    if (pendingKey || event.repeat || event.ctrlKey || event.metaKey || event.altKey || !deps.canSwitch()) return;
    if ((event.target as HTMLElement | null)?.closest('input, select, textarea, [contenteditable="true"]')) return;
    // The Accessory Studio editor uses letter keys of its own.
    if (document.body.classList.contains('accessory-editing')) return;
    const outfits = deps.get();
    const set = outfitForKey(outfits, event.key);
    if (!set) return;
    event.preventDefault();
    wear(set.id);
    const worn = deps.get();
    deps.status(worn.active ? t('outfitWorn').replace('{name}', displayName(worn, set)) : t('outfitNone'));
  });

  return {
    mount,
    onAvatarLoaded() {
      const vrm = deps.getVrm();
      editing = '';
      if (vrm) indexOutfitParts(vrm);
      applyOutfit(vrm, deps.get());
      render();
    },
    refresh() {
      applyOutfit(deps.getVrm(), deps.get());
      render();
    },
    wear(id) {
      const outfits = deps.get();
      if (!deps.canSwitch() || (id && !outfits.sets.some((set) => set.id === id))) return false;
      if (outfits.active !== id) wear(id);
      return true;
    },
    displayName: (set) => displayName(deps.get(), set)
  };
}
