/**
 * Camera assistant (experimental): the hint on the stage. A few times a second
 * while tracking runs it samples what the tracker already has (see
 * camera-assistant.ts) and shows one small, dismissible hint in the HUD.
 *
 * The HUD is hidden in stream mode, with the interface hidden and in the
 * previews, so the hint never reaches an OBS window capture. Nothing runs
 * while tracking is off or the switch is off.
 *
 * Web engine: every check (the picture is read from a 48x36 copy of the camera
 * frame). Native engine: the camera rate and detection time only; its picture
 * and landmarks stay in the Rust tracker.
 */
import './camera-assistant.css';
import type { TranslationKey } from '../locales';
import type { TrackingDebugInfo } from './face-tracker';
import { CAMERA_ASSISTANT_THRESHOLDS, CameraAssistant, landmarkBox, measureLuma, type CameraAction, type CameraAdvice, type CameraContext, type CameraFix, type CameraIssue, type CameraSample } from './camera-assistant';

export interface CameraAssistantDeps {
  t: () => (key: TranslationKey) => string;
  /** Whether to run now: the switch is on, the editor shows and the camera tracks the face. */
  enabled: () => boolean;
  debug: () => TrackingDebugInfo;
  context: (engine: 'web' | 'native') => CameraContext;
  apply: (action: CameraAction) => void;
}

const TITLES: Record<CameraIssue, TranslationKey> = {
  lowLight: 'cameraAssistantLowLight',
  backlight: 'cameraAssistantBacklight',
  lowFps: 'cameraAssistantLowFps',
  tooFar: 'cameraAssistantTooFar',
  slowDetection: 'cameraAssistantSlow'
};

const FIXES: Record<CameraFix, TranslationKey> = {
  light: 'cameraAssistantFixLight',
  lowLightMode: 'cameraAssistantFixLowLightMode',
  profile: 'cameraAssistantFixProfile',
  calibrateEyes: 'cameraAssistantFixCalibrateEyes',
  backlight: 'cameraAssistantFixBacklight',
  moveCloser: 'cameraAssistantFixMoveCloser',
  cameraMode: 'cameraAssistantFixCameraMode',
  dimFps: 'cameraAssistantFixDimFps',
  keepFrameRate: 'cameraAssistantFixKeepFrameRate',
  resolution: 'cameraAssistantFixResolution',
  slow: 'cameraAssistantFixSlow'
};

export class CameraAssistantView {
  private readonly assistant = new CameraAssistant();
  private readonly canvas = document.createElement('canvas');
  private readonly context2d: CanvasRenderingContext2D | null;
  private element?: HTMLElement;
  private running = false;
  private engine?: 'web' | 'native';
  private nextSample = 0;
  private shown?: CameraAdvice;
  private shownKey = '';
  private title?: HTMLElement;

  constructor(private readonly deps: CameraAssistantDeps) {
    this.canvas.width = 48;
    this.canvas.height = 36;
    this.context2d = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  /** Called every render frame; samples only every CAMERA_ASSISTANT_THRESHOLDS.sampleMs. */
  tick(now: number): void {
    if (!this.deps.enabled()) {
      if (this.running) { this.running = false; this.render(undefined); }
      return;
    }
    if (now < this.nextSample) return;
    this.nextSample = now + CAMERA_ASSISTANT_THRESHOLDS.sampleMs;
    const debug = this.deps.debug();
    const engine = debug.native ? 'native' : 'web';
    if (!this.running || engine !== this.engine) {
      this.running = true;
      this.engine = engine;
      this.assistant.reset(now);
    }
    this.render(this.assistant.update(this.sample(now, debug, engine), this.deps.context(engine)));
  }

  /** Language change or rebuilt interface: draw the hint again. */
  refresh(): void {
    this.shownKey = '';
    if (this.running) this.render(this.shown);
  }

  dispose(): void {
    this.element?.remove();
    this.element = undefined;
  }

  private sample(now: number, debug: TrackingDebugInfo, engine: 'web' | 'native'): CameraSample {
    const sample: CameraSample = {
      time: now,
      cameraFps: debug.cameraFps,
      cameraSetFps: debug.cameraSetFps,
      cameraWidth: debug.cameraWidth,
      detectionMs: debug.faceFps > 0 ? debug.faceMs : undefined
    };
    if (engine !== 'web') return sample;
    const box = landmarkBox(debug.faceLandmarks);
    if (box) sample.faceWidth = box.maxX - box.minX;
    const video = debug.video;
    const context = this.context2d;
    if (context && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
      try {
        context.drawImage(video, 0, 0, this.canvas.width, this.canvas.height);
        const luma = measureLuma(context.getImageData(0, 0, this.canvas.width, this.canvas.height).data, this.canvas.width, this.canvas.height, box);
        sample.subjectLuma = luma.subject;
        sample.backgroundLuma = luma.background;
      } catch { /* the frame could not be read this time */ }
    }
    return sample;
  }

  private mount(): HTMLElement | undefined {
    if (this.element?.isConnected) return this.element;
    const hud = document.querySelector<HTMLElement>('.stage .hud');
    if (!hud) return undefined;
    const element = document.createElement('div');
    element.className = 'camera-assistant';
    element.setAttribute('role', 'status');
    element.hidden = true;
    hud.append(element);
    this.element = element;
    return element;
  }

  private render(advice: CameraAdvice | undefined): void {
    const t = this.deps.t();
    const fill = (text: string) => text
      .replace('{value}', String(advice?.value ?? ''))
      .replace('{fps}', String(advice?.setFps ?? ''))
      .replace('{name}', advice?.profileName ?? '');
    // The number in the title changes every sample; the rest only when the advice does.
    const key = advice ? JSON.stringify({ ...advice, value: undefined }) : '';
    this.shown = advice;
    if (key === this.shownKey && (!advice || this.element?.isConnected)) {
      if (advice && this.title) this.title.textContent = `${t('cameraAssistant')}: ${fill(t(TITLES[advice.issue]))}`;
      return;
    }
    this.shownKey = key;
    const element = advice ? this.mount() : this.element;
    if (!element) return;
    if (!advice) { element.hidden = true; element.replaceChildren(); this.title = undefined; return; }
    const head = document.createElement('div');
    head.className = 'camera-assistant-head';
    const title = document.createElement('strong');
    title.textContent = `${t('cameraAssistant')}: ${fill(t(TITLES[advice.issue]))}`;
    this.title = title;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'camera-assistant-close';
    close.textContent = '×';
    close.title = close.ariaLabel = t('close');
    close.addEventListener('click', () => {
      this.assistant.dismiss(advice.issue, performance.now());
      this.render(undefined);
    });
    head.append(title, close);
    const list = document.createElement('ul');
    for (const fix of advice.fixes) {
      const item = document.createElement('li');
      // Profile names are the user's own text: textContent only.
      item.textContent = fill(t(FIXES[fix]));
      list.append(item);
    }
    element.replaceChildren(head, list);
    if (advice.action) {
      const action = advice.action;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'camera-assistant-action';
      button.textContent = action.kind === 'profile' ? t('cameraAssistantUseProfile').replace('{name}', action.name)
        : action.kind === 'lowLightMode' ? t('lowLight') : t('cameraModeKeepFrameRate');
      button.addEventListener('click', () => {
        this.deps.apply(action);
        button.disabled = true;
      });
      element.append(button);
    }
    element.hidden = false;
  }
}
