/**
 * Finger articulation and gesture recognition from MediaPipe's 21 hand
 * landmarks. Pure math with no DOM or three.js, so it runs the same in the
 * tracker and in tests, and allocates nothing per frame.
 *
 * Landmarks: 0 wrist; thumb 1 CMC, 2 MCP, 3 IP, 4 tip; index 5-8, middle
 * 9-12, ring 13-16, little 17-20 (MCP, PIP, DIP, tip).
 */

export type HandGesture = 'none' | 'open' | 'fist' | 'victory' | 'thumbs-up' | 'thumbs-down' | 'pointing' | 'ok' | 'rock' | 'love-you' | 'call-me' | 'finger-heart';

/** Every recognised gesture, in the order the UI lists them. */
export const HAND_GESTURES: readonly Exclude<HandGesture, 'none'>[] = ['victory', 'thumbs-up', 'thumbs-down', 'open', 'fist', 'pointing', 'ok', 'rock', 'love-you', 'call-me', 'finger-heart'];

export function isHandGesture(value: unknown): value is Exclude<HandGesture, 'none'> {
  return typeof value === 'string' && (HAND_GESTURES as readonly string[]).includes(value);
}

/**
 * Joint angles of one hand, in radians:
 * - 0-3 thumb: metacarpal yaw (in the palm plane, from the middle finger
 *   towards the index side), metacarpal pitch (out of the palm plane towards
 *   the palm side, i.e. opposition), MCP flexion, IP flexion;
 * - 4-19 index, middle, ring, little, four each: MCP flexion, PIP flexion,
 *   DIP flexion, spread (positive towards the thumb side).
 * Flexion is positive towards the palm.
 */
export const ARTICULATION_SIZE = 20;
export type HandArticulation = Float32Array;

/** Anatomical limits of each articulation value. */
export const ARTICULATION_MIN = Float32Array.from([
  -0.35, -0.35, -0.2, -0.3,
  -0.35, -0.05, -0.05, -0.3,
  -0.35, -0.05, -0.05, -0.25,
  -0.35, -0.05, -0.05, -0.3,
  -0.35, -0.05, -0.05, -0.45
]);
export const ARTICULATION_MAX = Float32Array.from([
  1.45, 1.2, 1.1, 1.4,
  1.6, 1.85, 1.4, 0.4,
  1.6, 1.85, 1.4, 0.25,
  1.6, 1.85, 1.4, 0.25,
  1.6, 1.85, 1.4, 0.3
]);

/** Per-hand values the gesture classifier reads, besides the articulation. */
export interface HandFeatures {
  /** How extended each finger is, 0 (curled) to 1 (straight), thumb..little. */
  extension: Float32Array;
  /** Index finger extension by tip distance alone (curled ~0, straight ~1). */
  indexReach: number;
  /** Thumb tip to index tip distance, in palm widths. */
  pinch: number;
  /** Vertical component of the thumb's direction in body space: 1 straight up, -1 down. */
  thumbUp: number;
}

export function createHandFeatures(): HandFeatures {
  return { extension: new Float32Array(5), indexReach: 0, pinch: 1, thumbUp: 0 };
}

export interface Landmark { x: number; y: number; z: number }

/** Middle joints of the fingers, where a folded thumb ends up. */
const THUMB_REST_JOINTS = [6, 7, 10, 11, 14, 15];

// Scratch space: the landmarks in body space and the palm frame.
const body = new Float64Array(63);
const F = new Float64Array(3);
const A = new Float64Array(3);
const N = new Float64Array(3);
const S = new Float64Array(3);
const K = new Float64Array(3);
const u = new Float64Array(3);
const v = new Float64Array(3);
const w = new Float64Array(3);

/**
 * Measures `points` (21 landmarks, preferably MediaPipe's metric world
 * landmarks) into `out` (ARTICULATION_SIZE values) and `features`. `mirrorX`
 * is the camera to body X sign the tracker uses: with it the hand's geometry
 * has the chirality of the avatar `side` it drives. Returns false when the
 * hand is degenerate (and leaves `out` untouched).
 */
export function measureHand(points: ArrayLike<Landmark>, mirrorX: number, side: 'left' | 'right', out: HandArticulation, features: HandFeatures): boolean {
  if (points.length < 21) return false;
  // Camera space (x right, y down, z away) to body space (x avatar's left, y up, z towards the camera).
  for (let index = 0; index < 21; index++) {
    const point = points[index];
    body[index * 3] = point.x * mirrorX;
    body[index * 3 + 1] = -point.y;
    body[index * 3 + 2] = -point.z;
  }
  sub(F, 9, 0);
  sub(A, 5, 17);
  const palmWidth = length(A);
  if (normalize(F) < 1e-6 || palmWidth < 1e-6) return false;
  addScaled(A, F, -dot(A, F));
  if (normalize(A) < 1e-6) return false;
  // S turns the palm's forward axis towards the thumb side; N points out of
  // the palm, which is on opposite sides of S for a left and a right hand.
  cross(S, F, A);
  const sign = side === 'left' ? 1 : -1;
  for (let axis = 0; axis < 3; axis++) N[axis] = S[axis] * sign;
  cross(K, F, N);

  for (let finger = 0; finger < 4; finger++) {
    const base = 5 + finger * 4;
    const offset = 4 + finger * 4;
    sub(u, base + 1, base);
    sub(v, base + 2, base + 1);
    sub(w, base + 3, base + 2);
    const proximal = length(u);
    const fingerLength = proximal + length(v) + length(w);
    const mcp = signedAngle(F, u, K);
    out[offset] = mcp;
    out[offset + 1] = signedAngle(u, v, K);
    out[offset + 2] = signedAngle(v, w, K);
    // Spread is read in the palm plane, which a bent finger leaves: fade it
    // out as the knuckle closes instead of reading noise.
    const inPlane = proximal > 1e-9 ? Math.sqrt(Math.max(0, 1 - (dot(u, S) / proximal) ** 2)) : 0;
    const spreadWeight = clamp01((Math.cos(clampRange(mcp, 0, Math.PI / 2)) - 0.25) / 0.6) * clamp01((inPlane - 0.3) / 0.5);
    out[offset + 3] = signedAngle(F, u, S) * spreadWeight;
    // How far the tip reaches past the knuckle, in finger lengths: ~1 straight,
    // ~0 or below curled into the palm. Independent of the measured angles.
    const reach = fingerLength > 1e-9 ? (distance(base + 3, 0) - distance(base, 0)) / fingerLength : 0;
    const reachScore = clamp01((reach - 0.15) / 0.65);
    const curlScore = 1 - clamp01((out[offset] + out[offset + 1] + out[offset + 2] - 0.6) / 1.9);
    features.extension[finger + 1] = reachScore * 0.6 + curlScore * 0.4;
    if (finger === 0) features.indexReach = reachScore;
  }

  // Thumb metacarpal direction in the palm frame.
  sub(u, 2, 1);
  sub(v, 3, 2);
  sub(w, 4, 3);
  if (normalize(u) > 1e-9) {
    out[0] = Math.atan2(dot(u, A), dot(u, F));
    out[1] = Math.asin(clampRange(dot(u, N), -1, 1));
  }
  out[2] = unsignedAngle(u, v);
  out[3] = unsignedAngle(v, w);
  const thumbStraight = 1 - clamp01((out[2] + out[3] - 0.45) / 1.0);
  // A folded thumb rests on the middle joints of the curled fingers (or holds
  // the ring finger down in a ✌); an extended one is well clear of all of them.
  let tucked = Infinity;
  for (const joint of THUMB_REST_JOINTS) tucked = Math.min(tucked, distance(4, joint));
  const thumbClear = clamp01((tucked / palmWidth - 0.35) / 0.45);
  // Tucked across the palm, it is also near the little finger's knuckle.
  const thumbAway = clamp01((distance(4, 17) / palmWidth - 1.0) / 0.6);
  features.extension[0] = thumbClear * 0.55 + thumbStraight * 0.25 + thumbAway * 0.2;
  features.pinch = Math.min(distance(4, 8), distance(4, 7)) / palmWidth;
  sub(u, 4, 2);
  features.thumbUp = normalize(u) > 1e-9 ? u[1] : 0;
  return true;
}

/** Clamps every value to its anatomical range. */
export function clampArticulation(values: HandArticulation): void {
  for (let index = 0; index < ARTICULATION_SIZE; index++) values[index] = clampRange(values[index], ARTICULATION_MIN[index], ARTICULATION_MAX[index]);
}

/**
 * One Euro filter over an array of values (Casiez et al. 2012): heavy
 * smoothing while still, little lag when moving fast.
 */
export class OneEuroFilter {
  private readonly value: Float32Array;
  private readonly derivative: Float32Array;
  private lastTime = -Infinity;

  constructor(size: number) {
    this.value = new Float32Array(size);
    this.derivative = new Float32Array(size);
  }

  reset(): void { this.lastTime = -Infinity; }

  /** Filters `values` in place. `time` is in milliseconds. */
  filter(values: Float32Array, time: number, minCutoff: number, beta: number, derivativeCutoff = 1.2): void {
    const delta = (time - this.lastTime) / 1000;
    if (!Number.isFinite(delta) || delta <= 0 || delta > 0.6) {
      this.value.set(values);
      this.derivative.fill(0);
      this.lastTime = time;
      return;
    }
    this.lastTime = time;
    const derivativeAlpha = smoothingAlpha(delta, derivativeCutoff);
    for (let index = 0; index < values.length; index++) {
      const previous = this.value[index];
      this.derivative[index] += ((values[index] - previous) / delta - this.derivative[index]) * derivativeAlpha;
      const cutoff = minCutoff + beta * Math.abs(this.derivative[index]);
      this.value[index] = previous + (values[index] - previous) * smoothingAlpha(delta, cutoff);
      values[index] = this.value[index];
    }
  }
}

/** Finger states for each gesture: 1 extended, 0 curled, -1 either. Thumb..little. */
const PATTERNS: ReadonlyArray<readonly [HandGesture, readonly number[]]> = [
  ['open', [-1, 1, 1, 1, 1]],
  ['victory', [-1, 1, 1, 0, 0]],
  ['pointing', [-1, 1, 0, 0, 0]],
  ['love-you', [1, 1, 0, 0, 1]],
  ['rock', [0, 1, 0, 0, 1]],
  ['call-me', [1, 0, 0, 0, 1]],
  ['fist', [0, 0, 0, 0, 0]]
];

/**
 * Recognises gestures from finger states. Each finger flips between curled
 * and extended with hysteresis, and a gesture is only reported after it held
 * for a few detections, so a noisy frame neither drops nor invents one.
 */
export class GestureClassifier {
  gesture: HandGesture = 'none';
  confidence = 0;
  private readonly extended = new Uint8Array(5);
  private initialized = false;
  private pinching = false;
  private candidate: HandGesture = 'none';
  private candidateFrames = 0;
  private requiredFrames = 3;

  /** The gesture the last detections show, which replaces `gesture` once it held long enough. */
  get pending(): HandGesture { return this.candidate; }
  /** How many detections in a row showed `pending`, and how many it needs. */
  get pendingFrames(): number { return this.candidateFrames; }
  get framesNeeded(): number { return this.requiredFrames; }
  /** Fingers currently read as extended, thumb..little (1) or curled (0). */
  get fingerStates(): Readonly<Uint8Array> { return this.extended; }

  /** Detections a new gesture must hold; scaled from the hand tracking rate (about 0.1 s). */
  setRate(fps: number): void { this.requiredFrames = Math.max(2, Math.min(5, Math.round(fps * 0.1))); }

  reset(): void {
    this.gesture = 'none';
    this.confidence = 0;
    this.initialized = false;
    this.pinching = false;
    this.candidate = 'none';
    this.candidateFrames = 0;
  }

  /** Feeds one detection. Returns true when the reported gesture changed. */
  update(features: HandFeatures): boolean {
    const extension = features.extension;
    for (let finger = 0; finger < 5; finger++) {
      const value = extension[finger];
      if (!this.initialized) this.extended[finger] = value > 0.5 ? 1 : 0;
      else if (this.extended[finger] && value < 0.38) this.extended[finger] = 0;
      else if (!this.extended[finger] && value > 0.62) this.extended[finger] = 1;
    }
    this.initialized = true;
    this.pinching = this.pinching ? features.pinch < 0.48 : features.pinch < 0.34;
    let found: HandGesture = 'none';
    let confidence = 0;
    const [thumb, index, middle, ring, little] = this.extended;
    if (this.pinching && middle && (ring || little)) {
      found = 'ok';
      confidence = Math.min(score(1 - clamp01((features.pinch - 0.1) / 0.5)), agreement(extension, [-1, -1, 1, 1, 1]));
    } else if (this.pinching && !middle && !ring && !little && features.indexReach > 0.12 && features.indexReach < 0.8) {
      found = 'finger-heart';
      confidence = Math.min(score(1 - clamp01((features.pinch - 0.1) / 0.5)), agreement(extension, [-1, -1, 0, 0, 0]));
    } else if (thumb && !index && !middle && !ring && !little) {
      // A fist with the thumb out reads as a thumbs up or down only when the
      // thumb actually points that way; sideways it is neither.
      if (Math.abs(features.thumbUp) > 0.6) {
        found = features.thumbUp > 0 ? 'thumbs-up' : 'thumbs-down';
        confidence = Math.min(agreement(extension, [1, 0, 0, 0, 0]), score(clamp01((Math.abs(features.thumbUp) - 0.45) / 0.4)));
      }
    } else {
      for (const [gesture, pattern] of PATTERNS) {
        if (!matches(this.extended, pattern)) continue;
        found = gesture;
        confidence = agreement(extension, pattern);
        break;
      }
    }
    if (found === this.candidate) this.candidateFrames++;
    else { this.candidate = found; this.candidateFrames = 1; }
    if (this.candidate === this.gesture) {
      this.confidence += ((found === 'none' ? 0 : confidence) - this.confidence) * 0.5;
      return false;
    }
    if (this.candidateFrames < this.requiredFrames) return false;
    this.gesture = this.candidate;
    this.confidence = found === 'none' ? 0 : confidence;
    return true;
  }
}

function matches(extended: Uint8Array, pattern: readonly number[]): boolean {
  for (let finger = 0; finger < 5; finger++) if (pattern[finger] >= 0 && extended[finger] !== pattern[finger]) return false;
  return true;
}

/** How clearly the fingers show `pattern`, 0-1: half the weakest finger, half the average. */
function agreement(extension: Float32Array, pattern: readonly number[]): number {
  let weakest = 1;
  let sum = 0;
  let count = 0;
  for (let finger = 0; finger < 5; finger++) {
    if (pattern[finger] < 0) continue;
    const value = pattern[finger] ? extension[finger] : 1 - extension[finger];
    weakest = Math.min(weakest, value);
    sum += value;
    count++;
  }
  return count ? score(weakest * 0.5 + sum / count * 0.5) : 0;
}

/** Maps a 0.5-1 agreement onto a 0-1 confidence. */
function score(value: number): number { return clamp01((value - 0.4) / 0.5); }

const STRAIGHT = [0.05, 0.06, 0.04];
const CURLED = [1.45, 1.6, 1.0];

function pose(thumb: readonly number[], fingers: ReadonlyArray<readonly number[]>): Float32Array {
  const values = new Float32Array(ARTICULATION_SIZE);
  values.set(thumb, 0);
  fingers.forEach((finger, index) => values.set(finger, 4 + index * 4));
  return values;
}
const straight = (spread: number) => [...STRAIGHT, spread];
const curled = [...CURLED, 0];
const thumbOut = [0.8, 0.25, 0.1, 0.1];
const thumbUpright = [1.05, 0.2, 0.05, 0.0];
const thumbTucked = [0.7, 0.3, 0.95, 1.0];

/** A clean version of each gesture, which snapping blends the fingers towards. */
export const CANONICAL_POSES: Readonly<Record<Exclude<HandGesture, 'none'>, Float32Array>> = {
  open: pose(thumbOut, [straight(0.15), straight(0), straight(-0.1), straight(-0.25)]),
  fist: pose(thumbTucked, [curled, curled, curled, curled]),
  victory: pose(thumbTucked, [straight(0.22), straight(-0.14), curled, curled]),
  'thumbs-up': pose(thumbUpright, [curled, curled, curled, curled]),
  'thumbs-down': pose(thumbUpright, [curled, curled, curled, curled]),
  pointing: pose(thumbTucked, [straight(0.02), curled, curled, curled]),
  ok: pose([0.25, 0.55, 0.3, 0.05], [[0.75, 0.95, 0.55, 0.05], straight(0.02), straight(-0.08), straight(-0.2)]),
  rock: pose(thumbTucked, [straight(0.1), curled, curled, straight(-0.2)]),
  'love-you': pose(thumbOut, [straight(0.1), curled, curled, straight(-0.2)]),
  'call-me': pose(thumbUpright, [curled, curled, curled, straight(-0.25)]),
  'finger-heart': pose([0.25, 0.45, 0.3, 0.05], [[0.95, 0.85, 0.35, 0.05], curled, curled, curled])
};

function sub(out: Float64Array, to: number, from: number): void {
  out[0] = body[to * 3] - body[from * 3];
  out[1] = body[to * 3 + 1] - body[from * 3 + 1];
  out[2] = body[to * 3 + 2] - body[from * 3 + 2];
}
function distance(a: number, b: number): number {
  return Math.hypot(body[a * 3] - body[b * 3], body[a * 3 + 1] - body[b * 3 + 1], body[a * 3 + 2] - body[b * 3 + 2]);
}
function dot(a: Float64Array, b: Float64Array): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function length(a: Float64Array): number { return Math.hypot(a[0], a[1], a[2]); }
function normalize(a: Float64Array): number {
  const size = length(a);
  if (size > 1e-12) { a[0] /= size; a[1] /= size; a[2] /= size; }
  return size;
}
function addScaled(out: Float64Array, a: Float64Array, scale: number): void {
  out[0] += a[0] * scale;
  out[1] += a[1] * scale;
  out[2] += a[2] * scale;
}
function cross(out: Float64Array, a: Float64Array, b: Float64Array): void {
  const x = a[1] * b[2] - a[2] * b[1];
  const y = a[2] * b[0] - a[0] * b[2];
  const z = a[0] * b[1] - a[1] * b[0];
  out[0] = x; out[1] = y; out[2] = z;
}
/** Angle from `a` to `b` around unit `axis`, both projected onto the plane normal to it. */
function signedAngle(a: Float64Array, b: Float64Array, axis: Float64Array): number {
  const aAlong = dot(a, axis);
  const bAlong = dot(b, axis);
  const ax = a[0] - axis[0] * aAlong, ay = a[1] - axis[1] * aAlong, az = a[2] - axis[2] * aAlong;
  const bx = b[0] - axis[0] * bAlong, by = b[1] - axis[1] * bAlong, bz = b[2] - axis[2] * bAlong;
  const crossX = ay * bz - az * by, crossY = az * bx - ax * bz, crossZ = ax * by - ay * bx;
  return Math.atan2(crossX * axis[0] + crossY * axis[1] + crossZ * axis[2], ax * bx + ay * by + az * bz);
}
function unsignedAngle(a: Float64Array, b: Float64Array): number {
  const lengths = length(a) * length(b);
  return lengths < 1e-12 ? 0 : Math.acos(clampRange(dot(a, b) / lengths, -1, 1));
}
function smoothingAlpha(delta: number, cutoff: number): number {
  const timeConstant = 1 / (2 * Math.PI * Math.max(0.01, cutoff));
  return 1 / (1 + timeConstant / delta);
}
function clamp01(value: number): number { return value < 0 ? 0 : value > 1 ? 1 : value; }
function clampRange(value: number, min: number, max: number): number { return Math.min(max, Math.max(min, value)); }
