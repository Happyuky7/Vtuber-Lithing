import type { Translate } from '../locales';
import { icon } from '../app/icons';

/**
 * Touch controls for the avatar.
 *
 * installMouseControls() in main.ts drives a single pointer (drag to move) and
 * reaches rotate, roll and zoom through the right button, Shift and the wheel --
 * none of which a finger produces.
 *
 * The listeners here go on #canvas-host rather than the canvas itself. Both
 * would otherwise sit on the same element, where the DOM invokes listeners in
 * registration order and ignores the capture flag, so main.ts (registered first)
 * would win and keep re-applying the transform it captured when the gesture
 * started -- which is what made rotation snap back. Capturing on the parent
 * genuinely runs first, so stopPropagation() there keeps the canvas quiet.
 */

export type GestureMode = 'move' | 'rotate';

function driveRange(root: HTMLElement, selector: string, delta: number): void {
  const input = root.querySelector<HTMLInputElement>(selector);
  if (!input || delta === 0) return;
  const min = Number(input.min);
  const max = Number(input.max);
  const step = Number(input.step) || 1;
  const current = Number(input.value);
  // Rotation sliders step in whole degrees, so sub-step deltas would be snapped
  // away by the browser and the gesture would feel dead.
  const target = Math.min(max, Math.max(min, current + delta));
  const next = Math.round(target / step) * step;
  if (next === current) return;
  input.value = String(next);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

interface Gesture {
  centroid: { x: number; y: number };
  spread: number;
}

function readGesture(touches: TouchList): Gesture {
  let x = 0;
  let y = 0;
  for (let index = 0; index < touches.length; index += 1) {
    x += touches[index].clientX;
    y += touches[index].clientY;
  }
  return {
    centroid: { x: x / touches.length, y: y / touches.length },
    spread: touches.length >= 2
      ? Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY)
      : 0
  };
}

export interface TouchControls {
  setMode(mode: GestureMode): void;
  mode(): GestureMode;
  dispose(): void;
}

export function installTouchControls(root: HTMLElement, t: Translate): TouchControls {
  const host = root.querySelector<HTMLElement>('#canvas-host');
  const hudActions = root.querySelector<HTMLElement>('.hud-actions');
  if (!host) return { setMode: () => undefined, mode: () => 'move', dispose: () => undefined };

  const disposers: Array<() => void> = [];
  const on = (target: EventTarget, type: string, handler: EventListener, options?: AddEventListenerOptions) => {
    target.addEventListener(type, handler, options);
    disposers.push(() => target.removeEventListener(type, handler, options));
  };

  let locked = false;
  let mode: GestureMode = 'move';
  let activeTouches = 0;

  // ---- Lock toggle in the HUD.
  let lockButton: HTMLButtonElement | undefined;
  if (hudActions) {
    lockButton = document.createElement('button');
    lockButton.type = 'button';
    lockButton.className = 'm-lock-button';
    lockButton.title = t('lockAvatar');
    lockButton.setAttribute('aria-label', t('lockAvatar'));
    lockButton.setAttribute('aria-pressed', 'false');
    lockButton.innerHTML = icon('unlock');
    on(lockButton, 'click', () => {
      locked = !locked;
      lockButton!.innerHTML = icon(locked ? 'lock' : 'unlock');
      lockButton!.setAttribute('aria-pressed', String(locked));
      lockButton!.setAttribute('aria-label', locked ? t('unlockAvatar') : t('lockAvatar'));
      lockButton!.classList.toggle('m-locked', locked);
      lockButton!.title = locked ? t('unlockAvatar') : t('lockAvatar');
      document.body.classList.toggle('m-transform-locked', locked);
    });
    hudActions.append(lockButton);
  }

  /**
   * A sprite rig has no camera framing or model rotation, and those sliders are
   * hidden but still in the DOM, so the two-finger gestures would quietly move
   * controls nobody can see. The sprite has its own drag instead.
   */
  const spriteActive = () => document.body.classList.contains('avatar-kind-png');

  /** True when main.ts must not see this gesture at all. */
  const shouldBlock = () => !spriteActive() && (locked || activeTouches >= 2 || (activeTouches === 1 && mode === 'rotate'));
  /** The Expression Studio frames the face itself; the avatar must not move under it. */
  const studioOpen = () => document.body.classList.contains('expression-studio-open');

  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    on(host, type, (event) => {
      if (shouldBlock()) event.stopPropagation();
    }, { capture: true });
  }

  let previous: Gesture | undefined;

  on(host, 'touchstart', (event) => {
    const touch = event as TouchEvent;
    activeTouches = touch.touches.length;
    previous = locked ? undefined : readGesture(touch.touches);
  }, { capture: true, passive: true });

  on(host, 'touchmove', (event) => {
    const touch = event as TouchEvent;
    activeTouches = touch.touches.length;
    if (locked || studioOpen()) { previous = undefined; return; }

    if (spriteActive()) { previous = undefined; return; }
    const current = readGesture(touch.touches);
    if (!previous) { previous = current; return; }
    const dx = current.centroid.x - previous.centroid.x;
    const dy = current.centroid.y - previous.centroid.y;

    if (activeTouches >= 2) {
      // Two fingers: pinch zooms, dragging rotates. Both at once feels natural.
      driveRange(root, '#camera-distance', -(current.spread - previous.spread) * 0.012);
      driveRange(root, '#avatar-rotation', dx * 0.4);
      driveRange(root, '#avatar-rotation-x', dy * 0.3);
      previous = current;
      event.preventDefault();
      return;
    }

    if (activeTouches === 1 && mode === 'rotate') {
      driveRange(root, '#avatar-rotation', dx * 0.5);
      driveRange(root, '#avatar-rotation-x', dy * 0.4);
      previous = current;
      event.preventDefault();
      return;
    }

    // One finger in move mode: let main.ts do what it already does well.
    previous = current;
  }, { capture: true, passive: false });

  const endTouch = (event: Event) => {
    const touch = event as TouchEvent;
    activeTouches = touch.touches.length;
    previous = activeTouches > 0 && !locked ? readGesture(touch.touches) : undefined;
  };
  on(host, 'touchend', endTouch, { capture: true, passive: true });
  on(host, 'touchcancel', endTouch, { capture: true, passive: true });

  return {
    setMode(next) {
      mode = next;
      document.body.classList.toggle('m-rotate-mode', next === 'rotate');
    },
    mode: () => mode,
    dispose() {
      for (const dispose of disposers.splice(0)) dispose();
      lockButton?.remove();
      document.body.classList.remove('m-transform-locked', 'm-rotate-mode');
    }
  };
}
