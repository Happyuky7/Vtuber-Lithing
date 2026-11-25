/**
 * Tongue detection from the camera image. MediaPipe's own tongueOut score is
 * close to zero almost all the time, so this looks at the mouth itself.
 *
 * A small crop around the mouth is drawn upright (rotated with the head roll)
 * from the face landmarks. Per column of the crop, the lip contours of the
 * face mesh split it into: skin above the upper lip, the upper lip, the mouth
 * opening, the lower lip and the chin below.
 *
 * Colour is judged against the user's own skin, sampled every frame above the
 * lip and beside the corners: every pixel is divided by the skin's mean
 * colour per channel (white balance on the skin), so a blue monitor glow or a
 * warm lamp leaves skin grey and lips / tongue red. Redness is then
 * (r - g) / (r + g + b) of the balanced colour, compared with the upper lip's;
 * lightness is relative to the skin. In dim light the crop is blurred first
 * and the threshold rises with the measured noise, and very dark or noisy
 * crops lower the confidence instead of firing.
 *
 * A tongue that is out covers the lower lip and fills the gap between the
 * lips with red in one piece, from the lower lip up. A wide open mouth (a
 * yawn, singing) shows red too, but in pieces: the lower lip, then teeth or
 * the dark of the mouth, then the tongue lying further back, the palate and
 * gums. So the extension (mouth widths) adds up how far one continuous run of
 * tongue colour climbs from the lower outer lip, above this user's own lower
 * lip height (learned as a slow floor), how far tongue colour reaches past the
 * lower outer lip (or above the upper one), and a little for an opening filled
 * with red. The wider the mouth opens, the more of the opening has to be
 * tongue and the less of it dark or teeth, or the reading is scaled down; it
 * also has to hold for two detections before it counts.
 * Direction comes from where the tongue pixels lie relative to the mouth centre.
 *
 * Runs at a low rate on a 56x56 crop. Everything is preallocated except the
 * ImageData a 2D canvas returns from getImageData.
 */

export interface TongueReading {
  /** 0-1 after calibration and sensitivity. */
  out: number;
  /** 0-1 each, already scaled by `out`; left/right are the avatar's sides. */
  up: number;
  down: number;
  left: number;
  right: number;
  /** Uncalibrated extension, in mouth widths. */
  raw: number;
  /** How much the skin and lip colours differ: low means the colour test cannot be trusted. */
  contrast: number;
  /** Whether the last frame had a usable mouth. */
  valid: boolean;
  /** The measurements behind `raw`, unsmoothed (mouth widths): reach past the lips, height of the red run up from the lower lip, red share of the opening. */
  reach: number;
  band: number;
  fill: number;
  /** Gap between the inner lips (mouth widths), and the share of the opening that is dark / teeth. */
  open: number;
  dark: number;
  teeth: number;
  /** Mean skin lightness of the crop (0-1) and the colour noise on the skin. */
  light: number;
  noise: number;
  /** 0-1: how much the colour test is trusted on this frame (contrast, light, noise, head turn). */
  confidence: number;
}

export interface TongueTuning { sensitivity: number; inLevel: number; outLevel: number }

type Landmarks = ReadonlyArray<{ x: number; y: number }>;

export const TONGUE_CROP = 56;
/** Crop extent in mouth widths, around the mouth centre: across, above and below. */
const HALF_WIDTH = 0.95;
const ABOVE = 0.7;
const BELOW = 1.2;
const SCALE = TONGUE_CROP / (HALF_WIDTH * 2);
/** Below this crop lightness (skin mean, 0-1) the crop is blurred against sensor noise. */
const DIM_LIGHT = 0.3;

/** Mask values, for the debug view. */
export const MASK_NONE = 0;
export const MASK_SKIN = 1;
export const MASK_LIP = 2;
export const MASK_OPENING = 3;
export const MASK_TONGUE = 4;
export const MASK_TONGUE_INSIDE = 5;

// Face mesh lip contours, from the corner the image shows on the left (61) to the other (291).
const UPPER_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291];
const UPPER_INNER = [61, 78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 291];
const LOWER_INNER = [61, 78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 291];
const LOWER_OUTER = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291];

export class TongueDetector {
  readonly reading: TongueReading = { out: 0, up: 0, down: 0, left: 0, right: 0, raw: 0, contrast: 0, valid: false, reach: 0, band: 0, fill: 0, open: 0, dark: 0, teeth: 0, light: 0, noise: 0, confidence: 0 };
  /** The upright mouth crop of the last detection and what each pixel was taken for (see MASK_*). */
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly mask = new Uint8Array(TONGUE_CROP * TONGUE_CROP);
  /** Increases with every detection, so a viewer redraws only on news. */
  frame = 0;
  private readonly context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  private readonly upperOuter = new Float32Array(TONGUE_CROP);
  private readonly upperInner = new Float32Array(TONGUE_CROP);
  private readonly lowerInner = new Float32Array(TONGUE_CROP);
  private readonly lowerOuter = new Float32Array(TONGUE_CROP);
  private readonly contour = new Float32Array(26);
  private readonly extents = new Float32Array(TONGUE_CROP);
  /** The crop as RGB floats (blurred in dim light), then per pixel: balanced redness and lightness relative to the skin. */
  private readonly rgb = new Float32Array(TONGUE_CROP * TONGUE_CROP * 3);
  private readonly blurred = new Float32Array(TONGUE_CROP * TONGUE_CROP * 3);
  private readonly redness = new Float32Array(TONGUE_CROP * TONGUE_CROP);
  private readonly lightness = new Float32Array(TONGUE_CROP * TONGUE_CROP);
  private smoothedRaw = 0;
  /** Red height between the lips with the tongue in (the lower lip), mouth widths; see detect(). */
  private lipBase = 0.2;
  private smoothedX = 0;
  private smoothedY = 0;
  /** Consecutive detections whose extension passed the calibrated in-level (onset check). */
  private streak = 0;
  private capture?: { remaining: number; samples: number; sum: number; done: (level: number | undefined) => void };

  constructor() {
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = TONGUE_CROP;
      this.canvas = canvas;
    } else this.canvas = new OffscreenCanvas(TONGUE_CROP, TONGUE_CROP);
    this.context = this.canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  }

  /** Averages the raw extension of the next `frames` detections (e.g. tongue in, then out). */
  captureLevel(frames: number, done: (level: number | undefined) => void): void {
    this.capture?.done(undefined);
    this.capture = { remaining: frames, samples: 0, sum: 0, done };
  }

  get capturing(): boolean { return Boolean(this.capture); }

  /** Ends a capture that is not getting frames (no face): its callback gets undefined. */
  cancelCapture(): void {
    const capture = this.capture;
    this.capture = undefined;
    capture?.done(undefined);
  }

  /** Forgets the smoothing, e.g. when the face was lost. */
  reset(): void {
    this.smoothedRaw = this.smoothedX = this.smoothedY = 0;
    this.streak = 0;
    const reading = this.reading;
    reading.out = reading.up = reading.down = reading.left = reading.right = reading.raw = 0;
    reading.valid = false;
  }

  /**
   * Looks at the mouth in `source` (the camera frame, `width` x `height`)
   * with the face mesh `points` (normalized). `mirror` names sides the way
   * the mirrored avatar has them.
   */
  detect(source: CanvasImageSource, width: number, height: number, points: Landmarks, mirror: boolean, tuning: TongueTuning): TongueReading {
    const reading = this.reading;
    const context = this.context;
    if (!context || points.length < 400 || width <= 0 || height <= 0) { reading.valid = false; return reading; }
    // Mouth frame: u along the lips from corner 61 to 291, v down the face.
    const ax = points[61].x * width;
    const ay = points[61].y * height;
    const bx = points[291].x * width;
    const by = points[291].y * height;
    const mouthWidth = Math.hypot(bx - ax, by - ay);
    if (mouthWidth < 6) { reading.valid = false; return reading; }
    const ux = (bx - ax) / mouthWidth;
    const uy = (by - ay) / mouthWidth;
    const vx = -uy;
    const vy = ux;
    const cx = (points[13].x + points[14].x) / 2 * width;
    const cy = (points[13].y + points[14].y) / 2 * height;
    const scale = SCALE / mouthWidth;
    const offsetX = HALF_WIDTH * SCALE;
    const offsetY = ABOVE * SCALE;
    const e = offsetX - scale * (ux * cx + uy * cy);
    const f = offsetY - scale * (vx * cx + vy * cy);
    context.setTransform(scale * ux, scale * vx, scale * uy, scale * vy, e, f);
    context.drawImage(source, 0, 0, width, height);
    context.setTransform(1, 0, 0, 1, 0, 0);
    const pixels = context.getImageData(0, 0, TONGUE_CROP, TONGUE_CROP).data;
    const rgb = this.rgb;
    for (let index = 0, offset = 0; index < rgb.length; index += 3, offset += 4) {
      rgb[index] = pixels[offset]; rgb[index + 1] = pixels[offset + 1]; rgb[index + 2] = pixels[offset + 2];
    }
    const toCropX = (index: number) => scale * (ux * points[index].x * width + uy * points[index].y * height) + e;
    const toCropY = (index: number) => scale * (vx * points[index].x * width + vy * points[index].y * height) + f;
    this.traceContour(UPPER_OUTER, toCropX, toCropY, this.upperOuter);
    this.traceContour(UPPER_INNER, toCropX, toCropY, this.upperInner);
    this.traceContour(LOWER_INNER, toCropX, toCropY, this.lowerInner);
    this.traceContour(LOWER_OUTER, toCropX, toCropY, this.lowerOuter);
    const left = Math.max(0, Math.ceil(toCropX(61)));
    const right = Math.min(TONGUE_CROP - 1, Math.floor(toCropX(291)));
    const span = right - left;
    if (span < 8) { reading.valid = false; return reading; }
    // Head turned sideways: nose tip (1) off the middle of the face (234 / 454).
    const faceHalf = Math.abs(points[454].x - points[234].x) * width / 2;
    const yaw = faceHalf > 1 ? Math.abs(points[1].x * width - (points[454].x + points[234].x) * width / 2) / faceHalf : 0;

    const evaluation = this.evaluate(left, right, span, offsetY);
    if (!evaluation) { reading.valid = false; return reading; }
    const { contrast, light, noise } = evaluation;
    reading.contrast = contrast;
    reading.light = light;
    reading.noise = noise;

    // Without lip/skin contrast (a beard, coloured light), in the dark, through noise or
    // with the head turned far, the colour test means little: lower the confidence.
    // A mouth only a few pixels wide (far from the camera) is upscaled blur: lower it too.
    const confidence = clamp01((contrast - 0.01 - noise * 0.5) / 0.03)
      * clamp01((light - 0.012) / 0.03)
      * clamp01((0.9 - yaw) / 0.4)
      * clamp01((mouthWidth - 18) / 18);
    reading.confidence = confidence;
    const measured = this.extension(evaluation) * confidence;
    let raw = measured;
    // A tongue stays out for more than one detection: a single frame over the
    // in-level (a flash of red while talking) does not count yet.
    if (raw > tuning.inLevel) this.streak++;
    else this.streak = 0;
    if (this.streak < 2) raw = Math.min(raw, tuning.inLevel);
    this.smoothedRaw += (raw - this.smoothedRaw) * 0.55;
    const capture = this.capture;
    if (capture) {
      capture.sum += measured;
      capture.samples++;
      if (--capture.remaining <= 0) { this.capture = undefined; capture.done(capture.samples ? capture.sum / capture.samples : undefined); }
    }
    if (evaluation.total > 4) {
      this.smoothedX += ((evaluation.sumX / evaluation.total - offsetX) / SCALE - this.smoothedX) * 0.5;
      this.smoothedY += ((evaluation.sumY / evaluation.total - offsetY) / SCALE - this.smoothedY) * 0.5;
    }
    const span01 = Math.max(0.03, tuning.outLevel - tuning.inLevel);
    const out = clamp01((this.smoothedRaw - tuning.inLevel) / span01 * tuning.sensitivity);
    reading.raw = this.smoothedRaw;
    reading.out = out;
    reading.valid = true;
    // Sideways: the centre of the tongue pixels in half mouth widths. The
    // image's right is the user's left, which the mirrored avatar shows on its right.
    const side = clampRange(this.smoothedX / 0.35, -1, 1) * (mirror ? 1 : -1);
    reading.right = out * clamp01(side);
    reading.left = out * clamp01(-side);
    const upShare = evaluation.total > 0 ? evaluation.upward / evaluation.total : 0;
    reading.up = out * clamp01((upShare - 0.3) / 0.4);
    // Reaching well below the lip line points the tip down towards the chin.
    reading.down = out * clamp01((this.smoothedY - 0.55) / 0.4) * (1 - upShare);
    this.frame++;
    return reading;
  }

  /**
   * The colour references and the per-column measurements of one crop;
   * fills the mask. Undefined when the crop has too little skin or lip.
   */
  private evaluate(left: number, right: number, span: number, offsetY: number) {
    const reading = this.reading;
    const mask = this.mask;
    let rgb = this.rgb;
    // References: skin above the upper lip and beside the corners, and the upper lip itself.
    const isSkin = (x: number, y: number) => {
      if (x >= left && x <= right) {
        const top = this.upperOuter[x];
        return y < top - 0.08 * SCALE && y > top - 0.3 * SCALE;
      }
      return Math.abs(y - offsetY) < 0.15 * SCALE && (x < left - 0.12 * SCALE || x > right + 0.12 * SCALE);
    };
    const isLip = (x: number, y: number) => x > left + span * 0.2 && x < right - span * 0.2 && y > this.upperOuter[x] + 1 && y < this.upperInner[x] - 1;
    let skinLight = 0, skinCount = 0;
    for (let y = 0; y < TONGUE_CROP; y++) for (let x = 0; x < TONGUE_CROP; x++) {
      if (!isSkin(x, y)) continue;
      const offset = (y * TONGUE_CROP + x) * 3;
      skinLight += rgb[offset] + rgb[offset + 1] + rgb[offset + 2];
      skinCount++;
    }
    if (skinCount < 10) return undefined;
    // Dim light: sensor noise dominates single pixels, so average 3x3 first.
    const light = skinLight / skinCount / 765;
    if (light < DIM_LIGHT) { boxBlur(rgb, this.blurred); rgb = this.blurred; }
    let skinR = 0, skinG = 0, skinB = 0;
    skinCount = 0;
    mask.fill(MASK_NONE);
    for (let y = 0; y < TONGUE_CROP; y++) for (let x = 0; x < TONGUE_CROP; x++) {
      if (!isSkin(x, y)) continue;
      const offset = (y * TONGUE_CROP + x) * 3;
      skinR += rgb[offset]; skinG += rgb[offset + 1]; skinB += rgb[offset + 2];
      skinCount++;
      mask[y * TONGUE_CROP + x] = MASK_SKIN;
    }
    skinR = skinR / skinCount + 1;
    skinG = skinG / skinCount + 1;
    skinB = skinB / skinCount + 1;
    // Balanced on the skin: skin comes out grey (redness 0, lightness 1) under any light colour.
    const redness = this.redness;
    const lightness = this.lightness;
    for (let index = 0, offset = 0; index < redness.length; index++, offset += 3) {
      const r = rgb[offset] / skinR, g = rgb[offset + 1] / skinG, b = rgb[offset + 2] / skinB;
      const sum = r + g + b + 0.01;
      redness[index] = (r - g) / sum;
      lightness[index] = sum / 3;
    }
    let lipRed = 0, lipCount = 0, skinVariance = 0;
    for (let y = 0; y < TONGUE_CROP; y++) for (let x = 0; x < TONGUE_CROP; x++) {
      const index = y * TONGUE_CROP + x;
      if (mask[index] === MASK_SKIN) skinVariance += redness[index] * redness[index];
      else if (x >= left && x <= right && isLip(x, y)) { lipRed += redness[index]; lipCount++; mask[index] = MASK_LIP; }
    }
    if (lipCount < 6) return undefined;
    lipRed /= lipCount;
    const noise = Math.sqrt(skinVariance / skinCount);
    const contrast = lipRed;
    // Halfway from skin to lip, never closer to skin than this (lips as pale as skin), and above the noise.
    const threshold = Math.max(0.025, contrast * 0.5, noise * 1.6);
    // The inside of the mouth is unlit in dim light: only the darkest of it is taken for dark.
    const darkLimit = light < DIM_LIGHT ? 0.28 : 0.38;
    const isTongue = (x: number, y: number) => {
      const index = y * TONGUE_CROP + x;
      return lightness[index] > darkLimit && redness[index] > threshold;
    };
    // Past the lips the tongue covers skin: it has to be nearly as red as the lips there,
    // or a warm chin (or colour bleeding in a blurred dark crop) reads as a tongue.
    const outsideThreshold = Math.max(threshold, contrast * 0.7);
    const isTongueOutside = (x: number, y: number) => {
      const index = y * TONGUE_CROP + x;
      return lightness[index] > darkLimit && redness[index] > outsideThreshold;
    };
    // Teeth: as light as skin or lighter and not red (white balanced on skin, they come out bluish).
    const isTeeth = (index: number) => lightness[index] > 0.8 && redness[index] < Math.min(threshold * 0.4, contrast * 0.15);

    const extents = this.extents;
    let total = 0, sumX = 0, sumY = 0, openingRed = 0, opening = 0, upward = 0;
    let centralOpening = 0, dark = 0, teeth = 0, runSum = 0, runColumns = 0, gapSum = 0;
    const margin = Math.round(span * 0.12);
    for (let x = left; x <= right; x++) {
      extents[x] = 0;
      const central = x >= left + margin && x <= right - margin;
      const middle = x >= left + span * 0.3 && x <= right - span * 0.3;
      // Inside the opening.
      const openTop = Math.ceil(this.upperInner[x]);
      const openBottom = Math.floor(this.lowerInner[x]);
      for (let y = Math.max(0, openTop); y <= Math.min(TONGUE_CROP - 1, openBottom); y++) {
        opening++;
        const index = y * TONGUE_CROP + x;
        const red = isTongue(x, y);
        if (red) { openingRed++; mask[index] = MASK_TONGUE_INSIDE; }
        else mask[index] = MASK_OPENING;
        if (middle) {
          centralOpening++;
          if (lightness[index] <= darkLimit) dark++;
          else if (!red && isTeeth(index)) teeth++;
        }
      }
      if (!central) continue;
      if (middle) {
        // One continuous run of tongue colour up from the lower outer lip (MediaPipe often wraps
        // the lower lip contour around a tongue held out, so it starts below the lip): a tongue
        // lying over the lower lip climbs in one piece, a wide open mouth breaks it at the teeth or the dark.
        let top = -1;
        let misses = 0;
        for (let y = Math.min(TONGUE_CROP - 1, Math.floor(this.lowerOuter[x])); y >= Math.max(0, Math.floor(this.upperInner[x]) - 1); y--) {
          const index = y * TONGUE_CROP + x;
          if (isTongue(x, y)) { misses = 0; top = y; }
          else if (lightness[index] <= darkLimit || isTeeth(index) || ++misses > 1) break;
        }
        runSum += top >= 0 ? Math.max(0, this.lowerOuter[x] - top) : 0;
        gapSum += Math.max(0, this.lowerInner[x] - this.upperInner[x]);
        runColumns++;
      }
      // Below the lower lip: run down while the pixels stay tongue-coloured (one miss allowed).
      let reach = 0;
      let misses = 0;
      const start = Math.max(0, Math.floor(this.lowerOuter[x]) - 1);
      for (let y = start; y < TONGUE_CROP; y++) {
        if (isTongueOutside(x, y)) {
          misses = 0;
          reach = y - this.lowerOuter[x];
          if (y > this.lowerOuter[x] + 1) { mask[y * TONGUE_CROP + x] = MASK_TONGUE; total++; sumX += x; sumY += y; }
        } else if (++misses > 1) break;
      }
      // Above the upper lip, the same upwards.
      let reachUp = 0;
      misses = 0;
      for (let y = Math.min(TONGUE_CROP - 1, Math.ceil(this.upperOuter[x]) + 1); y >= 0; y--) {
        if (isTongueOutside(x, y)) {
          misses = 0;
          reachUp = this.upperOuter[x] - y;
          if (y < this.upperOuter[x] - 1) { mask[y * TONGUE_CROP + x] = MASK_TONGUE; total++; sumX += x; sumY += y; upward++; }
        } else if (++misses > 1) break;
      }
      extents[x] = Math.max(0, reach, reachUp * 0.9);
    }
    // The extension: a high quantile over the central columns, robust to a stray column.
    let best = 0, second = 0, third = 0;
    for (let x = left + margin; x <= right - margin; x++) {
      const value = extents[x];
      if (value > best) { third = second; second = best; best = value; }
      else if (value > second) { third = second; second = value; }
      else if (value > third) third = value;
    }
    const filled = opening > 0 ? openingRed / opening : 0;
    const openHeight = opening / Math.max(1, span) / SCALE;
    reading.reach = third / SCALE;
    reading.fill = filled * Math.min(openHeight, 0.4);
    reading.open = runColumns ? gapSum / runColumns / SCALE : 0;
    reading.dark = centralOpening ? dark / centralOpening : 0;
    reading.teeth = centralOpening ? teeth / centralOpening : 0;
    const run = runColumns ? runSum / runColumns / SCALE : 0;
    reading.band = run;
    return { contrast, light, noise, run, filled, total, sumX, sumY, upward };
  }

  /** The uncalibrated extension of one evaluated crop (mouth widths); see the file comment. */
  private extension(evaluation: { run: number; filled: number }): number {
    const reading = this.reading;
    // The continuous red height counts above this user's own lower lip,
    // learned as a slow floor: it drops at once and rises over about 20 s.
    const run = evaluation.run;
    if (run < this.lipBase) this.lipBase += (run - this.lipBase) * 0.3;
    else this.lipBase += (run - this.lipBase) * 0.004;
    // Red climbing from the lower lip counts only with red in the opening too: a pout or
    // thick lips pushed forward make a tall red lower lip with nothing between the lips.
    const between = Math.max(0, run - this.lipBase) * clamp01((reading.fill - 0.03) / 0.07);
    // A wide open mouth (a yawn, singing) shows its own tongue, gums and palate: the wider it
    // opens the less the red inside counts, until only a tongue reaching past the lip does.
    const wide = clamp01((reading.open - 0.5) / 0.3);
    let raw = reading.reach + (between + reading.fill * 0.35) * (1 - 0.8 * wide);
    // And from half open on, the more of the opening must be tongue rather than dark or
    // teeth (a tongue held out covers the lower teeth; a yawn shows them).
    const open = clamp01((reading.open - 0.4) / 0.3);
    if (open > 0) raw *= 1 - open * clamp01((reading.dark - 0.15 + reading.teeth * 6 - (evaluation.filled - 0.6)) * 2);
    return raw;
  }

  /** The contour's y at every crop column it spans (linear between the landmarks). */
  private traceContour(indices: readonly number[], toX: (index: number) => number, toY: (index: number) => number, out: Float32Array): void {
    const contour = this.contour;
    const count = indices.length;
    for (let index = 0; index < count; index++) { contour[index * 2] = toX(indices[index]); contour[index * 2 + 1] = toY(indices[index]); }
    let segment = 0;
    for (let x = 0; x < TONGUE_CROP; x++) {
      while (segment < count - 2 && contour[(segment + 1) * 2] < x) segment++;
      const x0 = contour[segment * 2], y0 = contour[segment * 2 + 1];
      const x1 = contour[(segment + 1) * 2], y1 = contour[(segment + 1) * 2 + 1];
      const t = x1 - x0 > 1e-3 ? clampRange((x - x0) / (x1 - x0), 0, 1) : 0;
      out[x] = y0 + (y1 - y0) * t;
    }
  }
}

/** 3x3 box blur of an RGB crop (edges clamped). */
function boxBlur(source: Float32Array, out: Float32Array): void {
  const size = TONGUE_CROP;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const offset = (clampRange(y + dy, 0, size - 1) * size + clampRange(x + dx, 0, size - 1)) * 3;
      r += source[offset]; g += source[offset + 1]; b += source[offset + 2];
    }
    const offset = (y * size + x) * 3;
    out[offset] = r / 9; out[offset + 1] = g / 9; out[offset + 2] = b / 9;
  }
}

function clamp01(value: number): number { return Math.min(1, Math.max(0, value)); }
function clampRange(value: number, min: number, max: number): number { return Math.min(max, Math.max(min, value)); }
