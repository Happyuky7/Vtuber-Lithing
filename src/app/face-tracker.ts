import type { Category, FaceLandmarker, FaceLandmarkerResult, HandLandmarker, HandLandmarkerResult, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { ARTICULATION_SIZE, clampArticulation, createHandFeatures, GestureClassifier, measureHand, OneEuroFilter, type HandArticulation, type HandFeatures, type HandGesture, type Landmark } from './hand-pose';
import type { HandDetectorOptions, HandWorkerReply, HandWorkerRequest } from './hand-worker';
import { HAND_GATE, HandAcquisition, handConfidence, judgeHand, measureHandShape, sameHand, type FaceRegion, type HandRejection, type HandShape } from './hand-plausibility';
import type { DetectionResult, DetectionWorkerReply, DetectionWorkerRequest, LightProcessing } from './detection-worker';
import { EyeOpenness, eyeExpressionLevel, measureEyeGeometry, type EyeCalibration, type EyeCues, type EyesDebugInfo } from './eye-openness';
import { mapGazeAxis, type GazeCalibration } from './gaze';
import { MotionPredictor } from './motion-predictor';
import { TongueDetector, type TongueTuning } from './tongue-detector';
import { cameraModeKey, type CameraModeSetting } from './camera-mode';
import { CheekDetector, type CheekTuning } from './cheek-detector';

/** Where face and hand detection run: on the main thread, or together on one worker thread. */
export type DetectionThread = 'main' | 'worker';

/**
 * Trade-off of the hand tracker. A detection costs the same at any camera
 * size, so `precise` asks the camera for 1280x720 (steadier landmarks on
 * small, far hands, for more camera bandwidth) and follows the hand with
 * the least lag; `performance` smooths the most, steadier but later.
 */
export type HandTrackingQuality = 'performance' | 'balanced' | 'precise';

export interface HandPose {
  /** The avatar side this hand drives. */
  handedness: 'left' | 'right';
  /**
   * The user's own hand, by MediaPipe's selfie convention: the same as
   * `handedness` with mirrored hands, the other one without.
   */
  userHand: 'left' | 'right';
  wristX: number;
  wristY: number;
  /** Estimated forward/back movement from the apparent palm size. */
  wristDepth: number;
  /**
   * Wrist position relative to the eyes, in eye-widths: +X towards the
   * avatar's left (as seen in the mirrored view), +Y downwards. Lets the
   * avatar place its hand where the user's hand is relative to their face.
   */
  faceX: number;
  faceY: number;
  /**
   * Hand orientation in avatar body space (x = avatar's left, y = up, z =
   * towards the camera): wrist towards the middle knuckle, and the knuckle
   * line from the little finger towards the index.
   */
  direction: Vec3;
  across: Vec3;
  /**
   * Finger joint angles (see hand-pose.ts for the layout), measured in the
   * palm's own frame from the metric world landmarks and filtered. Empty
   * until the hand has been assigned a side.
   */
  fingers: HandArticulation;
  /** Gesture held steadily by this hand, and how clearly (0-1). */
  gesture: HandGesture;
  gestureConfidence: number;
  /** Landmarks of the last detection: metric world landmarks when MediaPipe gives them, image landmarks otherwise. */
  landmarks?: readonly Landmark[];
}

/** Finger filter and gesture state of one avatar side. */
export interface HandSideState {
  fingers: HandArticulation;
  /** One measurement, checked before it is filtered into fingers. */
  scratch: HandArticulation;
  filter: OneEuroFilter;
  classifier: GestureClassifier;
  features: HandFeatures;
}

function createHandSideState(): HandSideState {
  return { fingers: new Float32Array(ARTICULATION_SIZE), scratch: new Float32Array(ARTICULATION_SIZE), filter: new OneEuroFilter(ARTICULATION_SIZE), classifier: new GestureClassifier(), features: createHandFeatures() };
}

export type Vec3 = [number, number, number];

/** One hand of the last detection, for the debug view. */
export interface HandDetectionDebug {
  /** Image landmarks (normalized to the frame), when the hand was detected. */
  image?: readonly NormalizedLandmark[];
  /** Avatar side the hand was assigned to. */
  side: 'left' | 'right';
  /** MediaPipe's own handedness label (selfie convention) and its score. */
  label: 'left' | 'right';
  labelScore: number;
  /** Why this detection does not drive the avatar (see hand-plausibility.ts), or 'acquiring' while a new hand proves itself. */
  rejected?: HandRejection | 'acquiring';
}

/**
 * What the tracker saw last, by reference: filled as detections happen at no
 * extra cost, and read only while the debug view is open.
 */
export interface TrackingDebugInfo {
  video: HTMLVideoElement;
  /** Increase with every face / hand detection, so a reader redraws only on news. */
  faceFrame: number;
  handFrame: number;
  faceLandmarks?: readonly NormalizedLandmark[];
  blendshapes?: readonly Category[];
  hands: readonly HandDetectionDebug[];
  handCount: number;
  faceFps: number;
  handFps: number;
  /** Duration of the last detection call, in milliseconds. */
  faceMs: number;
  handMs: number;
  faceDelegate: 'GPU' | 'CPU';
  handDelegate: 'GPU' | 'CPU';
  /** Whether hands are detected in a worker, off the render loop. */
  handWorker: boolean;
  /** From the camera frame to its hands being applied, in milliseconds. */
  handLatencyMs: number;
  /** From the camera frame to its face being applied, in milliseconds. */
  faceLatencyMs: number;
  /** Whether face and hands are detected together on a worker thread. */
  detectionWorker: boolean;
  /** The automatic processor moved detection to the CPU because the GPU is busy. */
  gpuBusy: boolean;
  /** Main-thread time the last update() spent in face / hand detection (0 when none ran there). */
  frameFaceMs: number;
  frameHandMs: number;
  /** What the camera was set to and what it delivers (frames counted as they arrive). */
  cameraWidth: number;
  cameraHeight: number;
  cameraSetFps: number;
  cameraFps: number;
  /** The camera mode asked for (null: Auto), the pixel format delivered (native engine) and why the mode was not used. */
  cameraMode?: CameraModeSetting | null;
  cameraFormat?: string;
  cameraModeWarning?: string;
  mirrorHands: boolean;
  /** The tongue detector while it runs (its crop, mask and reading), and MediaPipe's own tongueOut score. */
  tongue?: TongueDetector;
  mediapipeTongue: number;
  /** Set by the native engine (native-tracker.ts): where its models run and its own timings. */
  native?: NativeEngineDebug;
  /** Eye openness per eye: raw cues, the fused value and the range in use (see eye-openness.ts). */
  eyes?: EyesDebugInfo;
  /** Raw gaze of the last face frame (before the forward baseline and mirroring), for the pupil calibration (see gaze.ts). */
  gaze?: { frame: number; x: number; y: number };
}

/** What the native engine adds to the debug view. */
export interface NativeEngineDebug {
  /** ONNX Runtime execution provider of each model ('directml', 'cpu', 'cuda'). */
  faceProvider: string;
  handProvider: string;
  /** From the camera frame to its result reaching the page, in milliseconds. */
  latencyMs: number;
  /** Camera frames the tracker skipped because it was still busy. */
  dropped: number;
  /** The camera as the native side opened it. */
  source: string;
}

/** Where an avatar side's hand was last seen (in face units), to follow it through a crossing. */
interface HandTrack { x: number; y: number; vx: number; vy: number; time: number }

/** How long a side's last position keeps deciding which detection is that hand. */
const TRACK_MEMORY_MS = 600;
/** A detection further than this (eye widths) from a track counts as no closer than this. */
const TRACK_MAX_DISTANCE = 4;
/** Extra cost per 100 ms a side has gone unseen, up to a limit. */
const TRACK_STALE_COST = 0.5;
const TRACK_STALE_MAX = 0.6;
/** Cost of starting a side afresh instead of continuing a track. */
const FRESH_TRACK_COST = 1.1;
/**
 * Cost of going against MediaPipe's handedness label, scaled by its score:
 * enough to decide a side with no recent hand, only a tie-breaker against
 * a side whose hand is being followed.
 */
const LABEL_WEIGHT = 1.2;
const TRACKED_LABEL_WEIGHT = 0.3;

/**
 * MediaPipe's thresholds, the same in the worker and on the main thread, per
 * light mode (see handConfidence). They were 0.4 for all three, which let a
 * dim face or hair through as a hand; 0.3 / 0.6 made no consistent
 * difference to dropouts of real hands on the test footage.
 */
function handDetectorOptions(lowLight: boolean, highLight: boolean): HandDetectorOptions {
  return { numHands: 2, ...handConfidence(lowLight, highLight) };
}
/** How long the last face box decides whether a new hand sits on the face. */
const FACE_REGION_MEMORY_MS = 500;
/** A detection this close (eye widths) to where a shown hand is heading continues it. */
const ESTABLISHED_DISTANCE = 2.5;

/** A worker detection not answered in this long is given up on, so one lost message cannot stop hand tracking. */
const HAND_WORKER_STALL_MS = 1000;
/** A worker detection waiting longer than this to run (on average) means the GPU is busy with something else. */
const WORKER_BUSY_DELAY_MS = 45;
/** Without a camera frame callback for this long, frames are no longer told apart (see currentVideoFrame). */
const FRAME_CALLBACK_TIMEOUT_MS = 500;

/**
 * One Euro tuning of the hand's placement (see smoothHand): `minCutoff` in
 * Hz, `beta` per eye width per second. Replayed on recorded wrist tracks
 * against the old fixed blend: performance holds a still hand 17% steadier
 * with 22% less lag, balanced is as steady with a third less lag, precise
 * halves the lag for 9% more shimmer.
 */
interface MotionTuning { minCutoff: number; beta: number }
const WRIST_TUNING: Record<HandTrackingQuality, MotionTuning> = {
  performance: { minCutoff: 0.5, beta: 1.5 },
  balanced: { minCutoff: 0.7, beta: 2 },
  precise: { minCutoff: 1, beta: 3 }
};

interface HandMotionFilters {
  /** faceX, faceY in eye widths. */
  face: OneEuroFilter;
  /** wristX, wristY in frame units. */
  wrist: OneEuroFilter;
  depth: OneEuroFilter;
  /** direction and across, renormalized after filtering. */
  orientation: OneEuroFilter;
}

function createHandMotionFilters(): HandMotionFilters {
  return { face: new OneEuroFilter(2), wrist: new OneEuroFilter(2), depth: new OneEuroFilter(1), orientation: new OneEuroFilter(6) };
}

type FrameCallbackVideo = HTMLVideoElement & { requestVideoFrameCallback?(callback: (now: number, metadata: { presentedFrames: number }) => void): number };

/** Camera size asked for per hand tracking quality (the camera picks the nearest it has). */
export const CAPTURE_SIZE: Record<HandTrackingQuality, { width: number; height: number }> = {
  performance: { width: 640, height: 480 },
  balanced: { width: 640, height: 480 },
  precise: { width: 1280, height: 720 }
};

export interface TrackingData {
  headYaw: number;
  headPitch: number;
  headRoll: number;
  /** Face position in the frame relative to calibration, roughly -1..1 (positive = avatar's +X / up / toward camera). */
  headX: number;
  headY: number;
  headZ: number;
  mouthOpen: number;
  blinkLeft: number;
  blinkRight: number;
  eyeLookX: number;
  eyeLookY: number;
  happy: number;
  angry: number;
  surprised: number;
}

export const neutralTracking: TrackingData = {
  headYaw: 0, headPitch: 0, headRoll: 0, headX: 0, headY: 0, headZ: 0, mouthOpen: 0,
  blinkLeft: 0, blinkRight: 0, eyeLookX: 0, eyeLookY: 0, happy: 0, angry: 0, surprised: 0
};

/** TrackingData's keys in a fixed order, for the motion predictor's channels. */
export const TRACKING_KEYS = Object.keys(neutralTracking) as (keyof TrackingData)[];
/** How far each channel is predicted ahead (1 = the full velocity, 0 = held); the emotion levels are only held. */
const PREDICTION_GAINS = Float64Array.from(TRACKING_KEYS, (key) => key === 'happy' || key === 'angry' || key === 'surprised' ? 0 : 1);
/** Range of each channel, so a prediction never goes past what a detection can report. */
const TRACKING_LIMITS: Record<keyof TrackingData, number> = { headYaw: 0.7, headPitch: 0.5, headRoll: 0.5, headX: 1, headY: 1, headZ: 1, mouthOpen: 1, blinkLeft: 1, blinkRight: 1, eyeLookX: 1, eyeLookY: 1, happy: 1, angry: 1, surprised: 1 };
const UNSIGNED_KEYS = new Set<keyof TrackingData>(['mouthOpen', 'blinkLeft', 'blinkRight', 'happy', 'angry', 'surprised']);

/**
 * The predictor's channels at render time `now`, clamped to what a detection
 * can report, written into `out` (see FaceTracker.predict; the native engine
 * predicts the same way).
 */
export function samplePrediction(predictor: MotionPredictor, now: number, scratch: Float64Array, out: TrackingData): TrackingData {
  predictor.sample(now, scratch, PREDICTION_GAINS);
  for (let index = 0; index < TRACKING_KEYS.length; index++) {
    const key = TRACKING_KEYS[index];
    const limit = TRACKING_LIMITS[key];
    out[key] = clamp(scratch[index], UNSIGNED_KEYS.has(key) ? 0 : -limit, limit);
  }
  return out;
}

type Point = { x: number; y: number };

export class FaceTracker {
  private landmarker?: FaceLandmarker;
  private handLandmarker?: HandLandmarker;
  private visionFiles?: Parameters<typeof FaceLandmarker.createFromOptions>[0];
  private visionModule?: typeof import('@mediapipe/tasks-vision');
  private stream?: MediaStream;
  private ownsStream = true;
  /** Tracking → Camera mode for the next start (undefined: Auto), and whether the open camera uses it. */
  private cameraMode?: CameraModeSetting;
  private openedWithMode = false;
  private video: FrameCallbackVideo = document.createElement('video');
  private frame = 0;
  private faceTrackingFps = 30;
  private captureOverride?: { width: number; height: number; fps: number };
  private lastFaceTimestamp = -Infinity;
  /** When the next face / hand detection is due (performance.now() time). */
  private nextFaceDue = 0;
  private nextHandDue = 0;
  /** Average time between update() calls, i.e. the render frame time. */
  private callInterval = 1000 / 60;
  private lastUpdateCall = 0;
  /** Camera frames presented so far, and when the last one came (see currentVideoFrame). */
  private videoFrameSerial = 0;
  private videoFrameTime = -Infinity;
  private frameWatchGeneration = 0;
  private faceVideoFrame = NaN;
  private handVideoFrame = NaN;
  private handWorker?: Worker;
  /**
   * Off by default: detecting hands on a worker raised the numbers in benchmarks but, live, the
   * hands looked worse than detecting them here, in step with the face.
   */
  private handWorkerAllowed = false;
  private handWorkerState: 'off' | 'starting' | 'ready' | 'failed' = 'off';
  private handWorkerGeneration = 0;
  private handWorkerStarting?: Promise<boolean>;
  private handInFlight = false;
  private handInFlightSince = 0;
  private lastSyncHandTimestamp = -Infinity;
  private handQuality: HandTrackingQuality = 'balanced';
  private readonly handMotion: Record<HandPose['handedness'], HandMotionFilters> = { left: createHandMotionFilters(), right: createHandMotionFilters() };
  private delegate: 'GPU' | 'CPU' = 'GPU';
  private calibrationFrames = 0;
  private calibrationSamples = 0;
  private calibrationSum = { yaw: 0, pitch: 0, roll: 0, eyeX: 0, eyeY: 0, x: 0, y: 0, size: 0, ratioLeft: 0, ratioRight: 0 };
  private baseline = { yaw: 0, pitch: 0, roll: 0, eyeX: 0, eyeY: 0, x: 0, y: 0, size: 0, ratioLeft: 0, ratioRight: 0 };
  private lowLightMode = false;
  private highLightMode = false;
  private readonly processingCanvas = document.createElement('canvas');
  private readonly processingContext = this.processingCanvas.getContext('2d', { willReadFrequently: false });
  private readonly lightMeterCanvas = document.createElement('canvas');
  private readonly lightMeterContext = this.lightMeterCanvas.getContext('2d', { willReadFrequently: true });
  private lowLightBrightness = 1.38;
  private faceOptionsRevision = 0;
  private faceOptionsUpdating = false;
  private handTrackingEnabled = false;
  private hands: HandPose[] = [];
  private handTrackingFps = 12;
  private lastHandSeen: Record<HandPose['handedness'], number> = { left: -Infinity, right: -Infinity };
  private smoothedHands: Partial<Record<HandPose['handedness'], HandPose>> = {};
  private readonly handSides: Record<HandPose['handedness'], HandSideState> = { left: createHandSideState(), right: createHandSideState() };
  private readonly handAcquisition: Record<HandPose['handedness'], HandAcquisition> = { left: new HandAcquisition(), right: new HandAcquisition() };
  /** Average time between hand detections as they really come (a dim camera delivers fewer frames than the hand rate asks for), and the last one. */
  private handDetectionGap = 0;
  private lastHandDetection = -Infinity;
  /** The face box of the last face frame (frame units) and when it was seen, to tell a hand from a face read as one. */
  private faceRegion: FaceRegion = { minX: 0, minY: 0, maxX: 0, maxY: 0, scale: 0 };
  private faceRegionTime = -Infinity;
  private handFailureWarned = false;
  private readonly handTracks: Record<HandPose['handedness'], HandTrack> = { left: { x: 0, y: 0, vx: 0, vy: 0, time: -Infinity }, right: { x: 0, y: 0, vx: 0, vy: 0, time: -Infinity } };
  /** MediaPipe's handedness score per detection index, for the side assignment. */
  private readonly labelScores = [0, 0];
  /**
   * Whether MediaPipe's labels have been telling the hands apart lately
   * (positive) or naming both the same (negative). A lone hand's label is
   * only worth anything in the first case.
   */
  private labelTrust = 0;
  private handDelegate: 'GPU' | 'CPU' = 'GPU';
  private readonly debug: TrackingDebugInfo = {
    video: this.video, faceFrame: 0, handFrame: 0, hands: [{ side: 'left', label: 'left', labelScore: 0 }, { side: 'right', label: 'right', labelScore: 0 }], handCount: 0,
    faceFps: 0, handFps: 0, faceMs: 0, handMs: 0, faceDelegate: 'GPU', handDelegate: 'GPU', handWorker: false, handLatencyMs: 0, faceLatencyMs: 0, detectionWorker: false, gpuBusy: false,
    frameFaceMs: 0, frameHandMs: 0, cameraWidth: 0, cameraHeight: 0, cameraSetFps: 0, cameraFps: 0, mirrorHands: true, mediapipeTongue: 0,
    gaze: { frame: 0, x: 0, y: 0 }
  };
  /** Detection moved back to this thread because the worker was held up (see watchWorkerDelay). */
  private workerDemoted = false;
  private workerFallback = true;
  private demoting = false;
  /** Average wait of a worker detection before it runs (ms), and since when it has been too long. */
  private workerDelay = 0;
  private workerSlowSince?: number;
  private lastProbe = 0;
  private probesPassed = 0;
  private probeInterval = 20000;
  /** Face and hands on one worker (see detection-worker.ts); the main thread's landmarkers stay closed meanwhile. */
  private detectionThread: DetectionThread = 'main';
  private detectionWorker?: Worker;
  private detectionWorkerState: 'off' | 'starting' | 'ready' | 'failed' = 'off';
  private detectionWorkerGeneration = 0;
  private detectionWorkerStarting?: Promise<boolean>;
  private workerHandsReady = false;
  private detectionInFlight = false;
  private detectionInFlightSince = 0;
  /** The worker's newest reply, applied by the next update() so face and hands land in one render frame. */
  private pendingDetection?: DetectionResult;
  /** Camera frames counted for the delivered rate, and the window they were counted in. */
  private cameraFrameCount = 0;
  private cameraWindowStart = 0;
  private cameraPresented = -1;
  /** Fills the render frames between face detections (see predict). */
  private readonly predictor = new MotionPredictor(TRACKING_KEYS.length);
  private readonly predictorScratch = new Float64Array(TRACKING_KEYS.length);
  private readonly predicted: TrackingData = { ...neutralTracking };
  /** Created the first time tongue tracking is wanted; runs only while it is (see setTongueTracking). */
  private tongueDetector?: TongueDetector;
  private tongueEnabled = false;
  private tongueTuning: TongueTuning = { sensitivity: 1, inLevel: 0.08, outLevel: 0.46 };
  private nextTongueDue = 0;
  private readonly cheekDetector = new CheekDetector();
  private cheekTuning: CheekTuning = { sensitivity: 1, relaxedLevel: 0, puffedLevel: 0 };
  private rateWindowStart = 0;
  private faceDetectionsInWindow = 0;
  private handDetectionsInWindow = 0;
  private fingerSmoothing = 0.5;
  private mirrorHandTracking = true;
  private mirrorFaceTracking = true;
  private glassesTrackingMode = false;
  /** Blink and squint as continuous eye closure (see eye-openness.ts). */
  private readonly eyeOpenness = new EyeOpenness();
  /** The pupil calibration (see gaze.ts); when set, its centre and edges replace the forward baseline for the gaze. */
  private gazeCalibration?: GazeCalibration;
  private readonly eyeCues: [EyeCues, EyeCues] = [{ blink: 0, gap: 0, iris: 0 }, { blink: 0, gap: 0, iris: 0 }];
  private readonly eyeClosure: [number, number] = [0, 0];
  // Positive while the per-eye blendshapes agree with the per-eye landmark
  // geometry, negative when they are named from the other side. Learned from
  // winks so the eye pairing does not depend on MediaPipe's naming convention.
  private eyeSideVote = 0;
  /** Aspect-corrected eye distance from the last face frame, to judge hand depth against. */
  private faceScale = 0;
  private faceCenter = { x: 0.5, y: 0.4 };
  private eyeSidesSwapped = false;
  private trackingStability = 0.72;
  private filteredTracking: TrackingData = { ...neutralTracking };
  private previousTracking: TrackingData = { ...neutralTracking };
  private trackingVelocity: TrackingData = { ...neutralTracking };
  private lastFilterTimestamp = -Infinity;
  private lastFaceSeen = -Infinity;
  private poseHistory: TrackingData[] = [];
  /**
   * Raw MediaPipe blendshape scores of the last face frame, renamed to the
   * avatar's sides: `Left` is the avatar's left eye/brow/mouth corner whatever
   * the mirroring. Cleared once the face has been lost for the hold time.
   */
  private blendshapes: Record<string, number> = {};

  constructor() {
    this.debug.eyes = this.eyeOpenness.debug;
    this.video.autoplay = true;
    this.video.playsInline = true;
    this.video.muted = true;
    this.lightMeterCanvas.width = 32;
    this.lightMeterCanvas.height = 24;
  }

  async initialize(): Promise<void> {
    if (this.landmarker || this.detectionWorkerState === 'ready') return;
    // Loaded either way: the Debug tab draws the face contours it lists.
    this.visionModule ??= await import('@mediapipe/tasks-vision');
    if (this.detectionThread === 'worker' && this.detectionWorkerState !== 'failed' && await this.startDetectionWorker()) return;
    await this.openMainFace();
  }

  /** The face landmarker on this thread. */
  private async openMainFace(): Promise<void> {
    if (this.landmarker) return;
    this.visionModule ??= await import('@mediapipe/tasks-vision');
    this.visionFiles ??= await this.visionModule.FilesetResolver.forVisionTasks('/mediapipe/wasm');
    this.landmarker = await this.visionModule.FaceLandmarker.createFromOptions(this.visionFiles, {
      baseOptions: { modelAssetPath: '/mediapipe/face_landmarker.task', delegate: this.delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      ...this.faceConfidenceOptions()
    });
  }

  /**
   * Opens a local camera, or tracks an external stream instead (the phone link).
   * An external stream belongs to whoever supplied it and is never stopped here.
   */
  async start(cameraId: string, external?: MediaStream): Promise<void> {
    this.stop();
    this.ownsStream = !external;
    const size = this.captureOverride ?? CAPTURE_SIZE[this.handQuality];
    const frameRate = this.captureOverride?.fps ?? 60;
    const deviceId = cameraId ? { exact: cameraId } : undefined;
    const mode = external || this.captureOverride ? undefined : this.cameraMode;
    this.openedWithMode = false;
    this.debug.cameraMode = mode ?? null;
    this.debug.cameraModeWarning = undefined;
    if (mode) {
      // Exactly the chosen mode; a camera that cannot give it opens in Auto below.
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId, width: { exact: mode.width }, height: { exact: mode.height }, frameRate: { exact: mode.fps } }, audio: false });
        this.openedWithMode = true;
      } catch (error) {
        if ((error as Error | undefined)?.name !== 'OverconstrainedError') throw error;
        this.debug.cameraModeWarning = `${cameraModeKey(mode)} not supported, Auto used`;
      }
    }
    if (!this.openedWithMode) this.stream = external ?? await navigator.mediaDevices.getUserMedia({
      video: { deviceId, width: { ideal: size.width }, height: { ideal: size.height }, frameRate: { ideal: frameRate } },
      audio: false
    });
    if (!this.stream) throw new Error('No camera stream');
    this.video.srcObject = this.stream;
    await this.video.play();
    this.watchVideoFrames();
    this.calibrate();
    // A new camera (or person, or room): the adaptive eye levels start over.
    this.eyeOpenness.reset();
  }

  /** Counts the camera's frames as they are presented, so update() never detects the same frame twice. */
  private watchVideoFrames(): void {
    const video = this.video;
    if (typeof video.requestVideoFrameCallback !== 'function') return;
    const generation = ++this.frameWatchGeneration;
    const watch = (_now: number, metadata: { presentedFrames: number }): void => {
      if (generation !== this.frameWatchGeneration) return;
      // presentedFrames counts every frame even when the callback itself comes less often.
      if (this.cameraPresented >= 0 && metadata.presentedFrames > this.cameraPresented) this.cameraFrameCount += metadata.presentedFrames - this.cameraPresented;
      this.cameraPresented = metadata.presentedFrames;
      this.videoFrameSerial = metadata.presentedFrames;
      this.videoFrameTime = performance.now();
      video.requestVideoFrameCallback?.(watch);
    };
    video.requestVideoFrameCallback(watch);
  }

  /**
   * An id of the camera frame on screen. Detecting a frame already detected
   * gives nothing new for the time it blocks; without frame callbacks (or
   * when they stopped coming) every call is taken as a new frame, as before.
   */
  private currentVideoFrame(now: number): number {
    if (now - this.videoFrameTime < FRAME_CALLBACK_TIMEOUT_MS) return this.videoFrameSerial;
    // Without frame callbacks every call is taken as a new frame (as before); count them for the camera stat.
    if (this.cameraPresented < 0) this.cameraFrameCount++;
    return -1 - this.frame;
  }

  calibrate(): void {
    this.calibrationFrames = 24;
    this.calibrationSamples = 0;
    this.calibrationSum = { yaw: 0, pitch: 0, roll: 0, eyeX: 0, eyeY: 0, x: 0, y: 0, size: 0, ratioLeft: 0, ratioRight: 0 };
    this.resetTrackingFilter();
  }

  setLowLightMode(enabled: boolean): void {
    if (this.lowLightMode === enabled) return;
    this.lowLightMode = enabled;
    this.eyeOpenness.setLowLight(enabled);
    this.updateFaceConfidenceOptions();
    this.updateHandConfidenceOptions();
    if (this.stream) this.calibrate();
  }
  setHighLightMode(enabled: boolean): void {
    if (this.highLightMode === enabled) return;
    this.highLightMode = enabled;
    this.updateFaceConfidenceOptions();
    this.updateHandConfidenceOptions();
    if (this.stream) this.calibrate();
  }
  setFaceTrackingFps(fps: number): void { this.faceTrackingFps = Math.max(5, Math.min(240, fps)); }
  /**
   * A smaller camera request than the hand quality's (ideal values, so any camera still opens),
   * for the PNGTuber's Follow the head; undefined goes back to the usual size. Applies the next time the camera opens.
   */
  setCaptureOverride(capture: { width: number; height: number; fps: number } | undefined): void { this.captureOverride = capture; }
  setTrackingStability(stability: number): void { this.trackingStability = clamp(stability, 0, 1); }
  setDelegate(delegate: 'GPU' | 'CPU'): void {
    if (this.delegate === delegate) return;
    this.delegate = delegate;
    this.restartDetection();
  }

  /** Where face and hands are detected (see DetectionThread); a change restarts detection there. */
  setDetectionThread(thread: DetectionThread): void {
    if (this.detectionThread === thread) return;
    this.detectionThread = thread;
    if (thread === 'worker' && this.detectionWorkerState === 'failed') this.detectionWorkerState = 'off';
    this.restartDetection();
  }

  /** Closes every landmarker and worker, and opens them again where the settings say if tracking was running. */
  private restartDetection(): void {
    const wasRunning = Boolean(this.landmarker) || this.detectionWorkerState === 'ready' || this.detectionWorkerState === 'starting';
    this.landmarker?.close();
    this.handLandmarker?.close();
    this.landmarker = undefined;
    this.handLandmarker = undefined;
    this.stopHandWorker();
    this.stopDetectionWorker();
    if (!wasRunning) return;
    void this.initialize()
      .then(() => this.handTrackingEnabled ? this.setHandTracking(true) : undefined)
      .catch((error) => console.warn('Could not restart tracking.', error));
  }

  /** Chooses where hands are detected; switching while hands run restarts them there. */
  setHandWorker(allowed: boolean): void {
    if (this.handWorkerAllowed === allowed) return;
    this.handWorkerAllowed = allowed;
    if (!this.handTrackingEnabled) return;
    if (allowed) { this.handLandmarker?.close(); this.handLandmarker = undefined; }
    else this.stopHandWorker();
    void this.setHandTracking(true).catch((error) => console.warn('Could not restart hand tracking.', error));
  }

  async setHandTracking(enabled: boolean): Promise<void> {
    this.handTrackingEnabled = enabled;
    if (!enabled) { this.hands = []; this.smoothedHands = {}; this.resetHandSide('left'); this.resetHandSide('right'); return; }
    if (this.detectionWorkerState === 'starting') await this.detectionWorkerStarting;
    if (this.detectionWorkerState === 'ready') {
      this.postToDetectionWorker({ type: 'hands', enabled: true, delegate: this.delegate });
      // Back on this thread while the GPU is busy (or ready to be): hands are detected here too.
      if (this.workerDemoted || (this.workerFallback && this.landmarker)) await this.openMainHands();
      return;
    }
    if (this.handLandmarker || this.handWorkerState === 'ready') return;
    // Off the main thread when the WebView can; the same landmarker on it otherwise.
    if (this.handWorkerAllowed && this.handWorkerState !== 'failed' && await this.startHandWorker()) return;
    await this.openMainHands();
  }

  /** The hand landmarker on this thread. */
  private async openMainHands(): Promise<void> {
    if (this.handLandmarker) return;
    this.visionModule ??= await import('@mediapipe/tasks-vision');
    if (!this.visionFiles) this.visionFiles = await this.visionModule.FilesetResolver.forVisionTasks('/mediapipe/wasm');
    if (!this.handLandmarker) {
      const options = { runningMode: 'VIDEO' as const, ...this.handDetectorOptions() };
      try {
        this.handLandmarker = await this.visionModule.HandLandmarker.createFromOptions(this.visionFiles, { ...options, baseOptions: { modelAssetPath: '/mediapipe/hand_landmarker.task', delegate: this.delegate } });
        this.handDelegate = this.delegate;
      } catch {
        this.handLandmarker = await this.visionModule.HandLandmarker.createFromOptions(this.visionFiles, { ...options, baseOptions: { modelAssetPath: '/mediapipe/hand_landmarker.task', delegate: 'CPU' } });
        this.handDelegate = 'CPU';
      }
    }
  }

  /** Starts the face + hand worker; resolves false (and remembers it) when this WebView cannot run it. */
  private startDetectionWorker(): Promise<boolean> {
    if (this.detectionWorkerStarting) return this.detectionWorkerStarting;
    if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') { this.detectionWorkerState = 'failed'; return Promise.resolve(false); }
    const generation = ++this.detectionWorkerGeneration;
    this.detectionWorkerState = 'starting';
    this.detectionWorkerStarting = new Promise<boolean>((resolve) => {
      let worker: Worker;
      const settle = (ready: boolean, reason?: unknown) => {
        window.clearTimeout(timeout);
        this.detectionWorkerStarting = undefined;
        if (generation !== this.detectionWorkerGeneration) { resolve(false); return; }
        if (!ready) {
          console.warn('Tracking runs on the main thread: the detection worker could not start.', reason);
          worker.terminate();
          this.detectionWorker = undefined;
          this.detectionWorkerState = 'failed';
        }
        resolve(ready);
      };
      // Loading both models takes a few seconds; far longer means the worker is not coming.
      const timeout = window.setTimeout(() => settle(false, 'timeout'), 20000);
      try {
        worker = new Worker(new URL('./detection-worker.ts', import.meta.url), { type: 'module' });
      } catch {
        this.detectionWorkerState = 'failed';
        this.detectionWorkerStarting = undefined;
        window.clearTimeout(timeout);
        resolve(false);
        return;
      }
      this.detectionWorker = worker;
      worker.onerror = (event) => { event.preventDefault(); if (this.detectionWorkerState === 'starting') settle(false, event.message); else this.detectionInFlight = false; };
      worker.onmessage = (event: MessageEvent<DetectionWorkerReply>) => {
        if (generation !== this.detectionWorkerGeneration) return;
        const reply = event.data;
        if (reply.type === 'ready') {
          this.detectionWorkerState = 'ready';
          this.workerHandsReady = false;
          this.debug.faceDelegate = reply.delegate;
          settle(true);
          this.preloadFallback();
        }
        else if (reply.type === 'failed') settle(false, reply.message);
        else if (reply.type === 'handsReady') { this.workerHandsReady = true; this.handDelegate = reply.delegate; }
        else {
          this.detectionInFlight = false;
          // Kept for the next update(): applied there, inside a render frame, face and hands together.
          if (reply.type === 'result') {
            this.watchWorkerDelay(reply);
            // A probe of the worker while detection runs here is only measured.
            if (!reply.probe) this.pendingDetection = reply;
          }
          // Start the next detection now if one is due, rather than at the next render frame:
          // waiting for it rounded every detection up to whole frames (30 asked gave about 20).
          this.pumpWorker();
        }
      };
      const absolute = (path: string) => new URL(path, document.baseURI).href;
      this.postToDetectionWorker({
        type: 'init', wasmPath: absolute('/mediapipe/wasm'), faceModelPath: absolute('/mediapipe/face_landmarker.task'), handModelPath: absolute('/mediapipe/hand_landmarker.task'),
        delegate: this.delegate, faceOptions: this.faceConfidenceOptions(), handOptions: this.handDetectorOptions()
      });
    });
    return this.detectionWorkerStarting;
  }

  /** Lets detection move back to this thread while the worker is held up by a busy GPU (see watchWorkerDelay). */
  setWorkerFallback(enabled: boolean): void {
    this.workerFallback = enabled;
    if (!enabled) this.workerDemoted = false;
  }

  /**
   * The worker's fallback. With a game keeping the GPU busy, a detection on the worker waited
   * hundreds of milliseconds before it ran (measured: 400-800 ms from the frame to the avatar),
   * while on this thread the same detection still took 10-20 ms: the browser serves a worker's GPU
   * work after the page's. The CPU was no way out (with the game it took 60 ms for a face and
   * 170 ms for hands). So that wait - frame to reply, less the detections themselves - is watched,
   * and when it stays long detection moves back to this thread, as it always ran before the worker.
   * The worker stays loaded and is tried with a single frame now and then; when it answers
   * promptly a few times in a row, detection goes back to it.
   */
  private watchWorkerDelay(reply: DetectionResult): void {
    const now = performance.now();
    const delay = Math.max(0, now - reply.timestamp - reply.faceMs - reply.handMs);
    this.debug.faceDelegate = reply.delegate;
    if (reply.probe) {
      if (delay < WORKER_BUSY_DELAY_MS * 0.5) this.probesPassed++;
      else { this.probesPassed = 0; this.probeInterval = Math.min(300000, this.probeInterval * 2); }
      if (this.probesPassed >= 3) {
        this.workerDemoted = false;
        this.workerDelay = 0;
        this.workerSlowSince = undefined;
        this.probeInterval = 20000;
      }
      return;
    }
    this.workerDelay += (delay - this.workerDelay) * 0.25;
    if (!this.workerFallback || this.workerDemoted || this.demoting) return;
    if (this.workerDelay > WORKER_BUSY_DELAY_MS) {
      this.workerSlowSince ??= now;
      if (now - this.workerSlowSince > 1500) void this.demoteWorker();
    } else this.workerSlowSince = undefined;
  }

  /**
   * Loads this thread's landmarkers a few seconds after the worker is up, so a fallback (see
   * watchWorkerDelay) is immediate instead of leaving the avatar lagging while models load.
   */
  private preloadFallback(): void {
    const generation = this.detectionWorkerGeneration;
    window.setTimeout(() => {
      if (generation !== this.detectionWorkerGeneration || !this.workerFallback || this.detectionWorkerState !== 'ready') return;
      void this.openMainFace()
        .then(() => this.handTrackingEnabled ? this.openMainHands() : undefined)
        .catch((error) => console.warn('Could not prepare the main-thread fallback.', error));
    }, 4000);
  }

  /** Opens the landmarkers on this thread (once) and moves detection to them. */
  private async demoteWorker(): Promise<void> {
    this.demoting = true;
    try {
      await this.openMainFace();
      if (this.handTrackingEnabled) await this.openMainHands();
      if (this.detectionWorkerState !== 'ready') return;
      this.workerDemoted = true;
      this.probesPassed = 0;
      this.lastProbe = performance.now();
    } catch (error) {
      console.warn('Could not move detection back to the main thread.', error);
    } finally {
      this.demoting = false;
    }
  }

  /** While detection runs here because of the worker's delay: one face frame to the worker now and then, to see if it has recovered. */
  private probeWorker(now: number): void {
    if (!this.workerDemoted || this.detectionInFlight || now - this.lastProbe < (this.probesPassed ? 1000 : this.probeInterval)) return;
    this.lastProbe = now;
    this.detectionInFlight = true;
    this.detectionInFlightSince = now;
    const timestamp = Math.max(now, this.lastFaceTimestamp + 0.001);
    this.lastFaceTimestamp = timestamp;
    const generation = this.detectionWorkerGeneration;
    void createImageBitmap(this.video).then((frame) => {
      if (generation !== this.detectionWorkerGeneration || !this.detectionWorker) { frame.close(); this.detectionInFlight = false; return; }
      this.postToDetectionWorker({ type: 'detect', frame, timestamp, face: true, hands: false, light: 'none', delegate: this.delegate, probe: true }, [frame]);
    }).catch(() => { this.detectionInFlight = false; });
  }

  private stopDetectionWorker(): void {
    this.detectionWorkerGeneration++;
    this.detectionWorker?.terminate();
    this.detectionWorker = undefined;
    this.detectionWorkerStarting = undefined;
    if (this.detectionWorkerState !== 'failed') this.detectionWorkerState = 'off';
    this.workerHandsReady = false;
    this.detectionInFlight = false;
    this.pendingDetection = undefined;
    this.workerDemoted = false;
    this.workerDelay = 0;
    this.workerSlowSince = undefined;
  }

  private postToDetectionWorker(message: DetectionWorkerRequest, transfer: Transferable[] = []): void {
    this.detectionWorker?.postMessage(message, transfer);
  }

  /** Starts the hand worker; resolves false (and remembers it) when this WebView cannot run it. */
  private startHandWorker(): Promise<boolean> {
    if (this.handWorkerStarting) return this.handWorkerStarting;
    if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function') { this.handWorkerState = 'failed'; return Promise.resolve(false); }
    const generation = ++this.handWorkerGeneration;
    this.handWorkerState = 'starting';
    this.handWorkerStarting = new Promise<boolean>((resolve) => {
      let worker: Worker;
      const settle = (ready: boolean, reason?: unknown) => {
        window.clearTimeout(timeout);
        this.handWorkerStarting = undefined;
        if (generation !== this.handWorkerGeneration) { resolve(false); return; }
        if (!ready) {
          console.warn('Hand tracking runs on the main thread: the worker could not start.', reason);
          worker.terminate();
          this.handWorker = undefined;
          this.handWorkerState = 'failed';
        }
        resolve(ready);
      };
      // Loading the model takes a few seconds; far longer means the worker is not coming.
      const timeout = window.setTimeout(() => settle(false, 'timeout'), 20000);
      try {
        worker = new Worker(new URL('./hand-worker.ts', import.meta.url), { type: 'module' });
      } catch (error) {
        this.handWorkerState = 'failed';
        this.handWorkerStarting = undefined;
        window.clearTimeout(timeout);
        resolve(false);
        return;
      }
      this.handWorker = worker;
      worker.onerror = (event) => { event.preventDefault(); if (this.handWorkerState === 'starting') settle(false, event.message); else this.handInFlight = false; };
      worker.onmessage = (event: MessageEvent<HandWorkerReply>) => {
        if (generation !== this.handWorkerGeneration) return;
        const reply = event.data;
        if (reply.type === 'ready') { this.handWorkerState = 'ready'; this.handDelegate = reply.delegate; settle(true); }
        else if (reply.type === 'failed') settle(false, reply.message);
        else this.handleHandWorkerReply(reply);
      };
      const absolute = (path: string) => new URL(path, document.baseURI).href;
      this.postToHandWorker({ type: 'init', wasmPath: absolute('/mediapipe/wasm'), modelPath: absolute('/mediapipe/hand_landmarker.task'), delegate: this.delegate, options: this.handDetectorOptions() });
    });
    return this.handWorkerStarting;
  }

  private stopHandWorker(): void {
    this.handWorkerGeneration++;
    this.handWorker?.terminate();
    this.handWorker = undefined;
    this.handWorkerStarting = undefined;
    this.handWorkerState = 'off';
    this.handInFlight = false;
  }

  private postToHandWorker(message: HandWorkerRequest, transfer: Transferable[] = []): void {
    this.handWorker?.postMessage(message, transfer);
  }

  private handleHandWorkerReply(reply: Exclude<HandWorkerReply, { type: 'ready' | 'failed' }>): void {
    this.handInFlight = false;
    if (reply.type !== 'result' || !this.handTrackingEnabled) return;
    this.debug.handMs = reply.ms;
    this.processHands(reply.result, reply.timestamp);
  }

  /**
   * Changes the hand tracking trade-off (see HandTrackingQuality). A new
   * camera size applies the next time the camera is opened.
   */
  setHandQuality(quality: HandTrackingQuality): void { this.handQuality = quality; }

  /** Tracking → Camera mode (null: Auto, the hand quality's size at 60 FPS ideal). Applies the next time the camera opens. */
  setCameraMode(mode: CameraModeSetting | null): void { this.cameraMode = mode ?? undefined; }

  /** Whether the open camera was asked for another size than `quality` wants (the caller may reopen it). */
  captureSizeDiffers(quality: HandTrackingQuality): boolean {
    const track = this.stream?.getVideoTracks()[0];
    // A chosen camera mode fixes the size, whatever the hand quality.
    if (!track || !this.ownsStream || this.openedWithMode) return false;
    const wanted = CAPTURE_SIZE[quality];
    const current = track.getConstraints();
    const ideal = (value: ConstrainULong | undefined) => typeof value === 'object' ? value.ideal : value;
    return ideal(current.width) !== wanted.width || ideal(current.height) !== wanted.height;
  }

  setHandTrackingFps(fps: number): void {
    this.handTrackingFps = Math.max(4, Math.min(60, fps));
    this.handSides.left.classifier.setRate(this.handTrackingFps);
    this.handSides.right.classifier.setRate(this.handTrackingFps);
  }
  /** 0 follows the fingers as raw as they come, 1 smooths the most. */
  setFingerSmoothing(smoothing: number): void { this.fingerSmoothing = clamp(smoothing, 0, 1); }
  setMirrorHandTracking(enabled: boolean): void { this.mirrorHandTracking = enabled; }
  setMirrorFaceTracking(enabled: boolean): void { this.mirrorFaceTracking = enabled; }
  setGlassesTrackingMode(enabled: boolean): void { this.glassesTrackingMode = enabled; this.eyeOpenness.setGlasses(enabled); }
  /** Settings → Eye openness: 0..1, 0.5 default (see eyeCurve). */
  setEyeOpenness(sensitivity: number): void { this.eyeOpenness.setSensitivity(sensitivity); }
  /** The user's eye calibration (Calibrate eyes), or none to adapt from defaults. */
  setEyeCalibration(calibration: EyeCalibration | undefined): void { this.eyeOpenness.setCalibration(calibration); }
  setGazeCalibration(calibration?: GazeCalibration): void { this.gazeCalibration = calibration; }

  /**
   * Runs the tongue detector (about 15 times a second, on the mouth only)
   * while something uses the tongue: a mapping rule or a driven tongue shape.
   */
  setTongueTracking(enabled: boolean, tuning?: TongueTuning): void {
    if (tuning) this.tongueTuning = tuning;
    if (enabled === this.tongueEnabled) return;
    this.tongueEnabled = enabled;
    if (enabled) this.tongueDetector ??= new TongueDetector();
    else this.tongueDetector?.reset();
    this.debug.tongue = enabled ? this.tongueDetector : undefined;
  }

  /** The tongue detector, once tongue tracking has been switched on. */
  getTongueDetector(): TongueDetector | undefined { return this.tongueEnabled ? this.tongueDetector : undefined; }

  /** Cheek puff calibration (see cheek-detector.ts); the detector always runs, on the landmarks only. */
  setCheekTuning(tuning: CheekTuning): void { this.cheekTuning = tuning; }

  getCheekDetector(): CheekDetector { return this.cheekDetector; }

  /**
   * Calibration capture: the average raw level of the next `samples` tongue
   * detections ('tongue'; tongue tracking must be on) or faces ('cheeks').
   * Undefined when no face comes for 6 s.
   */
  captureLevel(kind: 'tongue' | 'cheeks', samples: number): Promise<number | undefined> {
    const detector = kind === 'tongue' ? this.getTongueDetector() : this.cheekDetector;
    if (!detector) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const timeout = setTimeout(() => detector.cancelCapture(), 6000);
      detector.captureLevel(samples, (level) => { clearTimeout(timeout); resolve(level); });
    });
  }

  getHands(): readonly HandPose[] { return this.hands; }
  /** Blendshape scores of the last face frame, sides named from the avatar's point of view (see `blendshapes`). */
  getBlendshapes(): Readonly<Record<string, number>> { return this.blendshapes; }

  /** The last detections, by reference. See TrackingDebugInfo. */
  getDebugInfo(): TrackingDebugInfo {
    const debug = this.debug;
    debug.handDelegate = debug.detectionWorker ? debug.faceDelegate : this.handDelegate;
    debug.handWorker = this.handWorkerState === 'ready';
    debug.detectionWorker = this.detectionWorkerState === 'ready' && !this.workerDemoted;
    debug.gpuBusy = this.workerDemoted && this.detectionWorkerState === 'ready';
    if (!debug.detectionWorker) debug.faceDelegate = this.delegate;
    debug.mirrorHands = this.mirrorHandTracking;
    if (!this.handTrackingEnabled) debug.handCount = 0;
    return debug;
  }

  /** Pairs of face landmarks outlining the face, eyes, brows and lips, once MediaPipe has loaded. */
  getFaceContours(): ReadonlyArray<{ start: number; end: number }> | undefined { return this.visionModule?.FaceLandmarker.FACE_LANDMARKS_CONTOURS; }

  /** Finger angles, measured features and gesture state of one avatar side, by reference. */
  getHandSide(side: HandPose['handedness']): Readonly<HandSideState> { return this.handSides[side]; }

  update(frameSkip: number): TrackingData | undefined {
    const debug = this.debug;
    debug.frameFaceMs = 0;
    debug.frameHandMs = 0;
    const workerReady = this.detectionWorkerState === 'ready' && !this.workerDemoted;
    if ((!this.landmarker && !workerReady) || this.faceOptionsUpdating || this.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    const now = performance.now();
    this.updateCameraRate(now);
    // A worker reply is applied before any frame skip: the face and hands of one camera frame
    // land in this render frame together.
    let tracked: TrackingData | undefined;
    const reply = this.pendingDetection;
    if (reply) { this.pendingDetection = undefined; tracked = this.applyDetection(reply); }
    if (++this.frame % Math.max(1, frameSkip + 1) !== 0) return tracked;
    if (this.lastUpdateCall > 0) this.callInterval += (clamp(now - this.lastUpdateCall, 1, 250) - this.callInterval) * 0.1;
    this.lastUpdateCall = now;
    this.updateDetectionRates(now);
    this.refreshVisibleHands(now);
    // A detection may start up to half a render frame early. Waiting for the
    // full interval rounded it up to whole frames: 20 hand detections a second
    // asked for at 60 FPS came out as 15.
    const slack = Math.min(this.callInterval * 0.5, 12);
    const frameId = this.currentVideoFrame(now);
    const faceInterval = 1000 / this.faceTrackingFps;
    const faceLate = (now + slack - this.nextFaceDue) / faceInterval;
    let runFace = faceLate >= 0 && frameId !== this.faceVideoFrame;
    const handInterval = 1000 / this.handTrackingFps;
    const handDue = this.handTrackingEnabled && (now + slack - this.nextHandDue) / handInterval >= 0 && frameId !== this.handVideoFrame;
    if (workerReady) {
      this.scheduleWorkerDetection(now, frameId, runFace, handDue && this.workerHandsReady, faceInterval, handInterval);
      return tracked;
    }
    this.probeWorker(now);
    let runHands = false;
    if (this.handTrackingEnabled) {
      // Hands keep their own rate; they used to run only in a frame the face
      // ran in, so they never got more than the face rate allowed.
      if (this.handWorkerState === 'ready') {
        if (this.handInFlight && now - this.handInFlightSince > HAND_WORKER_STALL_MS) this.handInFlight = false;
        // Both on the GPU, a face detection running while the worker detects
        // hands slows both down (measured: hands took twice as long), so they
        // take turns; the face waits at most one interval for the hands.
        const takeTurns = this.delegate === 'GPU' && this.handDelegate === 'GPU';
        if (handDue && !this.handInFlight && !(runFace && takeTurns)) this.sendHandFrame(now, frameId, handInterval);
        else if (runFace && this.handInFlight && takeTurns && faceLate < 1) runFace = false;
      } else if (this.handLandmarker && handDue) {
        // On this thread hands run in the same frame as the face when both are due, as they did
        // before the worker: deferring one of them to the next frame made the motion uneven.
        runHands = true;
      }
    }
    if (runHands) this.detectHandsHere(now, frameId, handInterval);
    if (!runFace || !this.landmarker) return tracked;
    this.nextFaceDue = nextDue(this.nextFaceDue, now, faceInterval);
    this.faceVideoFrame = frameId;
    const timestamp = Math.max(now, this.lastFaceTimestamp + 0.001);
    this.lastFaceTimestamp = timestamp;
    let input: HTMLVideoElement | HTMLCanvasElement = this.video;
    if ((this.lowLightMode || this.highLightMode) && this.processingContext) {
      // The camera's own proportions: a 16:9 frame squeezed into 4:3 shows the
      // landmarker a narrower face, and the eyes (blendshape and lids) read wrong.
      const height = Math.round(640 * this.frameAspect());
      if (this.processingCanvas.width !== 640) this.processingCanvas.width = 640;
      if (this.processingCanvas.height !== height) this.processingCanvas.height = height;
      if (this.lowLightMode) {
        const luminance = this.measureCenterLuminance();
        const targetBrightness = clamp(0.42 / Math.max(0.08, luminance), 1.12, 2.45);
        this.lowLightBrightness += (targetBrightness - this.lowLightBrightness) * 0.16;
        const contrast = clamp(1.04 + Math.max(0, 0.34 - luminance) * 0.48, 1.04, 1.2);
        const blur = this.lowLightBrightness > 1.8 ? 0.65 : 0.42;
        this.processingContext.filter = `blur(${blur.toFixed(2)}px) brightness(${this.lowLightBrightness.toFixed(2)}) contrast(${contrast.toFixed(2)}) saturate(0.78)`;
      } else {
        this.processingContext.filter = 'brightness(0.72) contrast(1.1) saturate(0.9)';
      }
      this.processingContext.drawImage(this.video, 0, 0, 640, height);
      this.processingContext.filter = 'none';
      input = this.processingCanvas;
    }
    const faceStart = performance.now();
    const result = this.landmarker.detectForVideo(input, timestamp);
    debug.faceMs = performance.now() - faceStart;
    debug.frameFaceMs = debug.faceMs;
    return this.processFace(result, timestamp, now);
  }

  /** Between render frames: sends the next frame to the worker if a detection is due (see the worker's onmessage). */
  private pumpWorker(): void {
    if (this.detectionWorkerState !== 'ready' || this.workerDemoted || !this.stream || this.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    const now = performance.now();
    const frameId = this.currentVideoFrame(now);
    // Only on a camera frame no detection has used yet.
    if (frameId === this.faceVideoFrame && frameId === this.handVideoFrame) return;
    const faceInterval = 1000 / this.faceTrackingFps;
    const handInterval = 1000 / this.handTrackingFps;
    // A little early is fine here too: the camera frame is what limits the rate.
    const slack = Math.min(this.callInterval * 0.5, 12);
    const runFace = now + slack >= this.nextFaceDue && frameId !== this.faceVideoFrame;
    const runHands = this.handTrackingEnabled && this.workerHandsReady && now + slack >= this.nextHandDue && frameId !== this.handVideoFrame;
    this.scheduleWorkerDetection(now, frameId, runFace, runHands, faceInterval, handInterval);
  }

  /** Sends the camera frame to the detection worker for whichever of face and hands are due; the reply comes back in pendingDetection. */
  private scheduleWorkerDetection(now: number, frameId: number, runFace: boolean, runHands: boolean, faceInterval: number, handInterval: number): void {
    if (this.detectionInFlight && now - this.detectionInFlightSince > HAND_WORKER_STALL_MS) this.detectionInFlight = false;
    if (this.detectionInFlight || (!runFace && !runHands)) return;
    if (runFace) { this.nextFaceDue = nextDue(this.nextFaceDue, now, faceInterval); this.faceVideoFrame = frameId; }
    if (runHands) { this.nextHandDue = nextDue(this.nextHandDue, now, handInterval); this.handVideoFrame = frameId; }
    this.detectionInFlight = true;
    this.detectionInFlightSince = now;
    const timestamp = Math.max(now, this.lastFaceTimestamp + 0.001);
    this.lastFaceTimestamp = timestamp;
    const light: LightProcessing = this.lowLightMode ? 'low' : this.highLightMode ? 'high' : 'none';
    const generation = this.detectionWorkerGeneration;
    // The bitmap is the frame on screen now, copied on the GPU; the main thread does not wait for it.
    void createImageBitmap(this.video).then((frame) => {
      if (generation !== this.detectionWorkerGeneration || !this.detectionWorker) { frame.close(); this.detectionInFlight = false; return; }
      this.postToDetectionWorker({ type: 'detect', frame, timestamp, face: runFace, hands: runHands, light, delegate: this.delegate }, [frame]);
    }).catch(() => { this.detectionInFlight = false; });
  }

  /** Applies a worker reply: its hands, then its face, as the main thread does in one update(). */
  private applyDetection(reply: DetectionResult): TrackingData | undefined {
    if (reply.hands && this.handTrackingEnabled) {
      this.debug.handMs = reply.handMs;
      this.processHands(reply.hands, reply.timestamp);
    }
    if (!reply.face) return undefined;
    this.debug.faceMs = reply.faceMs;
    return this.processFace(reply.face, reply.timestamp, performance.now());
  }

  /** Delivered camera frames per second and the camera's own settings, once a second. */
  private updateCameraRate(now: number): void {
    if (now - this.cameraWindowStart < 1000) return;
    const seconds = (now - this.cameraWindowStart) / 1000;
    const debug = this.debug;
    debug.cameraFps = seconds < 2 ? Math.round(this.cameraFrameCount / seconds) : 0;
    this.cameraFrameCount = 0;
    this.cameraWindowStart = now;
    const settings = this.stream?.getVideoTracks()[0]?.getSettings();
    debug.cameraWidth = this.video.videoWidth;
    debug.cameraHeight = this.video.videoHeight;
    debug.cameraSetFps = settings?.frameRate ? Math.round(settings.frameRate) : 0;
  }

  /** Turns one face detection (taken at `timestamp`) into TrackingData and the blendshapes. */
  private processFace(result: Pick<FaceLandmarkerResult, 'faceLandmarks' | 'faceBlendshapes'>, timestamp: number, now: number): TrackingData {
    const debug = this.debug;
    debug.faceFrame++;
    debug.faceLatencyMs = performance.now() - timestamp;
    debug.faceLandmarks = result.faceLandmarks[0];
    debug.blendshapes = result.faceBlendshapes[0]?.categories;
    this.faceDetectionsInWindow++;
    const points = result.faceLandmarks[0];
    if (!points) return this.handleMissingFace(timestamp);
    this.lastFaceSeen = timestamp;

    const p = (index: number): Point => points[index];
    const averagePoint = (...indices: number[]): Point => ({
      x: indices.reduce((sum, index) => sum + p(index).x, 0) / indices.length,
      y: indices.reduce((sum, index) => sum + p(index).y, 0) / indices.length
    });
    const leftEye = averagePoint(33, 133, 159, 145);
    const rightEye = averagePoint(263, 362, 386, 374);
    const nose = averagePoint(1, 4, 5, 195);
    const eyeCenter = { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 };
    const eyeDelta = { x: rightEye.x - leftEye.x, y: rightEye.y - leftEye.y };
    const eyeDistance = Math.max(0.001, Math.hypot(eyeDelta.x, eyeDelta.y));
    const eyeAxis = { x: eyeDelta.x / eyeDistance, y: eyeDelta.y / eyeDistance };
    this.faceScale = Math.hypot(eyeDelta.x, eyeDelta.y * this.frameAspect());
    this.faceCenter = eyeCenter;
    this.rememberFaceRegion(points, timestamp);
    const faceDownAxis = { x: -eyeAxis.y, y: eyeAxis.x };
    const noseOffset = { x: nose.x - eyeCenter.x, y: nose.y - eyeCenter.y };
    const blend = (name: string): number => result.faceBlendshapes[0]?.categories.find((c) => c.categoryName === name)?.score ?? 0;
    const eyeRatio = (outer: number, inner: number, upperA: number, upperB: number, lowerA: number, lowerB: number): number => {
      const width = Math.max(0.001, distance(p(outer), p(inner)));
      return (distance(p(upperA), p(lowerA)) + distance(p(upperB), p(lowerB))) / (2 * width);
    };
    const ratioRight = eyeRatio(33, 133, 159, 158, 145, 153);
    const ratioLeft = eyeRatio(362, 263, 386, 385, 374, 380);
    // Judge closure against this user's own open-eye shape when calibrated;
    // eye shape and glasses frames move the absolute ratio a lot.
    const geometricClosure = (ratio: number, openRatio: number): number => openRatio > 0.05
      ? clamp((openRatio * 0.84 - ratio) / (openRatio * 0.56), 0, 1)
      : clamp((0.18 - ratio) / 0.11, 0, 1);
    const geometricBlinkRight = geometricClosure(ratioRight, this.baseline.ratioRight);
    const geometricBlinkLeft = geometricClosure(ratioLeft, this.baseline.ratioLeft);
    const rawBlendRight = blend('eyeBlinkRight');
    const rawBlendLeft = blend('eyeBlinkLeft');
    this.voteEyeSides(geometricBlinkRight - geometricBlinkLeft, rawBlendRight - rawBlendLeft);
    const eyeBlend = (prefix: string, side: 'Left' | 'Right'): number => blend(prefix + (this.eyeSidesSwapped ? side === 'Left' ? 'Right' : 'Left' : side));
    // Eye closure from the blendshape, the lid gap and the iris together (eye-openness.ts):
    // continuous for squinting, sleepy and smiling eyes, a full close for a blink.
    const [cuesRight, cuesLeft] = this.eyeCues;
    const aspect = this.frameAspect();
    measureEyeGeometry(points, 0, aspect, cuesRight);
    measureEyeGeometry(points, 1, aspect, cuesLeft);
    cuesRight.blink = eyeBlend('eyeBlink', 'Right');
    cuesLeft.blink = eyeBlend('eyeBlink', 'Left');
    // Each eye on its own up to a small difference; more of one eye closing alone needs a clear
    // wink, and a smile or a look to the side (which narrow one eye) is not one (combineEyes).
    const expression = eyeExpressionLevel(blend, rawYawEstimate(noseOffset, eyeAxis, eyeDistance) - this.baseline.yaw);
    const [blinkRight, blinkLeft] = this.eyeOpenness.update(cuesRight, cuesLeft, timestamp, this.eyeClosure, expression);
    const irisOffset = (iris: number, cornerA: number, cornerB: number, upper: number, lower: number): { x: number; y: number } => {
      if (!points[iris]) return { x: 0, y: 0 };
      const horizontal = Math.max(0.001, Math.abs(p(cornerB).x - p(cornerA).x));
      const vertical = Math.max(0.001, Math.abs(p(lower).y - p(upper).y));
      return {
        x: (p(iris).x - (p(cornerA).x + p(cornerB).x) / 2) / horizontal * 2,
        y: (p(iris).y - (p(upper).y + p(lower).y) / 2) / vertical * 2
      };
    };
    // A closing eye reports garbage gaze, so during a wink or a half blink let
    // the more open eye drive where the avatar looks.
    const gazeWeightRight = Math.max(0.05, 1 - blinkRight);
    const gazeWeightLeft = Math.max(0.05, 1 - blinkLeft);
    const gazeMix = (right: number, left: number): number => (right * gazeWeightRight + left * gazeWeightLeft) / (gazeWeightRight + gazeWeightLeft);
    const irisRight = irisOffset(468, 33, 133, 159, 145);
    const irisLeft = irisOffset(473, 362, 263, 386, 374);
    const irisX = clamp(gazeMix(irisRight.x, irisLeft.x), -1, 1);
    const irisY = clamp(gazeMix(irisRight.y, irisLeft.y), -1, 1);
    const blendEyeX = gazeMix(eyeBlend('eyeLookIn', 'Right') - eyeBlend('eyeLookOut', 'Right'), eyeBlend('eyeLookOut', 'Left') - eyeBlend('eyeLookIn', 'Left'));
    const blendEyeY = gazeMix(eyeBlend('eyeLookUp', 'Right') - eyeBlend('eyeLookDown', 'Right'), eyeBlend('eyeLookUp', 'Left') - eyeBlend('eyeLookDown', 'Left'));
    const raw = {
      // Measure yaw and pitch in the face's own 2D reference frame. Using the
      // screen X/Y axes made a head roll look like a large pitch movement.
      yaw: clamp(rawYawEstimate(noseOffset, eyeAxis, eyeDistance), -0.7, 0.7),
      pitch: clamp(-(noseOffset.x * faceDownAxis.x + noseOffset.y * faceDownAxis.y) / eyeDistance * 1.1, -0.5, 0.5),
      roll: Math.atan2(eyeDelta.y, eyeDelta.x),
      eyeX: blendEyeX * (this.glassesTrackingMode ? 0.8 : 0.55) + irisX * (this.glassesTrackingMode ? 0.2 : 0.45),
      eyeY: blendEyeY * (this.glassesTrackingMode ? 0.85 : 0.65) - irisY * (this.glassesTrackingMode ? 0.15 : 0.35),
      x: eyeCenter.x,
      y: eyeCenter.y,
      // The projected eye distance shrinks as the head turns; undo that so a
      // head turn is not read as leaning away from the camera.
      size: eyeDistance / Math.max(0.6, Math.cos(Math.asin(clamp(rawYawEstimate(noseOffset, eyeAxis, eyeDistance), -0.8, 0.8))))
    };
    if (this.calibrationFrames > 0) {
      this.calibrationSum.yaw += raw.yaw;
      this.calibrationSum.pitch += raw.pitch;
      this.calibrationSum.roll += raw.roll;
      this.calibrationSum.eyeX += raw.eyeX;
      this.calibrationSum.eyeY += raw.eyeY;
      this.calibrationSum.x += raw.x;
      this.calibrationSum.y += raw.y;
      this.calibrationSum.size += raw.size;
      this.calibrationSum.ratioRight += ratioRight;
      this.calibrationSum.ratioLeft += ratioLeft;
      this.calibrationSamples++;
      this.calibrationFrames--;
      if (this.calibrationFrames === 0 && this.calibrationSamples > 0) {
        const count = this.calibrationSamples;
        this.baseline = { yaw: this.calibrationSum.yaw / count, pitch: this.calibrationSum.pitch / count, roll: this.calibrationSum.roll / count, eyeX: this.calibrationSum.eyeX / count, eyeY: this.calibrationSum.eyeY / count, x: this.calibrationSum.x / count, y: this.calibrationSum.y / count, size: this.calibrationSum.size / count,
          ratioRight: this.calibrationSum.ratioRight / count,
          ratioLeft: this.calibrationSum.ratioLeft / count
        };
      }
    }
    const gazeDebug = debug.gaze;
    if (gazeDebug) { gazeDebug.frame++; gazeDebug.x = raw.eyeX; gazeDebug.y = raw.eyeY; }
    const calibrating = this.calibrationFrames > 0;
    const gaze = this.gazeCalibration;
    const measured: TrackingData = {
      headYaw: calibrating ? 0 : softDeadzone(clamp(raw.yaw - this.baseline.yaw, -0.7, 0.7), 0.006),
      headPitch: calibrating ? 0 : softDeadzone(clamp(raw.pitch - this.baseline.pitch, -0.5, 0.5), 0.006),
      headRoll: calibrating ? 0 : softDeadzone(clamp(raw.roll - this.baseline.roll, -0.5, 0.5), 0.008),
      // Raw camera X grows toward the user's left, which is the avatar's +X
      // when it mirrors the user (same convention as headYaw).
      headX: calibrating ? 0 : softDeadzone(clamp(-(raw.x - this.baseline.x) / 0.22, -1, 1), 0.02),
      headY: calibrating ? 0 : softDeadzone(clamp(-(raw.y - this.baseline.y) / 0.2, -1, 1), 0.02),
      headZ: calibrating || this.baseline.size <= 0 ? 0 : softDeadzone(clamp((raw.size / this.baseline.size - 1) / 0.35, -1, 1), 0.03),
      mouthOpen: clamp(blend('jawOpen') || distance(p(13), p(14)) / eyeDistance * 3, 0, 1),
      blinkLeft: this.mirrorFaceTracking ? blinkRight : blinkLeft,
      blinkRight: this.mirrorFaceTracking ? blinkLeft : blinkRight,
      eyeLookX: calibrating ? 0 : gaze
        ? softDeadzone(clamp(mapGazeAxis(raw.eyeX, gaze.center.x, gaze.left, gaze.right) * (this.mirrorFaceTracking ? -1 : 1), -1, 1), 0.025)
        : softDeadzone(clamp((raw.eyeX - this.baseline.eyeX) * (this.mirrorFaceTracking ? -1 : 1), -1, 1), 0.025),
      eyeLookY: calibrating ? 0 : gaze
        ? softDeadzone(clamp(mapGazeAxis(raw.eyeY, gaze.center.y, gaze.up, gaze.down), -1, 1), 0.025)
        : softDeadzone(clamp(raw.eyeY - this.baseline.eyeY, -1, 1), 0.025),
      happy: clamp((blend('mouthSmileLeft') + blend('mouthSmileRight')) / 2, 0, 1),
      angry: clamp((blend('browDownLeft') + blend('browDownRight')) / 2, 0, 1),
      surprised: clamp(Math.max(blend('eyeWideLeft'), blend('eyeWideRight'), blend('jawOpen')), 0, 1)
    };
    this.captureBlendshapes(result.faceBlendshapes[0]?.categories ?? []);
    debug.mediapipeTongue = this.blendshapes.tongueOut ?? 0;
    if (this.tongueEnabled && this.tongueDetector) this.trackTongue(points, now);
    // MediaPipe's cheekPuff hardly moves: fused with the cheek geometry.
    this.blendshapes.cheekPuff = this.cheekDetector.update(points, this.video.videoWidth, this.video.videoHeight, this.blendshapes, this.cheekTuning).puff;
    return this.smoothTracking(measured, timestamp);
  }

  /**
   * Adds the tongue detector's reading to the blendshapes: tongueOut becomes
   * the larger of MediaPipe's score and the detector's, and tongueUp / Down /
   * Left / Right (avatar sides) are the detector's alone.
   */
  private trackTongue(points: readonly NormalizedLandmark[], now: number): void {
    const detector = this.tongueDetector!;
    if (now >= this.nextTongueDue) {
      this.nextTongueDue = nextDue(this.nextTongueDue, now, 1000 / 15);
      // The camera frame as it is: the low/high light filter changes the colours it compares.
      detector.detect(this.video, this.video.videoWidth, this.video.videoHeight, points, this.mirrorFaceTracking, this.tongueTuning);
    }
    const reading = detector.reading;
    const blendshapes = this.blendshapes;
    blendshapes.tongueOut = Math.max(blendshapes.tongueOut ?? 0, reading.valid ? reading.out : 0);
    blendshapes.tongueUp = reading.up;
    blendshapes.tongueDown = reading.down;
    blendshapes.tongueLeft = reading.left;
    blendshapes.tongueRight = reading.right;
  }

  /** Detections per second over the last second, for the debug view; counted whichever thread ran them. */
  private updateDetectionRates(now: number): void {
    if (now - this.rateWindowStart < 1000) return;
    const seconds = (now - this.rateWindowStart) / 1000;
    this.debug.faceFps = seconds < 2 ? Math.round(this.faceDetectionsInWindow / seconds) : 0;
    this.debug.handFps = seconds < 2 ? Math.round(this.handDetectionsInWindow / seconds) : 0;
    this.rateWindowStart = now;
    this.faceDetectionsInWindow = 0;
    this.handDetectionsInWindow = 0;
  }

  /** Sends the current camera frame to the hand worker; the hands come back in handleHandWorkerReply. */
  private sendHandFrame(now: number, frameId: number, interval: number): void {
    this.nextHandDue = nextDue(this.nextHandDue, now, interval);
    this.handVideoFrame = frameId;
    this.handInFlight = true;
    this.handInFlightSince = now;
    const timestamp = now;
    if (typeof VideoFrame === 'function') {
      let frame: VideoFrame | undefined;
      try {
        // A VideoFrame wraps the camera's own buffer: no copy on this thread.
        frame = new VideoFrame(this.video, { timestamp: Math.round(now * 1000) });
        this.postToHandWorker({ type: 'detect', frame, timestamp }, [frame]);
        return;
      } catch {
        frame?.close();
      }
    }
    void createImageBitmap(this.video).then((bitmap) => {
      if (!this.handWorker) { bitmap.close(); this.handInFlight = false; return; }
      this.postToHandWorker({ type: 'detect', frame: bitmap, timestamp }, [bitmap]);
    }).catch(() => { this.handInFlight = false; });
  }

  /** Hand detection on this thread, when the worker is unavailable. */
  private detectHandsHere(now: number, frameId: number, interval: number): void {
    const landmarker = this.handLandmarker;
    if (!landmarker) return;
    this.nextHandDue = nextDue(this.nextHandDue, now, interval);
    this.handVideoFrame = frameId;
    const timestamp = Math.max(now, this.lastSyncHandTimestamp + 0.001);
    this.lastSyncHandTimestamp = timestamp;
    const start = performance.now();
    // The camera frame as it is: the face's low/high light filter (blur,
    // desaturation) is tuned for faces and only costs hands detail.
    let result: HandLandmarkerResult;
    try {
      result = landmarker.detectForVideo(this.video, timestamp);
    } catch (error) {
      // A failed hand detection skips its hands; the face of this frame still runs after it.
      if (!this.handFailureWarned) console.warn('Hand detection failed.', error);
      this.handFailureWarned = true;
      return;
    }
    this.debug.handMs = performance.now() - start;
    this.debug.frameHandMs = this.debug.handMs;
    this.processHands(result, timestamp);
  }

  /** Turns one hand detection (taken at `timestamp`) into the tracked hands. */
  private processHands(handResult: Pick<HandLandmarkerResult, 'landmarks' | 'worldLandmarks' | 'handedness'>, timestamp: number): void {
    const debug = this.debug;
    debug.handFrame++;
    debug.handLatencyMs = performance.now() - timestamp;
    this.handDetectionsInWindow++;
    const aspect = this.frameAspect();
    // The face as last seen, unless it is gone (a real hand in front of it, or no face at all).
    const face = timestamp - this.faceRegionTime <= FACE_REGION_MEMORY_MS ? this.faceRegion : undefined;
    const candidates: { hand: HandPose; shape: HandShape; image: readonly NormalizedLandmark[]; score: number; debugIndex: number }[] = [];
    const count = Math.min(2, handResult.landmarks.length);
    for (let index = 0; index < count; index++) {
      const landmarks = handResult.landmarks[index];
      const category = handResult.handedness[index]?.[0];
      const detected = category?.categoryName.toLowerCase() === 'left' ? 'left' : 'right';
      const score = category?.score ?? 0;
      const entry = debug.hands[index] as HandDetectionDebug;
      entry.image = landmarks;
      entry.label = detected;
      entry.labelScore = score;
      entry.rejected = undefined;
      const worldLandmarks = handResult.worldLandmarks[index];
      const shape = measureHandShape(landmarks, aspect, worldLandmarks);
      const hand = shape ? this.toHandPose(landmarks, worldLandmarks, detected, aspect) : undefined;
      const established = hand ? this.continuesShownHand(hand, timestamp) : false;
      const rejection = hand ? judgeHand(landmarks, shape, face, score, established, this.lowLightMode) : 'invalid';
      if (rejection || !hand || !shape) { entry.rejected = rejection ?? 'invalid'; continue; }
      candidates.push({ hand, shape, image: landmarks, score, debugIndex: index });
    }
    // The same hand found twice: keep the surer one.
    if (candidates.length === 2 && sameHand(candidates[0].shape, candidates[0].image, candidates[1].shape, candidates[1].image, aspect)) {
      const drop = candidates[0].score >= candidates[1].score ? 1 : 0;
      (debug.hands[candidates[drop].debugIndex] as HandDetectionDebug).rejected = 'duplicate';
      candidates.splice(drop, 1);
    }
    const detectedHands = candidates.map((candidate) => candidate.hand);
    for (let index = 0; index < candidates.length; index++) this.labelScores[index] = candidates[index].score;
    this.assignHandSides(detectedHands, timestamp);
    debug.handCount = count;
    const interval = 1000 / this.handTrackingFps;
    const gap = timestamp - this.lastHandDetection;
    this.lastHandDetection = timestamp;
    if (gap > 0 && gap < 1000) this.handDetectionGap = this.handDetectionGap > 0 ? this.handDetectionGap + (gap - this.handDetectionGap) * 0.2 : gap;
    // One missed detection while a hand is being acquired starts it over. Measured from the
    // detections as they really come: a camera at 14 FPS in a dim room gives a 12 FPS hand
    // rate a detection every other frame (~140 ms), past a gap taken from the asked rate alone,
    // and a real hand was never acquired.
    const maxGap = Math.max(interval * 1.6, interval + 40, this.handDetectionGap * 1.8);
    const acquireMs = this.lowLightMode ? HAND_GATE.acquireMsDark : HAND_GATE.acquireMs;
    const present = { left: false, right: false };
    for (let index = 0; index < candidates.length; index++) {
      const hand = detectedHands[index];
      const side = hand.handedness;
      const entry = debug.hands[candidates[index].debugIndex] as HandDetectionDebug;
      entry.side = side;
      present[side] = true;
      const shown = this.handAcquisition[side].seen(timestamp, maxGap, HAND_GATE.acquireCount, acquireMs);
      if (!shown) entry.rejected = 'acquiring';
      this.lastHandSeen[side] = timestamp;
      this.measureFingers(hand, timestamp);
      this.smoothHand(hand, timestamp);
    }
    for (const side of ['left', 'right'] as const) {
      if (present[side]) continue;
      const acquisition = this.handAcquisition[side];
      if (acquisition.acquired) continue;
      // A hand that never made it to the avatar leaves nothing behind.
      acquisition.missed();
      if (this.smoothedHands[side]) { delete this.smoothedHands[side]; this.resetHandSide(side); }
    }
    this.refreshVisibleHands(performance.now(), true);
  }

  /** One detection as a HandPose (side still MediaPipe's guess; assignHandSides() has the last word); undefined when not finite. */
  private toHandPose(landmarks: readonly NormalizedLandmark[], worldLandmarks: readonly Landmark[] | undefined, detected: 'left' | 'right', aspect: number): HandPose | undefined {
    const wrist = landmarks[0];
    const middle = landmarks[9];
    // MediaPipe names hands for a mirrored (selfie) image; the camera frame is not mirrored.
    const handedness = this.mirrorHandTracking ? detected === 'left' ? 'right' : 'left' : detected;
    // World landmarks are metric and hand-centred, so angles and directions
    // taken from them do not depend on how far or how turned the hand is.
    const world = worldLandmarks?.length === 21 ? worldLandmarks : landmarks;
    const segment = (from: number, to: number): Vec3 => [world[to].x - world[from].x, world[to].y - world[from].y, world[to].z - world[from].z];
    // Camera space (x right, y down, z away) to avatar body space. With the
    // mirrored mapping the user's right in the image is the avatar's left.
    const mirrorX = this.mirrorHandTracking ? 1 : -1;
    const toBody = (vector: Vec3): Vec3 => normalize3([vector[0] * mirrorX, -vector[1], -vector[2]]);
    // MediaPipe's wrist Z is relative to the wrist itself and is usually close to
    // zero. Apparent palm size is a more useful and stable monocular depth cue.
    const palmLength = Math.hypot(middle.x - wrist.x, (middle.y - wrist.y) * aspect);
    const palmWidth = Math.hypot(landmarks[5].x - landmarks[17].x, (landmarks[5].y - landmarks[17].y) * aspect);
    const apparentPalmSize = palmLength * 0.58 + palmWidth * 0.42;
    // Compared with the face, a palm is about 1.4 eye-widths across at the
    // same distance. Using that ratio makes "hands held towards the camera"
    // work wherever the user sits; the absolute size is only a fallback.
    const wristDepth = this.faceScale > 0
      ? clamp((apparentPalmSize / this.faceScale / 1.4 - 1.15) / 0.85, -0.55, 1)
      : clamp((apparentPalmSize - 0.095) / 0.115, -0.55, 1);
    // Without a face yet, assume a typical webcam framing.
    const faceUnit = this.faceScale > 0 ? this.faceScale : 0.09;
    const faceX = (wrist.x - this.faceCenter.x) / faceUnit * (this.mirrorHandTracking ? 1 : -1);
    const faceY = (wrist.y - this.faceCenter.y) * aspect / faceUnit;
    const pose: HandPose = { handedness, userHand: handedness, wristX: wrist.x, wristY: wrist.y, wristDepth, faceX, faceY, direction: toBody(segment(0, 9)), across: toBody(segment(17, 5)), fingers: EMPTY_FINGERS, gesture: 'none', gestureConfidence: 0, landmarks: world };
    return finitePose(pose) ? pose : undefined;
  }

  /** Whether a detection is where a hand already on the avatar was a moment ago. */
  private continuesShownHand(hand: HandPose, timestamp: number): boolean {
    for (const side of ['left', 'right'] as const) {
      if (!this.handAcquisition[side].acquired) continue;
      const track = this.handTracks[side];
      const age = timestamp - track.time;
      if (age > TRACK_MEMORY_MS) continue;
      const ahead = Math.min(age, 160) / 1000;
      if (Math.hypot(hand.faceX - (track.x + track.vx * ahead), hand.faceY - (track.y + track.vy * ahead)) < ESTABLISHED_DISTANCE) return true;
    }
    return false;
  }

  /**
   * The hands getHands() reports: only sides whose hand has been acquired
   * (see HandAcquisition). Each side is held on its own for a moment after
   * its hand was last seen, so one hand dropping out for a detection or two
   * does not take the other one with it or make the arm flicker; the avatar
   * eases the arm down after that.
   */
  private refreshVisibleHands(now: number, changed = false): void {
    const holdDuration = this.lowLightMode ? 600 : 400;
    for (const side of ['left', 'right'] as const) {
      if (!this.smoothedHands[side] || now - this.lastHandSeen[side] <= holdDuration) continue;
      delete this.smoothedHands[side];
      this.resetHandSide(side);
      changed = true;
    }
    if (!changed) return;
    const visible: HandPose[] = [];
    for (const side of ['left', 'right'] as const) {
      const hand = this.smoothedHands[side];
      if (hand && this.handAcquisition[side].acquired) visible.push(hand);
    }
    this.hands = visible;
  }

  /**
   * Keeps the blendshapes for the expression mapping. MediaPipe names sides
   * from its own convention (corrected by eyeSidesSwapped, learned from winks);
   * the avatar's left is the user's right when the face is mirrored.
   */
  private captureBlendshapes(categories: ReadonlyArray<{ categoryName: string; score: number }>): void {
    const swap = this.eyeSidesSwapped !== this.mirrorFaceTracking;
    const next: Record<string, number> = {};
    for (const { categoryName, score } of categories) {
      const name = swap ? categoryName.replace(/(Left|Right)$/, (side) => side === 'Left' ? 'Right' : 'Left') : categoryName;
      next[name] = score;
    }
    this.blendshapes = next;
  }

  private frameAspect(): number {
    return this.video.videoWidth > 0 ? this.video.videoHeight / this.video.videoWidth : 0.75;
  }

  private voteEyeSides(geometricDifference: number, blendDifference: number): void {
    if (Math.abs(geometricDifference) < 0.4 || Math.abs(blendDifference) < 0.25) return;
    const agrees = Math.sign(geometricDifference) === Math.sign(blendDifference);
    this.eyeSideVote = clamp(this.eyeSideVote + (agrees ? 0.08 : -0.08), -1, 1);
    if (this.eyeSidesSwapped ? this.eyeSideVote > 0.3 : this.eyeSideVote < -0.3) this.eyeSidesSwapped = !this.eyeSidesSwapped;
  }

  /**
   * Filters where the hand is and which way it points (One Euro, like the
   * fingers): a still hand is held steady, a moving one followed with
   * little lag. The old fixed-rate blend lagged a moving hand and still let
   * a resting one shimmer.
   */
  private smoothHand(hand: HandPose, timestamp: number): HandPose {
    const filters = this.handMotion[hand.handedness];
    const tuning = WRIST_TUNING[this.handQuality];
    // Low light makes landmarks noisier: hold a still hand steadier.
    const calm = this.lowLightMode ? 0.65 : this.highLightMode ? 0.85 : 1;
    const minCutoff = tuning.minCutoff * calm;
    const face = MOTION_SCRATCH.face;
    face[0] = hand.faceX;
    face[1] = hand.faceY;
    filters.face.filter(face, timestamp, minCutoff, tuning.beta);
    // The same movement is about ten times smaller in frame units than in eye widths.
    const wrist = MOTION_SCRATCH.wrist;
    wrist[0] = hand.wristX;
    wrist[1] = hand.wristY;
    filters.wrist.filter(wrist, timestamp, minCutoff, tuning.beta * 10);
    // Depth comes from the apparent palm size, the noisiest of these cues.
    const depth = MOTION_SCRATCH.depth;
    depth[0] = hand.wristDepth;
    filters.depth.filter(depth, timestamp, minCutoff * 0.6, tuning.beta * 0.5);
    const orientation = MOTION_SCRATCH.orientation;
    orientation.set(hand.direction, 0);
    orientation.set(hand.across, 3);
    filters.orientation.filter(orientation, timestamp, minCutoff + 0.4 * calm, tuning.beta * 0.6);
    const smoothed: HandPose = {
      handedness: hand.handedness,
      userHand: hand.userHand,
      wristX: wrist[0],
      wristY: wrist[1],
      wristDepth: depth[0],
      faceX: face[0],
      faceY: face[1],
      direction: normalize3([orientation[0], orientation[1], orientation[2]]),
      across: normalize3([orientation[3], orientation[4], orientation[5]]),
      // Already filtered per joint in measureFingers.
      fingers: hand.fingers,
      gesture: hand.gesture,
      gestureConfidence: hand.gestureConfidence,
      landmarks: hand.landmarks
    };
    this.smoothedHands[hand.handedness] = smoothed;
    return smoothed;
  }

  /**
   * Joint angles and gesture of a hand that now has its avatar side. The side
   * matters: it fixes which way the palm faces in the measured geometry.
   */
  private measureFingers(hand: HandPose, timestamp: number): void {
    const state = this.handSides[hand.handedness];
    const landmarks = hand.landmarks;
    if (landmarks && measureHand(landmarks, this.mirrorHandTracking ? 1 : -1, hand.handedness, state.scratch, state.features) && state.scratch.every(Number.isFinite)) {
      // Measured into scratch first: a non-finite angle would stick in the filter for good.
      state.fingers.set(state.scratch);
      clampArticulation(state.fingers);
      // One Euro: still fingers are held steady, quick ones follow with
      // little lag. Low light makes landmarks noisier, so smooth a bit more.
      const smoothing = clamp(this.fingerSmoothing + (this.lowLightMode ? 0.15 : 0), 0, 1);
      state.filter.filter(state.fingers, timestamp, 6 - smoothing * 4.8, 0.8 - smoothing * 0.5);
      state.classifier.update(state.features);
    }
    hand.fingers = state.fingers;
    hand.gesture = state.classifier.gesture;
    hand.gestureConfidence = state.classifier.confidence;
  }

  /**
   * Gives each detection its avatar side. Sides follow continuity first: a
   * hand keeps the side whose last position (moved on by its velocity) it is
   * nearest to, so crossed arms stay crossed instead of trading sides at the
   * midline. MediaPipe's handedness label weighs in when it tells the two
   * hands apart (it often names both the same, with palms vs backs or near
   * the face), and a side with no recent hand expects it on its own side of
   * the face, which is how both hands start out.
   */
  private assignHandSides(hands: HandPose[], timestamp: number): void {
    const labelsDiffer = hands.length === 2 && hands[0].handedness !== hands[1].handedness;
    if (hands.length === 2) this.labelTrust = clamp(this.labelTrust + (labelsDiffer ? 0.2 : -0.2), -1, 1);
    const useLabel = hands.length === 1 ? this.labelTrust >= 0 : labelsDiffer;
    const cost = (index: number, side: HandPose['handedness']): number => {
      const hand = hands[index];
      const track = this.handTracks[side];
      const age = timestamp - track.time;
      const tracked = age <= TRACK_MEMORY_MS;
      let value: number;
      if (tracked) {
        const ahead = Math.min(age, 160) / 1000;
        value = Math.min(TRACK_MAX_DISTANCE, Math.hypot(hand.faceX - (track.x + track.vx * ahead), hand.faceY - (track.y + track.vy * ahead)));
        // A side not seen for a detection or two (its hand hidden behind the other
        // one) is a weaker match than one followed up to the last detection.
        value += Math.min(TRACK_STALE_MAX, Math.max(0, age - 70) / 100 * TRACK_STALE_COST);
      } else {
        const outward = side === 'left' ? hand.faceX : -hand.faceX;
        value = FRESH_TRACK_COST + Math.max(0, 0.6 - outward) * 0.8;
      }
      // With two hands the label only helps when it tells them apart.
      if (useLabel && hand.handedness !== side) value += (tracked ? TRACKED_LABEL_WEIGHT : LABEL_WEIGHT) * this.labelScores[index];
      return value;
    };
    if (hands.length === 2) {
      const swap = cost(0, 'right') + cost(1, 'left') < cost(0, 'left') + cost(1, 'right');
      hands[0].handedness = swap ? 'right' : 'left';
      hands[1].handedness = swap ? 'left' : 'right';
    } else if (hands.length === 1) {
      hands[0].handedness = cost(0, 'right') < cost(0, 'left') ? 'right' : 'left';
    }
    for (const hand of hands) {
      hand.userHand = this.mirrorHandTracking ? hand.handedness : hand.handedness === 'left' ? 'right' : 'left';
      const track = this.handTracks[hand.handedness];
      const elapsed = (timestamp - track.time) / 1000;
      if (elapsed > 0 && elapsed < 0.3) {
        track.vx += (clamp((hand.faceX - track.x) / elapsed, -25, 25) - track.vx) * 0.5;
        track.vy += (clamp((hand.faceY - track.y) / elapsed, -25, 25) - track.vy) * 0.5;
      } else {
        track.vx = 0;
        track.vy = 0;
      }
      track.x = hand.faceX;
      track.y = hand.faceY;
      track.time = timestamp;
    }
  }

  /** The face mesh's bounding box, for judging new hands (see judgeHand). */
  private rememberFaceRegion(points: readonly NormalizedLandmark[], timestamp: number): void {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let index = 0; index < points.length; index++) {
      const { x, y } = points[index];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (!Number.isFinite(minX + minY + maxX + maxY) || !(this.faceScale > 0)) return;
    const region = this.faceRegion;
    region.minX = minX; region.minY = minY; region.maxX = maxX; region.maxY = maxY;
    region.scale = this.faceScale;
    this.faceRegionTime = timestamp;
  }

  private resetHandSide(side: HandPose['handedness']): void {
    this.handAcquisition[side].reset();
    const state = this.handSides[side];
    state.filter.reset();
    state.classifier.reset();
    const motion = this.handMotion[side];
    motion.face.reset();
    motion.wrist.reset();
    motion.depth.reset();
    motion.orientation.reset();
  }

  private handleMissingFace(timestamp: number): TrackingData {
    const holdDuration = this.lowLightMode ? 950 : this.highLightMode ? 550 : 350;
    if (timestamp - this.lastFaceSeen >= holdDuration) { this.blendshapes = {}; this.tongueDetector?.reset(); this.cheekDetector.reset(); }
    // Keep the filter clock running while detection is briefly interrupted. If
    // it went stale for more than 500 ms, smoothTracking would reset directly
    // to neutral instead of easing back once the hold interval expires.
    if (timestamp - this.lastFaceSeen < holdDuration) return this.smoothTracking(this.filteredTracking, timestamp);
    return this.smoothTracking(neutralTracking, timestamp);
  }

  private measureCenterLuminance(): number {
    const context = this.lightMeterContext;
    if (!context) return 0.3;
    context.drawImage(this.video, 0, 0, this.lightMeterCanvas.width, this.lightMeterCanvas.height);
    const pixels = context.getImageData(4, 2, 24, 20).data;
    let luminance = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      luminance += pixels[index] * 0.2126 + pixels[index + 1] * 0.7152 + pixels[index + 2] * 0.0722;
    }
    return luminance / (pixels.length / 4) / 255;
  }

  private faceConfidenceOptions(): Pick<Parameters<FaceLandmarker['setOptions']>[0], 'minFaceDetectionConfidence' | 'minFacePresenceConfidence' | 'minTrackingConfidence'> {
    if (this.lowLightMode) return { minFaceDetectionConfidence: 0.28, minFacePresenceConfidence: 0.34, minTrackingConfidence: 0.38 };
    if (this.highLightMode) return { minFaceDetectionConfidence: 0.38, minFacePresenceConfidence: 0.44, minTrackingConfidence: 0.5 };
    return { minFaceDetectionConfidence: 0.45, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.58 };
  }

  private handDetectorOptions(): HandDetectorOptions { return handDetectorOptions(this.lowLightMode, this.highLightMode); }

  /** Sends the light mode's hand thresholds wherever hands are detected. */
  private updateHandConfidenceOptions(): void {
    const options = this.handDetectorOptions();
    if (this.detectionWorkerState === 'ready') this.postToDetectionWorker({ type: 'handOptions', options });
    if (this.handWorkerState === 'ready') this.postToHandWorker({ type: 'options', options });
    void this.handLandmarker?.setOptions(options).catch((error) => console.warn('Could not update hand confidence options.', error));
  }

  private updateFaceConfidenceOptions(): void {
    if (this.detectionWorkerState === 'ready') this.postToDetectionWorker({ type: 'faceOptions', options: this.faceConfidenceOptions() });
    const landmarker = this.landmarker;
    if (!landmarker) return;
    const revision = ++this.faceOptionsRevision;
    this.faceOptionsUpdating = true;
    void landmarker.setOptions(this.faceConfidenceOptions())
      .catch((error) => console.warn('Could not update face confidence options.', error))
      .finally(() => {
        if (revision === this.faceOptionsRevision) this.faceOptionsUpdating = false;
      });
  }

  /**
   * The tracking at render time `now`: the last filtered detection carried on
   * by its velocity for up to one detection interval (see MotionPredictor).
   * Returns the same object every call.
   */
  predict(now: number): TrackingData {
    return samplePrediction(this.predictor, now, this.predictorScratch, this.predicted);
  }

  /** Feeds a filtered detection to the predictor. */
  private remember(filtered: TrackingData, timestamp: number): TrackingData {
    const values = this.predictorScratch;
    for (let index = 0; index < TRACKING_KEYS.length; index++) values[index] = filtered[TRACKING_KEYS[index]];
    this.predictor.push(values, timestamp);
    return filtered;
  }

  private smoothTracking(input: TrackingData, timestamp: number): TrackingData {
    if (!Number.isFinite(this.lastFilterTimestamp) || timestamp - this.lastFilterTimestamp > 500) {
      const start = { ...input };
      for (const key of TRACKING_KEYS) if (!Number.isFinite(start[key])) start[key] = neutralTracking[key];
      this.filteredTracking = start;
      this.previousTracking = { ...start };
      this.trackingVelocity = { ...neutralTracking };
      this.lastFilterTimestamp = timestamp;
      return this.remember({ ...this.filteredTracking }, timestamp);
    }
    const delta = clamp((timestamp - this.lastFilterTimestamp) / 1000, 1 / 240, 0.2);
    this.lastFilterTimestamp = timestamp;
    const lightPenalty = this.lowLightMode ? 0.24 : this.highLightMode ? 0.14 : 0;
    const stability = clamp(this.trackingStability + lightPenalty, 0, 1);
    this.poseHistory.push({ ...input });
    if (this.poseHistory.length > 3) this.poseHistory.shift();
    const source = { ...input };
    if ((this.lowLightMode || this.highLightMode) && this.poseHistory.length === 3) {
      for (const key of ['headYaw', 'headPitch', 'headRoll', 'headX', 'headY', 'headZ', 'eyeLookX', 'eyeLookY'] as const) {
        source[key] = median3(this.poseHistory[0][key], this.poseHistory[1][key], this.poseHistory[2][key]);
      }
    }
    for (const key of Object.keys(source) as (keyof TrackingData)[]) {
      // A non-finite reading would stay in the filter (and the avatar) for good: hold the last value.
      if (!Number.isFinite(source[key])) source[key] = this.filteredTracking[key];
      const maximumStep = trackingStepLimit(key, delta, this.lowLightMode, this.highLightMode);
      const target = this.filteredTracking[key] + clamp(source[key] - this.filteredTracking[key], -maximumStep, maximumStep);
      const derivative = (target - this.previousTracking[key]) / delta;
      const derivativeAlpha = lowPassAlpha(delta, 1.25);
      this.trackingVelocity[key] += (derivative - this.trackingVelocity[key]) * derivativeAlpha;
      const tuning = filterTuning(key, stability);
      const cutoff = tuning.minCutoff + tuning.beta * Math.abs(this.trackingVelocity[key]);
      this.filteredTracking[key] += (target - this.filteredTracking[key]) * lowPassAlpha(delta, cutoff);
      this.previousTracking[key] = target;
    }
    return this.remember({ ...this.filteredTracking }, timestamp);
  }

  private resetTrackingFilter(): void {
    this.filteredTracking = { ...neutralTracking };
    this.previousTracking = { ...neutralTracking };
    this.trackingVelocity = { ...neutralTracking };
    this.lastFilterTimestamp = -Infinity;
    this.lastFaceSeen = -Infinity;
    this.poseHistory = [];
    this.predictor.reset();
  }

  stop(): void {
    this.frameWatchGeneration++;
    this.videoFrameTime = -Infinity;
    if (this.ownsStream) this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    // An external stream keeps playing after stop(); detach it so update() stops tracking it.
    this.video.srcObject = null;
  }
}

function distance(a: Point, b: Point): number { return Math.hypot(a.x - b.x, a.y - b.y); }
/** Whether every number of a hand pose is finite: one NaN would stick in the filters and the avatar's arm for good. */
function finitePose(pose: HandPose): boolean {
  return Number.isFinite(pose.wristX + pose.wristY + pose.wristDepth + pose.faceX + pose.faceY)
    && Number.isFinite(pose.direction[0] + pose.direction[1] + pose.direction[2] + pose.across[0] + pose.across[1] + pose.across[2]);
}
const EMPTY_FINGERS: HandArticulation = new Float32Array(ARTICULATION_SIZE);
const MOTION_SCRATCH = { face: new Float32Array(2), wrist: new Float32Array(2), depth: new Float32Array(1), orientation: new Float32Array(6) };
/**
 * When a detection run at `now` makes the next one due: one interval on from
 * when this one was due, so the average rate holds when frames come late,
 * but never sooner than half an interval away, so a stall is not caught up
 * with a burst.
 */
function nextDue(due: number, now: number, interval: number): number {
  return Math.max(due + interval, now + interval * 0.5);
}
function normalize3(vector: Vec3): Vec3 {
  const length = Math.hypot(...vector);
  return length < 1e-9 ? [0, 1, 0] : [vector[0] / length, vector[1] / length, vector[2] / length];
}
function rawYawEstimate(noseOffset: Point, eyeAxis: Point, eyeDistance: number): number {
  return -(noseOffset.x * eyeAxis.x + noseOffset.y * eyeAxis.y) / eyeDistance * 1.3;
}
function clamp(value: number, min: number, max: number): number { return Math.min(max, Math.max(min, value)); }
function softDeadzone(value: number, threshold: number): number {
  const magnitude = Math.abs(value);
  return magnitude <= threshold ? 0 : Math.sign(value) * (magnitude - threshold);
}
function lowPassAlpha(delta: number, cutoff: number): number {
  const timeConstant = 1 / (2 * Math.PI * Math.max(0.01, cutoff));
  return 1 / (1 + timeConstant / delta);
}
function median3(a: number, b: number, c: number): number {
  return a + b + c - Math.min(a, b, c) - Math.max(a, b, c);
}
function trackingStepLimit(key: keyof TrackingData, delta: number, lowLight: boolean, highLight: boolean): number {
  const lightScale = lowLight ? 0.52 : highLight ? 0.68 : 1;
  if (key === 'headYaw' || key === 'headPitch' || key === 'headRoll' || key === 'headX' || key === 'headY' || key === 'headZ') return (0.018 + delta * 2.8) * lightScale;
  if (key === 'eyeLookX' || key === 'eyeLookY') return (0.03 + delta * 4.2) * lightScale;
  if (key === 'mouthOpen') return 0.55;
  if (key === 'blinkLeft' || key === 'blinkRight') return 1;
  return 0.35;
}
function filterTuning(key: keyof TrackingData, stability: number): { minCutoff: number; beta: number } {
  if (key === 'blinkLeft' || key === 'blinkRight') return { minCutoff: 4.5 - stability * 1.5, beta: 1.2 - stability * 0.35 };
  if (key === 'mouthOpen') return { minCutoff: 3.2 - stability * 1.25, beta: 0.9 - stability * 0.3 };
  if (key === 'happy' || key === 'angry' || key === 'surprised') return { minCutoff: 2.4 - stability, beta: 0.7 - stability * 0.25 };
  if (key === 'eyeLookX' || key === 'eyeLookY') return { minCutoff: 2.1 - stability * 1.2, beta: 0.65 - stability * 0.28 };
  return { minCutoff: 2.6 - stability * 1.55, beta: 0.8 - stability * 0.32 };
}
