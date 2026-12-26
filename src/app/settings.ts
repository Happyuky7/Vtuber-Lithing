import { mobilePerformancePatch, type MobilePerformancePreset } from '../android/mobile-presets';
import { isHandGesture, type HandGesture } from './hand-pose';
import type { HandTrackingQuality } from './face-tracker';
import { mappingFromLegacy, normalizeExpressionMapping, type ExpressionMappingSettings } from './expression-mapping';
import { normalizeCustomExpressions, type CustomExpressionDefinition } from './custom-expressions';
import { normalizePerfectSync, type PerfectSyncSettings } from './perfect-sync';
import { normalizeEyeCalibration, type EyeCalibration } from './eye-openness';
import { normalizeGazeCalibration, type GazeCalibration } from './gaze';
import { normalizeHandCalibration, type HandCalibration } from './hand-calibration';
import { defaultPropsSettings, normalizeProps, type PropsSettings } from '../extensions/props/model';
import { validCameraModes, type CameraModeSetting } from './camera-mode';
import { normalizeVrmAnimations, type VrmAnimationEntry } from './vrm-animation-list';
import { normalizeVrchatExpressionMappings, type VrchatExpressionMappings } from './vrchat-expressions';
import { defaultOutfits, normalizeOutfits, type OutfitSettings } from './outfit-sets';
import { defaultObsAvatarSettings, legacyObsAvatarSettings, normalizeObsAvatarSettings, OBS_STORAGE_KEY, type ObsAvatarSettings } from '../extensions/obs-websocket/avatar-settings';

/** A gesture the tracker recognises (not `none`). */
export type BindableGesture = Exclude<HandGesture, 'none'>;
/** Which of the user's own hands a gesture binding listens to. */
export type GestureHand = 'any' | 'left' | 'right' | 'both';
export const GESTURE_HANDS: readonly GestureHand[] = ['any', 'left', 'right', 'both'];

/**
 * A hand gesture that turns an expression on while held. `left` and `right`
 * are the user's own hands. With `both`, the left hand must hold `gesture`
 * and, at the same time, the right hand `rightGesture` (the same gesture when
 * it is left out).
 */
export interface GestureBinding {
  gesture: BindableGesture;
  hand: GestureHand;
  rightGesture?: BindableGesture;
}

export type BackgroundMode = 'transparent' | 'transparent-stream' | 'chroma';
export type VirtualCameraResolution = '640x360' | '1280x720' | '1920x1080';
export type Quality = 'low' | 'medium' | 'high';
export type PerformancePreset = 'streaming' | 'low' | 'balanced' | 'quality' | 'custom' | MobilePerformancePreset;
export type Locale = 'es' | 'en' | 'pt' | 'fr' | 'de' | 'it' | 'ru' | 'ja' | 'ko' | 'zh-CN';
export type TrackingDelegate = 'GPU' | 'CPU';
export type DetectionThreadSetting = 'auto' | 'main' | 'worker';
/** Which tracker reads the camera: the web one (MediaPipe in the WebView) or the native one (Beta, desktop app). */
export type TrackingEngineSetting = 'web' | 'native';

export interface AppSettings {
  cameraId: string;
  microphoneId: string;
  microphoneMouthEnabled: boolean;
  microphoneSensitivity: number;
  lowLightMode: boolean;
  highLightMode: boolean;
  handTracking: boolean;
  handTrackingFps: number;
  /** Camera size and smoothing of hand tracking (see HandTrackingQuality). */
  handTrackingQuality: HandTrackingQuality;
  /** Detect hands on a worker thread instead of with the face (off by default). */
  handTrackingWorker: boolean;
  /** Experimental: the avatar turns its head and body the same way as you (not as a mirror). */
  invertHeadTurn: boolean;
  /** Experimental: less lag on large head turns (tracking-filter.ts). */
  fastHeadTurns: boolean;
  /** Experimental: hold X, Y or Z while rotating with the mouse to lock that axis. */
  experimentalAxisLock: boolean;
  /** Experimental: hints about the light, the face's distance and the camera rate while tracking (camera-assistant.ts). */
  cameraAssistant: boolean;
  /** Where face and hands are detected: 'auto' picks the worker where the WebView supports it (see FaceTracker.setDetectionThread). */
  detectionThread: DetectionThreadSetting;
  /** Web (default) or native tracking (Beta; Windows/Linux app only, the web tracker elsewhere and for the phone camera). */
  trackingEngine: TrackingEngineSetting;
  /** With detection on the worker, move it back to the main thread while a busy GPU (a game) holds the worker up. */
  detectionWorkerFallback: boolean;
  /** Tracking → Camera mode, per camera label; a camera without an entry opens in Auto. */
  cameraModes: Record<string, CameraModeSetting>;
  /** Native engine: keep the webcam's frame rate in low light (exposure priority off / exposure cap); restored on stop. */
  keepCameraFrameRate: boolean;
  /** Carry the head, eyes and mouth on between detections and follow them with a spring (see MotionPredictor). */
  motionPrediction: boolean;
  handArmSensitivity: number;
  handMovementRange: number;
  handDepthSensitivity: number;
  armRestAngle: number;
  /** Drive every finger joint from the tracked hand. */
  handFingerTracking: boolean;
  /** 0-1: how much the finger angles are smoothed. */
  handFingerSmoothing: number;
  /** Blend the fingers towards a clean pose of a recognised gesture. */
  handGestureSnapping: boolean;
  handGestureSnapStrength: number;
  mirrorHandTracking: boolean;
  mirrorFaceTracking: boolean;
  glassesTrackingMode: boolean;
  /** Settings → Eye openness: 0..1 (0.5 default), how readily a lowered lid shows on the avatar (see eyeCurve). */
  eyeOpenness: number;
  /** Blink with both eyes, for people who never wink: both follow the more closed eye (eye-link.ts). */
  blinkTogether: boolean;
  /** VTube Studio profiles: the Live2D model (VTube Studio's model id) this profile belongs to; '' until one is linked. */
  vtubeStudioModelId: string;
  /** VRChat (OSC, Beta): send the face tracking to VRChat as VRCFaceTracking parameters. Belongs to this machine. */
  vrchatOscEnabled: boolean;
  /** Where VRChat listens: this PC or another one on the local network. */
  vrchatOscHost: string;
  vrchatOscPort: number;
  /** Experimental: the app's expressions to the worn VRChat avatar's own parameters, by VRChat avatar id (vrchat-expressions.ts). Empty sends nothing. Belongs to this machine. */
  vrchatExpressionMappings: VrchatExpressionMappings;
  /** The user's eyes open and closed, from Calibrate eyes; null adapts from defaults. Belongs to this machine (face, glasses, room). */
  eyeCalibration: EyeCalibration | null;
  /** Experimental: the user's raw gaze at the screen's centre and edges, from Calibrate pupils; null keeps the forward gaze baseline. Belongs to this machine. */
  gazeCalibration: GazeCalibration | null;
  /** Automatic pupils (experimental): the gaze range is learned while tracking (AutoGaze in gaze.ts) instead of the stored calibration. */
  gazeAuto: boolean;
  /** Experimental: both wrists in the reference pose, from Calibrate hands (hand-calibration.ts); null maps the hands as before. Belongs to this machine (user, camera). */
  handCalibration: HandCalibration | null;
  mouthOnlyMode: boolean;
  idleAnimation: boolean;
  performancePreset: PerformancePreset;
  adaptivePerformance: boolean;
  trackingDelegate: TrackingDelegate;
  locale: Locale;
  renderFpsLimit: number;
  trackingFrameSkip: number;
  faceTrackingFps: number;
  trackingStability: number;
  mouthSensitivity: number;
  mouthThreshold: number;
  mouthMax: number;
  mouthSmoothing: number;
  headSensitivity: number;
  bodyMovementRange: number;
  eyeSensitivity: number;
  /** Pre-29 mapping checkboxes. Read once to migrate into `expressionMapping`; kept so older builds can still open the profile. */
  expressionTracking: ExpressionTrackingSettings;
  /** Face tracking → expressions: visemes, eyes, emotions, targets and the neutral face. */
  expressionMapping: ExpressionMappingSettings;
  /** Perfect Sync: the avatar's own face-tracking shape keys driven directly (mode, per-shape tuning, tongue calibration). */
  perfectSync: PerfectSyncSettings;
  /** Expressions made in the Expression Studio for this avatar. */
  customExpressions: CustomExpressionDefinition[];
  expressionHotkeys: Record<string, string>;
  /** Expression name to the hand gesture (and hand) that turns it on while held. */
  expressionGestures: Record<string, GestureBinding>;
  activeExpressions: string[];
  avatarTransform: AvatarTransform;
  cameraFraming: CameraFraming;
  lighting: LightingSettings;
  backgroundMode: BackgroundMode;
  chromaColor: string;
  virtualCameraUseStreamBackground: boolean;
  virtualCameraBackgroundColor: string;
  virtualCameraBackgroundImage: string;
  virtualCameraResolution: VirtualCameraResolution;
  virtualCameraFps: 15 | 24 | 30 | 45 | 60 | 75 | 90 | 120;
  virtualCameraMirror: boolean;
  alwaysOnTop: boolean;
  springBones: boolean;
  /** Normal repair for faceted meshes; 'extended' also covers shape-key accessories (see normal-repair.ts). */
  shadingRepair: 'standard' | 'extended';
  quality: Quality;
  accessories: AccessoryDefinition[];
  /** Hand Props: the props made for this avatar and how the hand holds them (see extensions/props). */
  props: PropsSettings;
  /** VRM Animation clips imported for this avatar (see vrm-animations.ts). */
  vrmAnimations: VrmAnimationEntry[];
  /** Experimental: outfit sets, the parts of this avatar each one shows or hides (see outfit-sets.ts). */
  outfits: OutfitSettings;
  /** OBS WebSocket (experimental): this avatar's scene rules, scene hotkeys and Stream mode scenes. The connection is app-wide. */
  obsScenes: ObsAvatarSettings;
}

export type AccessoryKind = 'sword' | 'helmet' | 'marker' | 'external';
export type AccessoryAnchor = 'scene' | 'avatar' | 'head' | 'rightHand' | 'leftHand' | 'chest';

export interface AccessoryTransform {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
}

export interface AccessoryDefinition {
  id: string;
  name: string;
  kind: AccessoryKind;
  anchor: AccessoryAnchor;
  path?: string;
  transform: AccessoryTransform;
  visible?: boolean;
  /** Military helmet only: how far below the shell the chin strap closes, in helmet units. */
  strapLength?: number;
}

export interface AvatarTransform {
  positionX: number;
  positionY: number;
  positionZ: number;
  scale: number;
  rotationX: number;
  rotationY: number;
  rotationZ: number;
}

export interface CameraFraming {
  height: number;
  distance: number;
  fov: number;
}

export interface LightingSettings {
  mode?: 'type1' | 'type2' | 'type3' | 'type4' | 'type5' | 'type6';
  custom?: boolean;
  savedCustom?: Omit<LightingSettings, 'custom' | 'savedCustom'>;
  ambient: number;
  key: number;
  fill: number;
  rim: number;
  toonSoftness: number;
  darkClothesLift: number;
}

export interface ExpressionTrackingSettings {
  mouth: boolean;
  blink: boolean;
  happy: boolean;
  angry: boolean;
  surprised: boolean;
}

const key = 'vtuber-lite-settings';
const versionKey = 'vtuber-lite-settings-version';
const currentVersion = 38;
const mobileRuntime = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

export function usesLegacyLighting(lighting?: LightingSettings): boolean {
  if (!lighting) return true;
  const firstPreset = lighting.ambient === 1.05
    && lighting.key === 1.45
    && lighting.fill === 0.32
    && lighting.rim === 0.28
    && lighting.toonSoftness === 0.86
    && lighting.darkClothesLift === 0.1;
  const intermediatePreset = lighting.ambient === 0.5
    && lighting.key === 1.15
    && lighting.fill === 0.25
    && lighting.rim === 0.15
    && lighting.toonSoftness === 0.72
    && lighting.darkClothesLift === 0.18;
  const underlitPreset = lighting.ambient === 0.3
    && lighting.key === 0.95
    && lighting.fill === 0.15
    && lighting.rim === 0.1
    && lighting.toonSoftness === 0.72
    && lighting.darkClothesLift === 0.18;
  return firstPreset || intermediatePreset || underlitPreset;
}

export const defaultSettings: AppSettings = {
  cameraId: '',
  microphoneId: '',
  microphoneMouthEnabled: false,
  microphoneSensitivity: 1.4,
  lowLightMode: false,
  highLightMode: false,
  handTracking: false,
  handTrackingFps: 20,
  handTrackingQuality: 'balanced',
  handTrackingWorker: false,
  invertHeadTurn: false,
  fastHeadTurns: false,
  experimentalAxisLock: false,
  cameraAssistant: false,
  detectionThread: 'auto',
  trackingEngine: 'web',
  detectionWorkerFallback: true,
  cameraModes: {},
  keepCameraFrameRate: true,
  motionPrediction: true,
  handArmSensitivity: 1,
  handMovementRange: 1.35,
  handDepthSensitivity: 1,
  armRestAngle: 68,
  handFingerTracking: true,
  handFingerSmoothing: 0.5,
  handGestureSnapping: true,
  handGestureSnapStrength: 0.6,
  mirrorHandTracking: true,
  mirrorFaceTracking: true,
  glassesTrackingMode: false,
  eyeOpenness: 0.5,
  blinkTogether: false,
  vtubeStudioModelId: '',
  vrchatOscEnabled: false,
  vrchatOscHost: '127.0.0.1',
  vrchatOscPort: 9000,
  vrchatExpressionMappings: {},
  eyeCalibration: null,
  gazeCalibration: null,
  gazeAuto: false,
  handCalibration: null,
  mouthOnlyMode: false,
  idleAnimation: true,
  performancePreset: 'balanced',
  adaptivePerformance: true,
  trackingDelegate: 'GPU',
  locale: 'en',
  renderFpsLimit: 60,
  trackingFrameSkip: 2,
  faceTrackingFps: 30,
  trackingStability: 0.72,
  mouthSensitivity: 1,
  mouthThreshold: 0.08,
  mouthMax: 0.62,
  mouthSmoothing: 0.18,
  headSensitivity: 1.2,
  bodyMovementRange: 1.35,
  eyeSensitivity: 0.8,
  expressionTracking: {
    mouth: true,
    blink: true,
    happy: false,
    angry: false,
    surprised: false
  },
  expressionMapping: normalizeExpressionMapping(undefined),
  perfectSync: normalizePerfectSync(undefined),
  customExpressions: [],
  expressionHotkeys: {},
  expressionGestures: {},
  activeExpressions: [],
  avatarTransform: {
    positionX: 0,
    positionY: -0.08,
    positionZ: 0,
    scale: 1,
    rotationX: 0,
    rotationY: 0
    , rotationZ: 0
  },
  cameraFraming: {
    height: 1.3,
    distance: 2.55,
    fov: 30
  },
  lighting: {
    ambient: 0.85,
    key: 1.3,
    fill: 0.55,
    rim: 0.34,
    toonSoftness: 0.72,
    darkClothesLift: 0.18
  },
  backgroundMode: mobileRuntime ? 'chroma' : 'transparent-stream',
  chromaColor: '#00ff00',
  virtualCameraUseStreamBackground: true,
  virtualCameraBackgroundColor: '#505050',
  virtualCameraBackgroundImage: '',
  virtualCameraResolution: '640x360',
  virtualCameraFps: 60,
  virtualCameraMirror: true,
  alwaysOnTop: false,
  springBones: true,
  shadingRepair: 'standard',
  quality: 'medium'
  , accessories: []
  , props: structuredClone(defaultPropsSettings)
  , vrmAnimations: []
  , outfits: defaultOutfits()
  , obsScenes: defaultObsAvatarSettings()
};

export function loadSettings(): AppSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<AppSettings>;
    const version = Number(localStorage.getItem(versionKey) ?? 0);
    return normalizeSettings(stored, version, version < 38 ? legacyObsAvatarSettings(localStorage.getItem(OBS_STORAGE_KEY)) : undefined);
  } catch {
    return { ...defaultSettings };
  }
}

/**
 * Fills in defaults and migrates settings written by an older `version`. `legacyObs`: the OBS
 * scene setup 1.2.0-beta.1 kept app-wide, adopted by settings older than version 38 that have none.
 */
export function normalizeSettings(stored: Partial<AppSettings>, version: number, legacyObs?: ObsAvatarSettings): AppSettings {
  const merged = {
    ...defaultSettings,
    ...stored,
    renderFpsLimit: version < 18 && (stored.performancePreset ?? defaultSettings.performancePreset) === 'balanced' ? 60 : stored.renderFpsLimit ?? defaultSettings.renderFpsLimit,
    headSensitivity: version < 8 ? Math.max(stored.headSensitivity ?? defaultSettings.headSensitivity, 1.2) : stored.headSensitivity ?? defaultSettings.headSensitivity,
    idleAnimation: version < 20 ? defaultSettings.idleAnimation : stored.idleAnimation ?? defaultSettings.idleAnimation,
    trackingStability: version < 21 ? defaultSettings.trackingStability : stored.trackingStability ?? defaultSettings.trackingStability,
    faceTrackingFps: version < 22 && (stored.performancePreset ?? defaultSettings.performancePreset) === 'balanced' && (stored.faceTrackingFps ?? 20) <= 20 ? 30 : stored.faceTrackingFps ?? defaultSettings.faceTrackingFps,
    bodyMovementRange: version < 22 ? defaultSettings.bodyMovementRange : stored.bodyMovementRange ?? defaultSettings.bodyMovementRange,
    avatarTransform: {
      ...defaultSettings.avatarTransform,
      ...objectOr(stored.avatarTransform),
      rotationX: version < 14 ? defaultSettings.avatarTransform.rotationX : stored.avatarTransform?.rotationX ?? defaultSettings.avatarTransform.rotationX,
      rotationY: version < 5 ? 0 : stored.avatarTransform?.rotationY ?? defaultSettings.avatarTransform.rotationY,
      rotationZ: version < 9 ? 0 : stored.avatarTransform?.rotationZ ?? defaultSettings.avatarTransform.rotationZ
    },
    cameraFraming: { ...defaultSettings.cameraFraming, ...objectOr(stored.cameraFraming) },
    lighting: version < 6 || (version < 25 && usesLegacyLighting(stored.lighting))
      ? { ...defaultSettings.lighting }
      : { ...defaultSettings.lighting, ...objectOr(stored.lighting) },
    // The first 1.0.0 APK forced hands on with the quality preset, which stalls phones.
    handTracking: version < 27 && stored.performancePreset === 'mobile-quality' ? false : stored.handTracking ?? defaultSettings.handTracking,
    backgroundMode: version < 26 ? defaultSettings.backgroundMode : stored.backgroundMode ?? defaultSettings.backgroundMode,
    chromaColor: version < 5 ? defaultSettings.chromaColor : stored.chromaColor ?? defaultSettings.chromaColor,
    virtualCameraResolution: version < 17 ? defaultSettings.virtualCameraResolution : stored.virtualCameraResolution ?? defaultSettings.virtualCameraResolution,
    virtualCameraFps: version < 18 ? defaultSettings.virtualCameraFps : stored.virtualCameraFps ?? defaultSettings.virtualCameraFps,
    virtualCameraMirror: version < 19 ? defaultSettings.virtualCameraMirror : stored.virtualCameraMirror ?? defaultSettings.virtualCameraMirror,
    expressionTracking: { ...defaultSettings.expressionTracking, ...objectOr(stored.expressionTracking) },
    // Version 29 replaced the mapping checkboxes; older profiles keep what they had (one camera mouth → Aa, emotions with no threshold).
    // Fresh settings get the full mapping (visemes on).
    expressionMapping: stored.expressionMapping && version >= 29
      ? normalizeExpressionMapping(stored.expressionMapping)
      : stored.expressionTracking ? mappingFromLegacy({ ...defaultSettings.expressionTracking, ...objectOr(stored.expressionTracking) }) : normalizeExpressionMapping(undefined),
    // Version 33 added Perfect Sync (and the cheek and tongue mapping rules, which
    // normalizeExpressionMapping fills in switched off). Every avatar starts on "VRM expressions".
    perfectSync: normalizePerfectSync(stored.perfectSync),
    customExpressions: normalizeCustomExpressions(stored.customExpressions),
    expressionHotkeys: { ...defaultSettings.expressionHotkeys, ...objectOr(stored.expressionHotkeys) },
    // Finger tracking and gestures arrived in version 28.
    handFingerTracking: version < 28 ? defaultSettings.handFingerTracking : stored.handFingerTracking ?? defaultSettings.handFingerTracking,
    handFingerSmoothing: version < 28 ? defaultSettings.handFingerSmoothing : clampSetting(stored.handFingerSmoothing, 0, 1, defaultSettings.handFingerSmoothing),
    handGestureSnapping: version < 28 ? defaultSettings.handGestureSnapping : stored.handGestureSnapping ?? defaultSettings.handGestureSnapping,
    handGestureSnapStrength: version < 28 ? defaultSettings.handGestureSnapStrength : clampSetting(stored.handGestureSnapStrength, 0, 1, defaultSettings.handGestureSnapStrength),
    // Version 30 made bindings per hand; older ones (a bare gesture) listen to either hand.
    expressionGestures: version < 28 ? {} : validGestureBindings(stored.expressionGestures),
    accessories: Array.isArray(stored.accessories) ? stored.accessories : [],
    // Hand Props arrived in version 31; normalizeProps fills in everything older profiles lack.
    props: normalizeProps(stored.props),
    vrmAnimations: normalizeVrmAnimations(stored.vrmAnimations),
    // Outfit sets (experimental) came in 1.2.0; older profiles have none and look as before.
    outfits: normalizeOutfits(stored.outfits),
    // Version 32 added the hand tracking quality.
    handTrackingQuality: isHandTrackingQuality(stored.handTrackingQuality) ? stored.handTrackingQuality : defaultSettings.handTrackingQuality,
    handTrackingWorker: stored.handTrackingWorker === true,
    // 1.2.0 experimental switches; older settings get them off.
    invertHeadTurn: stored.invertHeadTurn === true,
    fastHeadTurns: stored.fastHeadTurns === true,
    experimentalAxisLock: stored.experimentalAxisLock === true,
    cameraAssistant: stored.cameraAssistant === true,
    // Version 34 added motion prediction and the detection thread; older profiles get the defaults.
    detectionThread: stored.detectionThread === 'main' || stored.detectionThread === 'worker' ? stored.detectionThread : 'auto' as DetectionThreadSetting,
    motionPrediction: typeof stored.motionPrediction === 'boolean' ? stored.motionPrediction : defaultSettings.motionPrediction,
    detectionWorkerFallback: typeof stored.detectionWorkerFallback === 'boolean' ? stored.detectionWorkerFallback : defaultSettings.detectionWorkerFallback,
    // Version 35 added the tracking engine; older settings stay on the web tracker.
    trackingEngine: stored.trackingEngine === 'native' ? 'native' : 'web' as TrackingEngineSetting,
    // Version 36 added the camera modes (Auto for every camera) and "Keep frame rate" (on).
    cameraModes: validCameraModes(stored.cameraModes),
    keepCameraFrameRate: typeof stored.keepCameraFrameRate === 'boolean' ? stored.keepCameraFrameRate : defaultSettings.keepCameraFrameRate,
    // Version 36 added the eye openness curve and the eye calibration.
    eyeOpenness: clampSetting(stored.eyeOpenness, 0, 1, defaultSettings.eyeOpenness),
    blinkTogether: stored.blinkTogether === true,
    vtubeStudioModelId: typeof stored.vtubeStudioModelId === 'string' ? stored.vtubeStudioModelId : '',
    eyeCalibration: normalizeEyeCalibration(stored.eyeCalibration) ?? null,
    // The pupil calibration (experimental) came later; none stored keeps the forward gaze.
    gazeCalibration: normalizeGazeCalibration(stored.gazeCalibration) ?? null,
    gazeAuto: stored.gazeAuto === true,
    // The hand calibration (experimental) came in 1.2.0; none stored keeps the uncalibrated mapping.
    handCalibration: normalizeHandCalibration(stored.handCalibration) ?? null,
    // Version 37 added VRChat (OSC); off until switched on.
    vrchatOscEnabled: stored.vrchatOscEnabled === true,
    vrchatOscHost: typeof stored.vrchatOscHost === 'string' && stored.vrchatOscHost.trim() ? stored.vrchatOscHost.trim().slice(0, 64) : defaultSettings.vrchatOscHost,
    vrchatOscPort: Number.isInteger(stored.vrchatOscPort) && stored.vrchatOscPort! >= 1 && stored.vrchatOscPort! <= 65535 ? stored.vrchatOscPort! : defaultSettings.vrchatOscPort,
    // 1.2.0 (experimental): expressions to VRChat avatar parameters; none stored sends nothing.
    vrchatExpressionMappings: normalizeVrchatExpressionMappings(stored.vrchatExpressionMappings),
    // Version 38 made the OBS scene setup per avatar; older settings adopt the app-wide one of 1.2.0-beta.1.
    obsScenes: stored.obsScenes !== undefined ? normalizeObsAvatarSettings(stored.obsScenes) : version < 38 && legacyObs ? normalizeObsAvatarSettings(legacyObs) : defaultObsAvatarSettings()
  };
  repairTypes(merged);
  if (merged.lowLightMode && merged.highLightMode) merged.highLightMode = false;
  return merged;
}

export const LOCALES: readonly Locale[] = ['es', 'en', 'pt', 'fr', 'de', 'it', 'ru', 'ja', 'ko', 'zh-CN'];
export const PERFORMANCE_PRESETS: readonly PerformancePreset[] = ['streaming', 'low', 'balanced', 'quality', 'custom', 'mobile-battery', 'mobile-balanced', 'mobile-quality'];

/** Fields that take one of a few values; anything else (a hand edit, a damaged file) gets the default. */
const settingChoices: Partial<Record<keyof AppSettings, readonly unknown[]>> = {
  performancePreset: PERFORMANCE_PRESETS,
  trackingDelegate: ['GPU', 'CPU'],
  locale: LOCALES,
  backgroundMode: ['transparent', 'transparent-stream', 'chroma'],
  virtualCameraResolution: ['640x360', '1280x720', '1920x1080'],
  virtualCameraFps: [15, 24, 30, 45, 60, 75, 90, 120],
  shadingRepair: ['standard', 'extended'],
  quality: ['low', 'medium', 'high']
};

/**
 * The ranges of the sliders that are the only way to set these fields (ui.ts, vtube-studio-mode.ts;
 * the same since 1.0.0). Fields other code also sets (camera framing, avatar transform, frame rates,
 * lighting) are only checked to be numbers.
 */
const settingRanges: Partial<Record<keyof AppSettings, readonly [number, number]>> = {
  microphoneSensitivity: [0.5, 3],
  mouthSensitivity: [0.5, 2],
  mouthThreshold: [0, 0.4],
  mouthMax: [0.2, 1],
  mouthSmoothing: [0.05, 0.5],
  headSensitivity: [0.3, 5],
  bodyMovementRange: [0, 3],
  eyeSensitivity: [0, 2.5],
  faceTrackingFps: [5, 240],
  trackingStability: [0, 1],
  handTrackingFps: [4, 60],
  handArmSensitivity: [0.4, 1.8],
  handMovementRange: [0.5, 3],
  handDepthSensitivity: [0, 2],
  armRestAngle: [15, 88],
  renderFpsLimit: [0, Infinity],
  trackingFrameSkip: [0, Infinity]
};

const lightingModes = ['type1', 'type2', 'type3', 'type4', 'type5', 'type6'];

/**
 * Repairs values of the wrong type (settings edited by hand, a damaged or foreign file): a number
 * that is not a finite number, a switch that is not true/false, text that is not text or a choice
 * this version does not know gets the default; slider values are kept inside the slider's range.
 * Values of the right type and range are never changed.
 */
function repairTypes(settings: AppSettings): void {
  const target = settings as unknown as Record<string, unknown>;
  const defaults = defaultSettings as unknown as Record<string, unknown>;
  for (const [field, fallback] of Object.entries(defaults)) {
    const value = target[field];
    const choices = settingChoices[field as keyof AppSettings];
    if (choices) { if (!choices.includes(value)) target[field] = fallback; continue; }
    if (typeof fallback === 'number') {
      const range = settingRanges[field as keyof AppSettings];
      target[field] = range ? clampSetting(value, range[0], range[1], fallback) : finiteOr(value, fallback);
    }
    else if (typeof fallback === 'boolean' || typeof fallback === 'string') { if (typeof value !== typeof fallback) target[field] = fallback; }
  }
  settings.avatarTransform = repairNumbers(settings.avatarTransform, defaultSettings.avatarTransform);
  settings.cameraFraming = repairNumbers(settings.cameraFraming, defaultSettings.cameraFraming);
  settings.lighting = repairNumbers(settings.lighting, defaultSettings.lighting);
  if (settings.lighting.mode !== undefined && !lightingModes.includes(settings.lighting.mode)) delete settings.lighting.mode;
  if (settings.lighting.custom !== undefined && typeof settings.lighting.custom !== 'boolean') delete settings.lighting.custom;
  if (settings.lighting.savedCustom !== undefined) {
    if (!isPlainObject(settings.lighting.savedCustom)) delete settings.lighting.savedCustom;
    else settings.lighting.savedCustom = repairNumbers(settings.lighting.savedCustom, defaultSettings.lighting);
  }
  const tracking = settings.expressionTracking as unknown as Record<string, unknown>;
  for (const [field, fallback] of Object.entries(defaultSettings.expressionTracking)) if (typeof tracking[field] !== 'boolean') tracking[field] = fallback;
  settings.expressionHotkeys = stringEntries(settings.expressionHotkeys);
  settings.activeExpressions = Array.isArray(settings.activeExpressions) ? settings.activeExpressions.filter((name) => typeof name === 'string') : [];
}

/** A copy of `value` (kept as it is when not an object) whose numeric fields of `defaults` are finite numbers. */
function repairNumbers<T extends object>(value: T, defaults: Partial<Record<keyof T, unknown>>): T {
  if (!isPlainObject(value)) return { ...defaults } as T;
  const repaired = { ...value } as Record<string, unknown>;
  for (const [field, fallback] of Object.entries(defaults)) {
    if (typeof fallback === 'number' && field in repaired) repaired[field] = finiteOr(repaired[field], fallback);
  }
  return repaired as T;
}

function stringEntries(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => typeof entry === 'string')) as Record<string, string>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function isHandTrackingQuality(value: unknown): value is HandTrackingQuality {
  return value === 'performance' || value === 'balanced' || value === 'precise';
}

function clampSetting(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/**
 * Keeps only bindings to gestures and hands this version knows, so an
 * imported file cannot inject anything else. A bare gesture name (the format
 * before version 30) becomes an either-hand binding.
 */
export function validGestureBindings(value: unknown): Record<string, GestureBinding> {
  const bindings: Record<string, GestureBinding> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return bindings;
  for (const [expression, entry] of Object.entries(value)) {
    const binding = validGestureBinding(entry);
    if (expression && binding) bindings[expression] = binding;
  }
  return bindings;
}

function validGestureBinding(value: unknown): GestureBinding | undefined {
  if (isHandGesture(value)) return { gesture: value, hand: 'any' };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { gesture, hand, rightGesture } = value as Record<string, unknown>;
  if (!isHandGesture(gesture)) return undefined;
  const side = (GESTURE_HANDS as readonly unknown[]).includes(hand) ? hand as GestureHand : 'any';
  return side === 'both' && isHandGesture(rightGesture) && rightGesture !== gesture ? { gesture, hand: side, rightGesture } : { gesture, hand: side };
}

/** A portable copy of one avatar's settings, for moving them to another avatar or a newer model. */
export interface AvatarSettingsFile {
  app: 'Vtuber-Lithing';
  kind: 'avatar-settings';
  version: 1;
  settingsVersion: number;
  avatarName: string;
  exportedAt: string;
  /** True when the file also carries this PC's devices, performance and the app-wide settings. */
  complete?: boolean;
  settings: Partial<AppSettings>;
  applicationSettings?: Record<string, unknown>;
}

/**
 * The normal export leaves out the machine settings, which belong to this PC
 * rather than the avatar. A complete export keeps everything, app-wide
 * settings included, for moving a whole setup at once.
 */
export function avatarSettingsFile(avatarName: string, settings: AppSettings, complete = false, applicationSettings?: object): AvatarSettingsFile {
  const portable: Partial<AppSettings> = structuredClone(settings);
  if (!complete) for (const machineKey of Object.keys(machineSettings(settings)) as (keyof AppSettings)[]) delete portable[machineKey];
  const file: AvatarSettingsFile = { app: 'Vtuber-Lithing', kind: 'avatar-settings', version: 1, settingsVersion: currentVersion, avatarName, exportedAt: new Date().toISOString(), settings: portable };
  if (complete) {
    file.complete = true;
    if (applicationSettings) file.applicationSettings = structuredClone({ ...applicationSettings });
  }
  return file;
}

export interface ImportedSettings {
  settings: AppSettings;
  complete: boolean;
  applicationSettings?: Record<string, unknown>;
}

/**
 * Reads an exported settings file (or a saved profile JSON from the
 * avatar-profiles folder) and applies it over `current`. Unless the file is a
 * complete export, this PC's devices and performance choices are kept.
 * Throws when the file is not one of ours.
 */
export function settingsFromFile(text: string, current: AppSettings): ImportedSettings {
  const parsed = JSON.parse(text) as Partial<AvatarSettingsFile> & { settings?: unknown };
  const isExport = parsed.kind === 'avatar-settings';
  if (!parsed.settings || typeof parsed.settings !== 'object' || Array.isArray(parsed.settings) || (parsed.kind !== undefined && !isExport)) {
    throw new Error('Not a Vtuber-Lithing settings file.');
  }
  const complete = isExport && parsed.complete === true;
  const imported = { ...(parsed.settings as Partial<AppSettings>) };
  const version = isExport && typeof parsed.settingsVersion === 'number' ? Math.min(parsed.settingsVersion, currentVersion) : currentVersion;
  if (complete) {
    const applicationSettings = parsed.applicationSettings && typeof parsed.applicationSettings === 'object' && !Array.isArray(parsed.applicationSettings)
      ? parsed.applicationSettings
      : undefined;
    // Anything the complete file lacks falls back to what this PC has now.
    return { settings: normalizeSettings({ ...machineSettings(current), ...imported }, version), complete, applicationSettings };
  }
  for (const machineKey of Object.keys(machineSettings(current)) as (keyof AppSettings)[]) delete imported[machineKey];
  return { settings: normalizeSettings({ ...imported, ...machineSettings(current) }, version), complete };
}

export function saveSettings(settings: AppSettings): void {
  localStorage.setItem(key, JSON.stringify(settings));
  localStorage.setItem(versionKey, String(currentVersion));
}

/**
 * Settings that describe the machine rather than the avatar.
 *
 * Profiles store a full AppSettings snapshot, so loading one used to restore the
 * capture devices and performance tier captured when it was last saved, silently
 * undoing whatever had just been configured. These fields survive a profile
 * switch instead.
 */
export function machineSettings(settings: AppSettings): Partial<AppSettings> {
  return {
    cameraId: settings.cameraId,
    microphoneId: settings.microphoneId,
    locale: settings.locale,
    performancePreset: settings.performancePreset,
    adaptivePerformance: settings.adaptivePerformance,
    trackingDelegate: settings.trackingDelegate,
    renderFpsLimit: settings.renderFpsLimit,
    trackingFrameSkip: settings.trackingFrameSkip,
    faceTrackingFps: settings.faceTrackingFps,
    quality: settings.quality,
    springBones: settings.springBones,
    handTracking: settings.handTracking,
    handTrackingFps: settings.handTrackingFps,
    handTrackingQuality: settings.handTrackingQuality,
    detectionThread: settings.detectionThread,
    trackingEngine: settings.trackingEngine,
    detectionWorkerFallback: settings.detectionWorkerFallback,
    cameraModes: settings.cameraModes,
    keepCameraFrameRate: settings.keepCameraFrameRate,
    cameraAssistant: settings.cameraAssistant,
    motionPrediction: settings.motionPrediction,
    eyeOpenness: settings.eyeOpenness,
    eyeCalibration: settings.eyeCalibration,
    gazeCalibration: settings.gazeCalibration,
    handCalibration: settings.handCalibration
    , backgroundMode: settings.backgroundMode
    , chromaColor: settings.chromaColor
    , vrchatOscEnabled: settings.vrchatOscEnabled
    , vrchatOscHost: settings.vrchatOscHost
    , vrchatOscPort: settings.vrchatOscPort
    , vrchatExpressionMappings: settings.vrchatExpressionMappings
  };
}

export function performancePatch(preset: PerformancePreset): Partial<AppSettings> {
  switch (preset) {
    case 'streaming': return { performancePreset: preset, renderFpsLimit: 30, trackingFrameSkip: 1, faceTrackingFps: 20, quality: 'low', springBones: false, handTracking: false, handTrackingFps: 8, lowLightMode: false, highLightMode: false };
    case 'low': return { performancePreset: preset, renderFpsLimit: 30, trackingFrameSkip: 1, faceTrackingFps: 15, quality: 'low', springBones: false, handTracking: false, handTrackingFps: 6, lowLightMode: false, highLightMode: false };
    case 'quality': return { performancePreset: preset, renderFpsLimit: 60, trackingFrameSkip: 0, faceTrackingFps: 45, quality: 'high', springBones: true, handTrackingFps: 30 };
    case 'balanced': return { performancePreset: preset, renderFpsLimit: 60, trackingFrameSkip: 0, faceTrackingFps: 30, quality: 'medium', springBones: true, handTracking: false, handTrackingFps: 20 };
    case 'mobile-battery':
    case 'mobile-balanced':
    case 'mobile-quality': return mobilePerformancePatch(preset);
    default: return { performancePreset: 'custom' };
  }
}

/** `value` when it is an object; nothing (an empty object) for text, numbers or lists, which would spread into junk keys. */
function objectOr<T extends object>(value: T | undefined): T {
  return (isPlainObject(value) ? value : {}) as T;
}
