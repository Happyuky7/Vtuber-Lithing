/**
 * First-run assistant (experimental, 1.2.0): the dialog. One step at a time it has the user
 * choose an avatar type, load or create the avatar, start the camera, try the microphone,
 * calibrate and get ready for OBS; each step can be skipped. The welcome tutorial (ui.ts) comes
 * first on a fresh install and explains; this one does, then hands over to Stream mode.
 *
 * It lives on <body>, outside the interface main.ts rebuilds on a language change, and keeps
 * its place in sessionStorage so a reload mid-flow (opening a VTube Studio profile reloads the
 * page) picks up where it was. Which steps apply is first-run-assistant.ts.
 */
import './first-run-assistant.css';
import { localeOptions, type Translate, type TranslationKey } from '../locales';
import type { BackgroundMode, Locale } from './settings';
import { watchSelects } from './custom-select';
import {
  assistantAvatarKinds, assistantCanCalibrate, assistantOffersStreamMode, assistantReadyTips, assistantSteps, closestAssistantStep,
  nextAssistantStep, parseAssistantResume, previousAssistantStep,
  type AssistantAvatarKind, type AssistantPlatform, type AssistantResume, type AssistantStep
} from './first-run-assistant';

export interface DeviceOption { value: string; label: string; }

export interface FirstRunAssistantDeps {
  t: () => Translate;
  platform: AssistantPlatform;
  locale: () => Locale;
  /** Changes the interface language (the assistant redraws itself in it). */
  setLocale: (locale: Locale) => void;
  mouthOnly: () => boolean;
  /** The avatar open in the editor, if any. */
  currentAvatar: () => { id: string; kind: AssistantAvatarKind; name: string } | undefined;
  /** Selects the type on the home screen, which decides what createAvatar makes. */
  selectKind: (kind: AssistantAvatarKind) => void;
  /** Home → Load new avatar for the selected type (file picker, PNGTuber editor or VTube Studio profile). */
  createAvatar: () => Promise<void>;
  openExternal: (url: string) => void;
  /** Desktop: camera and microphone are still anonymous (Android asks by itself when they open). */
  needsPermission: () => boolean;
  requestPermission: () => void;
  cameras: () => DeviceOption[];
  selectedCamera: () => string;
  startCamera: (id: string) => void;
  /** `face` once the tracker reports a face; `running` while it looks for one. */
  trackingState: () => 'off' | 'running' | 'face';
  /** Why the camera did not start when another app holds it: who, and what to do. */
  cameraProblem: () => string | undefined;
  microphones: () => DeviceOption[];
  selectedMicrophone: () => string;
  useMicrophone: (id: string) => void;
  micState: () => { running: boolean; hearing: boolean; level: number };
  calibrate: () => void;
  calibrating: () => boolean;
  background: () => BackgroundMode;
  setBackground: (mode: BackgroundMode) => void;
  streamHotkey: () => string;
  enterStreamMode: () => void;
  docsUrl: () => string;
  /** The assistant closed; `dismiss`: "Don't show again" was ticked. */
  onClose: (dismiss: boolean) => void;
}

const RESUME_KEY = 'vtuber-lithing-first-run-assistant';
const STEP_TITLES: Record<AssistantStep, TranslationKey> = {
  welcome: 'fraTitleWelcome',
  avatarType: 'fraTitleAvatarType',
  avatar: 'fraTitleAvatar',
  camera: 'fraTitleCamera',
  microphone: 'fraTitleMicrophone',
  calibrate: 'fraTitleCalibrate',
  ready: 'fraTitleReady'
};
/** Steps where the avatar should stay visible behind the dialog. */
const SEE_THROUGH: ReadonlySet<AssistantStep> = new Set(['camera', 'microphone', 'calibrate']);
const VROID_STUDIO_URL = 'https://vroid.com/en/studio';
const VROID_HUB_URL = 'https://hub.vroid.com/en';

export class FirstRunAssistantView {
  private modal?: HTMLElement;
  private step: AssistantStep = 'welcome';
  private kind: AssistantAvatarKind = 'vrm';
  private dismiss = true;
  private manual = false;
  private busy = false;
  private notice: TranslationKey | undefined;
  private calibration: 'idle' | 'running' | 'done' = 'idle';
  private timer: number | undefined;
  private opener: Element | null = null;
  private shownDevices = '';

  constructor(private readonly deps: FirstRunAssistantDeps) {}

  get open(): boolean { return this.modal !== undefined; }

  /** A flow interrupted by a reload in this tab, if any. */
  static pendingResume(): AssistantResume | undefined {
    try { return parseAssistantResume(sessionStorage.getItem(RESUME_KEY)); } catch { return undefined; }
  }

  /** Opens at the start (`manual`: from Settings), or where a reload left it. */
  show(options: { manual: boolean; resume?: AssistantResume }): void {
    if (this.modal) return;
    const current = this.deps.currentAvatar();
    const kinds = assistantAvatarKinds(this.deps.platform);
    const resume = options.resume;
    this.kind = resume?.kind ?? (current && kinds.includes(current.kind) ? current.kind : 'vrm');
    if (!kinds.includes(this.kind)) this.kind = 'vrm';
    this.manual = resume?.manual ?? options.manual;
    this.dismiss = resume?.dismiss ?? true;
    this.calibration = 'idle';
    this.notice = undefined;
    let step: AssistantStep = resume ? closestAssistantStep(this.steps(), resume.step) : 'welcome';
    // Back from the reload that opened the new VTube Studio profile: that step is done.
    if (resume?.step === 'avatar' && current?.kind === resume.kind) step = nextAssistantStep(this.steps(), 'avatar');
    this.opener = document.activeElement;
    const modal = document.createElement('section');
    modal.className = 'fra-modal';
    modal.innerHTML = `<div class="fra-dialog tutorial-dialog" role="dialog" aria-modal="true" aria-labelledby="fra-title">
      <header class="fra-head"><span class="fra-step-label" aria-live="polite"></span><button type="button" class="fra-close" data-fra-close></button></header>
      <div class="fra-progress" aria-hidden="true"></div>
      <div class="fra-body"></div>
      <label class="check tutorial-dismiss fra-dismiss"><input type="checkbox" data-fra-dismiss /> <span></span></label>
      <footer class="fra-footer"><button type="button" id="fra-previous" data-fra-previous></button><button type="button" class="secondary" data-fra-skip></button><button type="button" class="primary" data-fra-next></button></footer>
    </div>`;
    document.body.append(modal);
    this.modal = modal;
    watchSelects(modal);
    modal.addEventListener('keydown', (event) => this.onKey(event));
    modal.addEventListener('click', (event) => this.onClick(event));
    modal.addEventListener('change', (event) => this.onChange(event));
    this.go(step);
    this.timer = window.setInterval(() => this.tick(), 250);
  }

  /** Closes without asking (`dismiss` as ticked). */
  close(): void {
    const modal = this.modal;
    if (!modal) return;
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.modal = undefined;
    modal.remove();
    try { sessionStorage.removeItem(RESUME_KEY); } catch { /* storage unavailable */ }
    const opener = this.opener;
    this.opener = null;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    this.deps.onClose(this.dismiss);
  }

  /** Redraws the current step (the language changed). */
  refresh(): void {
    if (this.modal) this.render(false);
  }

  private steps(): AssistantStep[] {
    return assistantSteps({ kind: this.kind, platform: this.deps.platform, mouthOnly: this.deps.mouthOnly() });
  }

  private go(step: AssistantStep): void {
    this.step = step;
    this.notice = undefined;
    if (step !== 'calibrate') this.calibration = 'idle';
    this.save();
    this.render(true);
  }

  private save(): void {
    const state: AssistantResume = { step: this.step, kind: this.kind, dismiss: this.dismiss, manual: this.manual };
    try { sessionStorage.setItem(RESUME_KEY, JSON.stringify(state)); } catch { /* storage unavailable */ }
  }

  private render(moveFocus: boolean): void {
    const modal = this.modal;
    if (!modal) return;
    const t = this.deps.t();
    const steps = this.steps();
    const index = steps.indexOf(this.step);
    const last = index === steps.length - 1;
    modal.classList.toggle('fra-see-through', SEE_THROUGH.has(this.step));
    modal.querySelector('.fra-step-label')!.textContent = t('tutorialStepOf').replace('{n}', String(index + 1)).replace('{total}', String(steps.length));
    const close = modal.querySelector<HTMLButtonElement>('[data-fra-close]')!;
    close.textContent = '×';
    close.setAttribute('aria-label', t('fraCloseAssistant'));
    close.title = t('fraCloseAssistant');
    modal.querySelector('.fra-progress')!.innerHTML = steps.map((_, position) => `<span class="${position <= index ? 'active' : ''}"></span>`).join('');
    modal.querySelector('.fra-dismiss span')!.textContent = t('dontShowAgain');
    modal.querySelector<HTMLInputElement>('[data-fra-dismiss]')!.checked = this.dismiss;
    const previous = modal.querySelector<HTMLButtonElement>('[data-fra-previous]')!;
    previous.textContent = t('previous');
    previous.disabled = index <= 0;
    const skip = modal.querySelector<HTMLButtonElement>('[data-fra-skip]')!;
    skip.textContent = t('fraSkipStep');
    skip.hidden = this.step === 'welcome' || last;
    const next = modal.querySelector<HTMLButtonElement>('[data-fra-next]')!;
    next.textContent = this.step === 'welcome' ? t('fraStart') : last ? t('finish') : t('next');
    modal.querySelector('.fra-body')!.innerHTML = `<h1 id="fra-title" tabindex="-1">${t(this.step === 'ready' && this.deps.platform === 'android' && this.kind !== 'vts' ? 'fraTitleReadyAndroid' : STEP_TITLES[this.step])}</h1>${this.stepHtml(t)}`;
    if (this.step === 'welcome' && this.manual) {
      const select = modal.querySelector<HTMLSelectElement>('[data-fra-locale]');
      if (select) select.value = this.deps.locale();
    }
    this.shownDevices = '';
    this.tick();
    if (moveFocus) modal.querySelector<HTMLElement>('#fra-title')?.focus({ preventScroll: true });
  }

  private stepHtml(t: Translate): string {
    switch (this.step) {
      case 'welcome':
        return `<div class="experimental-notice"><strong>${t('experimentalFeature')}</strong><span>${t('fraExperimentalHint')}</span></div>
          <p>${t('fraWelcomeText')}</p>
          ${this.manual ? `<label class="tutorial-language">${t('tutorialChooseLanguage')}<select data-fra-locale>${localeOptions()}</select></label>` : ''}`;
      case 'avatarType': {
        const names: Record<AssistantAvatarKind, string> = { vrm: t('avatar3d'), png: 'PNGTuber', vts: 'Live2D · VTube Studio' };
        const texts: Record<AssistantAvatarKind, TranslationKey> = { vrm: 'fraKindVrmText', png: 'fraKindPngText', vts: 'fraKindVtsText' };
        return `<p>${t('fraAvatarTypeText')}</p>
          <div class="fra-kinds" role="radiogroup" aria-labelledby="fra-title">${assistantAvatarKinds(this.deps.platform).map((kind) => `
            <label class="fra-kind"><input type="radio" name="fra-kind" value="${kind}" ${kind === this.kind ? 'checked' : ''} /><span><strong>${names[kind]}</strong><small>${t(texts[kind])}</small></span></label>`).join('')}
          </div>`;
      }
      case 'avatar': {
        const current = this.deps.currentAvatar();
        const keep = current && current.kind === this.kind
          ? `<p class="fra-current">${escapeHtml(t('fraAvatarCurrent').replace('{name}', current.name))}</p>` : '';
        const notice = this.notice ? `<p class="fra-notice" role="status">${t(this.notice)}</p>` : '';
        if (this.kind === 'png') return `${keep}<p>${t('fraAvatarPngText')}</p><button type="button" class="primary fra-action" data-fra-create>${t('fraAvatarPngButton')}</button>${notice}`;
        if (this.kind === 'vts') return `${keep}<p>${t('fraAvatarVtsText')}</p><button type="button" class="primary fra-action" data-fra-create>${t('fraAvatarVtsButton')}</button>${notice}`;
        return `${keep}<p>${t('fraAvatarVrmText')}</p><button type="button" class="primary fra-action" data-fra-create>${t('fraAvatarVrmButton')}</button>${notice}
          <p class="hint">${t('fraAvatarVrmGet')}</p>
          <div class="fra-links"><a href="${VROID_STUDIO_URL}" data-fra-link>VRoid Studio</a><a href="${VROID_HUB_URL}" data-fra-link>VRoid Hub</a></div>`;
      }
      case 'camera': {
        const permission = this.deps.platform !== 'android' && this.deps.needsPermission()
          ? `<button type="button" class="secondary fra-action" data-fra-permission>${t('allowMediaPermissions')}</button>` : '';
        return `<p>${t('fraCameraText')}</p>
          ${this.deps.platform === 'android' ? `<p class="hint">${t('fraCameraAndroidHint')}</p>` : ''}
          ${permission}
          <label>${t('camera')} <select data-fra-camera></select></label>
          <button type="button" class="primary fra-action" data-fra-camera-start>${t('fraCameraStart')}</button>
          <p class="fra-status" data-fra-camera-status role="status" aria-live="polite"></p>
          <p class="fra-notice" data-fra-camera-problem role="alert" hidden></p>`;
      }
      case 'microphone':
        return `<p>${t(this.kind === 'png' ? 'fraMicPngText' : 'fraMicText')}</p>
          ${this.deps.platform === 'android' ? `<p class="hint">${t('fraMicAndroidHint')}</p>` : ''}
          <label>${t('microphone')} <select data-fra-microphone></select></label>
          <button type="button" class="primary fra-action" data-fra-mic-start>${t('fraMicButton')}</button>
          <div class="fra-meter" aria-hidden="true"><span data-fra-meter></span></div>
          <p class="fra-status" data-fra-mic-status role="status" aria-live="polite"></p>`;
      case 'calibrate':
        return `<p>${t('fraCalibrateText')}</p>
          <button type="button" class="primary fra-action" data-fra-calibrate>${t('calibrateShort')}</button>
          <p class="fra-status" data-fra-calibrate-status role="status" aria-live="polite"></p>
          <p class="hint">${t(this.kind === 'vts' ? 'fraCalibrateMoreVts' : 'fraCalibrateMore')}</p>`;
      case 'ready': {
        const tips = assistantReadyTips(this.kind, this.deps.platform).map((tip) => {
          const text = escapeHtml(t(tip).replace('{key}', this.deps.streamHotkey()));
          if (tip !== 'fraReadyBackground') return `<li>${text}</li>`;
          const mode = this.deps.background();
          return `<li>${text}<label>${t('background')} <select data-fra-background>
            <option value="transparent-stream" ${mode === 'transparent-stream' ? 'selected' : ''}>${t('alphaStreamOnly')}</option>
            <option value="transparent" ${mode === 'transparent' ? 'selected' : ''}>${t('alphaAlways')}</option>
            <option value="chroma" ${mode === 'chroma' ? 'selected' : ''}>${t('chromaKey')}</option></select></label></li>`;
        }).join('');
        const guide = this.deps.platform === 'android' ? '' : `<a href="${escapeHtml(this.deps.docsUrl())}" data-fra-link>${t('streamObsGuide')}</a>`;
        const stream = assistantOffersStreamMode(this.kind)
          ? `<button type="button" class="primary fra-action" data-fra-stream>${t(this.deps.platform === 'android' ? 'enterScene' : 'enterStream')}</button>` : '';
        return `<ol class="fra-tips">${tips}</ol>${guide ? `<div class="fra-links">${guide}</div>` : ''}${stream}`;
      }
    }
  }

  /** Live parts of the step: device lists, camera, microphone and calibration state. */
  private tick(): void {
    const modal = this.modal;
    if (!modal || modal.hidden) return;
    const t = this.deps.t();
    if (this.step === 'camera') {
      this.fillDevices(modal.querySelector<HTMLSelectElement>('[data-fra-camera]'), this.deps.cameras(), this.deps.selectedCamera());
      const state = this.deps.trackingState();
      setText(modal.querySelector('[data-fra-camera-status]'), t(state === 'face' ? 'fraCameraFace' : state === 'running' ? 'fraCameraRunning' : 'fraCameraOff'));
      modal.querySelector('[data-fra-camera-status]')?.classList.toggle('ok', state === 'face');
      // The camera is busy in another app: which one and how to free it.
      const problem = state === 'off' ? this.deps.cameraProblem() : undefined;
      const problemLine = modal.querySelector<HTMLElement>('[data-fra-camera-problem]');
      if (problemLine) { setText(problemLine, problem ?? ''); problemLine.hidden = !problem; }
      const permission = modal.querySelector<HTMLElement>('[data-fra-permission]');
      if (permission && !this.deps.needsPermission()) permission.hidden = true;
    } else if (this.step === 'microphone') {
      this.fillDevices(modal.querySelector<HTMLSelectElement>('[data-fra-microphone]'), this.deps.microphones(), this.deps.selectedMicrophone());
      const mic = this.deps.micState();
      const meter = modal.querySelector<HTMLElement>('[data-fra-meter]');
      if (meter) meter.style.width = `${Math.round(Math.min(1, Math.max(0, mic.running ? mic.level : 0)) * 100)}%`;
      modal.querySelector('.fra-meter')?.classList.toggle('hearing', mic.hearing);
      setText(modal.querySelector('[data-fra-mic-status]'), t(!mic.running ? 'fraMicOff' : mic.hearing ? 'micMeterHearing' : 'micMeterSilent'));
      modal.querySelector('[data-fra-mic-status]')?.classList.toggle('ok', mic.hearing);
    } else if (this.step === 'calibrate') {
      const state = this.deps.trackingState();
      if (this.calibration === 'running' && !this.deps.calibrating()) this.calibration = 'done';
      const button = modal.querySelector<HTMLButtonElement>('[data-fra-calibrate]');
      if (button) button.disabled = !assistantCanCalibrate(state, this.calibration);
      // Same face check as the camera step, for either engine: no face, no resting pose to take.
      const text = this.calibration === 'running' ? t('fraCalibrating') : this.calibration === 'done' ? t('fraCalibrated')
        : state === 'off' ? t('fraCalibrateNeedsCamera') : state === 'running' ? t('fraCameraRunning') : '';
      setText(modal.querySelector('[data-fra-calibrate-status]'), text);
      modal.querySelector('[data-fra-calibrate-status]')?.classList.toggle('ok', this.calibration === 'done');
    }
  }

  /** Fills a device list when what the app lists changed, never while it is in use. */
  private fillDevices(select: HTMLSelectElement | null, devices: DeviceOption[], selected: string): void {
    if (!select) return;
    const signature = JSON.stringify(devices);
    if (signature === this.shownDevices || select.matches(':focus') || document.querySelector('.vs-select-menu')) return;
    this.shownDevices = signature;
    const current = select.options.length ? select.value : selected;
    select.innerHTML = devices.map((device) => `<option value="${escapeHtml(device.value)}">${escapeHtml(device.label)}</option>`).join('');
    select.value = devices.some((device) => device.value === current) ? current : devices[0]?.value ?? '';
  }

  private onClick(event: MouseEvent): void {
    const target = (event.target as HTMLElement).closest<HTMLElement>('button, a');
    if (!target || this.busy) return;
    const steps = this.steps();
    if (target.matches('[data-fra-close]')) { this.close(); return; }
    if (target.matches('[data-fra-previous]')) { this.go(previousAssistantStep(steps, this.step)); return; }
    if (target.matches('[data-fra-skip]')) { this.go(nextAssistantStep(steps, this.step)); return; }
    if (target.matches('[data-fra-next]')) { this.next(); return; }
    if (target.matches('[data-fra-link]')) { event.preventDefault(); this.deps.openExternal((target as HTMLAnchorElement).href); return; }
    if (target.matches('[data-fra-create]')) { void this.createAvatar(); return; }
    if (target.matches('[data-fra-permission]')) { this.deps.requestPermission(); return; }
    if (target.matches('[data-fra-camera-start]')) { this.deps.startCamera(this.selectValue('[data-fra-camera]')); return; }
    if (target.matches('[data-fra-mic-start]')) { this.deps.useMicrophone(this.selectValue('[data-fra-microphone]')); return; }
    if (target.matches('[data-fra-calibrate]')) {
      if (!assistantCanCalibrate(this.deps.trackingState(), this.calibration)) return;
      this.calibration = 'running';
      this.deps.calibrate();
      this.tick();
      return;
    }
    if (target.matches('[data-fra-stream]')) {
      this.close();
      this.deps.enterStreamMode();
    }
  }

  private onChange(event: Event): void {
    const target = event.target as HTMLElement;
    if (target.matches('[data-fra-dismiss]')) { this.dismiss = (target as HTMLInputElement).checked; this.save(); return; }
    if (target.matches('input[name="fra-kind"]')) {
      this.kind = (target as HTMLInputElement).value as AssistantAvatarKind;
      this.deps.selectKind(this.kind);
      // The number of steps follows the type.
      this.save();
      this.render(false);
      this.modal?.querySelector<HTMLInputElement>(`input[name="fra-kind"][value="${this.kind}"]`)?.focus();
      return;
    }
    if (target.matches('[data-fra-background]')) { this.deps.setBackground((target as HTMLSelectElement).value as BackgroundMode); return; }
    if (target.matches('[data-fra-locale]')) {
      const locale = (target as HTMLSelectElement).value as Locale;
      if (locale === this.deps.locale()) return;
      this.deps.setLocale(locale);
      this.render(false);
      // The styled drop-down is added after the select on the next mutation pass.
      window.requestAnimationFrame(() => {
        const select = this.modal?.querySelector<HTMLElement>('[data-fra-locale]');
        const styled = select?.nextElementSibling;
        (styled instanceof HTMLElement && styled.matches('.vs-select') ? styled : select)?.focus();
      });
    }
  }

  private next(): void {
    const steps = this.steps();
    if (this.step === steps[steps.length - 1]) { this.close(); return; }
    if (this.step === 'avatarType') this.deps.selectKind(this.kind);
    this.go(nextAssistantStep(steps, this.step));
  }

  /** Loads or creates the avatar with the app's own flow, the assistant stepping aside meanwhile. */
  private async createAvatar(): Promise<void> {
    const modal = this.modal;
    if (!modal) return;
    const before = this.deps.currentAvatar();
    this.busy = true;
    this.deps.selectKind(this.kind);
    // Kept as the avatar step: a VTube Studio profile opens with a reload, which resumes past it.
    this.save();
    modal.hidden = true;
    try { await this.deps.createAvatar(); } catch { /* the app reports its own errors */ }
    this.busy = false;
    if (this.modal !== modal) return;
    modal.hidden = false;
    const after = this.deps.currentAvatar();
    if (after && after.kind === this.kind && (after.id !== before?.id || after.name !== before?.name)) { this.go(nextAssistantStep(this.steps(), 'avatar')); return; }
    this.notice = 'fraAvatarNotLoaded';
    this.render(false);
    modal.querySelector<HTMLElement>('[data-fra-create]')?.focus();
  }

  private selectValue(selector: string): string {
    return this.modal?.querySelector<HTMLSelectElement>(selector)?.value ?? '';
  }

  private onKey(event: KeyboardEvent): void {
    // The app's hotkeys (Stream mode, reset, expressions…) stay quiet while the assistant is up.
    event.stopPropagation();
    const modal = this.modal;
    if (!modal || document.querySelector('.vs-select-menu')) return;
    if (event.key === 'Escape') { event.preventDefault(); this.close(); return; }
    if (event.key === 'Tab') { trapFocus(modal, event); return; }
    const target = event.target as HTMLElement;
    if (event.key === 'Enter' && !event.isComposing && !target.closest('button, select, input, a, .vs-select')) {
      event.preventDefault();
      modal.querySelector<HTMLButtonElement>('[data-fra-next]')?.click();
    }
  }
}

function trapFocus(modal: HTMLElement, event: KeyboardEvent): void {
  const focusable = [...modal.querySelectorAll<HTMLElement>('button, a[href], input, select, [tabindex]:not([tabindex="-1"])')]
    .filter((element) => !element.hidden && !(element as HTMLButtonElement).disabled && element.tabIndex >= 0 && element.getClientRects().length > 0);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !modal.contains(active) || (active as HTMLElement).id === 'fra-title')) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
}

function setText(element: Element | null, text: string): void {
  if (element && element.textContent !== text) element.textContent = text;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
