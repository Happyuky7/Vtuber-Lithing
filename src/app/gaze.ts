/**
 * The pupil (gaze) calibration: where this user's raw gaze sits looking at the
 * centre of the screen and at each of its edges.
 *
 * The tracker's raw gaze (raw.eyeX / raw.eyeY in face-tracker.ts, a mix of the
 * eyeLook blendshapes and the iris offset) only spans a small, personal part
 * of -1..1: looking at the edge of a monitor moves it a fraction of the way,
 * so without a range the avatar's pupils barely move. The calibration maps
 * each side of the centre onto its own edge, which also takes care of a gaze
 * that reaches further one way than the other.
 *
 * Separate from the forward calibration (head pose and gaze centre, taken in
 * a moment) and from the eye-openness calibration. The native tracker gets the
 * same object (face.gazeCalibration) and maps the gaze the same way; keep the
 * two in step.
 */

/** Raw gaze (face-tracker raw.eyeX / raw.eyeY: before baseline and mirroring) looking at the centre and at each edge of the screen. */
export interface GazeCalibration { center: { x: number; y: number }; left: number; right: number; up: number; down: number; capturedAt: number }

/** Below this distance from the centre an edge is not trusted to scale its side (the raw value passes as it is). */
export const GAZE_MIN_SPAN = 0.04;

/** Smallest distance from the centre each captured edge needs for the calibration to count. */
const CAPTURE_MIN_SPAN = 0.05;
/** Samples each step needs. */
const CAPTURE_MIN_SAMPLES = 6;

/**
 * Maps one raw axis onto -1..1, keeping raw's sign convention: the side of the centre
 * each raw value is on is scaled by the farther calibrated edge on that side.
 *   hi = max(a, b), lo = min(a, b), d = raw - center
 *   d >= 0: hi - center >= GAZE_MIN_SPAN ? d / (hi - center) : d
 *   d <  0: center - lo >= GAZE_MIN_SPAN ? d / (center - lo) : d
 * then clamped to -1..1.
 */
export function mapGazeAxis(raw: number, center: number, a: number, b: number): number {
  const d = raw - center;
  let mapped: number;
  if (d >= 0) {
    const span = Math.max(a, b) - center;
    mapped = span >= GAZE_MIN_SPAN ? d / span : d;
  } else {
    const span = center - Math.min(a, b);
    mapped = span >= GAZE_MIN_SPAN ? d / span : d;
  }
  return Math.min(1, Math.max(-1, mapped));
}

/** x uses (center.x, left, right), y uses (center.y, up, down). */
export function mapGaze(rawX: number, rawY: number, calibration: GazeCalibration, out: { x: number; y: number }): { x: number; y: number } {
  out.x = mapGazeAxis(rawX, calibration.center.x, calibration.left, calibration.right);
  out.y = mapGazeAxis(rawY, calibration.center.y, calibration.up, calibration.down);
  return out;
}

export type GazeStep = 'center' | 'left' | 'right' | 'up' | 'down';
export const GAZE_STEPS: readonly GazeStep[] = ['center', 'left', 'right', 'up', 'down'];

/** The middle value, so a blink or a glance away does not shift a step. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

/** Collects raw gaze per step; result() takes the median of each step (x for center/left/right, y for center/up/down; center keeps both). */
export class GazeCalibrationCapture {
  private readonly samples: Record<GazeStep, { x: number[]; y: number[] }> = {
    center: { x: [], y: [] }, left: { x: [], y: [] }, right: { x: [], y: [] }, up: { x: [], y: [] }, down: { x: [], y: [] }
  };

  add(step: GazeStep, x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.samples[step].x.push(x);
    this.samples[step].y.push(y);
  }

  count(step: GazeStep): number { return this.samples[step].x.length; }

  /** Forgets one step's samples, to take it again. */
  clear(step: GazeStep): void { this.samples[step] = { x: [], y: [] }; }

  /**
   * What is wrong with a step just taken, so a guided calibration can ask for it again
   * instead of failing at the end: too few samples ('few'), an edge that did not move the
   * pupils away from the centre ('still'), or the second edge of a pair on the same side
   * as the first ('side'). The centre must be taken first.
   */
  issue(step: GazeStep): 'few' | 'still' | 'side' | undefined {
    if (this.count(step) < CAPTURE_MIN_SAMPLES) return 'few';
    if (step === 'center') return undefined;
    if (this.count('center') < CAPTURE_MIN_SAMPLES) return 'few';
    const axis = step === 'left' || step === 'right' ? 'x' : 'y';
    const center = median(this.samples.center[axis]);
    const offset = median(this.samples[step][axis]) - center;
    if (Math.abs(offset) < CAPTURE_MIN_SPAN) return 'still';
    const pair: GazeStep = step === 'left' ? 'right' : step === 'right' ? 'left' : step === 'up' ? 'down' : 'up';
    if (this.count(pair) >= CAPTURE_MIN_SAMPLES && (median(this.samples[pair][axis]) - center) * offset > 0) return 'side';
    return undefined;
  }

  /**
   * The calibration from the samples (medians, so a blink or a glance away
   * does not shift it), or undefined when a step is short, an edge pair is
   * not on both sides of the centre, or an edge barely moved from it.
   */
  result(now = Date.now()): GazeCalibration | undefined {
    if (GAZE_STEPS.some((step) => this.count(step) < CAPTURE_MIN_SAMPLES)) return undefined;
    const s = this.samples;
    const center = { x: median(s.center.x), y: median(s.center.y) };
    const left = median(s.left.x), right = median(s.right.x), up = median(s.up.y), down = median(s.down.y);
    // Each pair must straddle the centre, whichever sign each edge has.
    if ((left - center.x) * (right - center.x) >= 0) return undefined;
    if ((up - center.y) * (down - center.y) >= 0) return undefined;
    if (Math.min(Math.abs(left - center.x), Math.abs(right - center.x), Math.abs(up - center.y), Math.abs(down - center.y)) < CAPTURE_MIN_SPAN) return undefined;
    return { center, left, right, up, down, capturedAt: now };
  }
}

/** A stored calibration, checked field by field (it comes from local storage or an imported file). */
export function normalizeGazeCalibration(value: unknown): GazeCalibration | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  const center = record.center as Record<string, unknown> | undefined;
  if (!center || typeof center !== 'object' || !finite(center.x) || !finite(center.y)) return undefined;
  const { left, right, up, down } = record;
  if (!finite(left) || !finite(right) || !finite(up) || !finite(down)) return undefined;
  return { center: { x: center.x, y: center.y }, left, right, up, down, capturedAt: finite(record.capturedAt) ? record.capturedAt : 0 };
}

/** Spans of the automatic pupil range: where each side starts, and how small it may get (never below GAZE_MIN_SPAN). */
const AUTO_START_SPAN = 0.07;
const AUTO_MIN_SPAN = 0.05;

/**
 * Automatic pupils: the calibration, learned while the user simply uses the
 * app, with no steps. It is fed the same raw gaze as the guided calibration
 * and answers a GazeCalibration, so both engines use it through the path the
 * guided one already has.
 *
 *   - The centre follows the average gaze slowly (about 25 s). People look at
 *     the middle of their screen most of the time, wherever the camera is: a
 *     camera above the screen no longer reads as "looking down".
 *   - Each side keeps the furthest the pupils have gone that way. It grows in
 *     about half a second (a blink's garbage frame or two barely counts) and
 *     shrinks back in under a minute, so a wide glance does not flatten
 *     everything after it for good. Glasses give a small raw range; the side
 *     simply ends up small and the same glance fills the avatar's eye.
 */
export class AutoGaze {
  private seeded = 0;
  private readonly smooth = { x: 0, y: 0 };
  private readonly center = { x: 0, y: 0 };
  private readonly span = { left: AUTO_START_SPAN, right: AUTO_START_SPAN, up: AUTO_START_SPAN, down: AUTO_START_SPAN };

  reset(): void {
    this.seeded = 0;
    this.span.left = this.span.right = this.span.up = this.span.down = AUTO_START_SPAN;
  }

  /** One face frame's raw gaze, `dt` seconds after the previous one. */
  add(x: number, y: number, dt: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const step = Math.min(Math.max(dt, 0.001), 0.2);
    if (this.seeded === 0) { this.smooth.x = this.center.x = x; this.smooth.y = this.center.y = y; }
    const ease = (seconds: number): number => 1 - Math.exp(-step / seconds);
    this.smooth.x += (x - this.smooth.x) * ease(0.12);
    this.smooth.y += (y - this.smooth.y) * ease(0.12);
    // The first seconds settle the centre quickly; after that it only drifts.
    this.seeded += step;
    const follow = ease(this.seeded < 3 ? 0.8 : 25);
    this.center.x += (this.smooth.x - this.center.x) * follow;
    this.center.y += (this.smooth.y - this.center.y) * follow;
    const dx = this.smooth.x - this.center.x;
    const dy = this.smooth.y - this.center.y;
    const reach = (current: number, offset: number): number =>
      offset > current ? current + (offset - current) * ease(0.45) : current + (AUTO_MIN_SPAN - current) * ease(45);
    this.span.right = reach(this.span.right, Math.max(0, dx));
    this.span.left = reach(this.span.left, Math.max(0, -dx));
    this.span.up = reach(this.span.up, Math.max(0, dy));
    this.span.down = reach(this.span.down, Math.max(0, -dy));
  }

  /** The calibration so far (mapGazeAxis only reads the two edges as "the lower" and "the higher" one, so their names do not matter). */
  calibration(): GazeCalibration {
    const { center, span } = this;
    return { center: { x: center.x, y: center.y }, left: center.x - span.left, right: center.x + span.right, up: center.y + span.up, down: center.y - span.down, capturedAt: 0 };
  }
}
