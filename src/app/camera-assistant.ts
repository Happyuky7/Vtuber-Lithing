/**
 * Camera assistant (experimental): the pure part. Reads a few numbers the
 * tracker already has (camera rate, detection time, face size from the
 * landmarks, and on the web engine a tiny copy of the camera picture), a few
 * times a second, and decides which one problem to point out, with what fix.
 *
 *   lowLight      the face (or the frame centre) is dark
 *   backlight     the background is much brighter than the face
 *   lowFps        the camera delivers few frames a second
 *   tooFar        the face is small in the picture
 *   slowDetection face detection itself takes long on this machine
 *
 * Each issue has its own enter / clear thresholds (hysteresis on the value)
 * and must hold for a while before it turns on or off (debouncing), so the
 * hint never flickers. Only the most important active issue is shown; a
 * dismissed one stays quiet for a while. The DOM side is camera-assistant-view.ts.
 *
 * All the numbers are estimates for a typical desk webcam; they live in
 * CAMERA_ASSISTANT_THRESHOLDS so they can be tuned in one place.
 */

export type CameraIssue = 'lowLight' | 'backlight' | 'lowFps' | 'tooFar' | 'slowDetection';

/** Most important first: darkness makes every other reading unreliable. */
export const CAMERA_ISSUE_PRIORITY: readonly CameraIssue[] = ['lowLight', 'backlight', 'lowFps', 'tooFar', 'slowDetection'];

export const CAMERA_ASSISTANT_THRESHOLDS = {
  /** How often the view takes a sample (ms). */
  sampleMs: 300,
  /** Nothing is judged this long after tracking starts: the camera's auto exposure settles first (ms). */
  warmupMs: 4000,
  /** A problem must last this long before it is shown, and be gone this long before the hint goes (ms). */
  enterMs: 3000,
  clearMs: 4000,
  /** An issue whose data has been missing this long (face lost, say) is dropped (ms). */
  staleMs: 6000,
  /** A dismissed issue stays quiet this long (ms). */
  snoozeMs: 15 * 60 * 1000,
  /** Mean luma (0..1, gamma-encoded) of the face box; below enter it is too dark, above clear it is fine. */
  lowLightEnter: 0.16,
  lowLightClear: 0.21,
  /** Backlight: background brighter than the face by this much, with a bright background and a not-bright face. */
  backlightDiffEnter: 0.22,
  backlightDiffClear: 0.14,
  backlightBackgroundMin: 0.5,
  backlightFaceMax: 0.45,
  /** Face box width as a share of the frame width. */
  faceWidthEnter: 0.1,
  faceWidthClear: 0.12,
  /** Delivered camera frames per second. */
  fpsEnter: 20,
  fpsClear: 24,
  /** A camera set below this rate is the cause itself (its mode). */
  fpsModeMax: 24,
  /** Below this face luma, a slow camera is blamed on the light (long exposures). */
  dimFpsLuma: 0.3,
  /** Width from which "lower the resolution" is the first thing to try. */
  highResolutionWidth: 1280,
  /** Face detection time (ms, smoothed). */
  detectionMsEnter: 45,
  detectionMsClear: 32,
  /** Smoothing of the detection time per sample (0..1, share of the new value). */
  detectionMsSmoothing: 0.3
} as const;

const T = CAMERA_ASSISTANT_THRESHOLDS;

/** What the view measured in one sample; undefined = this engine or moment has no such data. */
export interface CameraSample {
  time: number;
  /** Mean luma of the face box, or of the frame centre when no face is found (web engine only). */
  subjectLuma?: number;
  /** Mean luma outside the face box (web engine, face found). */
  backgroundLuma?: number;
  /** Face box width / frame width (web engine, face found). */
  faceWidth?: number;
  /** Frames the camera delivers per second (0 / undefined: not known yet). */
  cameraFps?: number;
  /** The rate the camera was set to. */
  cameraSetFps?: number;
  cameraWidth?: number;
  /** Duration of the last face detection (ms). */
  detectionMs?: number;
}

/** A calibration profile, as far as the assistant cares. */
export interface ProfileInfo { id: string; name: string; lowLightMode: boolean }

/** The settings the fixes depend on. */
export interface CameraContext {
  engine: 'web' | 'native';
  lowLightMode: boolean;
  keepCameraFrameRate: boolean;
  glasses: boolean;
  eyeCalibrated: boolean;
  /** A calibration profile for dim light the user could switch to (see findLowLightProfile). */
  lowLightProfile?: { id: string; name: string };
}

export type CameraFix =
  | 'light' | 'lowLightMode' | 'profile' | 'calibrateEyes'
  | 'backlight' | 'moveCloser'
  | 'cameraMode' | 'dimFps' | 'keepFrameRate' | 'resolution'
  | 'slow';

export type CameraAction =
  | { kind: 'lowLightMode' }
  | { kind: 'keepFrameRate' }
  | { kind: 'profile'; id: string; name: string };

export interface CameraAdvice {
  issue: CameraIssue;
  /** The number the title shows (FPS, ms), when it has one. */
  value?: number;
  /** What to change, most useful first. */
  fixes: CameraFix[];
  /** The one-click fix, when there is one. */
  action?: CameraAction;
  /** Values the fixes show ({fps}: the camera's set rate, {name}: the profile). */
  setFps?: number;
  profileName?: string;
}

/** Which checks an engine can run: the native engine has no picture or landmarks in the page. */
export function supportedIssues(engine: 'web' | 'native'): readonly CameraIssue[] {
  return engine === 'web' ? CAMERA_ISSUE_PRIORITY : ['lowFps', 'slowDetection'];
}

/**
 * Whether the sample shows the problem: true / false, or undefined when it
 * lacks the data. `active` picks the clear threshold instead of the enter one.
 */
export function issueCondition(issue: CameraIssue, sample: CameraSample, active: boolean, detectionMs?: number): boolean | undefined {
  switch (issue) {
    case 'lowLight':
      if (sample.subjectLuma === undefined) return undefined;
      return sample.subjectLuma < (active ? T.lowLightClear : T.lowLightEnter);
    case 'backlight': {
      if (sample.subjectLuma === undefined || sample.backgroundLuma === undefined) return undefined;
      const diff = sample.backgroundLuma - sample.subjectLuma;
      if (active) return diff > T.backlightDiffClear;
      return diff > T.backlightDiffEnter && sample.backgroundLuma >= T.backlightBackgroundMin && sample.subjectLuma <= T.backlightFaceMax;
    }
    case 'tooFar':
      if (sample.faceWidth === undefined || sample.faceWidth <= 0) return undefined;
      return sample.faceWidth < (active ? T.faceWidthClear : T.faceWidthEnter);
    case 'lowFps':
      if (!sample.cameraFps || sample.cameraFps <= 0) return undefined;
      return sample.cameraFps < (active ? T.fpsClear : T.fpsEnter);
    case 'slowDetection':
      if (detectionMs === undefined || detectionMs <= 0) return undefined;
      return detectionMs > (active ? T.detectionMsClear : T.detectionMsEnter);
  }
}

/** Matches profile names meant for the dark, in the app's languages. */
const NIGHT_NAME = /night|dark|dim|low.?light|noche|oscur|nocturn|nuit|sombre|nacht|dunkel|notte|buio|noite|escur|ноч|темн|夜|暗|밤|어두/i;

/**
 * A calibration profile to suggest in dim light: not the one in use, preferring
 * one saved with low light mode on and a "night" name, then either of the two.
 */
export function findLowLightProfile(profiles: readonly ProfileInfo[], activeId: string): { id: string; name: string } | undefined {
  const candidates = profiles.filter((profile) => profile.id !== activeId);
  const score = (profile: ProfileInfo) => (profile.lowLightMode ? 2 : 0) + (NIGHT_NAME.test(profile.name) ? 1 : 0);
  let best: ProfileInfo | undefined;
  for (const profile of candidates) if (score(profile) > 0 && (!best || score(profile) > score(best))) best = profile;
  return best && { id: best.id, name: best.name };
}

/** The fixes for an issue, given the last sample and the settings. */
export function adviceFor(issue: CameraIssue, sample: CameraSample, context: CameraContext, detectionMs?: number): CameraAdvice {
  switch (issue) {
    case 'lowLight': {
      const fixes: CameraFix[] = ['light'];
      let action: CameraAction | undefined;
      const profile = context.lowLightProfile;
      if (profile) { fixes.push('profile'); action = { kind: 'profile', id: profile.id, name: profile.name }; }
      if (!context.lowLightMode) { fixes.push('lowLightMode'); action ??= { kind: 'lowLightMode' }; }
      // Dim light and glasses shift the lids most (eye-openness.ts): the eye calibration fixes the blinks.
      if (context.glasses && !context.eyeCalibrated) fixes.push('calibrateEyes');
      return { issue, fixes, action, profileName: profile?.name };
    }
    case 'backlight':
      return { issue, fixes: ['backlight'] };
    case 'tooFar':
      return { issue, fixes: ['moveCloser'] };
    case 'slowDetection':
      return { issue, value: Math.round(detectionMs ?? sample.detectionMs ?? 0), fixes: ['slow'] };
    case 'lowFps': {
      const value = Math.round(sample.cameraFps ?? 0);
      const setFps = sample.cameraSetFps && sample.cameraSetFps > 0 ? Math.round(sample.cameraSetFps) : undefined;
      if (setFps !== undefined && setFps < T.fpsModeMax) return { issue, value, setFps, fixes: ['cameraMode'] };
      if (context.engine === 'web' && sample.subjectLuma !== undefined && sample.subjectLuma < T.dimFpsLuma) return { issue, value, fixes: ['dimFps', 'resolution'] };
      if (context.engine === 'native' && !context.keepCameraFrameRate) return { issue, value, fixes: ['keepFrameRate', 'resolution'], action: { kind: 'keepFrameRate' } };
      return { issue, value, fixes: ['resolution'] };
    }
  }
}

interface IssueState {
  active: boolean;
  /** Since when the condition has disagreed with `active` (NaN: it agrees). */
  pendingSince: number;
  /** Last time the condition was known. */
  lastKnown: number;
}

/** Debounces the issues and picks the one to show. */
export class CameraAssistant {
  private readonly states = new Map<CameraIssue, IssueState>();
  private readonly snoozedUntil = new Map<CameraIssue, number>();
  private startedAt = -Infinity;
  private detectionMs?: number;

  constructor() { this.reset(-Infinity); }

  /** Starts over (tracking started, engine changed); dismissals are kept. */
  reset(time: number): void {
    this.startedAt = time;
    this.detectionMs = undefined;
    for (const issue of CAMERA_ISSUE_PRIORITY) this.states.set(issue, { active: false, pendingSince: NaN, lastKnown: time });
  }

  /** Hides an issue for CAMERA_ASSISTANT_THRESHOLDS.snoozeMs. */
  dismiss(issue: CameraIssue, time: number): void { this.snoozedUntil.set(issue, time + T.snoozeMs); }

  isActive(issue: CameraIssue): boolean { return this.states.get(issue)!.active; }

  /** Takes one sample; returns what to show now (undefined: nothing). */
  update(sample: CameraSample, context: CameraContext): CameraAdvice | undefined {
    const time = sample.time;
    if (time - this.startedAt < T.warmupMs) return undefined;
    if (sample.detectionMs !== undefined && sample.detectionMs > 0) {
      this.detectionMs = this.detectionMs === undefined ? sample.detectionMs : this.detectionMs + (sample.detectionMs - this.detectionMs) * T.detectionMsSmoothing;
    }
    const supported = supportedIssues(context.engine);
    for (const issue of CAMERA_ISSUE_PRIORITY) {
      const state = this.states.get(issue)!;
      const condition = supported.includes(issue) ? issueCondition(issue, sample, state.active, this.detectionMs) : undefined;
      if (condition === undefined) {
        state.pendingSince = NaN;
        if (state.active && time - state.lastKnown >= T.staleMs) state.active = false;
        continue;
      }
      state.lastKnown = time;
      if (condition === state.active) { state.pendingSince = NaN; continue; }
      if (Number.isNaN(state.pendingSince)) state.pendingSince = time;
      if (time - state.pendingSince >= (state.active ? T.clearMs : T.enterMs)) {
        state.active = condition;
        state.pendingSince = NaN;
      }
    }
    for (const issue of CAMERA_ISSUE_PRIORITY) {
      if (!this.states.get(issue)!.active || (this.snoozedUntil.get(issue) ?? -Infinity) > time) continue;
      return adviceFor(issue, sample, context, this.detectionMs);
    }
    return undefined;
  }
}

/** A box in frame units (0..1). */
export interface FrameBox { minX: number; minY: number; maxX: number; maxY: number }

/** The landmarks' bounding box, or undefined with too few points. */
export function landmarkBox(points: readonly { x: number; y: number }[] | undefined): FrameBox | undefined {
  if (!points || points.length < 3) return undefined;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  if (!(maxX > minX && maxY > minY)) return undefined;
  return { minX, minY, maxX, maxY };
}

/**
 * Mean luma (0..1) inside and outside `box` of an RGBA picture `width` x
 * `height`. Without a box the inside is the middle half of the frame and the
 * outside is undefined. The face box is shrunk a little so hair and the
 * background at its edges do not count as face; the outside is only beside and
 * above the face (a window or lamp behind the head), not the body below it.
 */
export function measureLuma(pixels: ArrayLike<number>, width: number, height: number, box?: FrameBox): { subject?: number; background?: number } {
  const area = box
    ? (() => { const shrinkX = (box.maxX - box.minX) * 0.15, shrinkY = (box.maxY - box.minY) * 0.15; return { minX: box.minX + shrinkX, maxX: box.maxX - shrinkX, minY: box.minY + shrinkY, maxY: box.maxY - shrinkY }; })()
    : { minX: 0.25, maxX: 0.75, minY: 0.25, maxY: 0.75 };
  let inside = 0, insideCount = 0, outside = 0, outsideCount = 0;
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const index = (y * width + x) * 4;
      const luma = (pixels[index] * 0.2126 + pixels[index + 1] * 0.7152 + pixels[index + 2] * 0.0722) / 255;
      if (u >= area.minX && u <= area.maxX && v >= area.minY && v <= area.maxY) { inside += luma; insideCount++; }
      else if (box && v <= box.maxY && (u < box.minX || u > box.maxX || v < box.minY)) { outside += luma; outsideCount++; }
    }
  }
  return {
    subject: insideCount ? inside / insideCount : undefined,
    background: box && outsideCount ? outside / outsideCount : undefined
  };
}
