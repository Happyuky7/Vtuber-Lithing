/**
 * The native tracking engine (Beta): face and hands detected by the Rust
 * plugin `lithing-tracking` on ONNX Runtime (DirectML or the CPU), on its own
 * threads, with the camera opened natively. This adapts its web-side client
 * (native-tracking/client.ts, copied from the plugin) to the surface main.ts
 * and the Debug tab use on the web FaceTracker, so the two are interchangeable
 * behind Settings → Tracking engine.
 *
 * The page never opens the camera while this engine runs: on Windows only one
 * process can own a webcam. The phone camera (an external MediaStream) and
 * Android always use the web tracker; main.ts picks per start.
 */
import type { Category } from '@mediapipe/tasks-vision';
import { invoke } from '@tauri-apps/api/core';
import { CAPTURE_SIZE, neutralTracking, samplePrediction, TRACKING_KEYS, type FaceTracker, type HandPose, type HandSideState, type HandTrackingQuality, type TrackingData, type TrackingDebugInfo } from './face-tracker';
import { createEyesDebug, type EyeCalibration, type EyeDebug } from './eye-openness';
import { MotionPredictor } from './motion-predictor';
import { NativeHeadTurns } from './native-head-turns';
import type { GazeCalibration } from './gaze';
import type { TongueTuning } from './tongue-detector';
import { BLENDSHAPE_CHANNELS, NativeFaceTracker, type NativeCameraMode, type NativeEye, type NativeFrame, type NativeStatus } from './native-tracking/client';
import { sortNativeModes, type CameraModeSetting } from './camera-mode';
import type { CheekTuning } from './cheek-detector';

/** What main.ts and the Debug tab call on a tracker, whichever engine it is. */
export type TrackingEngine = Pick<FaceTracker,
  | 'initialize' | 'start' | 'stop' | 'update' | 'predict' | 'calibrate' | 'getHands' | 'getBlendshapes' | 'getDebugInfo' | 'getFaceContours'
  | 'getTongueDetector' | 'setTongueTracking' | 'setCheekTuning' | 'captureLevel' | 'setHandTracking' | 'setLowLightMode' | 'setHighLightMode' | 'setGlassesTrackingMode' | 'setDelegate'
  | 'setFaceTrackingFps' | 'setHandTrackingFps' | 'setTrackingStability' | 'setFastHeadTurns' | 'setDetectionThread' | 'setWorkerFallback' | 'setHandWorker'
  | 'setHandQuality' | 'captureSizeDiffers' | 'setFingerSmoothing' | 'setMirrorHandTracking' | 'setMirrorFaceTracking' | 'setCameraMode'
  | 'setEyeOpenness' | 'setEyeCalibration' | 'setGazeCalibration'
> & {
  /** Finger filter and gesture state of one side; the native engine keeps those in Rust and has none. */
  getHandSide(side: HandPose['handedness']): Readonly<HandSideState> | undefined;
};

/** Settings → Tracking engine. */
export type TrackingEngineSetting = 'web' | 'native';

/**
 * The client's optional setters. They are called only when the copied client
 * has them, so a newer copy of the plugin's client (more image filters, say)
 * is picked up without touching this file, and an older one still works.
 */
type OptionalSetters = Partial<{
  setLowLightMode(enabled: boolean): void;
  setHighLightMode(enabled: boolean): void;
  setGlassesTrackingMode(enabled: boolean): void;
  setTrackingStability(stability: number): void;
  setFingerSmoothing(smoothing: number): void;
  setHandQuality(quality: HandTrackingQuality): void;
  setMirrorFaceTracking(enabled: boolean): void;
  setMirrorHandTracking(enabled: boolean): void;
  setFaceTrackingFps(fps: number): void;
  setHandTrackingFps(fps: number): void;
  setTongueTracking(enabled: boolean, tuning?: TongueTuning): void;
  setCheekTuning(tuning: CheekTuning): void;
  setDelegate(delegate: 'GPU' | 'CPU'): void;
  setKeepFrameRate(enabled: boolean): void;
  setCameraMode(mode: NativeCameraMode | null): void;
  setEyeOpenness(sensitivity: number): void;
  setEyeCalibration(calibration: EyeCalibration | undefined): void;
  setGazeCalibration(calibration?: GazeCalibration): void;
  setIncludeRaw(enabled: boolean): void;
}>;

/** The client's optional camera mode list (plugins from before camera modes lack the command). */
type CameraFormatLister = Partial<{ listCameraFormats(index: number): Promise<NativeCameraMode[]> }>;
/** The client's calibration capture (plugin command capture_level), when this copy has it. */
type CaptureClient = { captureLevel?: (kind: 'tongue' | 'cheeks', samples: number) => Promise<number | undefined> };

const STATUS_INTERVAL_MS = 2000;

/**
 * Whether this build has the plugin (desktop builds with the `native-tracking`
 * feature): asks it for its status once and remembers the answer.
 */
let availability: Promise<boolean> | undefined;
export function nativeTrackingAvailable(): Promise<boolean> {
  if (!('__TAURI_INTERNALS__' in window)) return Promise.resolve(false);
  availability ??= invoke('plugin:lithing-tracking|status').then(() => true, () => false);
  return availability;
}

/**
 * The native camera matching a web camera: by its label (WebView2 appends the
 * USB ids, "(046d:0825)", which the native name lacks), then by a name that
 * contains the other. `cameras` are the plugin's "index: name (description)".
 */
export function matchNativeCamera(label: string, cameras: readonly string[]): number | undefined {
  const wanted = normalizeCameraName(label);
  if (!wanted) return undefined;
  const parsed = cameras.map((entry, position) => {
    const match = /^(\d+):\s*(.*?)(?:\s+\((.*)\))?$/.exec(entry);
    return { index: match ? Number(match[1]) : position, name: normalizeCameraName(match ? match[2] : entry) };
  });
  return (parsed.find((camera) => camera.name === wanted) ?? parsed.find((camera) => camera.name && (camera.name.includes(wanted) || wanted.includes(camera.name))))?.index;
}

function normalizeCameraName(name: string): string {
  return name.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').trim().toLowerCase();
}

export class NativeTracker implements TrackingEngine {
  private readonly client = new NativeFaceTracker();
  /** Last value forwarded per setter, so the per-frame calls main.ts makes reach Rust only on a change. */
  private readonly forwarded = new Map<string, string>();
  private running = false;
  private stopping: Promise<void> = Promise.resolve();
  private startedQuality: HandTrackingQuality = 'balanced';
  private handQuality: HandTrackingQuality = 'balanced';
  private handsEnabled = false;
  /** Tracking → Camera mode for the next start (null: Auto), and whether the open camera was asked for one. */
  private cameraMode: CameraModeSetting | null = null;
  private startedWithMode = false;
  /** The tongue state last forwarded (NaN: nothing yet). */
  private readonly tongue = { enabled: false, sensitivity: NaN, inLevel: NaN, outLevel: NaN };
  private hands: readonly HandPose[] = [];
  private readonly predictor = new MotionPredictor(TRACKING_KEYS.length);
  private readonly predictorScratch = new Float64Array(TRACKING_KEYS.length);
  private readonly predicted: TrackingData = { ...neutralTracking };
  /** Fast head turns: the head is measured here from the landmarks (see NativeHeadTurns). */
  private readonly headTurns = new NativeHeadTurns();
  private fastHeadTurns = false;
  /** The open camera was started with the landmarks on the wire. */
  private startedWithLandmarks = false;
  private readonly light = { low: false, high: false };
  private statusTimer: number | undefined;
  private status?: NativeStatus;
  /** Per-second counters for the Debug tab and the automatic performance level. */
  private counts = { faces: 0, hands: 0, frames: 0, since: 0 };
  private readonly categories: Category[] = BLENDSHAPE_CHANNELS.map((categoryName, index) => ({ index, score: 0, categoryName, displayName: categoryName }));
  private readonly shownCategories: Category[] = [];
  private readonly debug: TrackingDebugInfo = {
    // Never playing: the Debug tab shows its placeholder instead of a preview.
    video: document.createElement('video'),
    faceFrame: 0, handFrame: 0, hands: [], handCount: 0, faceFps: 0, handFps: 0, faceMs: 0, handMs: 0,
    faceDelegate: 'GPU', handDelegate: 'GPU', handWorker: false, handLatencyMs: 0, faceLatencyMs: 0, detectionWorker: true, gpuBusy: false,
    frameFaceMs: 0, frameHandMs: 0, cameraWidth: 0, cameraHeight: 0, cameraSetFps: 0, cameraFps: 0, mirrorHands: true, mediapipeTongue: 0,
    native: { faceProvider: '', handProvider: '', latencyMs: 0, dropped: 0, source: '' },
    // Filled from the frames of plugins that send the eyes / the raw gaze; left out for older ones.
    eyes: undefined,
    gaze: undefined
  };
  /** Told when the native side stops on its own (camera unplugged, model error). */
  onError?: (message: string) => void;
  /** Told when the chosen camera had no native match and the first camera opened instead. */
  onCameraFallback?: () => void;

  constructor() {
    this.client.onFrame = (frame) => this.receive(frame);
  }

  /** The models load in Rust when tracking starts. */
  async initialize(): Promise<void> {}

  /**
   * Opens the camera natively. `cameraId` is the web deviceId chosen in the
   * camera list; its label picks the native camera, the first one otherwise.
   * An external stream (the phone camera) is the web tracker's job.
   */
  async start(cameraId: string, external?: MediaStream): Promise<void> {
    if (external) throw new Error('The native tracking engine reads local cameras only.');
    // The previous run must be gone first: a stop landing after this start would end it.
    await this.release();
    const index = await this.cameraIndex(cameraId);
    this.startedQuality = this.handQuality;
    this.resetState();
    this.forward('setCameraMode', [this.cameraMode ? { ...this.cameraMode, format: this.cameraMode.format ?? null } : null]);
    this.startedWithMode = this.cameraMode !== null && this.forwarded.has('setCameraMode');
    this.debug.cameraMode = this.startedWithMode ? this.cameraMode : null;
    this.forward('setIncludeRaw', [this.fastHeadTurns]);
    this.startedWithLandmarks = this.fastHeadTurns;
    this.status = await this.client.start(index, this.fastHeadTurns ? { wire: { faceLandmarks: true } } : {});
    this.running = true;
    this.applyStatus(this.status);
    this.statusTimer = window.setInterval(() => void this.pollStatus(), STATUS_INTERVAL_MS);
  }

  stop(): void {
    window.clearInterval(this.statusTimer);
    this.statusTimer = undefined;
    if (!this.running) return;
    this.running = false;
    this.resetState();
    this.stopping = this.client.stop().catch(() => undefined);
  }

  /** Stops and waits until the native side has let go of the camera (before the web tracker opens it). */
  async release(): Promise<void> {
    this.stop();
    await this.stopping;
  }

  update(_frameSkip: number): TrackingData | undefined {
    return this.client.update();
  }

  predict(now: number): TrackingData {
    return samplePrediction(this.predictor, now, this.predictorScratch, this.predicted, this.fastHeadTurns ? this.headTurns.filter.reach : undefined);
  }

  calibrate(): void {
    this.predictor.reset();
    this.headTurns.calibrate();
    if (this.running) this.client.calibrate();
  }

  getHands(): readonly HandPose[] { return this.handsEnabled ? this.hands : NO_HANDS; }
  getBlendshapes(): Readonly<Record<string, number>> { return this.client.getBlendshapes(); }

  getDebugInfo(): TrackingDebugInfo {
    const debug = this.debug;
    if (!this.handsEnabled) debug.handCount = 0;
    return debug;
  }

  /** No landmarks come over the wire (they would leave the one-message fast path). */
  getFaceContours(): undefined { return undefined; }
  getHandSide(): undefined { return undefined; }
  /** The tongue detector runs in Rust; its reading arrives in the blendshapes (tongueOut, tongueUp…). */
  getTongueDetector(): undefined { return undefined; }

  setTongueTracking(enabled: boolean, tuning?: TongueTuning): void {
    // main.ts calls this every frame: compare in place, and forward only a change.
    const last = this.tongue;
    if (last.enabled === enabled && (!tuning || (last.sensitivity === tuning.sensitivity && last.inLevel === tuning.inLevel && last.outLevel === tuning.outLevel))) return;
    last.enabled = enabled;
    if (tuning) { last.sensitivity = tuning.sensitivity; last.inLevel = tuning.inLevel; last.outLevel = tuning.outLevel; }
    this.forward('setTongueTracking', [enabled, tuning]);
  }

  /** The cheek detector runs in Rust too; its puff arrives as cheekPuff. */
  setCheekTuning(tuning: CheekTuning): void {
    this.forward('setCheekTuning', [{ sensitivity: tuning.sensitivity, relaxedLevel: tuning.relaxedLevel, puffedLevel: tuning.puffedLevel }]);
  }

  /** Calibration capture in Rust (plugin command capture_level); undefined with a plugin that lacks it. */
  captureLevel(kind: 'tongue' | 'cheeks', samples: number): Promise<number | undefined> {
    const client = this.client as unknown as CaptureClient;
    if (!this.running || typeof client.captureLevel !== 'function') return Promise.resolve(undefined);
    return client.captureLevel(kind, samples).catch(() => undefined);
  }

  /** Whether this copy of the plugin's client can capture calibration levels natively. */
  get canCaptureLevels(): boolean { return typeof (this.client as unknown as CaptureClient).captureLevel === 'function'; }

  async setHandTracking(enabled: boolean): Promise<void> {
    this.handsEnabled = enabled;
    if (!enabled) this.hands = NO_HANDS;
    await this.client.setHandTracking(enabled);
  }

  setLowLightMode(enabled: boolean): void { this.setLight('low', enabled); this.forward('setLowLightMode', [enabled]); }
  setHighLightMode(enabled: boolean): void { this.setLight('high', enabled); this.forward('setHighLightMode', [enabled]); }
  /** The engine measures the forward pose again when a light mode changes; so does the head measured here. */
  private setLight(mode: 'low' | 'high', enabled: boolean): void {
    if (this.light[mode] === enabled) return;
    this.light[mode] = enabled;
    this.headTurns.filter.lowLight = this.light.low;
    this.headTurns.filter.highLight = this.light.high;
    this.headTurns.calibrate();
  }
  /** Tracking → Experimental → Fast head turns. Turning it on needs the landmarks: see needsRestart. */
  setFastHeadTurns(enabled: boolean): void { this.fastHeadTurns = enabled; }
  /** Fast head turns was turned on after the camera opened: it takes effect when tracking starts again. */
  get needsRestart(): boolean { return this.running && this.fastHeadTurns && !this.startedWithLandmarks; }
  setGlassesTrackingMode(enabled: boolean): void { this.forward('setGlassesTrackingMode', [enabled]); }
  /** Applies on the next start(); main.ts restarts tracking when it changes. */
  setDelegate(delegate: 'GPU' | 'CPU'): void { this.forward('setDelegate', [delegate]); }
  setFaceTrackingFps(fps: number): void { this.forward('setFaceTrackingFps', [Math.round(fps)]); }
  setHandTrackingFps(fps: number): void { this.forward('setHandTrackingFps', [Math.round(fps)]); }
  setTrackingStability(stability: number): void { this.headTurns.filter.stability = Math.min(1, Math.max(0, stability)); this.forward('setTrackingStability', [stability]); }
  setFingerSmoothing(smoothing: number): void { this.forward('setFingerSmoothing', [smoothing]); }
  setMirrorHandTracking(enabled: boolean): void { this.debug.mirrorHands = enabled; this.forward('setMirrorHandTracking', [enabled]); }
  setMirrorFaceTracking(enabled: boolean): void { this.forward('setMirrorFaceTracking', [enabled]); }
  setHandQuality(quality: HandTrackingQuality): void { this.handQuality = quality; this.forward('setHandQuality', [quality]); }
  /** Tracking → Camera mode (null: Auto, the best of the camera's formats). Applies on the next start(). */
  setCameraMode(mode: CameraModeSetting | null): void { this.cameraMode = mode ? { ...mode } : null; }
  /** "Keep frame rate" (default on): applies live to the running camera and to the next start. */
  setKeepFrameRate(enabled: boolean): void { this.forward('setKeepFrameRate', [enabled]); }
  setEyeOpenness(sensitivity: number): void { this.forward('setEyeOpenness', [sensitivity]); }
  setEyeCalibration(calibration: EyeCalibration | undefined): void { this.forward('setEyeCalibration', [calibration]); }
  /** The pupil calibration (gaze.ts); a plugin without it keeps the forward baseline's gaze. */
  setGazeCalibration(calibration?: GazeCalibration): void { this.forward('setGazeCalibration', [calibration]); }

  /**
   * The modes of camera `cameraId` (a web deviceId; its label picks the
   * native camera), read by opening it without streaming, or from the open
   * stream when this engine runs it. Empty with a plugin without the command.
   */
  async listCameraModes(cameraId: string): Promise<CameraModeSetting[]> {
    const lister = (this.client as CameraFormatLister).listCameraFormats;
    if (typeof lister !== 'function') return [];
    const index = await this.cameraIndex(cameraId, false);
    const modes = await lister.call(this.client, index);
    return sortNativeModes(modes.map((mode) => ({ width: mode.width, height: mode.height, fps: mode.fps, ...(mode.format ? { format: mode.format } : {}) })));
  }

  /** The camera size follows the hand quality when it opens, as on the web (unless a camera mode fixes it). */
  captureSizeDiffers(quality: HandTrackingQuality): boolean {
    if (!this.running || this.startedWithMode) return false;
    const opened = CAPTURE_SIZE[this.startedQuality];
    const wanted = CAPTURE_SIZE[quality];
    return opened.width !== wanted.width || opened.height !== wanted.height;
  }

  /** Detection always runs on the native side's own threads. */
  setDetectionThread(): void {}
  setWorkerFallback(): void {}
  setHandWorker(): void {}

  /** Calls a client setter if this copy of the client has it, once per distinct value. */
  private forward(name: keyof OptionalSetters, args: unknown[]): void {
    const key = JSON.stringify(args);
    if (this.forwarded.get(name) === key) return;
    const setter = (this.client as OptionalSetters)[name] as ((...values: unknown[]) => void) | undefined;
    if (typeof setter !== 'function') return;
    this.forwarded.set(name, key);
    setter.apply(this.client, args);
  }

  private async cameraIndex(cameraId: string, reportFallback = true): Promise<number> {
    let cameras: string[] = [];
    try { cameras = await this.client.listCameras(); } catch { /* enumerating failed: the first camera */ }
    if (!cameras.length) throw new Error('No camera found by the native tracker.');
    // Labels are known once the page has been allowed the camera; listing devices never opens one.
    let label = '';
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((device) => device.kind === 'videoinput');
      label = (cameraId ? videoInputs.find((device) => device.deviceId === cameraId) : videoInputs[0])?.label ?? '';
    } catch { /* no media devices API: the first camera */ }
    const index = matchNativeCamera(label, cameras);
    if (index !== undefined) return index;
    if (cameraId && reportFallback) this.onCameraFallback?.();
    return matchNativeCamera(cameras[0], cameras) ?? 0;
  }

  private receive(frame: NativeFrame): void {
    const debug = this.debug;
    const now = performance.now();
    const counts = this.counts;
    counts.frames++;
    if (frame.faceUpdated) {
      counts.faces++;
      debug.faceFrame++;
      debug.faceMs = frame.faceMs;
      debug.faceLatencyMs = frame.latencyMs;
      // In place: update() hands out this same object. Turned off again, the landmarks still come until
      // the next start: the forward pose is kept up to date on a copy.
      if (this.startedWithLandmarks && frame.tracking) this.headTurns.apply(this.fastHeadTurns ? frame.tracking : { ...frame.tracking }, frame.faceLandmarks, frame.timestamp);
      // The detection belongs to the camera frame taken latencyMs ago.
      if (frame.tracking) this.pushPrediction(frame.tracking, now - frame.latencyMs);
      this.updateCategories(frame.blendshapes);
      if (frame.eyes) {
        const eyes = debug.eyes ??= createEyesDebug();
        copyEye(frame.eyes.right, eyes.right);
        copyEye(frame.eyes.left, eyes.left);
        eyes.frame++;
      }
      // Like the web tracker's debug.gaze: frame counts the face frames that carried a raw gaze.
      if (frame.gaze) {
        const gaze = debug.gaze ??= { frame: 0, x: 0, y: 0 };
        gaze.x = frame.gaze.x;
        gaze.y = frame.gaze.y;
        gaze.frame++;
      }
    }
    if (frame.handsUpdated) {
      counts.hands++;
      debug.handFrame++;
      debug.handMs = frame.handsMs;
      debug.handLatencyMs = frame.latencyMs;
    }
    if (this.handsEnabled && (frame.handsUpdated || frame.hands.length !== this.hands.length)) this.hands = frame.hands;
    debug.mediapipeTongue = frame.blendshapes.tongueOut ?? 0;
    const native = debug.native!;
    native.faceProvider = frame.providers.face;
    native.handProvider = frame.providers.hands;
    native.latencyMs = frame.latencyMs;
    debug.faceDelegate = frame.providers.face === 'cpu' ? 'CPU' : 'GPU';
    debug.handDelegate = frame.providers.hands === 'cpu' ? 'CPU' : 'GPU';
    if (now - counts.since >= 1000) {
      const seconds = counts.since ? (now - counts.since) / 1000 : 1;
      debug.faceFps = Math.round(counts.faces / seconds);
      debug.handFps = Math.round(counts.hands / seconds);
      debug.cameraFps = Math.round(counts.frames / seconds);
      counts.faces = counts.hands = counts.frames = 0;
      counts.since = now;
    }
  }

  private pushPrediction(tracking: TrackingData, time: number): void {
    const values = this.predictorScratch;
    for (let index = 0; index < TRACKING_KEYS.length; index++) values[index] = tracking[TRACKING_KEYS[index]];
    this.predictor.push(values, time);
  }

  /** The blendshapes as the Debug tab's list, in reused objects. */
  private updateCategories(blendshapes: Readonly<Record<string, number>>): void {
    const shown = this.shownCategories;
    shown.length = 0;
    for (const category of this.categories) {
      const score = blendshapes[category.categoryName];
      if (score === undefined) continue;
      category.score = score;
      shown.push(category);
    }
    this.debug.blendshapes = shown.length ? shown : undefined;
  }

  private applyStatus(status: NativeStatus): void {
    const debug = this.debug;
    debug.cameraWidth = status.width;
    debug.cameraHeight = status.height;
    debug.cameraSetFps = Math.round(status.fps);
    debug.cameraFormat = status.format || undefined;
    debug.cameraModeWarning = status.cameraWarning ?? undefined;
    const native = debug.native!;
    native.dropped = status.dropped;
    native.source = status.source;
    if (!debug.faceFrame) {
      native.faceProvider = status.faceProvider.toLowerCase();
      native.handProvider = status.handProvider.toLowerCase();
    }
  }

  private async pollStatus(): Promise<void> {
    if (!this.running) return;
    try {
      const status = await this.client.status();
      if (!this.running) return;
      this.status = status;
      this.applyStatus(status);
      if (!status.running) {
        this.stop();
        this.onError?.(status.lastError ?? 'stopped');
      }
    } catch { /* the next poll tries again */ }
  }

  private resetState(): void {
    this.hands = NO_HANDS;
    this.predictor.reset();
    this.headTurns.calibrate();
    this.counts = { faces: 0, hands: 0, frames: 0, since: 0 };
    const debug = this.debug;
    debug.faceFps = debug.handFps = debug.cameraFps = 0;
    debug.blendshapes = undefined;
    debug.eyes = undefined;
    debug.gaze = undefined;
    debug.handCount = 0;
    // Ask the client again for every setting: a restart starts from what it holds.
    this.forwarded.clear();
  }
}

const NO_HANDS: readonly HandPose[] = [];

function copyEye(from: NativeEye, to: EyeDebug): void {
  to.blink = from.blink; to.gap = from.gap; to.iris = from.iris;
  to.geometry = from.geometry; to.fused = from.fused; to.output = from.output;
  to.gapOpen = from.gapOpen; to.gapClosed = from.gapClosed; to.calibrated = from.calibrated;
}
