import './pngtuber.css';
import type { Translate } from '../locales';
import type { TrackingData } from '../app/face-tracker';
import { PngTuberStage, type AccessoryLayer, type VowelImages } from './pngtuber-stage';
import { configIdFromPath, emptyConfig, isPngExpression, loadConfig, loadImage, loadSpriteImages, newConfigId, pngExpressions, saveConfig, spriteSlots, type PngExpression, type PngTuberConfig, type SpriteImages } from './sprite-set';
import { openPngTuberStudio } from './studio';
import { mountPngExtras, type PngExtras } from './extras';
import { estimateVowel, pngVowels, VoicePitchTracker, VowelSmoother } from './vowel-mouth';
import { mountVowelPanel, type VowelPanel } from './vowel-panel';

/** Vowel analyses per second: plenty for a mouth sprite, and light on any frame rate. */
const VOWEL_ANALYSIS_RATE = 30;

export { isPngTuberPath, configIdFromPath, pngTuberPath, deleteConfig } from './sprite-set';

/** How long an emotion asked for by a stream reaction stays on. */
const REACTION_EXPRESSION_MS = 6000;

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
  /** The app's own keys, which expression and accessory keys may not take. */
  /**
   * Follow the head (experimental): asks for a light camera session (face pose only) while a rig
   * that wants it is on screen, and lets it go otherwise. Never called with true for a rig with it off.
   */
  setHeadTracking: (wanted: boolean) => void;
  /**
   * Follow the head's camera list (filled with the app's cameras, '' = default): a new choice is
   * the app's one camera choice, and reopens the light session when it is running.
   */
  setHeadCamera: (cameraId: string) => void;
  /**
   * Vowel mouths (experimental): asks the microphone for the finer spectrum while a rig that uses
   * them is on screen, and lets it go otherwise.
   */
  setVowelAnalysis: (wanted: boolean) => void;
  /** The microphone's latest spectrum in dB, or undefined while it is off or not asked for. */
  readSpectrum: () => { db: Float32Array; hzPerBin: number } | undefined;
}

export interface PngTuberAvatar {
  configId: string;
  name: string;
  preview?: string;
}

export interface PngTuberModule {
  /** True once a sprite set is on screen, which is also what suspends the 3D render. */
  readonly active: boolean;
  /** `head`: the head pose for Follow the head, undefined while no camera tracks it (the sprite settles). */
  update(delta: number, mouthLevel: number, tracking: TrackingData, head?: TrackingData): void;
  /** Runs the creation flow. Resolves with what a profile needs, or undefined. */
  create(): Promise<PngTuberAvatar | undefined>;
  /** Brings an existing rig on screen. */
  open(path: string, name: string): Promise<PngTuberAvatar | undefined>;
  /** Re-runs the flow for the rig already open. */
  edit(): Promise<PngTuberAvatar | undefined>;
  /**
   * A Stream Integrations rule's PNGTuber reaction (experimental): 'jump', 'particles' or an
   * emotion name, shown for a few seconds. Ignored while no rig is on screen.
   */
  react(reaction: string): void;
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
  let config: PngTuberConfig = emptyConfig();
  let currentName = '';
  let heldExpression: PngExpression | undefined;
  let reactionExpression: PngExpression | undefined;
  let reactionUntil = 0;

  const panel = buildPanel(sidebar, deps.t);

  // Expression sets and accessories (experimental): decoded once per path, then reused.
  const imageCache = new Map<string, Promise<HTMLImageElement | undefined>>();
  let extrasGeneration = 0;
  const cachedImage = (path: string) => {
    let image = imageCache.get(path);
    if (!image) {
      image = deps.toUrl(path).then((url) => loadImage(url)).catch(() => undefined);
      imageCache.set(path, image);
    }
    return image;
  };
  const loadExtras = async () => {
    const generation = ++extrasGeneration;
    const expressions: Partial<Record<PngExpression, SpriteImages>> = {};
    await Promise.all(pngExpressions.map(async (expression) => {
      const paths = config.expressions[expression]?.paths;
      if (!paths?.idle) return;
      const images: SpriteImages = {};
      await Promise.all(spriteSlots.map(async (slot) => {
        const path = paths[slot];
        const image = path ? await cachedImage(path) : undefined;
        if (image) images[slot] = image;
      }));
      if (images.idle) expressions[expression] = images;
    }));
    const layers = (await Promise.all(config.accessories.map(async (accessory) => {
      const image = await cachedImage(accessory.path);
      return image ? { accessory, image } : undefined;
    }))).filter((layer): layer is AccessoryLayer => layer !== undefined);
    const vowelImages: VowelImages = {};
    await Promise.all(pngVowels.map(async (vowel) => {
      const frames = config.vowels[vowel];
      const [talk, talkBlink] = await Promise.all([frames?.talk, frames?.talkBlink].map((path) => path ? cachedImage(path) : undefined));
      if (talk || talkBlink) vowelImages[vowel] = { talk, talkBlink };
    }));
    // A newer load (another rig, another edit) supersedes this one.
    if (generation !== extrasGeneration) return;
    stage.setExpressionImages(expressions);
    stage.setAccessories(layers);
    stage.setVowelImages(vowelImages);
  };

  // Vowel mouths (experimental): a few analyses a second, smoothed so the mouth does not flicker.
  const vowelSmoother = new VowelSmoother();
  // Auto voice: the pitch of the first seconds of speech sets the Voice factor (kept in the rig).
  const voiceTracker = new VoicePitchTracker();
  let vowelClock = 0;
  const updateVowel = (delta: number, mouthLevel: number) => {
    if (!config.options.vowelMouths || !stage.ready) {
      if (vowelSmoother.vowel) { vowelSmoother.reset(); stage.setVowel(undefined); }
      vowelPanel?.showHeard(undefined);
      return;
    }
    vowelClock += delta;
    if (vowelClock < 1 / VOWEL_ANALYSIS_RATE) return;
    const elapsed = vowelClock;
    vowelClock = 0;
    const talking = mouthLevel > config.options.threshold;
    const spectrum = talking ? deps.readSpectrum() : undefined;
    const estimate = spectrum ? estimateVowel(spectrum.db, spectrum.hzPerBin, config.options.vowelVoice) : undefined;
    if (config.options.vowelVoiceAuto && estimate && voiceTracker.factor === undefined) {
      if (voiceTracker.add(estimate.f0) && voiceTracker.factor !== undefined && voiceTracker.pitch !== undefined) {
        config.options.vowelVoice = voiceTracker.factor;
        persist();
        vowelPanel?.showAutoVoice({ progress: 1, pitch: voiceTracker.pitch });
      } else {
        vowelPanel?.showAutoVoice({ progress: voiceTracker.progress });
      }
    }
    const vowel = vowelSmoother.step(estimate?.scores, talking, elapsed, config.options.vowelHold);
    stage.setVowel(vowel);
    vowelPanel?.showHeard(talking ? vowel : undefined);
  };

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
    panel.headFollow.checked = config.options.headFollow;
    panel.headTilt.value = String(config.options.headTilt);
    panel.headTiltOut.textContent = `${Math.round(config.options.headTilt)}°`;
    panel.headShift.value = String(config.options.headShift);
    panel.headShiftOut.textContent = config.options.headShift.toFixed(2);
    panel.headSmoothing.value = String(config.options.headSmoothing);
    panel.headSmoothingOut.textContent = config.options.headSmoothing.toFixed(2);
  };


  const persist = () => {
    if (configId) saveConfig(configId, config);
  };

  const extras: PngExtras | undefined = panel ? mountPngExtras(panel.section, {
    t: deps.t,
    config: () => config,
    changed: (images) => {
      persist();
      if (images) void loadExtras();
    },
    toUrl: deps.toUrl,
    pickImage: deps.pickImage,
    setStatus: deps.setStatus,
    active: () => stage.ready,
    heldExpression: () => heldExpression,
    setHeldExpression: (expression) => { heldExpression = expression; }
  }) : undefined;

  const vowelPanel: VowelPanel | undefined = panel ? mountVowelPanel(panel.section, {
    t: deps.t,
    config: () => config,
    changed: (images) => {
      persist();
      if (images) void loadExtras();
    },
    enabledChanged: (enabled) => { if (stage.ready) deps.setVowelAnalysis(enabled); },
    autoVoiceChanged: (auto) => {
      voiceTracker.reset();
      if (auto) vowelPanel?.showAutoVoice({ progress: 0 });
    },
    toUrl: deps.toUrl,
    pickImage: deps.pickImage
  }) : undefined;

  const resetSession = () => {
    vowelSmoother.reset();
    voiceTracker.reset();
    stage.setVowel(undefined);
    heldExpression = undefined;
    reactionExpression = undefined;
    reactionUntil = 0;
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
    await loadExtras();
    extras?.render();
    vowelPanel?.render();
    // Auto voice listens again each time the rig comes on (another person, another microphone).
    voiceTracker.reset();
    vowelPanel?.showAutoVoice({ progress: 0 });
    document.body.classList.add('avatar-kind-png');
    deps.ensureMicrophone();
    deps.showStage();
    // The camera only for a rig that asked for it: a voice-only PNGTuber never opens it.
    deps.setHeadTracking(config.options.headFollow);
    // The finer spectrum only for a rig with vowel mouths on.
    deps.setVowelAnalysis(config.options.vowelMouths);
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
    // A new rig starts without the previous one's expressions and accessories.
    if (id !== configId) { config = emptyConfig(); resetSession(); }
    configId = id;
    currentName = result.name;
    config = { ...config, paths: result.paths, options: result.options };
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
    panel.headFollow.addEventListener('change', () => {
      config.options.headFollow = panel.headFollow.checked;
      persist();
      if (stage.ready) deps.setHeadTracking(config.options.headFollow);
    });
    panel.headCamera.addEventListener('change', () => deps.setHeadCamera(panel.headCamera.value));
    panel.headTilt.addEventListener('input', () => {
      config.options.headTilt = Number(panel.headTilt.value);
      panel.headTiltOut.textContent = `${Math.round(config.options.headTilt)}°`;
      persist();
    });
    panel.headShift.addEventListener('input', () => {
      config.options.headShift = Number(panel.headShift.value);
      panel.headShiftOut.textContent = config.options.headShift.toFixed(2);
      persist();
    });
    panel.headSmoothing.addEventListener('input', () => {
      config.options.headSmoothing = Number(panel.headSmoothing.value);
      panel.headSmoothingOut.textContent = config.options.headSmoothing.toFixed(2);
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
    update(delta, mouthLevel, tracking, head) {
      if (reactionExpression && performance.now() >= reactionUntil) reactionExpression = undefined;
      stage.setExpression(reactionExpression ?? heldExpression);
      updateVowel(delta, mouthLevel);
      stage.update(delta, mouthLevel, tracking, config.options, head);
    },
    react(reaction) {
      if (!stage.ready) return;
      if (reaction === 'jump') stage.jump();
      else if (reaction === 'particles') stage.burst();
      else if (isPngExpression(reaction) && config.expressions[reaction]?.paths.idle) {
        reactionExpression = reaction;
        reactionUntil = performance.now() + REACTION_EXPRESSION_MS;
      }
    },
    create: () => runStudio(newConfigId()),
    async open(path, name) {
      const id = configIdFromPath(path);
      if (!id) return undefined;
      if (id !== configId) resetSession();
      configId = id;
      currentName = name;
      config = loadConfig(id);
      return show();
    },
    edit: () => runStudio(configId ?? newConfigId()),
    deactivate() {
      if (stage.ready && config.options.headFollow) deps.setHeadTracking(false);
      deps.setVowelAnalysis(false);
      stage.dispose();
      document.body.classList.remove('avatar-kind-png');
      configId = undefined;
      config = emptyConfig();
      currentName = '';
      resetSession();
      imageCache.clear();
    },
    dispose() {
      deps.setVowelAnalysis(false);
      extras?.dispose();
      vowelPanel?.dispose();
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
  headFollow: HTMLInputElement;
  headCamera: HTMLSelectElement;
  headTilt: HTMLInputElement;
  headTiltOut: HTMLElement;
  headShift: HTMLInputElement;
  headShiftOut: HTMLElement;
  headSmoothing: HTMLInputElement;
  headSmoothingOut: HTMLElement;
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
  // Like the other late panels: hidden unless the Avatar tab is the one open (the tab click handler
  // only hides panels that exist when a tab is clicked).
  section.hidden = !sidebar.querySelector('[data-sidebar-tab="avatar"]')?.classList.contains('active');
  section.innerHTML = `
    <h3>${t('pngTuberTitle')}</h3>
    <button type="button" class="secondary png-panel-edit">${t('pngEditImages')}</button>
    <div class="png-panel-sliders">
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
    </div>
    <button type="button" class="secondary png-panel-center">${t('pngRecenter')}</button>
    <details class="png-extra png-head-follow">
      <summary>${t('pngHeadFollowTitle')} <span class="module-badge">${t('experimentalFeature')}</span></summary>
      <div class="experimental-notice"><strong>${t('experimentalFeature')}</strong><span>${t('pngHeadFollowHint')}</span></div>
      <label class="check"><input class="png-panel-head-follow" type="checkbox" /> ${t('pngHeadFollowEnable')}</label>
      <label class="png-head-camera-row">${t('camera')} <select id="png-head-camera" class="png-panel-head-camera"><option value="">${t('defaultDevice')}</option></select></label>
      <div class="png-head-sliders">
      <label>${t('pngHeadTilt')} <output class="png-panel-head-tilt-out"></output>
        <input class="png-panel-head-tilt" type="range" min="0" max="30" step="1" />
      </label>
      <label>${t('pngHeadShift')} <output class="png-panel-head-shift-out"></output>
        <input class="png-panel-head-shift" type="range" min="0" max="0.25" step="0.01" />
      </label>
      <label>${t('pngHeadSmoothing')} <output class="png-panel-head-smoothing-out"></output>
        <input class="png-panel-head-smoothing" type="range" min="0" max="1" step="0.05" />
      </label>
      </div>
    </details>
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
    center: section.querySelector<HTMLButtonElement>('.png-panel-center')!,
    headFollow: section.querySelector<HTMLInputElement>('.png-panel-head-follow')!,
    headCamera: section.querySelector<HTMLSelectElement>('.png-panel-head-camera')!,
    headTilt: section.querySelector<HTMLInputElement>('.png-panel-head-tilt')!,
    headTiltOut: section.querySelector<HTMLElement>('.png-panel-head-tilt-out')!,
    headShift: section.querySelector<HTMLInputElement>('.png-panel-head-shift')!,
    headShiftOut: section.querySelector<HTMLElement>('.png-panel-head-shift-out')!,
    headSmoothing: section.querySelector<HTMLInputElement>('.png-panel-head-smoothing')!,
    headSmoothingOut: section.querySelector<HTMLElement>('.png-panel-head-smoothing-out')!
  };
}
