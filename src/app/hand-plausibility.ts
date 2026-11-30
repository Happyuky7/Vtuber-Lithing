/**
 * Which hand detections may drive the avatar. MediaPipe's hand landmarker
 * finds "hands" that are not there, above all in a dim room: a shadowed face,
 * hair, a collar or the back of a chair, sometimes two at once, and the avatar
 * then holds its hands up in front of its face. Its own thresholds alone
 * cannot stop that without losing real hands, so each detection is also
 * checked here against what a hand in front of a webcam looks like, and a new
 * hand has to be seen for a moment before it is shown.
 *
 * Pure and allocation-light, so the gating can be reasoned about (and
 * replayed) without a camera.
 */
import type { Landmark } from './hand-pose';

/** MediaPipe's own thresholds (see HandDetectorOptions), per light mode. */
export interface HandConfidence {
  minHandDetectionConfidence: number;
  minHandPresenceConfidence: number;
  minTrackingConfidence: number;
}

/**
 * The thresholds were 0.4 for all three, which let a dim face or hair through
 * as a hand. Low light is stricter, not looser: there the phantoms come, and
 * a real raised hand still scores well above these.
 */
export function handConfidence(lowLight: boolean, highLight: boolean): HandConfidence {
  if (lowLight) return { minHandDetectionConfidence: 0.65, minHandPresenceConfidence: 0.7, minTrackingConfidence: 0.55 };
  if (highLight) return { minHandDetectionConfidence: 0.6, minHandPresenceConfidence: 0.65, minTrackingConfidence: 0.5 };
  return { minHandDetectionConfidence: 0.55, minHandPresenceConfidence: 0.6, minTrackingConfidence: 0.5 };
}

/** The face as the face landmarker saw it last, in frame units (0..1). */
export interface FaceRegion {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** The aspect-corrected distance between the eyes (see FaceTracker.faceScale). */
  scale: number;
}

/** Why a detection does not drive the avatar (the debug view shows it). */
export type HandRejection = 'invalid' | 'size' | 'shape' | 'face' | 'score' | 'duplicate';

export const HAND_GATE = {
  /** Palm size over the eye distance: about 1.4 at the face's distance; nearer the camera is bigger. */
  minFaceRatio: 0.5,
  maxFaceRatio: 6,
  /** Palm size in frame units below which nothing reliable is left. */
  minPalm: 0.015,
  /** Longest finger chain over the palm size: a real finger is about one palm long, never three. */
  maxFingerRatio: 3,
  /** Root-mean-square spread of the 21 points around their centre, over the palm size: a fist is about 0.45. */
  minSpread: 0.22,
  /** Mean fingertip distance from the wrist, over the palm size: a fist is about 0.7, fingers folded onto the wrist are not a hand. */
  minReach: 0.35,
  /** A new hand this much (share of its points) inside the face box needs `faceScore`. */
  faceShare: 0.6,
  faceScore: 0.9,
  /** MediaPipe's handedness score a new hand needs (normal / low light). */
  minScore: 0.55,
  minScoreDark: 0.65,
  /** Two detections whose wrists and centres are closer than this (palm sizes) are one hand. */
  duplicateDistance: 0.5,
  /** A new hand must be seen in this many detections in a row, over at least this long (normal / low light). */
  acquireCount: 3,
  acquireMs: 180,
  acquireMsDark: 280
};

/** One detection's measures, from its image landmarks. */
export interface HandShape {
  /** Palm size in aspect-corrected frame units (as FaceTracker's apparentPalmSize). */
  palm: number;
  /** Centre of the 21 points (frame units). */
  centerX: number;
  centerY: number;
  /** Longest finger chain over the palm size. */
  fingerRatio: number;
  /** Root-mean-square spread of the points over the palm size. */
  spread: number;
  /** Mean fingertip distance from the wrist over the palm size. */
  reach: number;
}

const FINGER_CHAINS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]] as const;

function finitePoints(points: ArrayLike<Landmark> | undefined): boolean {
  if (!points || points.length < 21) return false;
  for (let index = 0; index < 21; index++) {
    const point = points[index];
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z ?? 0)) return false;
  }
  return true;
}

/** Measures a detection (`aspect` = frame height / width); undefined when the landmarks are missing or not finite. */
export function measureHandShape(points: ArrayLike<Landmark>, aspect: number, world?: ArrayLike<Landmark>): HandShape | undefined {
  if (!finitePoints(points) || (world && world.length > 0 && !finitePoints(world))) return undefined;
  const distance = (a: number, b: number): number => Math.hypot(points[a].x - points[b].x, (points[a].y - points[b].y) * aspect);
  const palmLength = distance(0, 9);
  const palmWidth = distance(5, 17);
  const palm = palmLength * 0.58 + palmWidth * 0.42;
  let centerX = 0, centerY = 0;
  for (let index = 0; index < 21; index++) { centerX += points[index].x; centerY += points[index].y; }
  centerX /= 21;
  centerY /= 21;
  let spread = 0;
  for (let index = 0; index < 21; index++) spread += (points[index].x - centerX) ** 2 + ((points[index].y - centerY) * aspect) ** 2;
  spread = Math.sqrt(spread / 21);
  let longest = 0;
  for (const chain of FINGER_CHAINS) {
    const length = distance(chain[0], chain[1]) + distance(chain[1], chain[2]) + distance(chain[2], chain[3]);
    if (length > longest) longest = length;
  }
  let reach = 0;
  for (const chain of FINGER_CHAINS) reach += distance(0, chain[3]);
  const safePalm = Math.max(1e-6, palm);
  return { palm, centerX, centerY, fingerRatio: longest / safePalm, spread: spread / safePalm, reach: reach / 5 / safePalm };
}

/** Share of the 21 points inside `face`. */
export function faceShare(points: ArrayLike<Landmark>, face: FaceRegion): number {
  let inside = 0;
  for (let index = 0; index < 21; index++) {
    const point = points[index];
    if (point.x >= face.minX && point.x <= face.maxX && point.y >= face.minY && point.y <= face.maxY) inside++;
  }
  return inside / 21;
}

/**
 * Whether a detection may drive the avatar, or why not. `face` is the last
 * face (undefined when none was seen lately); `score` MediaPipe's handedness
 * score; `established` whether it continues a hand already shown (an
 * established hand may pass in front of the face and keep a lower score).
 */
export function judgeHand(points: ArrayLike<Landmark>, shape: HandShape | undefined, face: FaceRegion | undefined, score: number, established: boolean, lowLight: boolean): HandRejection | undefined {
  if (!shape) return 'invalid';
  const gate = HAND_GATE;
  if (shape.palm < gate.minPalm) return 'size';
  if (face && face.scale > 0) {
    const ratio = shape.palm / face.scale;
    if (ratio < gate.minFaceRatio || ratio > gate.maxFaceRatio) return 'size';
  }
  if (shape.fingerRatio > gate.maxFingerRatio || shape.spread < gate.minSpread || shape.reach < gate.minReach) return 'shape';
  if (established) return undefined;
  if (!(score >= (lowLight ? gate.minScoreDark : gate.minScore))) return 'score';
  if (face && score < gate.faceScore && faceShare(points, face) >= gate.faceShare) return 'face';
  return undefined;
}

/** Whether two detections are the same hand found twice. */
export function sameHand(a: HandShape, aPoints: ArrayLike<Landmark>, b: HandShape, bPoints: ArrayLike<Landmark>, aspect: number): boolean {
  const reach = HAND_GATE.duplicateDistance * Math.max(a.palm, b.palm);
  const wrists = Math.hypot(aPoints[0].x - bPoints[0].x, (aPoints[0].y - bPoints[0].y) * aspect);
  const centres = Math.hypot(a.centerX - b.centerX, (a.centerY - b.centerY) * aspect);
  return wrists < reach && centres < reach;
}

/**
 * Acquire hysteresis of one avatar side: a new hand drives the avatar only
 * after `count` detections in a row over at least `ms`; once shown, it may
 * miss detections (the tracker holds it for a moment) without starting over.
 */
export class HandAcquisition {
  private start = -Infinity;
  private last = -Infinity;
  private count = 0;
  acquired = false;

  /** The side's hand was seen at `timestamp`; `maxGap` (ms) is the longest gap still "in a row". Returns whether it is shown. */
  seen(timestamp: number, maxGap: number, count: number, ms: number): boolean {
    if (!this.acquired && !(timestamp - this.last <= maxGap)) {
      this.start = timestamp;
      this.count = 0;
    }
    this.count++;
    this.last = timestamp;
    if (!this.acquired && this.count >= count && timestamp - this.start >= ms) this.acquired = true;
    return this.acquired;
  }

  /** The side had no hand in a detection: a hand still being acquired starts over. */
  missed(): void {
    if (this.acquired) return;
    this.start = -Infinity;
    this.last = -Infinity;
    this.count = 0;
  }

  reset(): void {
    this.acquired = false;
    this.missed();
  }
}
