import './pngtuber.css';
import type { Translate } from '../locales';
import type { TrackingData } from '../app/face-tracker';
import { defaultPngTuberOptions, PngTuberStage } from './pngtuber-stage';
import { configIdFromPath, loadConfig, loadSpriteImages, newConfigId, saveConfig, type PngTuberConfig } from './sprite-set';
import { openPngTuberStudio } from './studio';

export { isPngTuberPath, configIdFromPath, pngTuberPath, deleteConfig } from './sprite-set';

export interface PngTuberDeps {
  t: Translate;
  /** Turns a stored path into something the renderer can fetch. */
  toUrl: (path: string) => Promise<string>;
  pickImage: () => Promise<string | undefined>;
  setStatus: (message: string, error?: boolean) => void;
  /** PNGTuber is mic-driven, so the microphone has to be running. */
  ensureMicrophone: () => void;
  /** The render loop idles on the home screen, so it has to leave it. */
  showStage: () => void;
  /** Fired whenever a rig reaches the screen, so it can be saved as a profile. */
  onAvatarReady: (avatar: PngTuberAvatar) => void;
}

export interface PngTuberAvatar {
  configId: string;
  name: string;
  preview?: string;
}

export interface PngTuberModule {
  /** True once a sprite set is on screen, which is also what suspends the 3D render. */
  readonly active: boolean;
  update(delta: number, mouthLevel: number, tracking: TrackingData): void;
  /** Runs the creation flow. Resolves with what a profile needs, or undefined. */
  create(): Promise<PngTuberAvatar | undefined>;
  /** Brings an existing rig on screen. */
  open(path: string, name: string): Promise<PngTuberAvatar | undefined>;
  /** Re-runs the flow for the rig already open. */
  edit(): Promise<PngTuberAvatar | undefined>;
  deactivate(): void;
  dispose(): void;
}

/**
 * PNGTuber as its own module: its own canvas, its own stored rigs and its own
 * panel. It shares the tracking, the microphone and the stage with the 3D path
 * but nothing else, so the 3D-only controls step aside while it is on screen.
 */
export function initPngTuber(root: HTMLElement, deps: PngTuberDeps): PngTuberModule | undefined {
  const host = root.querySelector<HTMLElement>('#canvas-host');
  const sidebar = root.querySelector<HTMLElement>('.sidebar');
  if (!host) return undefined;

  const stage = new PngTuberStage(host);
  let configId: string | undefined;
  let config: PngTuberConfig = { paths: {}, options: { ...defaultPngTuberOptions } };
  let currentName = '';

  const panel = buildPanel(sidebar, deps.t);

  const syncPanel = () => {
    if (!panel) return;
    panel.scale.value = String(config.options.scale);
    panel.scaleOut.textContent = config.options.scale.toFixed(2);
    panel.threshold.value = String(config.options.threshold);
    panel.thresholdOut.textContent = config.options.threshold.toFixed(2);
    panel.autoBlink.checked = config.options.autoBlink;
    panel.blinkEvery.value = String(config.options.blinkEvery);
    panel.blinkEveryOut.textContent = `${config.options.blinkEvery.toFixed(1)}s`;
    panel.offsetX.value = String(config.options.offsetX);
    panel.offsetY.value = String(config.options.offsetY);
  };

  // Dragging on the stage is the primary way to place it; the sliders follow.
  stage.setMoveListener((offsetX, offsetY) => {
    config.options.offsetX = offsetX;
    config.options.offsetY = offsetY;
    if (panel) {
      panel.offsetX.value = String(offsetX);
      panel.offsetY.value = String(offsetY);
    }
    persist();
  });

  const persist = () => {
    if (configId) saveConfig(configId, config);
  };

  const show = async (): Promise<PngTuberAvatar | undefined> => {
    if (!configId) return undefined;
    const images = await loadSpriteImages(config.paths, deps.toUrl);
    if (!images.idle) {
      // Without this the rig silently never reaches the screen, and because the
      // profile is only written once it does, it looked like nothing saved.
      deps.setStatus(`${deps.t('pngLoadError')}: ${config.paths.idle ?? '-'}`, true);
      return undefined;
    }
    stage.setImages(images);
    document.body.classList.add('avatar-kind-png');
    deps.ensureMicrophone();
    deps.showStage();
    syncPanel();
    deps.setStatus(deps.t('pngReady'));
    const avatar: PngTuberAvatar = { configId, name: currentName, preview: stage.captureThumbnail() };
    deps.onAvatarReady(avatar);
    return avatar;
  };

  const runStudio = async (id: string): Promise<PngTuberAvatar | undefined> => {
    const result = await openPngTuberStudio({
      root,
      t: deps.t,
      name: currentName,
      paths: config.paths,
      options: config.options,
      toUrl: deps.toUrl,
      pickImage: deps.pickImage
    });
    if (!result) return undefined;
    configId = id;
    currentName = result.name;
    config = { paths: result.paths, options: result.options };
    persist();
    return show();
  };

  if (panel) {
    panel.edit.addEventListener('click', () => void runStudio(configId ?? newConfigId()));
    panel.scale.addEventListener('input', () => {
      config.options.scale = Number(panel.scale.value);
      panel.scaleOut.textContent = config.options.scale.toFixed(2);
      persist();
    });
    panel.threshold.addEventListener('input', () => {
      config.options.threshold = Number(panel.threshold.value);
      panel.thresholdOut.textContent = config.options.threshold.toFixed(2);
      persist();
    });
    panel.autoBlink.addEventListener('change', () => {
      config.options.autoBlink = panel.autoBlink.checked;
      persist();
    });
    panel.blinkEvery.addEventListener('input', () => {
      config.options.blinkEvery = Number(panel.blinkEvery.value);
      panel.blinkEveryOut.textContent = `${config.options.blinkEvery.toFixed(1)}s`;
      persist();
    });
    panel.offsetX.addEventListener('input', () => {
      config.options.offsetX = Number(panel.offsetX.value);
      persist();
    });
    panel.offsetY.addEventListener('input', () => {
      config.options.offsetY = Number(panel.offsetY.value);
      persist();
    });
    panel.center.addEventListener('click', () => {
      config.options.offsetX = 0;
      config.options.offsetY = 0;
      syncPanel();
      persist();
    });
  }

  return {
    get active() { return stage.ready; },
    update(delta, mouthLevel, tracking) {
      stage.update(delta, mouthLevel, tracking, config.options);
    },
    create: () => runStudio(newConfigId()),
    async open(path, name) {
      const id = configIdFromPath(path);
      if (!id) return undefined;
      configId = id;
      currentName = name;
      config = loadConfig(id);
      return show();
    },
    edit: () => runStudio(configId ?? newConfigId()),
    deactivate() {
      stage.dispose();
      document.body.classList.remove('avatar-kind-png');
      configId = undefined;
      config = { paths: {}, options: { ...defaultPngTuberOptions } };
      currentName = '';
    },
    dispose() {
      panel?.section.remove();
      stage.dispose();
      document.body.classList.remove('avatar-kind-png');
    }
  };
}

interface Panel {
  section: HTMLElement;
  edit: HTMLButtonElement;
  offsetX: HTMLInputElement;
  offsetY: HTMLInputElement;
  center: HTMLButtonElement;
  scale: HTMLInputElement;
  scaleOut: HTMLElement;
  threshold: HTMLInputElement;
  thresholdOut: HTMLElement;
  autoBlink: HTMLInputElement;
  blinkEvery: HTMLInputElement;
  blinkEveryOut: HTMLElement;
}

/**
 * The module's own panel, injected into the existing sidebar under the avatar
 * tab so its controls sit where the 3D ones would.
 */
function buildPanel(sidebar: HTMLElement | null, t: Translate): Panel | undefined {
  if (!sidebar) return undefined;
  const section = document.createElement('section');
  section.className = 'png-panel';
  section.dataset.panel = 'avatar';
  section.innerHTML = `
    <h3>${t('pngTuberTitle')}</h3>
    <button type="button" class="secondary png-panel-edit">${t('pngEditImages')}</button>
    <label>${t('pngScale')} <output class="png-panel-scale-out"></output>
      <input class="png-panel-scale" type="range" min="0.3" max="1.4" step="0.01" />
    </label>
    <label>${t('pngThreshold')} <output class="png-panel-threshold-out"></output>
      <input class="png-panel-threshold" type="range" min="0.02" max="0.6" step="0.01" />
    </label>
    <label class="check"><input class="png-panel-autoblink" type="checkbox" /> ${t('pngAutoBlink')}</label>
    <label>${t('pngBlinkSpeed')} <output class="png-panel-blink-out"></output>
      <input class="png-panel-blink" type="range" min="1" max="8" step="0.1" />
    </label>
    <label>${t('positionX')} <input class="png-panel-x" type="range" min="-1" max="1" step="0.005" /></label>
    <label>${t('positionY')} <input class="png-panel-y" type="range" min="-1" max="1" step="0.005" /></label>
    <button type="button" class="secondary png-panel-center">${t('pngRecenter')}</button>
    <p class="hint">${t('pngMoveHint')}</p>
    <p class="hint">${t('pngPanelHint')}</p>`;

  // Ahead of the 3D panels, which step aside while a sprite set is on screen.
  const anchor = sidebar.querySelector('[data-panel="avatar"]');
  if (anchor) anchor.before(section); else sidebar.append(section);

  return {
    section,
    edit: section.querySelector<HTMLButtonElement>('.png-panel-edit')!,
    scale: section.querySelector<HTMLInputElement>('.png-panel-scale')!,
    scaleOut: section.querySelector<HTMLElement>('.png-panel-scale-out')!,
    threshold: section.querySelector<HTMLInputElement>('.png-panel-threshold')!,
    thresholdOut: section.querySelector<HTMLElement>('.png-panel-threshold-out')!,
    autoBlink: section.querySelector<HTMLInputElement>('.png-panel-autoblink')!,
    blinkEvery: section.querySelector<HTMLInputElement>('.png-panel-blink')!,
    blinkEveryOut: section.querySelector<HTMLElement>('.png-panel-blink-out')!,
    offsetX: section.querySelector<HTMLInputElement>('.png-panel-x')!,
    offsetY: section.querySelector<HTMLInputElement>('.png-panel-y')!,
    center: section.querySelector<HTMLButtonElement>('.png-panel-center')!
  };
}
