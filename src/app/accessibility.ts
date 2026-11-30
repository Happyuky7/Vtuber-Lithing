/**
 * Settings → Accessibility, applied as attributes on <html> that theme.css styles:
 * data-reduced-motion, data-ui-scale (+ --ui-scale), --text-scale, data-high-contrast,
 * data-focus-always, data-underline-links and data-haptics-off. Interface only: the avatar's
 * animation and tracking are untouched.
 */
import type { ApplicationSettings } from './app-settings';
import { isMobileDevice } from '../android/platform';

export type ReduceMotion = 'auto' | 'on' | 'off';
export const interfaceScales = [90, 100, 110, 125, 150] as const;
export type InterfaceScale = (typeof interfaceScales)[number];
/** `system` is offered on Android only: it follows the phone's own font size. */
export const textScales = ['system', 90, 100, 110, 125, 150] as const;
export type TextScale = (typeof textScales)[number];

type A11ySettings = Pick<ApplicationSettings, 'reduceMotion' | 'interfaceScale' | 'textScale' | 'highContrast' | 'alwaysShowFocus' | 'underlineLinks' | 'haptics'>;

/**
 * MainActivity.kt's JavaScript bridge. The Android WebView already multiplies every font size
 * by the system font scale (its text zoom); the bridge lets a fixed text size replace that
 * instead of stacking on top of it. Absent on desktop, in a browser and on older APKs.
 */
interface AndroidBridge { fontScale?(): number; setTextZoom?(percent: number): void; }
function androidBridge(): AndroidBridge | undefined {
  return (window as unknown as { VtuberLithingAndroid?: AndroidBridge }).VtuberLithingAndroid;
}

function applyTextScale(scale: TextScale): void {
  const root = document.documentElement;
  const bridge = androidBridge();
  if (scale === 'system') {
    root.style.removeProperty('--text-scale');
    // Hand the size back to the system: the web view's own zoom follows the phone's font size.
    try { bridge?.setTextZoom?.(Math.round((bridge.fontScale?.() ?? 1) * 100)); } catch { /* older bridge */ }
    return;
  }
  // A fixed size: the web view stops applying the system scale, and the app's own takes over.
  try { bridge?.setTextZoom?.(100); } catch { /* older bridge */ }
  if (scale === 100) root.style.removeProperty('--text-scale');
  else root.style.setProperty('--text-scale', String(scale / 100));
}

const systemMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined;
let current: A11ySettings | undefined;

/** True while interface motion should be instant (the setting, or Automatic and the system asks for it). */
export function reducedMotion(): boolean {
  return document.documentElement.hasAttribute('data-reduced-motion');
}

/** For scrollIntoView and scrollTo calls: smooth unless motion is reduced. */
export function scrollBehavior(): ScrollBehavior {
  return reducedMotion() ? 'auto' : 'smooth';
}

/** The interface zoom factor (1 = 100%) that zoomed containers use. */
export function interfaceZoom(): number {
  if (document.documentElement.dataset.platform === 'mobile') return 1;
  const value = Number(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale'));
  return Number.isFinite(value) && value > 0 ? value : 1;
}

export function applyAccessibility(settings: A11ySettings): void {
  current = settings;
  const root = document.documentElement;
  const reduce = settings.reduceMotion === 'on' || (settings.reduceMotion === 'auto' && !!systemMotion?.matches);
  root.toggleAttribute('data-reduced-motion', reduce);
  // theme.css applies it on desktop only: the phone's layout has its own sizing.
  const scale = settings.interfaceScale;
  if (scale === 100) {
    root.removeAttribute('data-ui-scale');
    root.style.removeProperty('--ui-scale');
  } else {
    root.dataset.uiScale = String(scale);
    root.style.setProperty('--ui-scale', String(scale / 100));
  }
  applyTextScale(settings.textScale);
  root.toggleAttribute('data-haptics-off', !settings.haptics);
  root.toggleAttribute('data-high-contrast', settings.highContrast);
  root.toggleAttribute('data-focus-always', settings.alwaysShowFocus);
  root.toggleAttribute('data-underline-links', settings.underlineLinks);
}

// Automatic follows the system setting live.
systemMotion?.addEventListener?.('change', () => { if (current) applyAccessibility(current); });

export function normalizeAccessibility(settings: ApplicationSettings): void {
  if (!['auto', 'on', 'off'].includes(settings.reduceMotion)) settings.reduceMotion = 'auto';
  if (!(interfaceScales as readonly number[]).includes(settings.interfaceScale)) settings.interfaceScale = 100;
  // A desktop has no system text size to follow (and an imported phone setting says `system`).
  if (!(textScales as readonly unknown[]).includes(settings.textScale) || (settings.textScale === 'system' && !isMobileDevice())) settings.textScale = isMobileDevice() ? 'system' : 100;
  for (const key of ['highContrast', 'alwaysShowFocus', 'underlineLinks'] as const) if (typeof settings[key] !== 'boolean') settings[key] = false;
  if (typeof settings.haptics !== 'boolean') settings.haptics = true;
}

/**
 * Icon-only buttons (×, ‹, ▶, a symbol or an SVG) that carry a tooltip but no accessible name get
 * the tooltip as their aria-label, for panels that are rendered later too.
 */
export function nameIconButtons(scope: ParentNode = document): void {
  scope.querySelectorAll<HTMLButtonElement>('button[title]:not([aria-label])').forEach((button) => {
    const text = (button.textContent ?? '').trim();
    if (!/[\p{L}\p{N}]{2,}/u.test(text)) button.setAttribute('aria-label', button.title);
  });
}

export function watchIconButtons(): void {
  nameIconButtons();
  let queued = false;
  new MutationObserver((records) => {
    // Only new elements matter (the debug panel rewrites text every frame).
    if (queued || !records.some((record) => [...record.addedNodes].some((node) => node instanceof Element))) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; nameIconButtons(); });
  }).observe(document.body, { childList: true, subtree: true });
}
