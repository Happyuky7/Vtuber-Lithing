import type { Translate } from '../locales';
import { phoneCameraResolutions } from './phone-camera';
import {
  defaultPhoneCameraPrefs, loadPhoneCameraPrefs, onPhoneCameraPrefs, phoneCameraFrameRates, resolutionKey, savePhoneCameraPrefs,
  type PhoneCameraFrameRate, type PhoneCameraPrefs
} from './phone-camera-prefs';

/**
 * Settings → "Use as PC camera" on the phone. It edits the same preferences as
 * the full-screen page (phone-camera-prefs.ts), so either one can be used and
 * both stay in step.
 */
export function installPhoneCameraSettings(root: HTMLElement, t: Translate, openPage: () => void): (() => void) | undefined {
  // Its own category on the phone (mobile-settings.ts); the first pane is the fallback.
  const column = root.querySelector<HTMLElement>('#settings-pane-m-phone') ?? root.querySelector<HTMLElement>('#settings-modal .settings-columns > div');
  if (!column) return undefined;

  const group = document.createElement('section');
  group.className = 'm-group m-phone-cam-settings';
  group.id = 'phone-camera-settings';
  group.innerHTML = `
    <h2 class="settings-pane-dup">${t('phoneCamEntry')}</h2>
    <p class="hint">${t('phoneSettingsPhoneIntro')}</p>
    <div class="m-row m-phone-cam-saved"><span>${t('phoneSettingsSavedPc')}</span><span class="m-phone-cam-saved-value"><code></code><button type="button" class="m-phone-cam-forget">${t('phoneSettingsForget')}</button></span></div>
    <div class="m-row"><span>${t('phoneSettingsDefaultLens')}</span>
      <div class="m-phone-cam-toggle" role="group" aria-label="${t('phoneSettingsDefaultLens')}">
        <button type="button" data-default-facing="user">${t('phoneCamFront')}</button>
        <button type="button" data-default-facing="environment">${t('phoneCamBack')}</button>
      </div>
    </div>
    <label class="m-row">${t('phoneCamResolution')} <select data-phone-cam="resolution">${phoneCameraResolutions.map((option) => `<option value="${resolutionKey(option)}">${option.width} × ${option.height}</option>`).join('')}</select></label>
    <label class="m-row">${t('phoneSettingsFrameRate')} <select data-phone-cam="frameRate">${phoneCameraFrameRates.map((rate) => `<option value="${rate}">${rate} FPS</option>`).join('')}</select></label>
    <label class="check m-row"><input type="checkbox" data-phone-cam="autoReconnect" /> ${t('phoneSettingsAutoReconnect')}</label>
    <p class="hint">${t('phoneSettingsAutoReconnectHint')}</p>
    <label class="check m-row"><input type="checkbox" data-phone-cam="keepAwake" /> ${t('phoneSettingsKeepAwake')}</label>
    <button type="button" class="primary m-phone-cam-open">${t('phoneSettingsOpen')}</button>`;
  const application = column.id === 'settings-pane-m-phone' ? null : column.querySelector(':scope > .m-group');
  if (application) application.after(group);
  else column.append(group);

  const saved = group.querySelector<HTMLElement>('.m-phone-cam-saved-value code')!;
  const forget = group.querySelector<HTMLButtonElement>('.m-phone-cam-forget')!;
  const facingButtons = [...group.querySelectorAll<HTMLButtonElement>('[data-default-facing]')];
  const resolution = group.querySelector<HTMLSelectElement>('[data-phone-cam="resolution"]')!;
  const frameRate = group.querySelector<HTMLSelectElement>('[data-phone-cam="frameRate"]')!;
  const autoReconnect = group.querySelector<HTMLInputElement>('[data-phone-cam="autoReconnect"]')!;
  const keepAwake = group.querySelector<HTMLInputElement>('[data-phone-cam="keepAwake"]')!;

  const render = (prefs: PhoneCameraPrefs) => {
    saved.textContent = prefs.host ? `${prefs.host}:${prefs.port}` : t('phoneSettingsNoSavedPc');
    saved.classList.toggle('m-phone-cam-none', !prefs.host);
    forget.hidden = !prefs.host;
    for (const button of facingButtons) {
      const active = button.dataset.defaultFacing === prefs.facing;
      button.classList.toggle('m-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    resolution.value = prefs.resolution;
    frameRate.value = String(prefs.frameRate);
    autoReconnect.checked = prefs.autoReconnect;
    keepAwake.checked = prefs.keepAwake;
  };
  render(loadPhoneCameraPrefs());

  forget.addEventListener('click', () => savePhoneCameraPrefs({ host: defaultPhoneCameraPrefs.host, port: defaultPhoneCameraPrefs.port }));
  for (const button of facingButtons) {
    button.addEventListener('click', () => savePhoneCameraPrefs({ facing: button.dataset.defaultFacing === 'environment' ? 'environment' : 'user' }));
  }
  resolution.addEventListener('change', () => savePhoneCameraPrefs({ resolution: resolution.value }));
  frameRate.addEventListener('change', () => savePhoneCameraPrefs({ frameRate: Number(frameRate.value) as PhoneCameraFrameRate }));
  autoReconnect.addEventListener('change', () => savePhoneCameraPrefs({ autoReconnect: autoReconnect.checked }));
  keepAwake.addEventListener('change', () => savePhoneCameraPrefs({ keepAwake: keepAwake.checked }));
  group.querySelector('.m-phone-cam-open')!.addEventListener('click', openPage);

  const unsubscribe = onPhoneCameraPrefs(render);
  return () => { unsubscribe(); group.remove(); };
}
