/**
 * The Debug tab: a live look at what the tracker sees and what it makes of
 * it. Built the first time the tab opens and only updated while it is open
 * (main.ts calls update() only then), so a closed tab costs nothing. The
 * per-frame path reuses its elements and strings and allocates nothing.
 */
import type { HandDetectionDebug, HandPose, TrackingData, TrackingDebugInfo } from './face-tracker';
import type { TrackingEngine } from './native-tracker';
import { FRAME_STAGES, type FrameProfiler, type FrameStage, type StageStats } from './frame-profiler';
import type { PerformanceLevel } from './performance-governor';
import { gestureIcon } from './gesture-icons';
import { cameraModeLabel } from './camera-mode';
import { gestureLabel } from './gesture-picker';
import type { HandGesture } from './hand-pose';
import type { Translate, TranslationKey } from '../locales';
import type { Convention, FaceDriveMode, PerfectSyncDriver } from './perfect-sync';
import { MASK_LIP, MASK_OPENING, MASK_SKIN, MASK_TONGUE, MASK_TONGUE_INSIDE, TONGUE_CROP } from './tongue-detector';
import { cameraImageAllowed, confirmCameraImage, onCameraImageRevoked } from './camera-privacy';

export interface TrackingDebugSources {
  /** The tracker in use: the web one or the native one (Settings → Tracking engine). */
  tracker: () => TrackingEngine;
  /** The smoothed tracking values that drive the avatar now. */
  tracking: () => TrackingData;
  /** Frames rendered in the last second. */
  renderFps: () => number;
  /** How often the display refreshes (the render loop's calls per second). */
  displayFps: () => number;
  /** Per-stage frame times, recorded while this view is open. */
  profiler: FrameProfiler;
  /** The automatic performance level, when Adaptive performance is on. */
  performanceLevel: () => { render: number; renderMax: number; detection: number; detectionMax: number; level: PerformanceLevel } | undefined;
  /** The face detection rate asked for, to tell when the camera delivers less. */
  wantedFaceFps: () => number;
  /** Whether hand tracking is switched on. */
  handsEnabled: () => boolean;
  /** Perfect Sync: the shapes found on the avatar and what drives them now. */
  perfectSync: () => PerfectSyncDriver;
  driveMode: () => FaceDriveMode;
  /** Saves a diagnostic recording (numbers only) where the user chooses; without it the button is hidden. */
  saveDiagnostic?: (fileName: string, contents: string) => void;
  /** The settings that matter to read a diagnostic (engine, glasses, light modes…). */
  diagnosticContext?: () => Record<string, unknown>;
}

const EYE_RECORD_SECONDS = 20;

type Side = 'left' | 'right';
const SIDES: readonly Side[] = ['left', 'right'];
/** Colours of the two avatar sides, on the camera view and the cards. */
const SIDE_COLOURS: Readonly<Record<Side, string>> = { left: '#38bdf8', right: '#fb923c' };
const REJECTED_HAND_COLOUR = '#9ca3af';
const FACE_COLOUR = 'rgba(236, 241, 250, 0.7)';
/** Landmark pairs of the hand skeleton: wrist, then each finger from its base. */
const HAND_BONES = [0, 1, 1, 2, 2, 3, 3, 4, 0, 5, 5, 6, 6, 7, 7, 8, 5, 9, 9, 10, 10, 11, 11, 12, 9, 13, 13, 14, 14, 15, 15, 16, 13, 17, 0, 17, 17, 18, 18, 19, 19, 20];
const BLENDSHAPE_ROWS = 8;
const TEXT_INTERVAL_MS = 100;
const DRAW_INTERVAL_MS = 30;
/** "0%" .. "100%", so setting a bar never builds a string. */
const PERCENT = Array.from({ length: 101 }, (_, index) => `${index}%`);
const FINGER_KEYS = ['debugThumb', 'debugIndex', 'debugMiddle', 'debugRing', 'debugLittle'] as const;
const DIRECT_ROWS = 8;
const STAGE_KEYS: Record<FrameStage, TranslationKey> = {
  face: 'perfStageFace', hands: 'perfStageHands', tracker: 'perfStageTracker', apply: 'perfStageApply', mapping: 'perfStageMapping', arms: 'perfStageArms',
  perfectSync: 'perfStagePerfectSync', props: 'perfStageProps', vrm: 'perfStageVrm', render: 'perfStageRender', total: 'perfStageTotal', interval: 'perfStageInterval'
};
const CONVENTION_KEYS: Record<Convention, TranslationKey> = { arkit: 'perfectSyncConventionArkit', unified: 'perfectSyncConventionUnified', sranipal: 'perfectSyncConventionSranipal' };
const MODE_KEYS: Record<FaceDriveMode, TranslationKey> = { expressions: 'perfectSyncModeExpressions', perfectSync: 'perfectSyncModePerfectSync', hybrid: 'perfectSyncModeHybrid' };
/** Mask colours (RGBA) of the tongue detector's crop, by mask value. */
const MASK_COLOURS: ReadonlyArray<readonly [number, number, number, number]> = (() => {
  const colours: Array<[number, number, number, number]> = [];
  colours[0] = [0, 0, 0, 0];
  colours[MASK_SKIN] = [56, 189, 248, 110];
  colours[MASK_LIP] = [250, 204, 21, 130];
  colours[MASK_OPENING] = [30, 30, 36, 150];
  colours[MASK_TONGUE] = [236, 72, 153, 215];
  colours[MASK_TONGUE_INSIDE] = [248, 113, 113, 170];
  return colours;
})();

interface FingerRow { curl: HTMLElement; spread: HTMLElement }
interface HandCard {
  root: HTMLElement;
  icon: HTMLElement;
  name: HTMLElement;
  state: HTMLElement;
  confidence: HTMLElement;
  source: HTMLElement;
  crossed: HTMLElement;
  fingers: FingerRow[];
  shown: HandGesture | undefined;
  stateKey: string;
}
interface MetricRow { value: HTMLElement; last: number }
/** One eye's rows: the model's blink, the lid opening, the fused closure and the output, then the lid range. */
interface EyeRows { bars: HTMLElement[]; values: MetricRow[]; range: HTMLElement }
const EYE_ROWS = ['eyesDebugBlink', 'eyesDebugGeometry', 'eyesDebugFused', 'eyesDebugOutput'] as const;

export class TrackingDebugView {
  private open = false;
  private built = false;
  private canvas!: HTMLCanvasElement;
  private context!: CanvasRenderingContext2D;
  private placeholder!: HTMLElement;
  private overlayToggle!: HTMLInputElement;
  /**
   * Off by default: the view shows the tracking alone, without the camera image.
   * It also decides whether the tongue section shows the mouth crop. Turning it
   * on goes through the camera privacy warning.
   */
  private cameraToggle!: HTMLInputElement;
  private stopRevokeListener?: () => void;
  private overlay?: HTMLCanvasElement;
  private overlayContext?: CanvasRenderingContext2D | null;
  private readonly cards = {} as Record<Side, HandCard>;
  private readonly metrics: Record<'faceFps' | 'handFps' | 'renderFps' | 'faceMs' | 'handMs' | 'handLatency' | 'yaw' | 'pitch' | 'roll', MetricRow> = {} as never;
  private delegate!: HTMLElement;
  private engine!: HTMLElement;
  private blendNames: HTMLElement[] = [];
  private blendBars: HTMLElement[] = [];
  private readonly blendOrder = new Int16Array(BLENDSHAPE_ROWS);
  private noFace!: HTMLElement;
  private readonly eyeRows = {} as Record<Side, EyeRows>;
  private eyesRecordButton!: HTMLButtonElement;
  private eyesRecording?: { started: number; frame: number; rows: number[][]; shapeNames: string[]; shapes: number[][]; cheeks: number[][] };
  private eyesView!: HTMLElement;
  private eyesOff!: HTMLElement;
  private psConvention!: HTMLElement;
  private psMode!: HTMLElement;
  private psDriven!: HTMLElement;
  private directNames: HTMLElement[] = [];
  private directBars: HTMLElement[] = [];
  private readonly directOrder = new Int16Array(DIRECT_ROWS);
  private psKey = '';
  private tongueCanvas!: HTMLCanvasElement;
  private tongueContext!: CanvasRenderingContext2D;
  private tongueOff!: HTMLElement;
  private tongueView!: HTMLElement;
  private tongueMask?: ImageData;
  private tongueMaskCanvas?: HTMLCanvasElement;
  private tongueValues: Record<'out' | 'raw' | 'contrast' | 'mediapipe', MetricRow> = {} as never;
  private readonly stageCells = {} as Record<FrameStage, [MetricRow, MetricRow, MetricRow]>;
  private readonly stageStats: StageStats = { p50: 0, p95: 0, max: 0 };
  private perfText = {} as Record<'camera' | 'display' | 'detection' | 'latency' | 'level', HTMLElement>;
  private cameraHint!: HTMLElement;
  private drawnTongue = -1;
  private lastText = -Infinity;
  private lastDraw = -Infinity;
  private drawnFace = -1;
  private drawnHands = -1;
  private resizeObserver?: ResizeObserver;

  constructor(private readonly panel: HTMLElement, private readonly stage: HTMLElement, private readonly sources: TrackingDebugSources, private readonly t: Translate) {}

  /** Nothing is drawn or measured while the tab is closed. */
  get active(): boolean { return this.open; }

  setOpen(open: boolean): void {
    if (open === this.open) return;
    this.open = open;
    if (open) {
      if (!this.built) this.build();
      this.drawnFace = this.drawnHands = -1;
      this.lastText = this.lastDraw = -Infinity;
      this.resizeCanvas();
      this.resizeObserver ??= new ResizeObserver(() => { this.resizeCanvas(); this.resizeOverlay(); this.drawnFace = -1; });
      this.resizeObserver.observe(this.canvas);
      this.resizeObserver.observe(this.stage);
    } else {
      this.resizeObserver?.disconnect();
    }
    this.syncOverlay();
  }

  update(now: number): void {
    if (!this.open) return;
    const debug = this.sources.tracker().getDebugInfo();
    const newDetection = debug.faceFrame !== this.drawnFace || debug.handFrame !== this.drawnHands;
    if (newDetection && now - this.lastDraw >= DRAW_INTERVAL_MS) {
      this.lastDraw = now;
      this.drawnFace = debug.faceFrame;
      this.drawnHands = debug.handFrame;
      this.drawCamera();
      if (this.overlay && !this.overlay.hidden) this.drawOverlay();
    }
    const tongue = debug.tongue;
    if (tongue && tongue.frame !== this.drawnTongue) { this.drawnTongue = tongue.frame; this.drawTongue(); }
    if (now - this.lastText < TEXT_INTERVAL_MS) return;
    this.lastText = now;
    this.updateText();
  }

  dispose(): void {
    this.setOpen(false);
    this.overlay?.remove();
    this.stopRevokeListener?.();
  }

  /** The camera image may be drawn: asked for, and allowed by the privacy warning. */
  private get cameraImageShown(): boolean {
    return this.cameraToggle.checked && cameraImageAllowed();
  }

  /** Back to the tracking alone, at once, even with no new frame coming. */
  private hideCameraImage(): void {
    this.cameraToggle.checked = false;
    this.drawCamera();
    this.drawnTongue = -1;
    this.tongueContext.clearRect(0, 0, this.tongueCanvas.width, this.tongueCanvas.height);
  }

  private build(): void {
    const t = this.t;
    const metric = (key: keyof TrackingDebugView['metrics'], label: string) => `<div><dt>${label}</dt><dd data-metric="${key}">–</dd></div>`;
    const fingerRows = FINGER_KEYS.map((key) => `<div class="dbg-finger"><span>${t(key)}</span><span class="dbg-bar" title="${t('debugCurl')}"><i></i></span><span class="dbg-bar centered" title="${t('debugSpread')}"><i></i></span></div>`).join('');
    const card = (side: Side) => `<section class="dbg-hand missing" data-side="${side}">
        <header><span class="dbg-swatch"></span><strong>${t(side === 'left' ? 'debugAvatarLeft' : 'debugAvatarRight')}</strong><span class="dbg-crossed" hidden>${t('debugCrossed')}</span></header>
        <p class="dbg-source">${t('debugNoHand')}</p>
        <div class="dbg-gesture"><span class="dbg-gesture-icon"></span><span class="dbg-gesture-name"></span><span class="dbg-state"></span></div>
        <span class="dbg-bar wide" title="${t('debugConfidence')}"><i></i></span>
        <div class="dbg-fingers"><div class="dbg-finger dbg-finger-head"><span></span><span>${t('debugCurl')}</span><span>${t('debugSpread')}</span></div>${fingerRows}</div>
      </section>`;
    this.panel.innerHTML = `
      <p class="hint">${t('debugTabHint')}</p>
      <div class="dbg-camera"><canvas></canvas><p class="dbg-placeholder">${t('debugNoCamera')}</p></div>
      <p class="dbg-legend"><span style="--side:${SIDE_COLOURS.left}">${t('debugAvatarLeft')}</span><span style="--side:${SIDE_COLOURS.right}">${t('debugAvatarRight')}</span><span style="--side:${REJECTED_HAND_COLOUR}">${t('debugHandIgnored')}</span><span>${t('debugMirroredView')}</span></p>
      <label class="check"><input type="checkbox" data-debug-camera /> ${t('debugShowCamera')}</label>
      <label class="check"><input type="checkbox" data-debug-overlay /> ${t('debugStageOverlay')}</label>
      <p class="subheading">${t('debugPerformance')}</p>
      <dl class="dbg-metrics">${metric('faceFps', t('debugFaceFps'))}${metric('handFps', t('debugHandFps'))}${metric('renderFps', t('debugRenderFps'))}${metric('faceMs', t('debugFaceTime'))}${metric('handMs', t('debugHandTime'))}${metric('handLatency', t('handQualityLatency'))}<div><dt>${t('debugDelegate')}</dt><dd data-delegate>–</dd></div><div><dt>${t('nativeTrackingDebugEngine')}</dt><dd data-engine>–</dd></div></dl>
      <p class="subheading">${t('perfFrameTitle')}</p>
      <dl class="dbg-metrics dbg-perf">${(['camera', 'display', 'detection', 'latency', 'level'] as const).map((key) => `<div><dt>${t(key === 'camera' ? 'perfCamera' : key === 'display' ? 'perfDisplay' : key === 'detection' ? 'perfDetection' : key === 'latency' ? 'perfFaceLatency' : 'perfAutoLevel')}</dt><dd data-perf="${key}">–</dd></div>`).join('')}</dl>
      <p class="hint dbg-camera-low" style="display:none">${t('perfCameraLow')}</p>
      <table class="dbg-frame-table"><thead><tr><th>${t('perfStage')}</th><th>p50</th><th>p95</th><th>max</th></tr></thead><tbody>${FRAME_STAGES.map((stage) => `<tr data-stage="${stage}"><td>${t(STAGE_KEYS[stage])}</td><td>–</td><td>–</td><td>–</td></tr>`).join('')}</tbody></table>
      <p class="hint">${t('perfFrameHint')}</p>
      <p class="subheading">${t('debugHead')}</p>
      <dl class="dbg-metrics">${metric('yaw', t('debugYaw'))}${metric('pitch', t('debugPitch'))}${metric('roll', t('debugRoll'))}</dl>
      <p class="subheading">${t('debugHands')}</p>
      ${card('right')}${card('left')}
      <p class="subheading">${t('eyesDebugTitle')}</p>
      <p class="hint dbg-eyes-off">${t('debugNoFace')}</p>
      <div class="dbg-eyes" hidden>${SIDES.map((side) => `<div class="dbg-eye" data-eye="${side}"><strong>${t(side === 'right' ? 'eyesDebugRight' : 'eyesDebugLeft')}</strong>${EYE_ROWS.map((key) => `<div class="dbg-eye-row"><span>${t(key)}</span><span class="dbg-bar"><i></i></span><span class="dbg-eye-value">–</span></div>`).join('')}<span class="dbg-eye-range"></span></div>`).join('')}</div>
      <p class="hint">${t('eyesDebugHint')}</p>
      <button type="button" class="dbg-eyes-record">${t('eyesDebugRecord')}</button>
      <p class="hint">${t('eyesDebugRecordHint')}</p>
      <p class="subheading">${t('debugBlendshapes')}</p>
      <p class="hint dbg-no-face">${t('debugNoFace')}</p>
      <div class="dbg-blendshapes">${'<div class="dbg-blend"><span></span><span class="dbg-bar"><i></i></span></div>'.repeat(BLENDSHAPE_ROWS)}</div>
      <p class="subheading">${t('perfectSyncDebugTitle')}</p>
      <dl class="dbg-metrics"><div><dt>${t('perfectSyncDebugConvention')}</dt><dd data-ps-convention>–</dd></div><div><dt>${t('perfectSyncMode')}</dt><dd data-ps-mode>–</dd></div><div><dt>${t('perfectSyncDebugDriven')}</dt><dd data-ps-driven>–</dd></div></dl>
      <div class="dbg-blendshapes dbg-direct">${'<div class="dbg-blend"><span></span><span class="dbg-bar"><i></i></span></div>'.repeat(DIRECT_ROWS)}</div>
      <p class="subheading">${t('tongueDebugTitle')}</p>
      <p class="hint dbg-tongue-off">${t('tongueDebugOff')}</p>
      <div class="dbg-tongue"><canvas width="${TONGUE_CROP * 4}" height="${TONGUE_CROP * 2}"></canvas>
        <dl class="dbg-metrics">${['out', 'raw', 'contrast', 'mediapipe'].map((key) => `<div><dt>${t(key === 'out' ? 'tongueDebugOut' : key === 'raw' ? 'tongueDebugRaw' : key === 'contrast' ? 'tongueDebugContrast' : 'tongueDebugMediapipe')}</dt><dd data-tongue="${key}">–</dd></div>`).join('')}</dl></div>
      <p class="hint">${t('tongueDebugHint')}</p>`;
    this.canvas = this.panel.querySelector('canvas')!;
    this.context = this.canvas.getContext('2d')!;
    this.placeholder = this.panel.querySelector('.dbg-placeholder')!;
    this.overlayToggle = this.panel.querySelector('[data-debug-overlay]')!;
    this.cameraToggle = this.panel.querySelector('[data-debug-camera]')!;
    this.overlayToggle.addEventListener('change', () => this.syncOverlay());
    // Cancel in the warning leaves the box unticked and the numbers running.
    this.cameraToggle.addEventListener('change', () => {
      this.drawnFace = this.drawnTongue = -1;
      if (!this.cameraToggle.checked) { this.hideCameraImage(); return; }
      if (cameraImageAllowed()) return;
      this.cameraToggle.checked = false;
      void confirmCameraImage(this.t).then((allowed) => {
        if (!allowed) return;
        this.cameraToggle.checked = true;
        this.drawnFace = this.drawnTongue = -1;
      });
    });
    for (const key of Object.keys({ faceFps: 0, handFps: 0, renderFps: 0, faceMs: 0, handMs: 0, handLatency: 0, yaw: 0, pitch: 0, roll: 0 }) as (keyof TrackingDebugView['metrics'])[]) {
      this.metrics[key] = { value: this.panel.querySelector(`[data-metric="${key}"]`)!, last: NaN };
    }
    this.delegate = this.panel.querySelector('[data-delegate]')!;
    this.engine = this.panel.querySelector('[data-engine]')!;
    for (const stage of FRAME_STAGES) {
      const cells = this.panel.querySelectorAll<HTMLElement>(`[data-stage="${stage}"] td`);
      this.stageCells[stage] = [{ value: cells[1], last: NaN }, { value: cells[2], last: NaN }, { value: cells[3], last: NaN }];
    }
    for (const key of ['camera', 'display', 'detection', 'latency', 'level'] as const) this.perfText[key] = this.panel.querySelector(`[data-perf="${key}"]`)!;
    this.cameraHint = this.panel.querySelector('.dbg-camera-low')!;
    for (const side of SIDES) {
      const root = this.panel.querySelector<HTMLElement>(`.dbg-hand[data-side="${side}"]`)!;
      root.style.setProperty('--side', SIDE_COLOURS[side]);
      const bars = root.querySelectorAll<HTMLElement>('.dbg-finger:not(.dbg-finger-head) .dbg-bar i');
      this.cards[side] = {
        root,
        icon: root.querySelector('.dbg-gesture-icon')!,
        name: root.querySelector('.dbg-gesture-name')!,
        state: root.querySelector('.dbg-state')!,
        confidence: root.querySelector('.dbg-bar.wide i')!,
        source: root.querySelector('.dbg-source')!,
        crossed: root.querySelector('.dbg-crossed')!,
        fingers: FINGER_KEYS.map((_, finger) => ({ curl: bars[finger * 2], spread: bars[finger * 2 + 1] })),
        shown: undefined,
        stateKey: ''
      };
    }
    this.blendNames = [...this.panel.querySelectorAll<HTMLElement>('.dbg-blend > span:first-child')];
    this.blendBars = [...this.panel.querySelectorAll<HTMLElement>('.dbg-blend .dbg-bar i')];
    this.noFace = this.panel.querySelector('.dbg-no-face')!;
    this.eyesView = this.panel.querySelector('.dbg-eyes')!;
    this.eyesOff = this.panel.querySelector('.dbg-eyes-off')!;
    for (const side of SIDES) {
      const root = this.panel.querySelector<HTMLElement>(`.dbg-eye[data-eye="${side}"]`)!;
      this.eyeRows[side] = {
        bars: [...root.querySelectorAll<HTMLElement>('.dbg-bar i')],
        values: [...root.querySelectorAll<HTMLElement>('.dbg-eye-value')].map((value) => ({ value, last: NaN })),
        range: root.querySelector('.dbg-eye-range')!
      };
    }
    this.eyesRecordButton = this.panel.querySelector('.dbg-eyes-record')!;
    this.eyesRecordButton.hidden = !this.sources.saveDiagnostic;
    this.eyesRecordButton.addEventListener('click', () => {
      if (this.eyesRecording) return;
      const recording = this.eyesRecording = { started: performance.now(), frame: -1, rows: [], shapeNames: [], shapes: [], cheeks: [] as number[][] };
      // The cheek detector's raw width (cheek width over eye span), two frames at a time, through the
      // calibration capture: the only way to read it from the native engine.
      const tracker = this.sources.tracker();
      void (async () => {
        while (this.eyesRecording === recording) {
          const level = await tracker.captureLevel('cheeks', 2).catch(() => undefined);
          if (level === undefined) { await new Promise((resolve) => window.setTimeout(resolve, 300)); continue; }
          recording.cheeks.push([Math.round(performance.now() - recording.started) / 1000, Math.round(level * 100000) / 100000]);
        }
      })();
      this.eyesRecordButton.disabled = true;
    });
    this.psConvention = this.panel.querySelector('[data-ps-convention]')!;
    this.psMode = this.panel.querySelector('[data-ps-mode]')!;
    this.psDriven = this.panel.querySelector('[data-ps-driven]')!;
    this.directNames = [...this.panel.querySelectorAll<HTMLElement>('.dbg-direct .dbg-blend > span:first-child')];
    this.directBars = [...this.panel.querySelectorAll<HTMLElement>('.dbg-direct .dbg-bar i')];
    this.tongueCanvas = this.panel.querySelector('.dbg-tongue canvas')!;
    this.tongueContext = this.tongueCanvas.getContext('2d')!;
    // Settings → Privacy's warning switched back on: hide the image until asked again.
    this.stopRevokeListener = onCameraImageRevoked(() => this.hideCameraImage());
    this.tongueOff = this.panel.querySelector('.dbg-tongue-off')!;
    this.tongueView = this.panel.querySelector('.dbg-tongue')!;
    for (const key of ['out', 'raw', 'contrast', 'mediapipe'] as const) this.tongueValues[key] = { value: this.panel.querySelector(`[data-tongue="${key}"]`)!, last: NaN };
    this.built = true;
  }

  private resizeCanvas(): void {
    const width = Math.max(1, Math.round(this.canvas.clientWidth * Math.min(2, window.devicePixelRatio || 1)));
    const video = this.sources.tracker().getDebugInfo().video;
    const aspect = video.videoWidth > 0 ? video.videoHeight / video.videoWidth : 0.75;
    const height = Math.max(1, Math.round(width * aspect));
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
  }

  private syncOverlay(): void {
    const wanted = this.open && this.overlayToggle?.checked;
    if (wanted && !this.overlay) {
      this.overlay = document.createElement('canvas');
      this.overlay.className = 'tracking-debug-overlay';
      this.overlayContext = this.overlay.getContext('2d');
      this.stage.append(this.overlay);
    }
    if (!this.overlay) return;
    this.overlay.hidden = !wanted;
    if (wanted) { this.resizeOverlay(); this.drawnFace = -1; }
  }

  private resizeOverlay(): void {
    if (!this.overlay || this.overlay.hidden) return;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(this.stage.clientWidth * scale));
    const height = Math.max(1, Math.round(this.stage.clientHeight * scale));
    if (this.overlay.width !== width) this.overlay.width = width;
    if (this.overlay.height !== height) this.overlay.height = height;
  }

  /** The camera with the landmarks on top, mirrored like a selfie view. */
  private drawCamera(): void {
    const debug = this.sources.tracker().getDebugInfo();
    const video = debug.video;
    const ready = video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0;
    this.placeholder.hidden = ready;
    // The native engine owns the camera and sends results only, no image.
    setText(this.placeholder, this.t(debug.native ? 'nativeTrackingDebugNoPreview' : 'debugNoCamera'));
    const context = this.context;
    const { width, height } = this.canvas;
    if (ready && Math.abs(height / width - video.videoHeight / video.videoWidth) > 0.01) this.resizeCanvas();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = '#0b0e14';
    context.fillRect(0, 0, this.canvas.width, this.canvas.height);
    if (!ready) return;
    context.setTransform(-1, 0, 0, 1, this.canvas.width, 0);
    if (this.cameraImageShown) {
      context.globalAlpha = 0.72;
      context.drawImage(video, 0, 0, this.canvas.width, this.canvas.height);
      context.globalAlpha = 1;
    }
    this.drawLandmarks(context, 0, 0, this.canvas.width, this.canvas.height, this.canvas.width / 320);
  }

  /** The landmarks alone over the stage, fitted the way the camera frame would be. */
  private drawOverlay(): void {
    const overlay = this.overlay!;
    const context = this.overlayContext;
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, overlay.width, overlay.height);
    const video = this.sources.tracker().getDebugInfo().video;
    const aspect = video.videoWidth > 0 ? video.videoHeight / video.videoWidth : 0.75;
    const width = Math.min(overlay.width, overlay.height / aspect);
    const height = width * aspect;
    const left = (overlay.width - width) / 2;
    const top = (overlay.height - height) / 2;
    context.setTransform(-1, 0, 0, 1, overlay.width, 0);
    this.drawLandmarks(context, left, top, width, height, width / 480);
  }

  private drawLandmarks(context: CanvasRenderingContext2D, left: number, top: number, width: number, height: number, scale: number): void {
    const debug = this.sources.tracker().getDebugInfo();
    const face = debug.faceLandmarks;
    if (face) {
      const contours = this.sources.tracker().getFaceContours();
      context.strokeStyle = FACE_COLOUR;
      context.fillStyle = FACE_COLOUR;
      context.lineWidth = Math.max(1, scale);
      if (contours) {
        context.beginPath();
        for (const { start, end } of contours) {
          const a = face[start];
          const b = face[end];
          if (!a || !b) continue;
          context.moveTo(left + a.x * width, top + a.y * height);
          context.lineTo(left + b.x * width, top + b.y * height);
        }
        context.stroke();
      } else {
        const size = Math.max(1, scale * 1.4);
        for (const point of face) context.fillRect(left + point.x * width - size / 2, top + point.y * height - size / 2, size, size);
      }
    }
    if (!this.sources.handsEnabled()) return;
    for (let index = 0; index < debug.handCount; index++) {
      const hand = debug.hands[index] as HandDetectionDebug;
      const points = hand.image;
      if (!points || points.length < 21) continue;
      // A detection the tracker does not show (not plausible, or still being acquired) is drawn grey.
      const colour = hand.rejected ? REJECTED_HAND_COLOUR : SIDE_COLOURS[hand.side];
      context.strokeStyle = colour;
      context.fillStyle = colour;
      context.lineWidth = Math.max(1.5, scale * 2.2);
      context.beginPath();
      for (let bone = 0; bone < HAND_BONES.length; bone += 2) {
        const a = points[HAND_BONES[bone]];
        const b = points[HAND_BONES[bone + 1]];
        context.moveTo(left + a.x * width, top + a.y * height);
        context.lineTo(left + b.x * width, top + b.y * height);
      }
      context.stroke();
      const radius = Math.max(1.5, scale * 2.4);
      for (let point = 0; point < 21; point++) {
        context.beginPath();
        context.arc(left + points[point].x * width, top + points[point].y * height, radius, 0, Math.PI * 2);
        context.fill();
      }
      if (hand.rejected) {
        // Why it is ignored (the reason code of hand-plausibility.ts and MediaPipe's score), by the wrist.
        // The view may be mirrored: place the text through the transform, then draw it unmirrored.
        const at = context.getTransform().transformPoint(new DOMPoint(left + points[0].x * width, top + points[0].y * height));
        context.save();
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.font = `${Math.round(Math.max(10, scale * 11))}px system-ui, sans-serif`;
        context.fillText(`${hand.rejected} ${hand.labelScore.toFixed(2)}`, at.x + radius * 2, Math.max(12, at.y - radius * 2));
        context.restore();
      }
    }
  }

  private updateText(): void {
    const tracker = this.sources.tracker();
    const debug = tracker.getDebugInfo();
    const tracking = this.sources.tracking();
    const handsEnabled = this.sources.handsEnabled();
    this.setNumber('faceFps', debug.faceFps, 0);
    this.setNumber('handFps', handsEnabled ? debug.handFps : 0, 0);
    this.setNumber('renderFps', this.sources.renderFps(), 0);
    this.setNumber('faceMs', debug.faceMs, 1, ' ms');
    this.setNumber('handMs', handsEnabled ? debug.handMs : 0, 1, ' ms');
    this.setNumber('handLatency', handsEnabled ? debug.handLatencyMs : 0, 0, ' ms');
    const handThread = debug.handWorker ? ` (${this.t('handQualityWorker')})` : '';
    const delegate = !handsEnabled ? debug.faceDelegate : debug.handDelegate === debug.faceDelegate && !handThread ? debug.faceDelegate : `${debug.faceDelegate} · ${this.t('debugHands')} ${debug.handDelegate}${handThread}`;
    if (this.delegate.textContent !== delegate) this.delegate.textContent = delegate;
    setText(this.engine, this.engineText(debug, handsEnabled));
    this.setNumber('yaw', tracking.headYaw * 180 / Math.PI, 0, '°');
    this.setNumber('pitch', tracking.headPitch * 180 / Math.PI, 0, '°');
    this.setNumber('roll', tracking.headRoll * 180 / Math.PI, 0, '°');
    const hands = tracker.getHands();
    for (const side of SIDES) {
      let pose = undefined as (typeof hands)[number] | undefined;
      for (const hand of hands) if (hand.handedness === side) pose = hand;
      let detection: HandDetectionDebug | undefined;
      for (let index = 0; index < debug.handCount; index++) if (debug.hands[index].side === side && !debug.hands[index].rejected) detection = debug.hands[index] as HandDetectionDebug;
      this.updateCard(side, handsEnabled ? pose : undefined, detection);
    }
    this.updateFrameTimes();
    this.updateEyes(debug);
    this.updateBlendshapes();
    this.updatePerfectSync();
    this.updateTongueText();
  }

  /** "Web", or "Native (DirectML/CPU)": the native engine with the provider of the face and of the hands models. */
  private engineText(debug: TrackingDebugInfo, handsEnabled: boolean): string {
    const native = debug.native;
    if (!native) return this.t('nativeTrackingEngineWeb');
    const face = providerLabel(native.faceProvider);
    const hands = providerLabel(native.handProvider);
    const providers = !handsEnabled || !hands || hands === face ? face : `${face}/${hands}`;
    const dropped = native.dropped ? ` · ${this.t('nativeTrackingDebugDropped').replace('{count}', String(native.dropped))}` : '';
    return `${this.t('nativeTrackingDebugNative')}${providers ? ` (${providers})` : ''}${dropped}`;
  }

  /** The frame time breakdown, camera rates, render against display, where detection runs and the automatic level. */
  private updateFrameTimes(): void {
    const { profiler } = this.sources;
    const stats = this.stageStats;
    for (const stage of FRAME_STAGES) {
      profiler.stats(stage, stats);
      const cells = this.stageCells[stage];
      this.setValue(cells[0], stats.p50, 1);
      this.setValue(cells[1], stats.p95, 1);
      this.setValue(cells[2], stats.max, 1);
    }
    const debug = this.sources.tracker().getDebugInfo();
    const t = this.t;
    // The format the camera delivers (native engine) and the Camera mode asked for, Auto or not available.
    const format = debug.cameraFormat ? ` · ${debug.cameraFormat}` : '';
    const mode = debug.cameraMode === undefined ? '' : ` · ${t('cameraModeDebug').replace('{mode}', debug.cameraMode ? cameraModeLabel(debug.cameraMode) : t('cameraModeAutoShort'))}${debug.cameraModeWarning ? ` (${t('cameraModeDebugFallback')})` : ''}`;
    const camera = debug.cameraWidth ? `${debug.cameraWidth}×${debug.cameraHeight}${format} · ${t('perfCameraSet').replace('{fps}', String(debug.cameraSetFps || '?'))} · ${t('perfCameraDelivers').replace('{fps}', String(debug.cameraFps))}${mode}` : '–';
    setText(this.perfText.camera, camera);
    // Low light makes many webcams expose longer and deliver fewer frames than they were set to.
    const wanted = this.sources.wantedFaceFps();
    this.cameraHint.style.display = !debug.cameraWidth || debug.cameraFps === 0 || debug.cameraFps >= Math.min(wanted, debug.cameraSetFps || wanted) * 0.85 ? 'none' : '';
    setText(this.perfText.display, t('perfDisplayValue').replace('{render}', String(this.sources.renderFps())).replace('{display}', String(Math.round(this.sources.displayFps()))));
    setText(this.perfText.detection, debug.native ? t('nativeTrackingDebugThreads') : debug.detectionWorker ? t('perfDetectionWorker') : debug.gpuBusy ? `${t('perfDetectionMain')} (${t('perfGpuBusy')})` : t('perfDetectionMain'));
    setText(this.perfText.latency, debug.faceFrame ? `${Math.round(debug.faceLatencyMs)} ms` : '–');
    const automatic = this.sources.performanceLevel();
    const level = automatic?.level;
    setText(this.perfText.level, !automatic || !level ? t('perfAutoOff') : `${t('perfStageRender')} ${automatic.render}/${automatic.renderMax} · ${t('perfDetection')} ${automatic.detection}/${automatic.detectionMax}${automatic.render || automatic.detection ? ` · ${t('perfAutoScale')} ${Math.round(level.renderScale * 100)}%${level.fpsCap ? ` · ${t('perfAutoCap')} ${level.fpsCap}` : ''}${level.springRate ? ` · ${t('perfAutoSprings')} ${level.springRate} Hz` : ''}${level.handRate < 1 ? ` · ${t('perfAutoHands')} ${Math.round(level.handRate * 100)}%` : ''}${level.faceRate < 1 ? ` · ${t('perfAutoFace')} ${Math.round(level.faceRate * 100)}%` : ''}` : ''}`);
  }

  /** Which convention the avatar's shapes follow, the drive mode, and the strongest driven shapes. */
  private updatePerfectSync(): void {
    const driver = this.sources.perfectSync();
    const detection = driver.detection;
    const mode = this.sources.driveMode();
    const t = this.t;
    const driven = mode === 'expressions' ? 0 : driver.drivenCount;
    const key = `${detection.convention ?? ''}:${detection.shapes.length}:${mode}:${driven}`;
    if (key !== this.psKey) {
      this.psKey = key;
      this.psConvention.textContent = detection.convention ? `${t(CONVENTION_KEYS[detection.convention])} (${detection.counts[detection.convention]})` : t('perfectSyncDebugNone');
      this.psMode.textContent = t(MODE_KEYS[mode]);
      this.psDriven.textContent = `${driven} / ${detection.shapes.length}`;
    }
    const outputs = driver.outputs;
    const order = this.directOrder;
    let count = 0;
    if (mode !== 'expressions') {
      for (let index = 0; index < outputs.length; index++) {
        const value = outputs[index];
        if (value <= 0.005) continue;
        let position = Math.min(count, DIRECT_ROWS);
        while (position > 0 && outputs[order[position - 1]] < value) {
          if (position < DIRECT_ROWS) order[position] = order[position - 1];
          position--;
        }
        if (position < DIRECT_ROWS) { order[position] = index; if (count < DIRECT_ROWS) count++; }
      }
    }
    for (let row = 0; row < DIRECT_ROWS; row++) {
      const name = this.directNames[row];
      const visible = row < count;
      (name.parentElement as HTMLElement).hidden = !visible;
      if (!visible) continue;
      const morph = detection.shapes[order[row]].morph;
      if (name.textContent !== morph) name.textContent = morph;
      setBar(this.directBars[row], outputs[order[row]]);
    }
  }

  private updateTongueText(): void {
    const debug = this.sources.tracker().getDebugInfo();
    const tongue = debug.tongue;
    this.tongueOff.hidden = Boolean(tongue);
    this.tongueView.hidden = !tongue;
    if (!tongue) return;
    const reading = tongue.reading;
    this.setValue(this.tongueValues.out, reading.out, 2);
    this.setValue(this.tongueValues.raw, reading.raw, 3);
    this.setValue(this.tongueValues.contrast, reading.contrast, 3);
    this.setValue(this.tongueValues.mediapipe, debug.mediapipeTongue, 3);
  }

  /**
   * The detector's mouth crop, and the same crop with its mask over it. The crop
   * is the real camera image, so without "Show the camera image" only the mask is drawn.
   */
  private drawTongue(): void {
    const detector = this.sources.tracker().getDebugInfo().tongue;
    if (!detector) return;
    const context = this.tongueContext;
    const size = TONGUE_CROP * 2;
    if (!this.tongueMask || !this.tongueMaskCanvas) {
      this.tongueMask = context.createImageData(TONGUE_CROP, TONGUE_CROP);
      this.tongueMaskCanvas = document.createElement('canvas');
      this.tongueMaskCanvas.width = this.tongueMaskCanvas.height = TONGUE_CROP;
    }
    const data = this.tongueMask.data;
    const mask = detector.mask;
    for (let index = 0; index < mask.length; index++) {
      const colour = MASK_COLOURS[mask[index]] ?? MASK_COLOURS[0];
      const offset = index * 4;
      data[offset] = colour[0]; data[offset + 1] = colour[1]; data[offset + 2] = colour[2]; data[offset + 3] = colour[3];
    }
    this.tongueMaskCanvas.getContext('2d')!.putImageData(this.tongueMask, 0, 0);
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, this.tongueCanvas.width, this.tongueCanvas.height);
    if (this.cameraImageShown) {
      context.drawImage(detector.canvas, 0, 0, size, size);
      context.drawImage(detector.canvas, size, 0, size, size);
    } else {
      context.fillStyle = '#0b0e14';
      context.fillRect(0, 0, this.tongueCanvas.width, this.tongueCanvas.height);
    }
    context.drawImage(this.tongueMaskCanvas, size, 0, size, size);
  }

  private setValue(row: MetricRow, value: number, digits: number): void {
    const factor = 10 ** digits;
    const rounded = Math.round(value * factor) / factor;
    if (rounded === row.last) return;
    row.last = rounded;
    row.value.textContent = rounded.toFixed(digits);
  }

  private updateCard(side: Side, pose: HandPose | undefined, detection: HandDetectionDebug | undefined): void {
    const card = this.cards[side];
    const t = this.t;
    card.root.classList.toggle('missing', !pose);
    if (!pose) {
      if (card.stateKey !== 'missing') {
        card.stateKey = 'missing';
        card.source.textContent = t('debugNoHand');
        card.icon.innerHTML = '';
        card.name.textContent = '';
        card.state.textContent = '';
        card.crossed.hidden = true;
        card.shown = undefined;
        setBar(card.confidence, 0);
        for (const finger of card.fingers) { setBar(finger.curl, 0); setCentredBar(finger.spread, 0); }
      }
      return;
    }
    const state = this.sources.tracker().getHandSide(side);
    // The native engine keeps the classifier in Rust: only its stable gesture and confidence arrive.
    const classifier = state?.classifier;
    const gesture = classifier ? classifier.gesture : pose.gesture;
    if (card.shown !== gesture) {
      card.shown = gesture;
      card.icon.innerHTML = gestureIcon(gesture);
      card.name.textContent = gestureLabel(gesture, t);
    }
    // Stable, or on its way to another gesture: which one and how many detections it has held.
    const pending = classifier ? classifier.pending : gesture;
    const stateKey = pending === gesture || !classifier ? 'stable' : `${pending}:${classifier.pendingFrames}/${classifier.framesNeeded}`;
    if (card.stateKey !== stateKey) {
      card.stateKey = stateKey;
      card.state.textContent = pending === gesture || !classifier ? t('debugStable') : `${t('debugChanging')} ${gestureLabel(pending, t)} ${classifier.pendingFrames}/${classifier.framesNeeded}`;
      card.state.classList.toggle('changing', pending !== gesture);
    }
    setBar(card.confidence, classifier ? classifier.confidence : pose.gestureConfidence);
    const source = `${t(pose.userHand === 'left' ? 'debugFromYourLeft' : 'debugFromYourRight')}${detection ? ` · MediaPipe ${detection.label === 'left' ? 'Left' : 'Right'} ${Math.round(detection.labelScore * 100)}%` : ''}`;
    if (card.source.textContent !== source) card.source.textContent = source;
    // Past the face midline towards the other side: the arms are crossed.
    card.crossed.hidden = side === 'left' ? pose.faceX > -0.4 : pose.faceX < 0.4;
    const fingers = state ? state.fingers : pose.fingers;
    for (let finger = 0; finger < 5; finger++) {
      // Without the measured extension, the curl is how far the joints have bent of their range.
      setBar(card.fingers[finger].curl, state ? 1 - state.features.extension[finger] : curlFromAngles(fingers, finger));
      // Thumb: its sideways angle around a relaxed 0.6 rad; fingers: spread, positive towards the thumb.
      setCentredBar(card.fingers[finger].spread, finger === 0 ? (fingers[0] - 0.6) / 0.8 : fingers[4 + (finger - 1) * 4 + 3] / 0.45);
    }
  }

  /**
   * Eye diagnostic: EYE_RECORD_SECONDS of the eye estimator's numbers (no image), one row
   * per face frame, saved as JSON to tune winks and blinks from a user's real conditions.
   */
  private recordEyes(debug: TrackingDebugInfo): void {
    const recording = this.eyesRecording;
    if (!recording) return;
    const elapsed = (performance.now() - recording.started) / 1000;
    const eyes = debug.eyes;
    if (eyes && eyes.frame !== recording.frame) {
      recording.frame = eyes.frame;
      const tracking = this.sources.tracking();
      const round = (value: number) => Math.round(value * 10000) / 10000;
      const eye = (e: typeof eyes.right) => [e.blink, e.gap, e.iris, e.geometry, e.fused, e.output, e.gapOpen, e.gapClosed].map(round);
      // Every blendshape too (the cheek puff and the tongue arrive among them), to tune those detectors.
      const blendshapes = this.sources.tracker().getBlendshapes();
      if (!recording.shapeNames.length) recording.shapeNames = Object.keys(blendshapes);
      recording.shapes.push(recording.shapeNames.map((name) => Math.round((blendshapes[name] ?? 0) * 1000) / 1000));
      recording.rows.push([round(elapsed), ...eye(eyes.right), ...eye(eyes.left), round(tracking.blinkLeft), round(tracking.blinkRight), round(debug.gaze?.x ?? 0), round(debug.gaze?.y ?? 0), round(tracking.eyeLookX), round(tracking.eyeLookY), round(tracking.headYaw), round(tracking.headPitch), round(eyes.expression ?? 0), round(eyes.right.combined ?? 0), round(eyes.right.wink ?? 0), round(eyes.left.combined ?? 0), round(eyes.left.wink ?? 0)]);
    }
    if (elapsed < EYE_RECORD_SECONDS) {
      setText(this.eyesRecordButton, `${this.t('eyesDebugRecording')} ${Math.ceil(EYE_RECORD_SECONDS - elapsed)} s`);
      return;
    }
    this.eyesRecording = undefined;
    this.eyesRecordButton.disabled = false;
    setText(this.eyesRecordButton, this.t('eyesDebugRecord'));
    const side = ['blink', 'gap', 'iris', 'geometry', 'fused', 'output', 'gapOpen', 'gapClosed'];
    const contents = JSON.stringify({
      kind: 'vtuber-lithing-eye-diagnostic', version: 3, seconds: EYE_RECORD_SECONDS,
      context: this.sources.diagnosticContext?.() ?? {},
      calibrated: Boolean(eyes?.right.calibrated),
      columns: ['time', ...side.map((name) => `right.${name}`), ...side.map((name) => `left.${name}`), 'out.blinkLeft', 'out.blinkRight', 'rawGazeX', 'rawGazeY', 'out.eyeLookX', 'out.eyeLookY', 'out.headYaw', 'out.headPitch', 'expression', 'right.combined', 'right.wink', 'left.combined', 'left.wink'],
      rows: recording.rows,
      mediapipeTongue: debug.mediapipeTongue,
      cheekWidth: recording.cheeks,
      blendshapeNames: recording.shapeNames,
      blendshapes: recording.shapes
    });
    this.sources.saveDiagnostic?.('eye-diagnostic.json', contents);
  }

  /** Per eye: the model's blink score, the lid opening, the fused closure, the output and the lid range in use. */
  private updateEyes(debug: TrackingDebugInfo): void {
    const eyes = debug.eyes;
    const visible = Boolean(eyes?.frame) && Boolean(debug.blendshapes?.length);
    this.eyesView.hidden = !visible;
    this.eyesOff.hidden = visible;
    this.recordEyes(debug);
    if (!eyes || !visible) return;
    for (const side of SIDES) {
      const eye = side === 'right' ? eyes.right : eyes.left;
      const rows = this.eyeRows[side];
      const values = [eye.blink, eye.geometry, eye.fused, eye.output];
      for (let index = 0; index < values.length; index++) {
        setBar(rows.bars[index], values[index]);
        this.setValue(rows.values[index], values[index], 2);
      }
      setText(rows.range, `${this.t('eyesDebugRange')} ${eye.gapClosed.toFixed(3)}–${eye.gapOpen.toFixed(3)} (${eye.gap.toFixed(3)}) · ${this.t(eye.calibrated ? 'eyesDebugCalibrated' : 'eyesDebugAdaptive')}`);
    }
  }

  /** The strongest blendshapes of the last face, strongest first, without sorting a copy. */
  private updateBlendshapes(): void {
    const categories = this.sources.tracker().getDebugInfo().blendshapes;
    this.noFace.hidden = Boolean(categories?.length);
    const order = this.blendOrder;
    let count = 0;
    if (categories) {
      for (let index = 0; index < categories.length; index++) {
        if (categories[index].categoryName === '_neutral') continue;
        const score = categories[index].score;
        let position = Math.min(count, BLENDSHAPE_ROWS);
        while (position > 0 && categories[order[position - 1]].score < score) {
          if (position < BLENDSHAPE_ROWS) order[position] = order[position - 1];
          position--;
        }
        if (position < BLENDSHAPE_ROWS) { order[position] = index; if (count < BLENDSHAPE_ROWS) count++; }
      }
    }
    for (let row = 0; row < BLENDSHAPE_ROWS; row++) {
      const name = this.blendNames[row];
      const visible = row < count;
      (name.parentElement as HTMLElement).hidden = !visible;
      if (!visible || !categories) continue;
      const category = categories[order[row]];
      if (name.textContent !== category.categoryName) name.textContent = category.categoryName;
      setBar(this.blendBars[row], category.score);
    }
  }

  private setNumber(key: keyof TrackingDebugView['metrics'], value: number, digits: number, unit = ''): void {
    const row = this.metrics[key];
    const factor = digits ? 10 ** digits : 1;
    const rounded = Math.round(value * factor) / factor;
    if (rounded === row.last) return;
    row.last = rounded;
    row.value.textContent = rounded.toFixed(digits) + unit;
  }
}

/** An ONNX Runtime execution provider as people know it. */
function providerLabel(provider: string): string {
  switch (provider.toLowerCase()) {
    case 'directml': return 'DirectML';
    case 'cuda': return 'CUDA';
    case 'cpu': return 'CPU';
    default: return provider;
  }
}

/** 0 (straight) to 1 (curled) from the flexion angles (see hand-pose.ts): thumb MCP + IP, finger MCP + PIP + DIP. */
function curlFromAngles(angles: Float32Array, finger: number): number {
  if (angles.length < 20) return 0;
  if (finger === 0) return (angles[2] + angles[3]) / 2.5;
  const base = 4 + (finger - 1) * 4;
  return (angles[base] + angles[base + 1] + angles[base + 2]) / 4.85;
}

function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

function setBar(bar: HTMLElement, value: number): void {
  const percent = PERCENT[Math.round(Math.min(1, Math.max(0, value)) * 100)];
  if (bar.style.width !== percent) bar.style.width = percent;
}

/** A bar growing from the middle: left for negative values, right for positive ones (-1..1). */
function setCentredBar(bar: HTMLElement, value: number): void {
  const half = Math.round(Math.min(1, Math.max(-1, value)) * 50);
  const left = PERCENT[half < 0 ? 50 + half : 50];
  const width = PERCENT[Math.abs(half)];
  if (bar.style.left !== left) bar.style.left = left;
  if (bar.style.width !== width) bar.style.width = width;
}
