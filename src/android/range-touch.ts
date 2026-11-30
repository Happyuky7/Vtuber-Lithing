/**
 * Sliders on a phone only move on a deliberate sideways drag.
 *
 * A native range input takes the value under the finger as soon as it is touched and
 * keeps following it, even while the page scrolls (Blink moves it in the touch
 * events' default handler, which still runs for the uncancelable touchmoves of a
 * scroll). So scrolling a settings page or the editor sheet with a thumb that lands
 * on a slider, or stopping a fling with it, changed the setting.
 *
 * On the mobile layout sliders therefore take no pointer input themselves
 * (pointer-events: none in mobile-native.css, under :root[data-range-touch]) and this
 * module drives them: a touch on a slider does nothing until the finger has
 * travelled far enough to show its direction. Mostly vertical, and the page scrolls
 * (the slider's row has touch-action: pan-y); mostly horizontal, and the slider
 * follows the finger, firing `input` while it moves and `change` when it is lifted,
 * like the native control. A tap leaves the value alone. A mouse (DeX, a desktop
 * preview) drags at once, as it would natively. The keyboard and TalkBack's
 * adjust actions go to the input itself and are untouched.
 */

/** Travel, in CSS pixels, before the direction of a touch is decided. */
const slop = 8;
/** Extra height around a slider that still counts as touching it. */
const reach = 12;

interface Gesture {
  input: HTMLInputElement;
  pointerId: number;
  startX: number;
  startY: number;
  dragging: boolean;
  changed: boolean;
}

/**
 * The thumb's diameter: the track it travels along is that much shorter than the input.
 * Chrome reports the input's own width for the ::-webkit-slider-thumb pseudo-element,
 * so the size comes from --m-range-thumb (mobile-native.css), set next to the thumb rule.
 */
function thumbWidth(input: HTMLInputElement, inputWidth: number): number {
  const width = parseFloat(getComputedStyle(input).getPropertyValue('--m-range-thumb'));
  return Number.isFinite(width) && width > 0 && width < inputWidth / 2 ? width : Math.min(26, inputWidth / 4);
}

/** The value under `clientX`, snapped to the slider's step like the native control. */
function valueAt(input: HTMLInputElement, clientX: number): string {
  const rect = input.getBoundingClientRect();
  const thumb = thumbWidth(input, rect.width);
  const usable = Math.max(1, rect.width - thumb);
  let ratio = (clientX - rect.left - thumb / 2) / usable;
  if (getComputedStyle(input).direction === 'rtl') ratio = 1 - ratio;
  ratio = Math.min(1, Math.max(0, ratio));
  const min = input.min === '' ? 0 : Number(input.min);
  const max = input.max === '' ? 100 : Number(input.max);
  let value = min + ratio * (max - min);
  if (input.step !== 'any') {
    const step = Number(input.step) > 0 ? Number(input.step) : 1;
    value = min + Math.round((value - min) / step) * step;
    // Keep the step's decimals so 0.1 steps do not print as 0.30000000000000004.
    const decimals = (String(step).split('.')[1] ?? '').length;
    value = Number(value.toFixed(decimals));
  }
  return String(Math.min(max, Math.max(min, value)));
}

/**
 * The enabled slider under a point. The slider itself is not hit-testable, so look
 * through the few ancestors of whatever was touched (its label or row).
 */
function rangeAt(target: EventTarget | null, x: number, y: number): HTMLInputElement | undefined {
  let scope = target instanceof Element ? target : null;
  for (let depth = 0; scope && depth < 4; depth += 1, scope = scope.parentElement) {
    for (const input of scope.querySelectorAll<HTMLInputElement>('input[type="range"]')) {
      if (input.disabled) continue;
      const rect = input.getBoundingClientRect();
      if (!rect.width) continue;
      if (x >= rect.left && x <= rect.right && y >= rect.top - reach && y <= rect.bottom + reach) return input;
    }
    if (scope.matches('label, .m-group, .m-sheet, details, section')) break;
  }
  return undefined;
}

export function installRangeTouch(): () => void {
  const root = document.documentElement;
  root.dataset.rangeTouch = '';
  let gesture: Gesture | undefined;

  const update = (event: PointerEvent) => {
    if (!gesture) return;
    const { input } = gesture;
    const next = valueAt(input, event.clientX);
    if (next === input.value) return;
    input.value = next;
    gesture.changed = true;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const start = (event: PointerEvent) => {
    if (!gesture) return;
    gesture.dragging = true;
    gesture.input.classList.add('m-range-dragging');
    update(event);
  };

  const onDown = (event: PointerEvent) => {
    if (!event.isPrimary || event.button > 0) return;
    const input = rangeAt(event.target, event.clientX, event.clientY);
    if (!input) return;
    gesture = { input, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, dragging: false, changed: false };
    // A mouse has no scrolling to tell apart: it drags at once, the way the native slider does.
    if (event.pointerType === 'mouse') { event.preventDefault(); input.focus({ preventScroll: true }); start(event); }
  };

  const onMove = (event: PointerEvent) => {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (!gesture.dragging) {
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      if (Math.hypot(dx, dy) < slop) return;
      // Vertical first: a scroll, which the browser takes over (it sends pointercancel).
      if (Math.abs(dy) >= Math.abs(dx)) { gesture = undefined; return; }
      start(event);
      return;
    }
    if (event.cancelable) event.preventDefault();
    update(event);
  };

  const onEnd = (event: PointerEvent) => {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const { input, dragging, changed } = gesture;
    gesture = undefined;
    if (!dragging) return;
    input.classList.remove('m-range-dragging');
    if (changed) input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const options = { capture: true, passive: false } as const;
  document.addEventListener('pointerdown', onDown, options);
  document.addEventListener('pointermove', onMove, options);
  document.addEventListener('pointerup', onEnd, true);
  document.addEventListener('pointercancel', onEnd, true);
  return () => {
    delete root.dataset.rangeTouch;
    document.removeEventListener('pointerdown', onDown, options);
    document.removeEventListener('pointermove', onMove, options);
    document.removeEventListener('pointerup', onEnd, true);
    document.removeEventListener('pointercancel', onEnd, true);
  };
}
