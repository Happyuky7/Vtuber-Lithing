import type { Translate } from '../locales';
import { icon, type IconName } from '../app/icons';

/**
 * The phone's top level: a home screen with an app bar, the avatar library and a
 * floating "new avatar" button, under a bottom navigation of three destinations —
 * Avatars, PC camera (the phone as the PC's tracking camera) and Settings.
 *
 * ui.ts builds a desktop header (brand, external links, a settings button) and a row
 * of device settings. Here the links live in Settings → About (which lists them all),
 * the device settings in Settings → Camera and performance (mobile-settings.ts), and
 * the desktop nodes stay in the DOM, hidden, so every listener ui.ts bound survives.
 */
export function applyMobileHome(root: HTMLElement): void {
  const header = root.querySelector<HTMLElement>('.home-header');
  if (!header) return;
  header.classList.add('m-home-bar');
  // The links (About has every one of them) and the settings button (the Settings tab).
  root.querySelector('.home-header-actions')?.classList.add('m-hidden');
  header.querySelector(':scope > p')?.classList.add('m-hidden');

  // Live2D needs VTube Studio on a PC: its "PC only" tile was a dead end on the phone.
  root.querySelector('#live2d-unavailable')?.classList.add('m-hidden');
  root.querySelector('.avatar-type-switch')?.classList.add('m-segmented');

  // "Load new avatar" becomes the screen's floating action button. Its + is drawn by
  // CSS: ui.ts rewrites the label when the avatar type changes.
  root.querySelector('#home-load-model')?.classList.add('m-fab');
}

export interface HomeNavHooks {
  openPhoneCamera?: () => void;
}

type Destination = 'avatars' | 'camera' | 'settings';

/**
 * The bottom navigation of the home screen. Its destinations are the existing
 * screens — the settings dialog and the phone-camera page — shown as tabs: the
 * Back gesture (back-button.ts) closes them, which lands on Avatars as Android
 * expects of a tab that is not the start one.
 */
export function installHomeNav(root: HTMLElement, t: Translate, hooks: HomeNavHooks): () => void {
  const settings = root.querySelector<HTMLElement>('#settings-modal');
  const openSettings = root.querySelector<HTMLButtonElement>('#open-settings-home');
  const closeSettings = root.querySelector<HTMLButtonElement>('#close-settings');
  const items: Array<[Destination, IconName, string]> = [['avatars', 'avatars', t('mNavAvatars')]];
  if (hooks.openPhoneCamera) items.push(['camera', 'phoneCamera', t('mNavPcCamera')]);
  items.push(['settings', 'settings', t('settings')]);

  const nav = document.createElement('nav');
  nav.className = 'm-home-nav';
  nav.innerHTML = items.map(([id, name, label]) => `<button type="button" class="m-home-nav-item" data-destination="${id}">${icon(name)}<span>${label}</span></button>`).join('');
  document.body.append(nav);

  const phoneCameraPage = () => document.querySelector<HTMLElement>('.m-phone-cam');
  const shown = (element: HTMLElement | null | undefined) => !!element && !element.classList.contains('hidden') && !element.hidden;
  const current = (): Destination => shown(phoneCameraPage()) ? 'camera' : shown(settings) ? 'settings' : 'avatars';

  const closeAll = () => {
    const page = phoneCameraPage();
    // Through the page's own back button, so the camera and the link stop properly.
    if (shown(page)) page?.querySelector<HTMLButtonElement>('.m-back-chevron')?.click();
    if (shown(settings)) {
      // Straight out, not one level up: the bar's back button would return to the list first.
      settings?.classList.remove('m-settings-detail');
      closeSettings?.click();
    }
  };

  // Only real changes: even a no-op classList.remove() writes the attribute, which
  // would wake the observer below again.
  const setClass = (element: Element | null | undefined, name: string, on: boolean) => {
    if (element && element.classList.contains(name) !== on) element.classList.toggle(name, on);
  };
  const sync = () => {
    const active = current();
    for (const button of nav.querySelectorAll<HTMLElement>('[data-destination]')) {
      const selected = button.dataset.destination === active;
      setClass(button, 'm-nav-active', selected);
      if (selected) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    // Opened from the editor's menu, the same screens are pushed pages with a back arrow.
    const home = document.body.classList.contains('home-mode');
    if (!home || active !== 'settings') setClass(settings, 'm-settings-tab', false);
    if (!home || active !== 'camera') setClass(phoneCameraPage(), 'm-phone-cam-tab', false);
  };

  const go = (destination: Destination) => {
    if (destination === current()) {
      // Tapping the current tab takes it back to its start, like any Android bottom bar.
      if (destination === 'settings' && settings?.classList.contains('m-settings-detail')) closeSettings?.click();
      return;
    }
    closeAll();
    // Leaving a live link asks first; staying put on Cancel.
    if (shown(phoneCameraPage())) { sync(); return; }
    if (destination === 'settings') {
      settings?.classList.add('m-settings-tab');
      openSettings?.click();
    } else if (destination === 'camera') {
      hooks.openPhoneCamera?.();
      phoneCameraPage()?.classList.add('m-phone-cam-tab');
    }
    sync();
  };

  nav.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLElement>('[data-destination]');
    if (button) go(button.dataset.destination as Destination);
  });

  const observer = new MutationObserver(sync);
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  if (settings) observer.observe(settings, { attributes: true, attributeFilter: ['class'] });
  const page = phoneCameraPage();
  if (page) observer.observe(page, { attributes: true, attributeFilter: ['class'] });
  sync();

  return () => { observer.disconnect(); nav.remove(); };
}

/**
 * The sidebar tab captions are written for a 310px column, so they ellipsise in
 * a five-up bottom bar. The first word carries the meaning in every locale that
 * uses spaces, and locales that do not are left untouched.
 */
export function shortNavLabel(caption: string): string {
  const trimmed = caption.trim();
  const [first] = trimmed.split(/[\s·]+/);
  return first && first.length >= 3 ? first : trimmed;
}
