import { reducedMotion } from '../app/accessibility';

/**
 * The small things that make a web view feel like an Android app rather than a web
 * page: no pinch or double-tap zoom of the interface, a Material ripple on tap,
 * system-bar insets from MainActivity.kt when the web view does not report them,
 * and a focused field kept above the soft keyboard. Mobile layout only.
 */

/** Controls that get a ripple; everything else keeps its plain pressed state. */
const rippleTargets = [
  '.m-nav-item', '.m-home-nav-item', '.m-list-item', '.m-menu-item', '.m-icon-button', '.m-fab',
  '.profile-open', '.profile-card-actions button', '.m-sheet button.secondary', '.m-sheet button.primary',
  '.m-group > button', '.settings-pane button.secondary', '.avatar-type-switch button', '.hud-actions button',
  '.m-scene-bar button', '.about-row', '.about-chip', '.tutorial-dialog footer button', '.notice-modal button',
  '.expression-item button', '.m-phone-cam-footer button', '.m-phone-cam-toggle button'
].join(', ');

function lockViewport(): () => void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) return () => undefined;
  const previous = meta.content;
  // viewport-fit=cover lets env(safe-area-inset-*) report the cutout and gesture bar.
  meta.content = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content';
  return () => { meta.content = previous; };
}

function installRipple(): () => void {
  const onDown = (event: PointerEvent) => {
    if (event.button !== 0 || reducedMotion()) return;
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>(rippleTargets) : null;
    if (!target || (target as HTMLButtonElement).disabled) return;
    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const size = Math.hypot(rect.width, rect.height) * 2;
    const wave = document.createElement('span');
    wave.className = 'm-ripple';
    wave.style.width = wave.style.height = `${size}px`;
    wave.style.left = `${event.clientX - rect.left - size / 2}px`;
    wave.style.top = `${event.clientY - rect.top - size / 2}px`;
    // The wave is positioned inside the control; a fixed or absolute one already is a container.
    if (getComputedStyle(target).position === 'static') target.style.position = 'relative';
    target.classList.add('m-ripple-host');
    target.append(wave);
    const done = () => wave.remove();
    wave.addEventListener('animationend', done, { once: true });
    window.setTimeout(done, 700);
  };
  document.addEventListener('pointerdown', onDown, { passive: true, capture: true });
  return () => document.removeEventListener('pointerdown', onDown, { capture: true });
}

interface InsetBridge { insets?(): string; }

/**
 * MainActivity.kt pushes the system bar, cutout and keyboard insets as CSS variables
 * (--android-inset-*) whenever they change; this pulls them once at start-up too,
 * because the first push can arrive before this page has loaded.
 */
function pullInsets(): void {
  const bridge = (window as unknown as { VtuberLithingAndroid?: InsetBridge }).VtuberLithingAndroid;
  try {
    const raw = bridge?.insets?.();
    if (!raw) return;
    const insets = JSON.parse(raw) as Record<string, number>;
    for (const side of ['top', 'right', 'bottom', 'left']) {
      if (Number.isFinite(insets[side])) document.documentElement.style.setProperty(`--android-inset-${side}`, `${insets[side]}px`);
    }
  } catch { /* older APK */ }
}

/** A field that takes focus scrolls into the space the keyboard leaves. */
function keepFocusVisible(): () => void {
  let timer = 0;
  const onFocus = (event: FocusEvent) => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || ['checkbox', 'radio', 'range', 'color', 'file', 'button'].includes(field.type)) return;
    window.clearTimeout(timer);
    // After the keyboard has opened and the viewport has shrunk.
    timer = window.setTimeout(() => field.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' }), 320);
  };
  document.addEventListener('focusin', onFocus);
  const viewport = window.visualViewport;
  const onResize = () => {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) active.scrollIntoView({ block: 'center' });
  };
  viewport?.addEventListener('resize', onResize);
  return () => { document.removeEventListener('focusin', onFocus); viewport?.removeEventListener('resize', onResize); window.clearTimeout(timer); };
}

export function installNativeFeel(): () => void {
  pullInsets();
  const disposers = [lockViewport(), installRipple(), keepFocusVisible()];
  return () => { for (const dispose of disposers) dispose(); };
}
