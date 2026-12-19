import type { Translate, TranslationKey } from '../locales';
import { keyTakenBy, keyTakenMessage, provideKeyUses, type KeyUse } from '../app/key-registry';
import { newAccessory, pngExpressions, spriteSlots, type PngAccessory, type PngExpression, type PngTuberConfig, type SpriteSlot } from './sprite-set';

/**
 * Experimental (1.2.0) PNGTuber modules: an expression set per emotion and image accessories,
 * each switched by a key. Their panel sits inside the PNGTuber panel; a rig without either
 * draws and behaves exactly as before.
 *
 * Keys are in-window, like the 3D expression keys (Expressions tab): they work while the app
 * has focus, also in Stream mode.
 */

export const expressionLabels: Record<PngExpression, TranslationKey> = {
  happy: 'pngExprHappy',
  angry: 'pngExprAngry',
  sad: 'pngExprSad',
  surprised: 'pngExprSurprised'
};

const slotLabels: Record<SpriteSlot, TranslationKey> = {
  idle: 'pngSlotIdle',
  talk: 'pngSlotTalk',
  blink: 'pngSlotBlink',
  talkBlink: 'pngSlotTalkBlink'
};

export interface ExtrasDeps {
  t: Translate;
  config: () => PngTuberConfig;
  /** Saves the rig; `images` when an image was added or removed and has to be (re)loaded. */
  changed: (images: boolean) => void;
  toUrl: (path: string) => Promise<string>;
  pickImage: () => Promise<string | undefined>;
  setStatus: (message: string, error?: boolean) => void;
  /** Is a rig on screen (keys do nothing otherwise). */
  active: () => boolean;
  /** The emotion picked by button or key, undefined for the base set. */
  heldExpression: () => PngExpression | undefined;
  setHeldExpression: (expression: PngExpression | undefined) => void;
}

export interface PngExtras {
  /** Redraws the lists from the config (after a rig is opened). */
  render(): void;
  dispose(): void;
}

type Binding = { kind: 'expression'; expression: PngExpression } | { kind: 'accessory'; id: string };

export function normalizeKey(key: string): string {
  return key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key;
}

const ACCESSORY_GROUP = 'png-accessory';

/** The rig's keys for the shared key check (key-registry.ts). */
export function pngKeyUses(config: PngTuberConfig, t: Translate): KeyUse[] {
  return [
    ...pngExpressions.map((expression) => ({ id: `png-expression:${expression}`, key: config.expressions[expression]?.key ?? '', name: `PNGTuber: ${t(expressionLabels[expression])}` })),
    ...config.accessories.map((accessory) => ({ id: `png-accessory:${accessory.id}`, key: accessory.key, name: `PNGTuber: ${accessory.name || t('pngAccessoriesTitle')}`, shareGroup: ACCESSORY_GROUP }))
  ];
}

export function mountPngExtras(section: HTMLElement, deps: ExtrasDeps): PngExtras {
  const { t } = deps;
  const notice = (hint: TranslationKey) => `<div class="experimental-notice"><strong>${t('experimentalFeature')}</strong><span>${t(hint)}</span></div>`;
  const host = document.createElement('div');
  host.className = 'png-extras';
  host.innerHTML = `
    <details class="png-extra png-expressions">
      <summary>${t('pngExpressionsTitle')} <span class="module-badge">${t('experimentalFeature')}</span></summary>
      ${notice('pngExpressionsHint')}
      <div class="png-expression-list"></div>
      <button type="button" class="secondary png-expression-neutral">${t('pngExpressionNeutral')}</button>
    </details>
    <details class="png-extra png-accessories">
      <summary>${t('pngAccessoriesTitle')} <span class="module-badge">${t('experimentalFeature')}</span></summary>
      ${notice('pngAccessoriesHint')}
      <div class="png-accessory-list"></div>
      <button type="button" class="secondary png-accessory-add">${t('pngAddAccessory')}</button>
    </details>`;
  // Above the hint line that closes the panel.
  const hint = section.querySelector(':scope > .hint');
  if (hint) hint.before(host); else section.append(host);

  const expressionList = host.querySelector<HTMLElement>('.png-expression-list')!;
  const accessoryList = host.querySelector<HTMLElement>('.png-accessory-list')!;
  let pending: Binding | undefined;

  const thumb = (target: HTMLElement, path: string | undefined) => {
    if (!path) { target.textContent = '+'; return; }
    const image = document.createElement('img');
    image.alt = '';
    image.addEventListener('error', () => { target.textContent = '!'; });
    deps.toUrl(path).then((url) => { image.src = url; target.replaceChildren(image); }, () => { target.textContent = '!'; });
  };

  const keyText = (key: string) => key || t('unassignedKey');

  const renderExpressions = () => {
    const config = deps.config();
    const held = deps.heldExpression();
    expressionList.replaceChildren(...pngExpressions.map((expression) => {
      const set = config.expressions[expression];
      const row = document.createElement('div');
      row.className = 'png-expression';
      row.dataset.expression = expression;
      const head = document.createElement('div');
      head.className = 'png-expression-head';
      const use = document.createElement('button');
      use.type = 'button';
      use.className = 'png-expression-use';
      use.textContent = t(expressionLabels[expression]);
      use.disabled = !set?.paths.idle;
      use.classList.toggle('active', held === expression);
      use.addEventListener('click', () => {
        deps.setHeldExpression(held === expression ? undefined : expression);
        renderExpressions();
      });
      const key = document.createElement('button');
      key.type = 'button';
      key.className = 'hotkey png-key';
      key.title = t('assignKeyTitle');
      key.textContent = keyText(set?.key ?? '');
      key.classList.toggle('listening', pending?.kind === 'expression' && pending.expression === expression);
      key.addEventListener('click', () => { pending = { kind: 'expression', expression }; renderExpressions(); renderAccessories(); });
      head.append(use, key);

      const slots = document.createElement('div');
      slots.className = 'png-expression-slots';
      for (const slot of spriteSlots) {
        const cell = document.createElement('div');
        cell.className = 'png-slot';
        const pick = document.createElement('button');
        pick.type = 'button';
        pick.className = 'png-thumb';
        pick.title = `${t(slotLabels[slot])} · ${t(set?.paths[slot] ? 'pngChange' : 'pngPick')}`;
        thumb(pick, set?.paths[slot]);
        pick.addEventListener('click', () => void (async () => {
          const picked = await deps.pickImage();
          if (!picked) return;
          const current = deps.config();
          const entry = current.expressions[expression] ?? { paths: {}, key: '' };
          entry.paths[slot] = picked;
          current.expressions[expression] = entry;
          deps.changed(true);
          renderExpressions();
        })());
        const caption = document.createElement('small');
        caption.textContent = t(slotLabels[slot]);
        cell.append(pick, caption);
        if (set?.paths[slot]) {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'png-thumb-remove';
          remove.textContent = '×';
          remove.title = t('pngRemove');
          remove.addEventListener('click', () => {
            const entry = deps.config().expressions[expression];
            if (!entry) return;
            delete entry.paths[slot];
            // Without its idle image the emotion cannot be shown, so it stops being the held one.
            if (slot === 'idle' && deps.heldExpression() === expression) deps.setHeldExpression(undefined);
            deps.changed(true);
            renderExpressions();
          });
          cell.append(remove);
        }
        slots.append(cell);
      }
      row.append(head, slots);
      return row;
    }));
  };

  const slider = (label: string, min: number, max: number, step: number, value: number, onInput: (value: number) => void) => {
    const wrapper = document.createElement('label');
    wrapper.textContent = `${label} `;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.addEventListener('input', () => onInput(Number(input.value)));
    wrapper.append(input);
    return wrapper;
  };

  const renderAccessories = () => {
    const config = deps.config();
    if (!config.accessories.length) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = t('pngNoAccessories');
      accessoryList.replaceChildren(empty);
      return;
    }
    accessoryList.replaceChildren(...config.accessories.map((accessory) => {
      const update = (patch: Partial<PngAccessory>, images = false) => {
        Object.assign(accessory, patch);
        deps.changed(images);
      };
      const row = document.createElement('div');
      row.className = 'png-accessory';
      row.dataset.accessory = accessory.id;
      const head = document.createElement('div');
      head.className = 'png-accessory-head';
      const visible = document.createElement('input');
      visible.type = 'checkbox';
      visible.checked = accessory.visible;
      visible.title = t('pngAccessoryVisible');
      visible.className = 'png-accessory-visible';
      visible.addEventListener('change', () => update({ visible: visible.checked }));
      const picture = document.createElement('button');
      picture.type = 'button';
      picture.className = 'png-thumb';
      picture.title = t('pngChange');
      thumb(picture, accessory.path);
      picture.addEventListener('click', () => void (async () => {
        const picked = await deps.pickImage();
        if (!picked) return;
        update({ path: picked }, true);
        renderAccessories();
      })());
      const name = document.createElement('input');
      name.type = 'text';
      name.maxLength = 32;
      name.spellcheck = false;
      name.value = accessory.name;
      name.placeholder = t('pngName');
      name.addEventListener('change', () => update({ name: name.value.trim() }));
      const key = document.createElement('button');
      key.type = 'button';
      key.className = 'hotkey png-key';
      key.title = t('assignKeyTitle');
      key.textContent = keyText(accessory.key);
      key.classList.toggle('listening', pending?.kind === 'accessory' && pending.id === accessory.id);
      key.addEventListener('click', () => { pending = { kind: 'accessory', id: accessory.id }; renderAccessories(); renderExpressions(); });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'png-accessory-remove';
      remove.textContent = '×';
      remove.title = t('delete');
      remove.addEventListener('click', () => {
        const current = deps.config();
        current.accessories = current.accessories.filter((entry) => entry.id !== accessory.id);
        deps.changed(true);
        renderAccessories();
      });
      head.append(visible, picture, name, key, remove);

      const grid = document.createElement('div');
      grid.className = 'png-accessory-grid';
      const behind = document.createElement('label');
      behind.className = 'check';
      const behindInput = document.createElement('input');
      behindInput.type = 'checkbox';
      behindInput.checked = accessory.behind;
      behindInput.addEventListener('change', () => update({ behind: behindInput.checked }));
      behind.append(behindInput, ` ${t('pngAccessoryBehind')}`);
      grid.append(
        slider(t('positionX'), -1, 1, 0.005, accessory.x, (value) => update({ x: value })),
        slider(t('positionY'), -1, 1, 0.005, accessory.y, (value) => update({ y: value })),
        slider(t('pngScale'), 0.05, 2, 0.01, accessory.scale, (value) => update({ scale: value })),
        slider(t('rotation'), -180, 180, 1, accessory.rotation, (value) => update({ rotation: value })),
        behind
      );
      row.append(head, grid);
      return row;
    }));
  };

  host.querySelector('.png-expression-neutral')!.addEventListener('click', () => {
    deps.setHeldExpression(undefined);
    renderExpressions();
  });

  host.querySelector('.png-accessory-add')!.addEventListener('click', () => void (async () => {
    const picked = await deps.pickImage();
    if (!picked) return;
    const file = picked.split(/[\\/]/).pop() ?? '';
    deps.config().accessories.push(newAccessory(picked, file.replace(/\.[a-z0-9]+$/i, '').slice(0, 32)));
    deps.changed(true);
    renderAccessories();
  })());

  // Capture phase, ahead of the app's own keys, only while a key is being assigned.
  const captureKey = (event: KeyboardEvent) => {
    if (!pending) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const binding = pending;
    pending = undefined;
    const clear = event.key === 'Escape' || event.key === 'Delete' || event.key === 'Backspace';
    const key = clear ? '' : normalizeKey(event.key);
    // Accessories may share a key on purpose (one key shows a whole set).
    const owner = binding.kind === 'expression' ? keyTakenBy(key, `png-expression:${binding.expression}`) : keyTakenBy(key, `png-accessory:${binding.id}`, ACCESSORY_GROUP);
    if (owner) {
      deps.setStatus(keyTakenMessage(t, owner), true);
    } else {
      const config = deps.config();
      if (binding.kind === 'expression') {
        const entry = config.expressions[binding.expression] ?? { paths: {}, key: '' };
        entry.key = key;
        config.expressions[binding.expression] = entry;
      } else {
        const accessory = config.accessories.find((entry) => entry.id === binding.id);
        if (accessory) accessory.key = key;
      }
      deps.changed(false);
    }
    renderExpressions();
    renderAccessories();
  };

  // Bubble phase, like the 3D expression keys: typing in a field never triggers them.
  const onKey = (event: KeyboardEvent) => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || !deps.active()) return;
    if ((event.target as HTMLElement | null)?.closest('input, select, textarea, [contenteditable="true"]')) return;
    const key = normalizeKey(event.key);
    const config = deps.config();
    let handled = false;
    const expression = pngExpressions.find((name) => config.expressions[name]?.key === key && config.expressions[name]?.paths.idle);
    if (expression) {
      // Pressing the emotion that is on goes back to the base set.
      deps.setHeldExpression(deps.heldExpression() === expression ? undefined : expression);
      handled = true;
    }
    // One key may show or hide several accessories at once (an outfit).
    const toggled = config.accessories.filter((accessory) => accessory.key === key);
    for (const accessory of toggled) accessory.visible = !accessory.visible;
    if (toggled.length) { deps.changed(false); handled = true; }
    if (!handled) return;
    event.preventDefault();
    renderExpressions();
    if (toggled.length) renderAccessories();
  };

  window.addEventListener('keydown', captureKey, true);
  window.addEventListener('keydown', onKey);
  // Only while a rig is on screen: its keys do nothing otherwise, so they take no key from the 3D avatar.
  const unprovideKeys = provideKeyUses('pngtuber', () => deps.active() ? pngKeyUses(deps.config(), t) : []);

  return {
    render() {
      pending = undefined;
      renderExpressions();
      renderAccessories();
    },
    dispose() {
      window.removeEventListener('keydown', captureKey, true);
      window.removeEventListener('keydown', onKey);
      unprovideKeys();
      host.remove();
    }
  };
}
