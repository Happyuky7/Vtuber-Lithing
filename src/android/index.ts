import './mobile.css';
import './mobile-native.css';
import type { Translate } from '../locales';
import type { AppSettings } from '../app/settings';
import { askConfirm, showMessage } from '../app/notice';
import { activeLayout, isMobileDevice } from './platform';
import { createMobileShell, type MobileShell } from './mobile-shell';
import { installTouchControls, type TouchControls } from './touch-controls';
import { applyMobileSettings, tagRows } from './mobile-settings';
import { applyMobileTutorial } from './mobile-tutorial';
import { applyMobileHome, installHomeNav } from './mobile-home';
import { installGlyphIcons } from './mobile-icons';
import { installHaptics } from './haptics';
import { installNativeFeel } from './native-feel';
import { installRangeTouch } from './range-touch';
import { installPhoneCameraPage, type PhoneCameraPage } from './phone-camera-page';
import { installPhoneCameraSettings } from './phone-camera-settings';
import { initialMobilePreset, isMobilePreset, mobilePresetOrder } from './mobile-presets';
import { publicPaths, restoreBackup, startBackups } from './public-storage';
import { installBackButton } from './back-button';

export { activeLayout, deviceKind, isMobile, isMobileDevice, platformKind, setPlatformOverride } from './platform';
export { isMobilePreset, mobilePerformancePatch, mobilePixelRatio, type MobilePerformancePreset } from './mobile-presets';
export { isPhoneCameraActive } from './phone-camera-page';
export { deleteStoredAvatar, isStoredAvatar, pickAvatarFile, resolveAvatarUrl, storeAvatarFile } from './avatar-files';
export { pickExtensionZip } from './extension-files';

const presetLabelKeys = {
  'mobile-battery': 'performanceMobileBattery',
  'mobile-balanced': 'performanceMobileBalanced',
  'mobile-quality': 'performanceMobileQuality'
} as const;

/**
 * Desktop tiers assume a discrete GPU and a mains plug, so swap the option list
 * for the mobile ones. Dispatching `change` reuses ui.ts's applyPerformance,
 * which also syncs quality, FPS and spring-bone controls for us.
 */
function installMobilePresets(root: HTMLElement, settings: AppSettings, t: Translate): void {
  const selects = ['#performance-preset', '#home-performance']
    .map((selector) => root.querySelector<HTMLSelectElement>(selector))
    .filter((select): select is HTMLSelectElement => select !== null);
  if (selects.length === 0) return;

  const active = isMobilePreset(settings.performancePreset) ? settings.performancePreset : initialMobilePreset();
  const options = mobilePresetOrder
    .map((preset) => `<option value="${preset}">${t(presetLabelKeys[preset])}</option>`)
    .join('') + `<option value="custom">${t('performanceCustom')}</option>`;

  for (const select of selects) {
    select.innerHTML = options;
    select.value = settings.performancePreset === 'custom' ? 'custom' : active;
  }

  if (!isMobilePreset(settings.performancePreset) && settings.performancePreset !== 'custom') {
    selects[0].dispatchEvent(new Event('change', { bubbles: true }));
  }
}

/**
 * Render frame-rate caps of 144, 165 and 240 FPS are for PC monitors; a phone panel
 * refreshes at 120 Hz at most. A higher cap already saved stays listed so the select
 * still shows what is in effect.
 */
function pruneDesktopFrameRates(root: HTMLElement): void {
  for (const select of root.querySelectorAll<HTMLSelectElement>('#fps-limit, #home-fps-limit')) {
    for (const option of [...select.options]) {
      if (Number(option.value) > 120 && option.value !== select.value) option.remove();
    }
  }
}

/**
 * The desktop storage section lists /data/... paths a phone owner cannot open (and
 * mobile-shell.ts hides it). Show the public folders in a section of their own,
 * with a way to restore the backup after reinstalling.
 */
async function installStorageSection(root: HTMLElement, t: Translate): Promise<void> {
  const paths = await publicPaths();
  const desktopSection = root.querySelector<HTMLElement>('.storage-paths:not(.m-public-storage)');
  if (!paths || !desktopSection || root.querySelector('.m-public-storage')) return;
  const section = document.createElement('section');
  section.className = 'storage-paths m-public-storage';
  const heading = document.createElement('h2');
  heading.textContent = t('storageLocations');
  const list = document.createElement('dl');
  section.append(heading, list);
  desktopSection.after(section);
  const row = (label: string, value: string) => {
    const item = document.createElement('div');
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    const code = document.createElement('code');
    code.textContent = value;
    detail.append(code);
    item.append(term, detail);
    return item;
  };
  list.append(row(t('storagePublicData'), paths.dataDir), row(t('storageRecordings'), paths.recordingsDir));
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = t('storageAndroidHint');
  const restore = document.createElement('button');
  restore.className = 'secondary';
  restore.textContent = t('restoreBackup');
  restore.addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file || !await askConfirm(t, t('restoreBackupConfirm'), t('restoreBackup'))) return;
      try {
        await restoreBackup(file);
        await showMessage(t, t('restoreBackupDone'));
        window.location.reload();
      } catch { await showMessage(t, t('restoreBackupError')); }
    });
    input.click();
  });
  list.after(hint, restore);
}

export interface MobileLayer {
  dispose(): void;
}

/**
 * Entry point for the whole Android/mobile experience. It decorates the DOM that
 * ui.ts already built instead of forking it, and does nothing on a real desktop.
 */
export function initMobileLayer(root: HTMLElement, settings: AppSettings, t: Translate): MobileLayer | undefined {
  const phone = isMobileDevice();
  const mobileLayout = activeLayout() === 'mobile';

  // A desktop with no override gets nothing at all -- a mobile layout there is
  // only ever a deliberate preview, requested through the localStorage override.
  if (!phone && !mobileLayout) return undefined;

  // No in-app switch to the desktop layout: it is unusable on a phone and was
  // only ever a way to get stuck. The localStorage override still drives the
  // preview from a desktop browser.
  if (!mobileLayout) return { dispose: () => undefined };

  let shell: MobileShell | undefined;
  let touch: TouchControls | undefined;
  let phoneCamera: PhoneCameraPage | undefined;
  let phoneCameraSettings: (() => void) | undefined;
  let removeBackButton: (() => void) | undefined;
  const extras: Array<() => void> = [];
  try {
    extras.push(installNativeFeel());
    extras.push(installRangeTouch());
    applyMobileSettings(root, t);
    applyMobileTutorial(root, t);
    applyMobileHome(root);
    phoneCamera = installPhoneCameraPage(root, t);
    const openPhoneCamera = phoneCamera ? () => phoneCamera?.show() : undefined;
    if (openPhoneCamera) phoneCameraSettings = installPhoneCameraSettings(root, t, openPhoneCamera);
    tagRows(root.querySelector<HTMLElement>('.sidebar') ?? root);
    installMobilePresets(root, settings, t);
    pruneDesktopFrameRates(root);
    touch = installTouchControls(root, t);
    shell = createMobileShell(root, t, touch, openPhoneCamera);
    const shellRef = shell;
    removeBackButton = installBackButton(root, { menuCloser: () => shellRef.menuCloser(), sheetCloser: () => shellRef.sheetCloser() });
    extras.push(installHomeNav(root, t, { openPhoneCamera }));
    extras.push(installGlyphIcons());
    extras.push(installHaptics());
    void installStorageSection(root, t);
    void startBackups();
  } catch (error) {
    // A broken shell must never take the avatar down with it.
    console.error('[mobile] shell failed to initialise', error);
  }

  return { dispose: () => { for (const dispose of extras.splice(0)) dispose(); removeBackButton?.(); phoneCameraSettings?.(); phoneCamera?.dispose(); touch?.dispose(); shell?.dispose(); } };
}
