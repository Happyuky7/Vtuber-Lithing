/**
 * The stability filter between a face detection and the avatar: a limit on how
 * far a channel moves per detection and a low-pass filter that opens up with
 * speed. The web tracker runs it on every channel; the native engine runs the
 * same steps in Rust (face_post.rs in lithing-tracking; keep the two in step)
 * and NativeHeadTurns runs it here on the head alone.
 *
 * `fastTurns` (Tracking → Experimental → Fast head turns) changes the head's
 * six channels only, and only during a large movement that lasts. The step
 * limit is counted from the filtered value, so together with the low-pass it
 * caps a turn at about 1 unit/s at 30 detections a second and at half of that
 * in low light: a 40° turn took one to two seconds. While the head reads far
 * from the filtered pose on the same side for `turnAfterMs`, the limit is
 * lifted and the cutoff raised; once the pose is there, both ease back. One or two
 * wild detections, the noise of a still head and small movements never get that
 * far, so they are filtered as always. After the face was lost the head goes to
 * where it was found at a calmer speed.
 */
import { neutralTracking, TRACKING_KEYS, type TrackingData } from './tracking-data';

export const FAST_TURN_TUNING = {
  /** Distance from the filtered pose that may be a turn (about 5° of yaw), and where the turn has arrived. */
  enter: 0.09,
  arrived: 0.025,
  /** How long it must last, and on how many detections in a row (a glitch can take two). */
  turnAfterMs: 45,
  detections: 3,
  /** A detection this much nearer than the one before it is a spike going away, not a turn going on. */
  keep: 0.6,
  /** Low-pass cutoff during a turn, in Hz (a still head is filtered at 1-3 Hz). */
  cutoff: 9,
  /** Fastest the head follows during a turn, in units per second, and on the way to a face found again. */
  speed: 14,
  speedAfterLoss: 4,
  /** Time constant of the way back to the normal filter once the turn has arrived. */
  releaseMs: 120
};

const HEAD_KEYS: ReadonlySet<keyof TrackingData> = new Set(['headYaw', 'headPitch', 'headRoll', 'headX', 'headY', 'headZ']);
const LIGHT_MEDIAN_KEYS = ['headYaw', 'headPitch', 'headRoll', 'headX', 'headY', 'headZ', 'eyeLookX', 'eyeLookY'] as const;

/** One head channel's turn: when it began (NaN: none), its detections so far, the last distance and how open the filter is (0..1). */
interface TurnState { since: number; detections: number; distance: number; active: boolean; boost: number }

export class TrackingFilter {
  stability = 0.72;
  lowLight = false;
  highLight = false;
  fastTurns = false;
  private filtered: TrackingData = { ...neutralTracking };
  private previous: TrackingData = { ...neutralTracking };
  private velocity: TrackingData = { ...neutralTracking };
  private lastTime = -Infinity;
  private poseHistory: TrackingData[] = [];
  private readonly turns = new Map<keyof TrackingData, TurnState>();
  /** The face was lost and the head has not caught up with it since. */
  private lost = false;
  /** Detections with a face since it was lost (the light modes' median shows it a detection late). */
  private foundFor = 0;
  /**
   * How far each channel in a fast turn may be predicted ahead: up to what the last detection
   * itself read. Prediction then takes the filter's lag away without running past the end of a
   * quick turn. Channels not in a turn have no entry.
   */
  readonly reach = new Map<keyof TrackingData, number>();

  /** The last filtered values, by reference. */
  get value(): TrackingData { return this.filtered; }

  reset(): void {
    this.filtered = { ...neutralTracking };
    this.previous = { ...neutralTracking };
    this.velocity = { ...neutralTracking };
    this.lastTime = -Infinity;
    this.poseHistory = [];
    this.turns.clear();
    this.reach.clear();
    this.lost = false;
  }

  /**
   * One detection at `timestamp` (ms). `seen` false: there was no face and
   * `input` is the held or neutral pose, which is never a turn.
   */
  update(input: TrackingData, timestamp: number, seen = true): TrackingData {
    if (!Number.isFinite(this.lastTime) || timestamp - this.lastTime > 500) {
      const start = { ...input };
      for (const key of TRACKING_KEYS) if (!Number.isFinite(start[key])) start[key] = neutralTracking[key];
      this.filtered = start;
      this.previous = { ...start };
      this.velocity = { ...neutralTracking };
      this.turns.clear();
      this.reach.clear();
      this.lost = false;
      this.lastTime = timestamp;
      return { ...this.filtered };
    }
    const delta = clamp((timestamp - this.lastTime) / 1000, 1 / 240, 0.2);
    this.lastTime = timestamp;
    const lightPenalty = this.lowLight ? 0.24 : this.highLight ? 0.14 : 0;
    const stability = clamp(this.stability + lightPenalty, 0, 1);
    this.poseHistory.push({ ...input });
    if (this.poseHistory.length > 3) this.poseHistory.shift();
    const source = { ...input };
    if ((this.lowLight || this.highLight) && this.poseHistory.length === 3) {
      for (const key of LIGHT_MEDIAN_KEYS) source[key] = median3(this.poseHistory[0][key], this.poseHistory[1][key], this.poseHistory[2][key]);
    }
    if (!seen) { this.lost = true; this.foundFor = 0; } else if (this.lost) this.foundFor++;
    for (const key of Object.keys(source) as (keyof TrackingData)[]) {
      // A non-finite reading would stay in the filter (and the avatar) for good: hold the last value.
      if (!Number.isFinite(source[key])) source[key] = this.filtered[key];
      const boost = this.fastTurns && HEAD_KEYS.has(key) ? this.turnBoost(key, source[key] - this.filtered[key], timestamp, delta, seen) : 0;
      let maximumStep = trackingStepLimit(key, delta, this.lowLight, this.highLight);
      if (boost > 0) maximumStep += boost * 2;
      const target = this.filtered[key] + clamp(source[key] - this.filtered[key], -maximumStep, maximumStep);
      const derivative = (target - this.previous[key]) / delta;
      const derivativeAlpha = lowPassAlpha(delta, 1.25);
      this.velocity[key] += (derivative - this.velocity[key]) * derivativeAlpha;
      const tuning = filterTuning(key, stability);
      let cutoff = tuning.minCutoff + tuning.beta * Math.abs(this.velocity[key]);
      if (boost > 0) cutoff += Math.max(0, FAST_TURN_TUNING.cutoff - cutoff) * boost;
      let move = (target - this.filtered[key]) * lowPassAlpha(delta, cutoff);
      if (boost > 0) {
        const fastest = Math.max(trackingStepLimit(key, delta, this.lowLight, this.highLight), delta * (this.lost ? FAST_TURN_TUNING.speedAfterLoss : FAST_TURN_TUNING.speed));
        move = clamp(move, -fastest, fastest);
      }
      this.filtered[key] += move;
      this.previous[key] = target;
      if (boost > 0) this.reach.set(key, Math.abs(source[key] - this.filtered[key]));
      else if (this.reach.size) this.reach.delete(key);
    }
    if (this.lost && this.foundFor > 3 && ![...this.turns.values()].some((turn) => turn.active || !Number.isNaN(turn.since))) this.lost = false;
    return { ...this.filtered };
  }

  /** How open the filter is for this detection of a head channel, `distance` away from the filtered value. */
  private turnBoost(key: keyof TrackingData, distance: number, timestamp: number, delta: number, seen: boolean): number {
    const tuning = FAST_TURN_TUNING;
    let turn = this.turns.get(key);
    if (!turn) this.turns.set(key, turn = { since: NaN, detections: 0, distance: 0, active: false, boost: 0 });
    const size = Math.abs(distance);
    if (!seen) {
      // The pose held or eased to neutral without a face takes the normal way.
      turn.since = NaN;
      turn.active = false;
    } else if (turn.active) {
      if (size < tuning.arrived) { turn.active = false; turn.since = NaN; }
    } else if (size <= tuning.enter) {
      turn.since = NaN;
    } else if (Number.isNaN(turn.since) || distance * turn.distance <= 0 || size < Math.abs(turn.distance) * tuning.keep) {
      turn.since = timestamp;
      turn.detections = 1;
    } else if (++turn.detections >= tuning.detections && timestamp - turn.since >= tuning.turnAfterMs) {
      turn.active = true;
    }
    turn.distance = distance;
    turn.boost = turn.active ? 1 : turn.boost * Math.exp(-delta * 1000 / tuning.releaseMs);
    if (turn.boost < 0.01) turn.boost = 0;
    return turn.boost;
  }
}

function clamp(value: number, min: number, max: number): number { return Math.min(max, Math.max(min, value)); }
function lowPassAlpha(delta: number, cutoff: number): number {
  const timeConstant = 1 / (2 * Math.PI * Math.max(0.01, cutoff));
  return 1 / (1 + timeConstant / delta);
}
function median3(a: number, b: number, c: number): number {
  return a + b + c - Math.min(a, b, c) - Math.max(a, b, c);
}
function trackingStepLimit(key: keyof TrackingData, delta: number, lowLight: boolean, highLight: boolean): number {
  const lightScale = lowLight ? 0.52 : highLight ? 0.68 : 1;
  if (HEAD_KEYS.has(key)) return (0.018 + delta * 2.8) * lightScale;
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
