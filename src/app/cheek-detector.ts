/**
 * Cheek puff from the face mesh geometry, fused with MediaPipe's cheekPuff
 * score, which barely moves (it stays near 0 on puffed cheeks in most
 * footage; the default Perfect Sync gain of 2.4 only partly makes up for it).
 *
 * Puffed cheeks push the lower cheeks outwards: the width across them grows
 * against the eye span, which puffing does not change, while the lips stay
 * closed and pressed and the mouth does not widen. A smile widens the lower
 * face too, but it also widens the mouth and lifts its corners, so the
 * geometric cue is only trusted with closed lips, no smile and a mouth no
 * wider than at rest.
 *
 * The width is compared with this user's relaxed width: captured in the
 * calibration (cheeks relaxed / puffed), or else learned as a slow floor
 * while the face is at rest, with a puff assumed DEFAULT_PUFF wider.
 *
 * Landmarks only, no pixels: costs nothing next to the face model. Ported as
 * lithing-tracking's cheek.rs for the native engine.
 */

type Landmarks = ReadonlyArray<{ x: number; y: number }>;

export interface CheekTuning { sensitivity: number; relaxedLevel: number; puffedLevel: number }

export interface CheekReading {
  /** 0-1: the fused cheek puff (the larger of MediaPipe's score and the geometric cue). */
  puff: number;
  /** 0-1: the geometric cue alone, after the gates. */
  geometric: number;
  /** Lower cheek width over the eye span (uncalibrated). */
  raw: number;
  /** The relaxed width in use (captured, or learned). */
  relaxed: number;
  valid: boolean;
}

/** Without a captured puff, a puff is taken to widen the lower cheeks by this much. */
const DEFAULT_PUFF = 0.08;
// Pairs across the lower cheeks (left / right of the face), and the eye corners.
const CHEEK_PAIRS: ReadonlyArray<readonly [number, number]> = [[187, 411], [147, 376], [207, 427], [192, 416]];
const EYE_OUTER = [33, 263] as const;

export class CheekDetector {
  readonly reading: CheekReading = { puff: 0, geometric: 0, raw: 0, relaxed: 0, valid: false };
  /** Learned rest widths (cheeks, mouth), 0 until the first face. */
  private learnedRelaxed = 0;
  private restMouth = 0;
  private smoothed = 0;
  private capture?: { remaining: number; samples: number; sum: number; done: (level: number | undefined) => void };

  /** Averages the raw width of the next `frames` faces (cheeks relaxed, then puffed). */
  captureLevel(frames: number, done: (level: number | undefined) => void): void {
    this.capture?.done(undefined);
    this.capture = { remaining: frames, samples: 0, sum: 0, done };
  }

  get capturing(): boolean { return Boolean(this.capture); }

  cancelCapture(): void {
    const capture = this.capture;
    this.capture = undefined;
    capture?.done(undefined);
  }

  reset(): void {
    this.smoothed = 0;
    this.reading.puff = this.reading.geometric = 0;
    this.reading.valid = false;
  }

  /**
   * `points`: the face mesh (normalized) of a `width` x `height` frame;
   * `blendshapes`: MediaPipe's scores of the same face.
   */
  update(points: Landmarks, width: number, height: number, blendshapes: Readonly<Record<string, number>>, tuning: CheekTuning): CheekReading {
    const reading = this.reading;
    if (points.length < 468 || width <= 0 || height <= 0) { reading.valid = false; return reading; }
    const distance = (a: number, b: number) => Math.hypot((points[a].x - points[b].x) * width, (points[a].y - points[b].y) * height);
    const eyes = distance(EYE_OUTER[0], EYE_OUTER[1]);
    if (eyes < 8) { reading.valid = false; return reading; }
    let cheeks = 0;
    for (const [a, b] of CHEEK_PAIRS) cheeks += distance(a, b);
    const raw = cheeks / CHEEK_PAIRS.length / eyes;
    const mouth = distance(61, 291) / eyes;
    const lipsApart = distance(13, 14) / Math.max(1, distance(61, 291));
    // A closing eye lifts the cheek and reads as a smile on that side (a wink, eyes shut tight);
    // that must not switch the puff off, so the smile counts less beside a closed eye.
    const beside = (smile: number, blink: number) => smile * (1 - 0.85 * clamp01(blink * 2.5));
    const smile = (beside(blendshapes.mouthSmileLeft ?? 0, blendshapes.eyeBlinkLeft ?? 0) + beside(blendshapes.mouthSmileRight ?? 0, blendshapes.eyeBlinkRight ?? 0)) / 2;
    const jaw = blendshapes.jawOpen ?? 0;
    // At rest: lips together, no smile, jaw closed. The rest widths are learned as slow floors
    // (they drop quickly, rise over about 20 s) so a puff held for a while does not become the rest.
    const resting = lipsApart < 0.06 && smile < 0.2 && jaw < 0.12;
    if (!this.learnedRelaxed) { this.learnedRelaxed = raw; this.restMouth = mouth; }
    else if (resting) {
      this.learnedRelaxed += (raw - this.learnedRelaxed) * (raw < this.learnedRelaxed ? 0.03 : 0.004);
      this.restMouth += (mouth - this.restMouth) * (mouth < this.restMouth ? 0.2 : 0.01);
    }
    const capture = this.capture;
    if (capture) {
      capture.sum += raw;
      capture.samples++;
      if (--capture.remaining <= 0) { this.capture = undefined; capture.done(capture.samples ? capture.sum / capture.samples : undefined); }
    }
    const relaxed = tuning.relaxedLevel > 0 ? tuning.relaxedLevel : this.learnedRelaxed;
    const puffed = tuning.relaxedLevel > 0 && tuning.puffedLevel > tuning.relaxedLevel ? tuning.puffedLevel : relaxed * (1 + DEFAULT_PUFF);
    // Gates: puffed cheeks hold the lips shut and do not smile or widen the mouth.
    const closed = clamp01((0.08 - lipsApart) / 0.05) * clamp01((0.2 - jaw) / 0.1);
    const noSmile = clamp01((0.3 - smile) / 0.2);
    const narrow = clamp01((1.06 - mouth / Math.max(1e-3, this.restMouth)) / 0.05);
    // A small dead zone keeps landmark jitter at rest out.
    const level = clamp01(((raw - relaxed) / Math.max(1e-3, puffed - relaxed) - 0.25) / 0.75 * tuning.sensitivity);
    const geometric = level * closed * noSmile * narrow;
    this.smoothed += (geometric - this.smoothed) * 0.5;
    reading.raw = raw;
    reading.relaxed = relaxed;
    reading.geometric = this.smoothed;
    reading.puff = Math.max(blendshapes.cheekPuff ?? 0, this.smoothed);
    reading.valid = true;
    return reading;
  }
}

function clamp01(value: number): number { return Math.min(1, Math.max(0, value)); }
