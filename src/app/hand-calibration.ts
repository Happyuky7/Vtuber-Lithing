/**
 * Hand calibration (experimental): where this user's wrists sit, seen by this
 * camera, while holding a reference pose (both hands up beside the face at
 * chin height, open palms towards the camera, elbows down).
 *
 * The hand mapping (applyHands in avatar-controller.ts) reads each wrist
 * relative to the eyes in eye-widths (HandPose.faceX / faceY) and a depth from
 * the palm's apparent size (wristDepth). Those units already cancel the
 * distance to the camera, but not the user's proportions (long arms, broad
 * shoulders, big hands against a small face), how high the camera is, or the
 * lens. The calibration maps the captured pose onto REFERENCE, where the
 * default mapping expects a typical user in that pose, and scales movement
 * around it by the user's reach:
 *
 *   centre = (left.x + right.x) / 2        (the pose's midline, off the face)
 *   half   = (left.x - right.x) / 2        (half the span between the wrists)
 *   scale  = clamp(REFERENCE.x / half, SCALE_MIN, SCALE_MAX)
 *   x' = (x - centre) * scale
 *   y' = REFERENCE.y + (y - poseY) * scale            (poseY: mean of both wrists)
 *   d' = clamp(d + REFERENCE.depth - poseDepth, -0.55, 1.25)
 *
 * The same rule runs for both tracking engines: it rewrites the HandPose
 * numbers before applyHands (and the held props) read them; the trackers and
 * the tracking debug view keep the raw values. No calibration (null) passes the
 * hands through untouched.
 *
 * Mirror left and right (mirrorHandTracking) swaps which wrist is the avatar's
 * left and flips the sign of faceX, so a calibration remembers the setting it
 * was captured with (`mirrored`) and is turned into the other convention when
 * the setting changes (calibrationForMirror): same pose, same fit. One saved
 * before 1.2.0 has no `mirrored` and counts as taken with the setting in use
 * (main.ts stamps it with the old value when the setting is toggled).
 *
 * The REFERENCE numbers are estimates of a typical adult at a desk webcam; the
 * raw captured wrists are stored (not the fit), so tuning them later applies to
 * calibrations already taken.
 */
import type { HandPose } from './face-tracker';

/** One wrist of the captured pose, in HandPose units (faceX / faceY in eye-widths, wristDepth). */
export interface HandCalibrationPoint { x: number; y: number; depth: number }

/** Both wrists in the reference pose, by avatar side (HandPose.handedness), as the tracker reported them. */
export interface HandCalibration {
  left: HandCalibrationPoint;
  right: HandCalibrationPoint;
  capturedAt: number;
  /** Mirror left and right when it was captured; absent (older calibrations): the setting it is used with. */
  mirrored?: boolean;
}

/** Where the default mapping expects a typical user's wrists in the reference pose (x: either side's distance from the midline). */
export const HAND_REFERENCE = { x: 2.6, y: 2.8, depth: -0.15 } as const;
/** Bounds of the reach scale, so a capture gone wrong cannot make the arms jump or freeze. */
const SCALE_MIN = 0.6;
const SCALE_MAX = 1.7;
/** Bounds of the pose's midline and of the depth correction. */
const MAX_CENTRE = 1.5;
const MAX_DEPTH_SHIFT = 0.6;
/** The smallest half span (eye-widths) a pose needs: closer wrists are crossed or not in the pose. */
const MIN_HALF_SPAN = 1;
/** Samples each wrist needs during the capture, and how much it may wander (eye-widths, interquartile range). */
const CAPTURE_MIN_SAMPLES = 6;
const CAPTURE_MAX_SPREAD = 0.9;

/** The mapping derived from a calibration (see the module comment). */
export interface HandCalibrationFit { centre: number; poseY: number; scale: number; depthShift: number }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function handCalibrationFit(calibration: HandCalibration): HandCalibrationFit {
  const { left, right } = calibration;
  const half = Math.max(MIN_HALF_SPAN, (left.x - right.x) / 2);
  return {
    centre: clamp((left.x + right.x) / 2, -MAX_CENTRE, MAX_CENTRE),
    poseY: (left.y + right.y) / 2,
    scale: clamp(HAND_REFERENCE.x / half, SCALE_MIN, SCALE_MAX),
    depthShift: clamp(HAND_REFERENCE.depth - (left.depth + right.depth) / 2, -MAX_DEPTH_SHIFT, MAX_DEPTH_SHIFT)
  };
}

/**
 * The calibration as the tracker reports hands with Mirror left and right set to `mirrored`.
 * The other setting swaps the sides and flips x: each wrist becomes the other side's, at -x.
 */
export function calibrationForMirror(calibration: HandCalibration, mirrored: boolean): HandCalibration {
  if (calibration.mirrored === undefined || calibration.mirrored === mirrored) return calibration;
  const { left, right } = calibration;
  return { left: { x: -right.x, y: right.y, depth: right.depth }, right: { x: -left.x, y: left.y, depth: left.depth }, capturedAt: calibration.capturedAt, mirrored };
}

/** An older calibration (no `mirrored`) about to see the mirror setting change: stamped with the setting it was used with. */
export function stampHandCalibrationMirror(calibration: HandCalibration | null, mirroredBefore: boolean): HandCalibration | null {
  return calibration && calibration.mirrored === undefined ? { ...calibration, mirrored: mirroredBefore } : calibration;
}

/** One hand's position numbers through the fit (out may be `hand` itself). */
export function calibrateHandPosition(hand: Pick<HandPose, 'faceX' | 'faceY' | 'wristDepth'>, fit: HandCalibrationFit, out: { faceX: number; faceY: number; wristDepth: number }): void {
  const { faceX, faceY, wristDepth } = hand;
  out.faceX = (faceX - fit.centre) * fit.scale;
  out.faceY = HAND_REFERENCE.y + (faceY - fit.poseY) * fit.scale;
  out.wristDepth = clamp(wristDepth + fit.depthShift, -0.55, 1.25);
}

/**
 * The hands with the calibration applied, for applyHands and the props. Remembers
 * the last answer: the trackers hand out the same array until a new detection,
 * so most frames allocate nothing. Without a calibration the input comes back as is.
 */
export class HandCalibrator {
  private fit?: HandCalibrationFit;
  private source?: HandCalibration | null;
  private sourceMirrored?: boolean;
  private lastInput?: readonly HandPose[];
  private lastOutput: readonly HandPose[] = [];

  /** `mirrored`: the Mirror left and right setting the hands come with. */
  apply(hands: readonly HandPose[], calibration: HandCalibration | null, mirrored = true): readonly HandPose[] {
    if (!calibration) return hands;
    if (calibration !== this.source || mirrored !== this.sourceMirrored) {
      this.source = calibration;
      this.sourceMirrored = mirrored;
      this.fit = handCalibrationFit(calibrationForMirror(calibration, mirrored));
      this.lastInput = undefined;
    }
    if (hands === this.lastInput) return this.lastOutput;
    const fit = this.fit!;
    this.lastInput = hands;
    this.lastOutput = hands.map((hand) => {
      const copy = { ...hand };
      calibrateHandPosition(hand, fit, copy);
      return copy;
    });
    return this.lastOutput;
  }
}

/** A stored calibration checked field by field (an imported file can hold anything); undefined when unusable. */
export function normalizeHandCalibration(value: unknown): HandCalibration | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const point = (raw: unknown): HandCalibrationPoint | undefined => {
    if (!raw || typeof raw !== 'object') return undefined;
    const { x, y, depth } = raw as Record<string, unknown>;
    if (!finite(x) || !finite(y) || !finite(depth) || Math.abs(x) > 20 || Math.abs(y) > 20 || Math.abs(depth) > 2) return undefined;
    return { x, y, depth };
  };
  const left = point(record.left);
  const right = point(record.right);
  // The left wrist sits towards +x: a pair the other way round (or crossed) is no pose.
  if (!left || !right || (left.x - right.x) / 2 < MIN_HALF_SPAN) return undefined;
  const calibration: HandCalibration = { left, right, capturedAt: finite(record.capturedAt) ? record.capturedAt : 0 };
  if (typeof record.mirrored === 'boolean') calibration.mirrored = record.mirrored;
  return calibration;
}

/** The middle value, so a twitch or a misdetected frame does not shift the pose. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The spread of the middle half of the values (robust to a few outliers). */
function interquartile(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length * 0.75)] - sorted[Math.floor(sorted.length * 0.25)];
}

export type HandCaptureIssue = 'few' | 'still' | 'apart';

/** Collects both wrists while the reference pose is held. */
export class HandCalibrationCapture {
  private samples = { left: { x: [] as number[], y: [] as number[], depth: [] as number[] }, right: { x: [] as number[], y: [] as number[], depth: [] as number[] } };

  add(side: 'left' | 'right', x: number, y: number, depth: number): void {
    if (!finite(x) || !finite(y) || !finite(depth)) return;
    const store = this.samples[side];
    store.x.push(x);
    store.y.push(y);
    store.depth.push(depth);
  }

  count(side: 'left' | 'right'): number { return this.samples[side].x.length; }

  clear(): void {
    for (const side of ['left', 'right'] as const) this.samples[side] = { x: [], y: [], depth: [] };
  }

  /**
   * What is wrong with the capture: a hand seen too little ('few'), a hand that
   * moved during it ('still'), or wrists not on their own sides ('apart').
   */
  issue(): HandCaptureIssue | undefined {
    if (this.count('left') < CAPTURE_MIN_SAMPLES || this.count('right') < CAPTURE_MIN_SAMPLES) return 'few';
    for (const side of ['left', 'right'] as const) {
      const store = this.samples[side];
      if (interquartile(store.x) > CAPTURE_MAX_SPREAD || interquartile(store.y) > CAPTURE_MAX_SPREAD) return 'still';
    }
    if ((median(this.samples.left.x) - median(this.samples.right.x)) / 2 < MIN_HALF_SPAN) return 'apart';
    return undefined;
  }

  result(now = Date.now()): HandCalibration | undefined {
    if (this.issue()) return undefined;
    const point = (side: 'left' | 'right'): HandCalibrationPoint => {
      const store = this.samples[side];
      return { x: median(store.x), y: median(store.y), depth: median(store.depth) };
    };
    return normalizeHandCalibration({ left: point('left'), right: point('right'), capturedAt: now });
  }
}
