/**
 * The gesture binding control of an expression row: a compact button showing
 * the bound gesture, which opens a popover with the hand choice (either,
 * left, right or both) and a grid of every gesture. Works with a mouse, a
 * keyboard (arrows move in the grid, Escape closes) and touch.
 */
import { HAND_GESTURES, type HandGesture } from './hand-pose';
import { gestureHandIcon, gestureIcon } from './gesture-icons';
import { GESTURE_HANDS, type BindableGesture, type GestureBinding, type GestureHand } from './settings';
import type { Translate, TranslationKey } from '../locales';

const GESTURE_LABELS: Readonly<Record<HandGesture, TranslationKey>> = {
  none: 'gestureNone', open: 'handGestureOpen', fist: 'handGestureFist', victory: 'handGestureVictory', 'thumbs-up': 'handGestureThumbsUp', 'thumbs-down': 'handGestureThumbsDown',
  pointing: 'handGesturePointing', ok: 'handGestureOk', rock: 'handGestureRock', 'love-you': 'handGestureLoveYou', 'call-me': 'handGestureCallMe', 'finger-heart': 'handGestureFingerHeart'
};
const HAND_LABELS: Readonly<Record<GestureHand, TranslationKey>> = { any: 'gestureHandAny', left: 'gestureHandLeft', right: 'gestureHandRight', both: 'gestureHandBoth' };
/** Grid order: no gesture first, then every gesture in the order the UI lists them. */
const GRID: readonly HandGesture[] = ['none', ...HAND_GESTURES];
const GRID_COLUMNS = 4;

export function gestureLabel(gesture: HandGesture, t: Translate): string { return t(GESTURE_LABELS[gesture]); }

/** What the trigger button shows for `binding`, and how a screen reader names it. */
function describe(binding: GestureBinding | undefined, t: Translate): { html: string; label: string } {
  if (!binding) return { html: gestureIcon('none', 'gesture-icon unbound'), label: `${t('handGestureBindTitle')}: ${t('gestureNone')}` };
  const right = binding.hand === 'both' ? binding.rightGesture ?? binding.gesture : undefined;
  const gestures = right && right !== binding.gesture ? `${gestureLabel(binding.gesture, t)} + ${gestureLabel(right, t)}` : gestureLabel(binding.gesture, t);
  return {
    html: gestureIcon(binding.gesture) + (right && right !== binding.gesture ? gestureIcon(right) : '') + (binding.hand === 'any' ? '' : gestureHandIcon(binding.hand, 'gesture-hand-icon mini')),
    label: `${t('handGestureBindTitle')}: ${gestures} · ${t(HAND_LABELS[binding.hand])}`
  };
}

/** The row button for `expression`. Clicks are handled by the picker created with createGesturePicker. */
export function gestureTriggerHtml(expression: string, binding: GestureBinding | undefined, t: Translate, escape: (value: string) => string): string {
  const { html, label } = describe(binding, t);
  return `<button type="button" class="gesture-trigger${binding ? ' bound' : ''}" data-gesture-expression="${escape(expression)}" aria-haspopup="dialog" aria-expanded="false" title="${escape(label)}" aria-label="${escape(label)}">${html}</button>`;
}

export interface GesturePicker { close(): void; dispose(): void }

/**
 * Opens the popover for any `[data-gesture-expression]` button inside `root`.
 * `read` gives the current binding of an expression and `write` stores a new
 * one (undefined removes it).
 */
export function createGesturePicker(root: HTMLElement, t: Translate, read: (expression: string) => GestureBinding | undefined, write: (expression: string, binding: GestureBinding | undefined) => void): GesturePicker {
  let popover: HTMLElement | undefined;
  let trigger: HTMLButtonElement | undefined;
  let expression = '';
  // Being edited: `gesture` is undefined until one is picked; with `both`, `right` is the right hand's.
  let hand: GestureHand = 'any';
  let gesture: BindableGesture | undefined;
  let right: BindableGesture | undefined;
  let slot: 'left' | 'right' = 'left';

  const build = (): HTMLElement => {
    const element = document.createElement('div');
    element.className = 'gesture-popover';
    element.setAttribute('role', 'dialog');
    element.setAttribute('aria-label', t('gesturePickerTitle'));
    element.hidden = true;
    element.innerHTML = `
      <div class="gp-head"><strong>${t('gesturePickerTitle')}</strong><span class="gp-expression"></span></div>
      <div class="gp-hands" role="radiogroup" aria-label="${t('gestureHandLabel')}">${GESTURE_HANDS.map((value) => `<button type="button" role="radio" data-gp-hand="${value}" title="${t(HAND_LABELS[value])}">${gestureHandIcon(value)}<span>${t(HAND_LABELS[value])}</span></button>`).join('')}</div>
      <div class="gp-slots" hidden>${(['left', 'right'] as const).map((side) => `<button type="button" data-gp-slot="${side}" aria-pressed="false">${gestureHandIcon(side)}<span>${t(side === 'left' ? 'gestureHandLeft' : 'gestureHandRight')}</span><i class="gp-slot-gesture"></i></button>`).join('')}</div>
      <div class="gp-grid" role="listbox" aria-label="${t('gesturePickerTitle')}">${GRID.map((value) => `<button type="button" role="option" data-gp-gesture="${value}" tabindex="-1">${gestureIcon(value)}<span>${gestureLabel(value, t)}</span></button>`).join('')}</div>
      <p class="gp-hint" hidden>${t('gestureBothHint')}</p>`;
    element.addEventListener('click', onPopoverClick);
    element.addEventListener('keydown', onPopoverKey);
    document.body.append(element);
    return element;
  };

  /** Shows `binding` on the row button that opened the popover. */
  const commitTrigger = (binding: GestureBinding | undefined) => {
    if (!trigger?.isConnected) return;
    const { html, label } = describe(binding, t);
    trigger.innerHTML = html;
    trigger.title = label;
    trigger.setAttribute('aria-label', label);
    trigger.classList.toggle('bound', Boolean(binding));
  };

  const commit = () => {
    const binding: GestureBinding | undefined = gesture
      ? hand === 'both' && right && right !== gesture ? { gesture, hand, rightGesture: right } : { gesture, hand }
      : undefined;
    // A hand choice without a gesture yet is only a draft.
    if (!binding) return;
    write(expression, binding);
    commitTrigger(binding);
  };

  /** The gesture the grid shows as chosen: the active slot's with both hands. */
  const chosen = (): HandGesture => (hand === 'both' && slot === 'right' ? right : gesture) ?? 'none';

  const sync = () => {
    if (!popover) return;
    popover.querySelectorAll<HTMLButtonElement>('[data-gp-hand]').forEach((button) => {
      const active = button.dataset.gpHand === hand;
      button.setAttribute('aria-checked', String(active));
      button.tabIndex = active ? 0 : -1;
    });
    const both = hand === 'both';
    popover.querySelector<HTMLElement>('.gp-slots')!.hidden = !both;
    popover.querySelector<HTMLElement>('.gp-hint')!.hidden = !both;
    popover.querySelectorAll<HTMLButtonElement>('[data-gp-slot]').forEach((button) => {
      const side = button.dataset.gpSlot as 'left' | 'right';
      button.setAttribute('aria-pressed', String(side === slot));
      const value = side === 'left' ? gesture : right;
      button.querySelector('.gp-slot-gesture')!.innerHTML = gestureIcon(value ?? 'none', value ? 'gesture-icon' : 'gesture-icon unbound');
    });
    const selected = chosen();
    popover.querySelectorAll<HTMLButtonElement>('[data-gp-gesture]').forEach((button) => {
      const active = button.dataset.gpGesture === selected;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    });
  };

  const place = () => {
    if (!popover || !trigger) return;
    const anchor = trigger.getBoundingClientRect();
    const margin = 8;
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const left = Math.min(Math.max(margin, anchor.right - width), window.innerWidth - width - margin);
    const below = window.innerHeight - anchor.bottom - margin;
    const above = anchor.top - margin;
    const top = below >= height || below >= above ? Math.min(anchor.bottom + 4, window.innerHeight - height - margin) : Math.max(margin, anchor.top - height - 4);
    popover.style.left = `${Math.max(margin, left)}px`;
    popover.style.top = `${Math.max(margin, top)}px`;
  };

  const open = (button: HTMLButtonElement) => {
    popover ??= build();
    trigger = button;
    expression = button.dataset.gestureExpression ?? '';
    const binding = read(expression);
    hand = binding?.hand ?? 'any';
    gesture = binding?.gesture;
    right = binding?.hand === 'both' ? binding.rightGesture ?? binding.gesture : undefined;
    slot = 'left';
    popover.querySelector('.gp-expression')!.textContent = button.closest('.expression-item')?.querySelector('[data-expression]')?.textContent ?? expression;
    popover.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    sync();
    place();
    popover.querySelector<HTMLButtonElement>('[data-gp-gesture][tabindex="0"]')?.focus({ preventScroll: true });
    window.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', closeOnResize);
  };

  function close(restoreFocus = false): void {
    if (!popover || popover.hidden) return;
    popover.hidden = true;
    trigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && trigger?.isConnected) trigger.focus();
    trigger = undefined;
    window.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', closeOnResize);
  }
  const closeOnResize = () => close();

  function onOutside(event: Event): void {
    const target = event.target as Node;
    if (popover?.contains(target) || trigger?.contains(target)) return;
    close();
  }
  // The popover is fixed while the sidebar scrolls under it: follow it, or let go once it is out of view.
  function onScroll(event: Event): void {
    if (popover?.contains(event.target as Node)) return;
    if (!trigger?.isConnected) { close(); return; }
    const anchor = trigger.getBoundingClientRect();
    if (anchor.bottom < 0 || anchor.top > window.innerHeight) close(); else place();
  }

  function pickGesture(value: HandGesture): void {
    if (value === 'none') {
      gesture = undefined;
      right = undefined;
      write(expression, undefined);
      commitTrigger(undefined);
      close(true);
      return;
    }
    if (hand !== 'both') {
      gesture = value;
      commit();
      close(true);
      return;
    }
    // Both hands: fill the active slot; a first pick fills both, then the right hand is next.
    if (slot === 'left') {
      if (!right) right = value;
      gesture = value;
      slot = 'right';
    } else {
      right = value;
      if (!gesture) gesture = value;
    }
    commit();
    sync();
  }

  function onPopoverClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    const handButton = target.closest<HTMLButtonElement>('[data-gp-hand]');
    if (handButton) {
      const next = handButton.dataset.gpHand as GestureHand;
      if (next === 'both' && hand !== 'both') { right = gesture; slot = 'left'; }
      hand = next;
      commit();
      sync();
      return;
    }
    const slotButton = target.closest<HTMLButtonElement>('[data-gp-slot]');
    if (slotButton) {
      slot = slotButton.dataset.gpSlot as 'left' | 'right';
      sync();
      popover?.querySelector<HTMLButtonElement>('[data-gp-gesture][tabindex="0"]')?.focus();
      return;
    }
    const gestureButton = target.closest<HTMLButtonElement>('[data-gp-gesture]');
    if (gestureButton) pickGesture(gestureButton.dataset.gpGesture as HandGesture);
  }

  function onPopoverKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    const target = event.target as HTMLElement;
    const cell = target.closest<HTMLButtonElement>('[data-gp-gesture]');
    const radio = target.closest<HTMLButtonElement>('[data-gp-hand]');
    if (cell) {
      const index = GRID.indexOf(cell.dataset.gpGesture as HandGesture);
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowDown' ? GRID_COLUMNS : event.key === 'ArrowUp' ? -GRID_COLUMNS : 0;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? GRID.length - 1 : step ? index + step : -1;
      if (next < 0 || next >= GRID.length) return;
      event.preventDefault();
      const cells = popover!.querySelectorAll<HTMLButtonElement>('[data-gp-gesture]');
      cells.forEach((other, position) => { other.tabIndex = position === next ? 0 : -1; });
      cells[next].focus();
    } else if (radio && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      // Radio group: arrows move the choice, as native radios do.
      event.preventDefault();
      const index = GESTURE_HANDS.indexOf(radio.dataset.gpHand as GestureHand);
      const next = GESTURE_HANDS[(index + (event.key === 'ArrowRight' ? 1 : GESTURE_HANDS.length - 1)) % GESTURE_HANDS.length];
      popover!.querySelector<HTMLButtonElement>(`[data-gp-hand="${next}"]`)?.click();
      popover!.querySelector<HTMLButtonElement>(`[data-gp-hand="${next}"]`)?.focus();
    }
  }

  const onRootClick = (event: MouseEvent) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-gesture-expression]');
    if (!button) return;
    if (trigger === button && popover && !popover.hidden) close();
    else open(button);
  };
  root.addEventListener('click', onRootClick);

  return {
    close: () => close(),
    dispose() {
      close();
      root.removeEventListener('click', onRootClick);
      popover?.remove();
    }
  };
}
