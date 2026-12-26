import './vtube-studio-mode.css';
import type { Translate, TranslationKey } from '../locales';
import type { AppSettings } from './settings';
import { isValidPhoneCameraPort, PHONE_CAMERA_MAX_PORT, PHONE_CAMERA_MIN_PORT } from './app-settings';
import { drawCharacter } from './vtube-studio-character';
import type { VTubeStudioLink, VTubeStudioModel, VTubeStudioState } from './vtube-studio';
import { watchSelects } from './custom-select';

/**
 * The VTube Studio mode (home → Live2D): no avatar of ours, so instead of the
 * avatar editor it is a screen of its own over it. A simple 2D character shows
 * what goes to VTube Studio, next to the few controls that matter here: the
 * camera, the engine, glasses and low light modes, eye openness and the two
 * calibrations. Nothing is loaded and the 3D view is not drawn.
 *
 * The calibrations and status messages are the editor's own (main.ts drives
 * them into the hidden sidebar); this screen mirrors their text.
 */
export interface VTubeStudioModeDeps {
  t: Translate;
  link: VTubeStudioLink;
  settings: () => AppSettings;
  patch: (patch: Partial<AppSettings>) => void;
  port: () => number;
  setPort: (port: number) => void;
  trackingRunning: () => boolean;
  startTracking: (cameraId: string) => void;
  /** Mouth help from the microphone: the device and whether it is on (startMicrophone in main.ts). */
  setMicrophone: (id: string, enabled: boolean) => void;
  calibrate: () => void;
  calibrateEyes: () => void;
  /** Calibrate pupils (experimental), see calibrateGaze in main.ts. */
  calibrateGaze: () => void;
  nativeAvailable: Promise<boolean>;
  back: () => void;
  /** The Live2D model this profile belongs to (VTube Studio's model id, '' when none yet). */
  modelId: () => string;
  setModelId: (id: string) => void;
}

export interface VTubeStudioMode {
  readonly active: boolean;
  /** Shows the screen for the profile called `name`. */
  /** `keepModel`: a rebuild of the screen (language change), not a new opening; the model on screen stays. */
  open(name: string, keepModel?: boolean): void;
  deactivate(): void;
  setState(state: VTubeStudioState): void;
  /** Draws the character and refreshes the screen; call it every frame. */
  update(now: number): void;
  dispose(): void;
}

/** A VTube Studio profile's path: `vts://<profile id>` (one per Live2D model, each with its own settings). */
export const VTUBE_STUDIO_PATH_PREFIX = 'vts://';
export const isVTubeStudioPath = (path: string): boolean => path.startsWith(VTUBE_STUDIO_PATH_PREFIX);

const STATE_TEXT: Record<VTubeStudioState, TranslationKey> = {
  off: 'vtsStateOff', connecting: 'vtsStateConnecting', permission: 'vtsStatePermission',
  connected: 'vtsStateConnected', unreachable: 'vtsStateUnreachable', denied: 'vtsStateDenied'
};

const VALUE_IDS = ['FaceAngleX', 'FaceAngleY', 'FaceAngleZ', 'EyeOpenLeft', 'EyeOpenRight', 'EyeLeftX', 'EyeLeftY', 'MouthOpen', 'MouthSmile', 'BrowLeftY', 'BrowRightY'] as const;

export function initVTubeStudioMode(root: HTMLElement, deps: VTubeStudioModeDeps): VTubeStudioMode {
  const { t, link } = deps;
  let active = false;
  let lastView = 0;

  const screen = document.createElement('section');
  screen.className = 'vts-screen';
  screen.hidden = true;
  screen.innerHTML = `
    <header class="vts-bar">
      <button type="button" class="back-button vts-back">← ${t('back')}</button>
      <div class="vts-title"><small>Live2D · ${t('vtsKind')}</small><strong class="vts-profile-name">VTube Studio</strong></div>
      <p class="vts-state" data-state="off" role="status" aria-live="polite"></p>
      <button type="button" class="secondary vts-retry" hidden>${t('vtsRetry')}</button>
    </header>
    <div class="vts-body">
      <div class="vts-preview">
        <canvas class="vts-character" width="420" height="420" aria-hidden="true"></canvas>
        <p class="vts-preview-note"></p>
      </div>
      <div class="vts-controls">
        <section class="vts-card">
          <h3>${t('vtsModel')}</h3>
          <p class="vts-model-current hint"></p>
          <label>${t('vtsModelLink')} <select class="vts-model" disabled></select></label>
          <p class="hint">${t('vtsModelHint')}</p>
        </section>
        <section class="vts-card">
          <h3>${t('tracking')}</h3>
          <label>${t('camera')} <select class="vts-camera"></select></label>
          <button type="button" class="primary vts-start">${t('vtsStartButton')}</button>
          <label class="vts-engine-row" hidden>${t('nativeTrackingEngine')} <select class="vts-engine"><option value="web">${t('nativeTrackingEngineWeb')}</option><option value="native">${t('nativeTrackingEngineNative')}</option></select><span class="hint">${t('nativeTrackingEngineHint')}</span></label>
          <p class="vts-message hint"></p>
        </section>
        <section class="vts-card">
          <h3>${t('microphone')}</h3>
          <label class="check"><input type="checkbox" class="vts-mic-on" /> ${t('micMouth')}</label>
          <label>${t('microphone')} <select class="vts-mic"></select></label>
          <label>${t('micSensitivity')} <input type="range" class="vts-mic-sensitivity" min="0.5" max="3" step="0.1" /><output class="vts-mic-sensitivity-out"></output></label>
          <p class="hint">${t('vtsMicHint')}</p>
        </section>
        <section class="vts-card">
          <h3>${t('vtsEyes')}</h3>
          <label class="check"><input type="checkbox" class="vts-glasses" /> ${t('glassesMode')}</label>
          <p class="hint">${t('glassesModeHint')}</p>
          <label class="check"><input type="checkbox" class="vts-low-light" /> ${t('lowLight')}</label>
          <label>${t('eyesOpenness')} <input type="range" class="vts-openness" min="0" max="1" step="0.05" /><output class="vts-openness-out"></output></label>
          <p class="hint">${t('eyesOpennessHint')}</p>
          <label class="check"><input type="checkbox" class="vts-blink-together" /> ${t('blinkTogether')}</label>
          <p class="hint">${t('blinkTogetherHint')}</p>
          <label class="check"><input type="checkbox" class="vts-fast-turns" /> <span>${t('fastHeadTurns')} <span class="vts-badge">${t('experimentalFeature')}</span></span></label>
          <p class="hint">${t('fastHeadTurnsHint')}</p>
          <div class="vts-buttons">
            <button type="button" class="secondary vts-calibrate"></button>
            <button type="button" class="secondary vts-calibrate-eyes"></button>
          </div>
          <p class="hint">${t('calibrateHint')}</p>
          <p class="vts-eye-status hint"></p>
          <button type="button" class="link-button vts-clear-eyes" hidden>${t('eyesCalibrationClear')}</button>
          <div class="vts-gaze-row">
            <button type="button" class="secondary vts-calibrate-gaze"></button>
            <span class="vts-badge">${t('experimentalFeature')}</span>
          </div>
          <p class="hint">${t('gazeCalibrationExperimentalHint')}</p>
          <label class="check"><input type="checkbox" class="vts-gaze-auto" /> ${t('gazeAuto')}</label>
          <p class="hint">${t('gazeAutoHint')}</p>
          <label>${t('gazeIntensity')} <input type="range" class="vts-gaze-intensity" min="0" max="2.5" step="0.1" /><output class="vts-gaze-intensity-out"></output></label>
          <p class="hint">${t('vtsGazeIntensityHint')}</p>
          <p class="vts-gaze-status hint"></p>
          <button type="button" class="link-button vts-clear-gaze" hidden>${t('gazeCalibrationClear')}</button>
        </section>
        <details class="vts-card vts-help">
          <summary>${t('vtsConnectHelp')}</summary>
          <p class="hint">${t('vtsHowTo')}</p>
          <label>${t('vtsPort')} <input class="vts-port" type="number" min="${PHONE_CAMERA_MIN_PORT}" max="${PHONE_CAMERA_MAX_PORT}" step="1" inputmode="numeric" /></label>
          <p class="hint">${t('vtsPortHint')}</p>
        </details>
        <details class="vts-card vts-values-card">
          <summary>${t('vtsValues')}</summary>
          <dl class="vts-values">${VALUE_IDS.map((id) => `<div><dt>${id}</dt><dd data-id="${id}">0</dd></div>`).join('')}</dl>
        </details>
      </div>
    </div>`;
  root.append(screen);
  // The same styled drop-downs as Settings and the editor (models and cameras are filled later).
  watchSelects(screen);
  const $ = <T extends Element = HTMLElement>(selector: string) => screen.querySelector<T>(selector)!;
  const stateText = $('.vts-state');
  const retry = $<HTMLButtonElement>('.vts-retry');
  const canvas = $<HTMLCanvasElement>('.vts-character');
  const context = canvas.getContext('2d');
  const previewNote = $('.vts-preview-note');
  const camera = $<HTMLSelectElement>('.vts-camera');
  const start = $<HTMLButtonElement>('.vts-start');
  const engineRow = $('.vts-engine-row');
  const engine = $<HTMLSelectElement>('.vts-engine');
  const message = $('.vts-message');
  const micOn = $<HTMLInputElement>('.vts-mic-on');
  const mic = $<HTMLSelectElement>('.vts-mic');
  const micSensitivity = $<HTMLInputElement>('.vts-mic-sensitivity');
  const micSensitivityOut = $('.vts-mic-sensitivity-out');
  const glasses = $<HTMLInputElement>('.vts-glasses');
  const lowLight = $<HTMLInputElement>('.vts-low-light');
  const openness = $<HTMLInputElement>('.vts-openness');
  const opennessOut = $('.vts-openness-out');
  const calibrate = $<HTMLButtonElement>('.vts-calibrate');
  const calibrateEyes = $<HTMLButtonElement>('.vts-calibrate-eyes');
  const eyeStatus = $('.vts-eye-status');
  const clearEyes = $<HTMLButtonElement>('.vts-clear-eyes');
  const calibrateGaze = $<HTMLButtonElement>('.vts-calibrate-gaze');
  const gazeStatus = $('.vts-gaze-status');
  const clearGaze = $<HTMLButtonElement>('.vts-clear-gaze');
  const gazeAuto = $<HTMLInputElement>('.vts-gaze-auto');
  const blinkTogether = $<HTMLInputElement>('.vts-blink-together');
  const fastTurns = $<HTMLInputElement>('.vts-fast-turns');
  const gazeIntensity = $<HTMLInputElement>('.vts-gaze-intensity');
  const gazeIntensityOut = $('.vts-gaze-intensity-out');
  const portInput = $<HTMLInputElement>('.vts-port');
  const help = $<HTMLDetailsElement>('.vts-help');
  const modelCurrent = $('.vts-model-current');
  const modelSelect = $<HTMLSelectElement>('.vts-model');
  const valueCells = VALUE_IDS.map((id) => [id, $(`.vts-values [data-id="${id}"]`)] as const);
  // The editor's own controls, hidden under this screen: their text is the calibration and status feedback.
  const editor = (selector: string) => root.querySelector<HTMLElement>(selector);

  void deps.nativeAvailable.then((available) => { engineRow.hidden = !available; });

  const listCameras = async () => {
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'videoinput' && device.deviceId);
      const selected = deps.settings().cameraId;
      camera.innerHTML = `<option value="">${t('defaultDevice')}</option>${devices.map((device, index) => `<option value="${escapeAttribute(device.deviceId)}">${escapeText(device.label || `${t('camera')} ${index + 1}`)}</option>`).join('')}`;
      camera.value = devices.some((device) => device.deviceId === selected) ? selected : '';
      const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'audioinput' && device.deviceId);
      const selectedMic = deps.settings().microphoneId;
      mic.innerHTML = `<option value="">${t('defaultDevice')}</option>${inputs.map((device, index) => `<option value="${escapeAttribute(device.deviceId)}">${escapeText(device.label || `${t('microphone')} ${index + 1}`)}</option>`).join('')}`;
      mic.value = inputs.some((device) => device.deviceId === selectedMic) ? selectedMic : '';
    } catch { /* no media devices: the default camera stays */ }
  };
  const syncControls = () => {
    const settings = deps.settings();
    micOn.checked = settings.microphoneMouthEnabled;
    micSensitivity.value = String(settings.microphoneSensitivity);
    micSensitivityOut.textContent = settings.microphoneSensitivity.toFixed(1);
    glasses.checked = settings.glassesTrackingMode;
    gazeAuto.checked = settings.gazeAuto;
    blinkTogether.checked = settings.blinkTogether;
    fastTurns.checked = settings.fastHeadTurns;
    gazeIntensity.value = String(settings.eyeSensitivity);
    gazeIntensityOut.textContent = settings.eyeSensitivity.toFixed(1);
    lowLight.checked = settings.lowLightMode;
    openness.value = String(settings.eyeOpenness);
    opennessOut.textContent = settings.eyeOpenness.toFixed(2);
    engine.value = settings.trackingEngine;
    portInput.value = String(deps.port());
  };

  $('.vts-back').addEventListener('click', () => deps.back());
  retry.addEventListener('click', () => link.retry());
  start.addEventListener('click', () => {
    deps.startTracking(camera.value);
    window.setTimeout(() => void listCameras(), 2500);
  });
  engine.addEventListener('change', () => deps.patch({ trackingEngine: engine.value === 'native' ? 'native' : 'web' }));
  const applyMicrophone = () => {
    deps.setMicrophone(mic.value, micOn.checked);
    // Labels only appear once the microphone was allowed.
    window.setTimeout(() => void listCameras(), 2500);
  };
  micOn.addEventListener('change', applyMicrophone);
  mic.addEventListener('change', applyMicrophone);
  micSensitivity.addEventListener('input', () => {
    micSensitivityOut.textContent = Number(micSensitivity.value).toFixed(1);
    deps.patch({ microphoneSensitivity: Number(micSensitivity.value) });
  });
  glasses.addEventListener('change', () => deps.patch({ glassesTrackingMode: glasses.checked }));
  lowLight.addEventListener('change', () => deps.patch(lowLight.checked ? { lowLightMode: true, highLightMode: false } : { lowLightMode: false }));
  openness.addEventListener('input', () => {
    opennessOut.textContent = Number(openness.value).toFixed(2);
    deps.patch({ eyeOpenness: Number(openness.value) });
  });
  calibrate.addEventListener('click', () => deps.calibrate());
  calibrateEyes.addEventListener('click', () => deps.calibrateEyes());
  clearEyes.addEventListener('click', () => deps.patch({ eyeCalibration: null }));
  calibrateGaze.addEventListener('click', () => deps.calibrateGaze());
  blinkTogether.addEventListener('change', () => deps.patch({ blinkTogether: blinkTogether.checked }));
  fastTurns.addEventListener('change', () => deps.patch({ fastHeadTurns: fastTurns.checked }));
  gazeAuto.addEventListener('change', () => deps.patch({ gazeAuto: gazeAuto.checked }));
  gazeIntensity.addEventListener('input', () => {
    gazeIntensityOut.textContent = Number(gazeIntensity.value).toFixed(1);
    deps.patch({ eyeSensitivity: Number(gazeIntensity.value) });
  });
  clearGaze.addEventListener('click', () => deps.patch({ gazeCalibration: null }));
  portInput.addEventListener('change', () => {
    const next = Number(portInput.value.trim());
    if (portInput.value.trim() === '' || !isValidPhoneCameraPort(next)) { portInput.value = String(deps.port()); return; }
    if (next !== deps.port()) deps.setPort(next);
  });
  portInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') portInput.blur(); });

  // ---- The profile's model in VTube Studio ----
  /** Saved as the profile's model when the user picks "none": an empty id means "not linked yet". */
  const NO_MODEL = 'none';
  let models: VTubeStudioModel[] = [];
  let loadedModel: VTubeStudioModel | undefined;
  /** The profile's model is loaded into VTube Studio once per opening; after that, a model the user picks there stays. */
  let autoLoaded = false;
  let modelBusy = false;
  let lastModelCheck = 0;
  const renderModels = () => {
    const connected = link.current === 'connected';
    const linked = deps.modelId();
    modelCurrent.textContent = !connected ? t('vtsModelOffline') : loadedModel ? t('vtsModelLoaded').replace('{name}', loadedModel.name) : t('vtsModelNoneLoaded');
    const options = models.map((model) => `<option value="${escapeAttribute(model.id)}">${escapeText(model.name)}</option>`);
    // A linked model VTube Studio no longer lists stays selectable, so the link is not lost silently.
    if (linked && linked !== NO_MODEL && !models.some((model) => model.id === linked)) options.push(`<option value="${escapeAttribute(linked)}">${escapeText(t('vtsModelMissing'))}</option>`);
    modelSelect.innerHTML = `<option value="${NO_MODEL}">${t('vtsModelNone')}</option>${options.join('')}`;
    modelSelect.value = linked || NO_MODEL;
    modelSelect.disabled = !connected;
  };
  const loadLinked = async (id: string) => {
    if (!id || loadedModel?.id === id || !models.some((model) => model.id === id)) return;
    modelBusy = true;
    try {
      await link.loadModel(id);
      loadedModel = models.find((model) => model.id === id);
    } catch { /* VTube Studio refused (a load in progress); the user can pick it again */ }
    modelBusy = false;
    renderModels();
  };
  const syncModels = async () => {
    if (!active || link.current !== 'connected' || modelBusy) return;
    modelBusy = true;
    let listed = false;
    try {
      models = await link.models();
      loadedModel = await link.currentModel();
      listed = true;
    } catch { /* answered next time */ }
    modelBusy = false;
    // First time with this profile: it belongs to whatever model is on screen.
    if (!deps.modelId() && loadedModel) deps.setModelId(loadedModel.id);
    renderModels();
    // Only once the list arrived: without it the profile's model cannot be found, and the next check retries.
    if (!autoLoaded && listed) {
      autoLoaded = true;
      await loadLinked(deps.modelId());
    }
  };
  modelSelect.addEventListener('change', () => {
    deps.setModelId(modelSelect.value);
    void loadLinked(modelSelect.value);
  });

  const setState = (state: VTubeStudioState) => {
    stateText.textContent = t(STATE_TEXT[state]);
    stateText.dataset.state = state;
    retry.hidden = state !== 'denied';
    // The steps are what is missing when VTube Studio does not answer or refused.
    if (state === 'unreachable' || state === 'denied') help.open = true;
    if (state === 'connected') void syncModels();
    else renderModels();
  };
  setState(link.current);

  const refreshText = () => {
    const running = deps.trackingRunning();
    start.textContent = running ? `● ${t('vtsTrackingOn')}` : t('vtsStartButton');
    start.classList.toggle('running', running);
    const status = editor('#status');
    message.textContent = status?.textContent ?? '';
    message.classList.toggle('error', Boolean(status?.classList.contains('error')));
    const gaze = editor('#calibrate-tracking');
    calibrate.textContent = gaze?.textContent || t('calibrate');
    const eyes = editor('#calibrate-eyes') as HTMLButtonElement | null;
    calibrateEyes.textContent = eyes?.textContent || t('eyesCalibrate');
    calibrateEyes.disabled = Boolean(eyes?.disabled);
    eyeStatus.textContent = editor('#eye-calibration-status')?.textContent ?? '';
    clearEyes.hidden = !deps.settings().eyeCalibration || calibrateEyes.disabled;
    const pupils = editor('#calibrate-gaze') as HTMLButtonElement | null;
    calibrateGaze.textContent = pupils?.textContent || t('gazeCalibrate');
    calibrateGaze.disabled = Boolean(pupils?.disabled);
    gazeStatus.textContent = editor('#gaze-calibration-status')?.textContent ?? '';
    clearGaze.hidden = !deps.settings().gazeCalibration || calibrateGaze.disabled;
    previewNote.textContent = !running ? t('vtsStartTracking') : link.faceFound ? '' : t('vtsNoFace');
    for (const [id, cell] of valueCells) {
      const value = link.values.get(id) ?? 0;
      cell.textContent = Math.abs(value) >= 2 ? value.toFixed(0) : value.toFixed(2);
    }
  };

  return {
    get active() { return active; },
    open(name, keepModel = false) {
      active = true;
      $('.vts-profile-name').textContent = name;
      autoLoaded = keepModel;
      models = [];
      loadedModel = undefined;
      renderModels();
      void syncModels();
      document.body.classList.add('avatar-kind-vts');
      screen.hidden = false;
      syncControls();
      void listCameras();
    },
    deactivate() {
      active = false;
      document.body.classList.remove('avatar-kind-vts');
      screen.hidden = true;
    },
    setState,
    update(now) {
      if (!active) return;
      if (context) drawCharacter(context, canvas, link.values, link.faceFound || !deps.trackingRunning());
      if (now - lastView < 150) return;
      lastView = now;
      refreshText();
      // Follows a model changed inside VTube Studio.
      if (now - lastModelCheck > 3000) { lastModelCheck = now; void syncModels(); }
    },
    dispose() {
      screen.remove();
      document.body.classList.remove('avatar-kind-vts');
    }
  };
}

function escapeText(value: string): string { const element = document.createElement('span'); element.textContent = value; return element.innerHTML; }
function escapeAttribute(value: string): string { return escapeText(value).replace(/"/g, '&quot;'); }
