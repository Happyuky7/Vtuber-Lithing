/**
 * How closed each eye is, from three cues that fail in different ways:
 *
 * - MediaPipe's eyeBlink blendshape: quick and sure of a full blink, but it
 *   barely moves for a squint, a sleepy or a smiling eye, and in a dark room it
 *   rarely goes past half even for a closed eye.
 * - the lid gap of the 478-point mesh over the eye's width, measured in 3D so
 *   a turned or tilted head does not read as a closing eye: follows every
 *   level in between, noisier.
 * - the lid gap over the iris diameter: a second geometric scale, steadier
 *   when the eye corners are hidden by a glasses frame.
 *
 * Each cue is mapped onto 0 (open) .. 1 (closed) between this user's own open
 * and closed levels, then they are averaged by how much each was worth on
 * labelled footage (normal, dark room with monitor light, glasses). The levels
 * come from the eye calibration when there is one; otherwise they adapt: the
 * open level follows the usual open eye within seconds, the closed level is
 * learnt from blinks and relaxes slowly back to a default span.
 *
 * Pure and allocation-free per frame, so the web tracker runs it in
 * face-tracker.ts and the native tracker runs the same steps (lithing-tracking
 * eyes.rs); keep the two in step.
 */

/** One cue's open and closed level for one eye, in the cue's own units. */
export interface CueRange { open: number; closed: number }

/** One eye's calibrated levels (see captureEyeCalibration). */
export interface EyeRange { blink: CueRange; gap: CueRange; iris: CueRange }

/**
 * The eye calibration: the user's eyes open and closed, measured once on
 * this machine. `right` and `left` are the user's own eyes, whatever the
 * mirroring.
 */
export interface EyeCalibration { right: EyeRange; left: EyeRange; capturedAt: number }

/** One eye's raw cues of one face frame. */
export interface EyeCues {
  /** eyeBlink blendshape score of this eye. */
  blink: number;
  /** Lid gap over eye width (3D, aspect-corrected). */
  gap: number;
  /** Lid gap over iris diameter (0 when the mesh has no iris points). */
  iris: number;
}

/** What the Debug tab shows per eye, and what the eye calibration samples. */
export interface EyeDebug extends EyeCues {
  /** Geometric openness, 0 closed .. 1 open (the lid gap between its closed and open level). */
  geometry: number;
  /** Fused closure before the curve, 0 open .. 1 closed. */
  fused: number;
  /** The closure sent on (after the curve and the calm filter). */
  output: number;
  /** The lid gap range in use, in the gap's units. */
  gapOpen: number;
  gapClosed: number;
  /** Whether the levels start from the eye calibration (else they adapt from defaults). */
  calibrated: boolean;
}

/** Both eyes of the last face frame; `frame` counts face frames so readers can tell new ones. */
export interface EyesDebugInfo { frame: number; right: EyeDebug; left: EyeDebug }

export function createEyesDebug(): EyesDebugInfo {
  const eye = (): EyeDebug => ({ blink: 0, gap: 0, iris: 0, geometry: 1, fused: 0, output: 0, gapOpen: 0, gapClosed: 0, calibrated: false });
  return { frame: 0, right: eye(), left: eye() };
}

/** Mesh points of each eye: corners, three upper / lower lid pairs, iris centre and ring. */
const EYE_POINTS = [
  // The user's right eye (left in the camera image).
  { corners: [33, 133], upper: [160, 159, 158], lower: [144, 145, 153], ring: [469, 470, 471, 472] },
  // The user's left eye.
  { corners: [263, 362], upper: [387, 386, 385], lower: [373, 374, 380], ring: [474, 475, 476, 477] }
] as const;

type Point3 = { x: number; y: number; z?: number };

/**
 * The geometric cues of one eye (0 the user's right, 1 the left) from the
 * face mesh. `aspect` is the frame's height / width, so x and y are in the
 * same unit. Writes into `out` and returns it.
 */
export function measureEyeGeometry(points: ArrayLike<Point3>, eye: 0 | 1, aspect: number, out: EyeCues): EyeCues {
  const spec = EYE_POINTS[eye];
  const distance = (a: number, b: number): number => {
    const p = points[a], q = points[b];
    return Math.hypot(p.x - q.x, (p.y - q.y) * aspect, (p.z ?? 0) - (q.z ?? 0));
  };
  const width = Math.max(1e-4, distance(spec.corners[0], spec.corners[1]));
  let gap = 0;
  for (let index = 0; index < 3; index++) gap += distance(spec.upper[index], spec.lower[index]);
  gap /= 3;
  out.gap = gap / width;
  if (points.length > spec.ring[3]) {
    // The ring's opposite points, in the image plane: the iris is a disc facing the camera.
    const flat = (a: number, b: number): number => Math.hypot(points[a].x - points[b].x, (points[a].y - points[b].y) * aspect);
    const iris = (flat(spec.ring[0], spec.ring[2]) + flat(spec.ring[1], spec.ring[3])) / 2;
    let flatGap = 0;
    for (let index = 0; index < 3; index++) flatGap += flat(spec.upper[index], spec.lower[index]);
    out.iris = iris > 1e-4 ? flatGap / 3 / iris : 0;
  } else {
    out.iris = 0;
  }
  return out;
}

/**
 * Tuning, fitted on hand-labelled footage (open / half / closed per eye, in
 * normal light and darkened to a monitor-lit night room, with and without
 * glasses) for the lowest error with few missed blinks, few drooping open
 * eyes and little flicker. Keep eyes.rs in lithing-tracking in step.
 */
export const EYE_TUNING = {
  /** Open level before calibration or adaptation. */
  prior: { blink: 0.12, gap: 0.27, iris: 0.62 },
  /**
   * Span to the closed level before the first blink, and the one it relaxes
   * back to: narrow, so a dark room's shallow blink still reads as closed;
   * blinks widen it. Absolute for the blendshape, a fraction of the open
   * level for the gaps.
   */
  initialSpan: { blink: 0.16, gap: 0.4, iris: 0.4 },
  /** The same in low light mode, where a closed eye's cues barely move. */
  initialSpanDark: { blink: 0.2, gap: 0.4, iris: 0.24 },
  /** Smallest span between the open and closed level. */
  minSpan: { blink: 0.14, gap: 0.3, iris: 0.24 },
  /**
   * Cue weights: [blink, gap, iris], plain / glasses / low light. On the
   * labelled footage glasses did not hurt the geometric cues more than the
   * blendshape (both lost about as much), so glasses mode keeps the plain
   * weights; in a dark room the blendshape and the eye-width gap fall apart
   * first and the iris-scaled gap holds best.
   */
  weights: { plain: [1, 1.4, 1], glasses: [1, 1.4, 1], dark: [1, 0.7, 1.4] },
  /** The open level: quantile of open frames it tracks, speed (spans per second), and the closure of the other cues below which a frame counts as open. */
  openQuantile: 0.8,
  openRate: 0.5,
  openGate: 0.25,
  /**
   * Way out of a lock: when the light drops, every cue can read a little
   * closed at once, so none counts a frame as open and the open levels stay
   * at the bright ones (the avatar's eye stays shut). After `recoverAfter`
   * seconds of an eye reading not open (far longer than a blink), its open
   * levels ease towards what the camera sees now, with `recoverTime` seconds
   * of time constant.
   */
  recoverAfter: 4,
  recoverTime: 3,
  /** The closed level: how fast a blink widens it (per second), how fast it narrows back, and the other cues' closure a blink needs. */
  closedAttack: 2,
  closedRelax: 0.1,
  closedGate: 0.8,
  /** How much of the calibrated open-to-closed span counts as fully closed. */
  calibratedReach: 0.6,
  /** The response curve at the default sensitivity: closure below `deadZone` shows open, above `full` closed. */
  curve: { deadZone: 0.2, full: 0.83 },
  /** The calm filter: changes smaller than this are eased (seconds of time constant at zero change). */
  calmBand: 0.14,
  calmTime: 0.15,
  /** The calm filter in low light mode, where the landmarks are noisier (and come less often). */
  calmTimeDark: 0.2,
  calmBandDark: 0.25
};

/**
 * The response curve of the "Eye openness" setting: `sensitivity` 0..1
 * (0.5 default). Higher shows smaller lid movements and closes the avatar's
 * eye earlier; the open end always keeps a small dead zone so an open eye
 * never droops.
 */
export function eyeCurve(closure: number, sensitivity: number): number {
  const shift = 0.5 - Math.min(1, Math.max(0, sensitivity));
  const deadZone = Math.max(0.02, EYE_TUNING.curve.deadZone + shift * 0.16);
  const full = EYE_TUNING.curve.full + shift * 0.24;
  return Math.min(1, Math.max(0, (closure - deadZone) / (full - deadZone)));
}

interface CueState { open: number; closed: number; calibrated: boolean }
/** `shut`: seconds the eye has read not open (leaks away while it reads open). */
interface EyeState { blink: CueState; gap: CueState; iris: CueState; calm: number; shut: number }

function eyeState(initialSpan: typeof EYE_TUNING.initialSpan): EyeState {
  const { prior } = EYE_TUNING;
  return {
    blink: { open: prior.blink, closed: prior.blink + initialSpan.blink, calibrated: false },
    gap: { open: prior.gap, closed: prior.gap * (1 - initialSpan.gap), calibrated: false },
    iris: { open: prior.iris, closed: prior.iris * (1 - initialSpan.iris), calibrated: false },
    calm: 0,
    shut: 0
  };
}

/** Where `value` sits between a cue's open (0) and closed (1) level. */
function closureOf(value: number, state: CueState): number {
  const span = state.closed - state.open;
  return Math.abs(span) < 1e-6 ? 0 : Math.min(1.25, Math.max(-0.25, (value - state.open) / span));
}

export class EyeOpenness {
  private readonly eyes: [EyeState, EyeState] = [eyeState(EYE_TUNING.initialSpan), eyeState(EYE_TUNING.initialSpan)];
  private calibration?: EyeCalibration;
  private sensitivity = 0.5;
  private glasses = false;
  private lowLight = false;
  private lastTime = -Infinity;
  readonly debug: EyesDebugInfo = createEyesDebug();

  setCalibration(calibration: EyeCalibration | undefined): void {
    this.calibration = calibration;
    this.reset();
  }
  setSensitivity(sensitivity: number): void { this.sensitivity = Math.min(1, Math.max(0, sensitivity)); }
  setGlasses(enabled: boolean): void { this.glasses = enabled; }
  setLowLight(enabled: boolean): void { this.lowLight = enabled; }

  private initialSpan(): typeof EYE_TUNING.initialSpan { return this.lowLight ? EYE_TUNING.initialSpanDark : EYE_TUNING.initialSpan; }

  /** Back to the calibrated (or default) levels, as on a new camera start. */
  reset(): void {
    for (let eye = 0; eye < 2; eye++) {
      const state = this.eyes[eye] = eyeState(this.initialSpan());
      const range = this.calibration?.[eye === 0 ? 'right' : 'left'];
      if (!range) continue;
      for (const cue of ['blink', 'gap', 'iris'] as const) {
        state[cue].open = range[cue].open;
        // Eyes shut on purpose for the calibration close further than in a blink.
        state[cue].closed = range[cue].open + (range[cue].closed - range[cue].open) * EYE_TUNING.calibratedReach;
        state[cue].calibrated = true;
      }
    }
    this.lastTime = -Infinity;
  }

  /**
   * One face frame at `time` (ms): the cues of the user's right and left eye.
   * Returns the closure of each eye (0 open .. 1 closed) after the curve and
   * the calm filter, into `out` ([right, left]).
   */
  update(right: EyeCues, left: EyeCues, time: number, out: [number, number]): [number, number] {
    const dt = Number.isFinite(this.lastTime) ? Math.min(0.25, Math.max(0.001, (time - this.lastTime) / 1000)) : 1 / 30;
    const first = !Number.isFinite(this.lastTime);
    this.lastTime = time;
    const weights = this.lowLight ? EYE_TUNING.weights.dark : this.glasses ? EYE_TUNING.weights.glasses : EYE_TUNING.weights.plain;
    const spans = this.initialSpan();
    for (let eye = 0; eye < 2; eye++) {
      const cues = eye === 0 ? right : left;
      const state = this.eyes[eye];
      const hasIris = cues.iris > 0;
      const blinkClosure = closureOf(cues.blink, state.blink);
      const gapClosure = closureOf(cues.gap, state.gap);
      const irisClosure = hasIris ? closureOf(cues.iris, state.iris) : 0;
      const irisWeight = hasIris ? weights[2] : 0;
      const fused = Math.min(1, Math.max(0, (blinkClosure * weights[0] + gapClosure * weights[1] + irisClosure * irisWeight) / (weights[0] + weights[1] + irisWeight)));
      // Each cue learns from frames the other cues vouch for, so one cue's glitch cannot teach itself.
      const geometric = hasIris ? (gapClosure * weights[1] + irisClosure * weights[2]) / (weights[1] + weights[2]) : gapClosure;
      state.shut = fused < EYE_TUNING.openGate ? Math.max(0, state.shut - 2 * dt) : state.shut + dt;
      const recover = state.shut > EYE_TUNING.recoverAfter ? 1 - Math.exp(-dt / EYE_TUNING.recoverTime) : 0;
      this.adapt(state.blink, cues.blink, geometric, dt, spans.blink, EYE_TUNING.minSpan.blink, false, recover);
      this.adapt(state.gap, cues.gap, blinkClosure, dt, spans.gap, EYE_TUNING.minSpan.gap, true, recover);
      if (hasIris) this.adapt(state.iris, cues.iris, Math.max(blinkClosure, gapClosure), dt, spans.iris, EYE_TUNING.minSpan.iris, true, recover);
      const shaped = eyeCurve(fused, this.sensitivity);
      // Calm: a big change (a blink) passes at once, a small one (noise at
      // the half-closed level) is eased in over a few frames.
      const change = shaped - state.calm;
      const calmTime = this.lowLight ? EYE_TUNING.calmTimeDark : EYE_TUNING.calmTime;
      const calmBand = this.lowLight ? EYE_TUNING.calmBandDark : EYE_TUNING.calmBand;
      const gain = first ? 1 : 1 - Math.exp(-dt / calmTime * Math.max(0.25, Math.abs(change) / calmBand) ** 2);
      state.calm += change * Math.min(1, Math.abs(change) >= calmBand ? 1 : gain);
      out[eye] = state.calm;
      const debug = eye === 0 ? this.debug.right : this.debug.left;
      debug.blink = cues.blink;
      debug.gap = cues.gap;
      debug.iris = cues.iris;
      debug.geometry = 1 - Math.min(1, Math.max(0, gapClosure));
      debug.fused = fused;
      debug.output = state.calm;
      debug.gapOpen = state.gap.open;
      debug.gapClosed = state.gap.closed;
      debug.calibrated = state.gap.calibrated;
    }
    this.debug.frame++;
    return out;
  }

  /**
   * Moves a cue's levels with this frame. The open level follows open
   * frames (quickly towards more open, slowly towards less); a confident
   * closure teaches the closed level, which otherwise relaxes back to the
   * default span. Calibrated levels only widen. `recover` (0..1) eases the
   * open level towards this frame regardless, out of a lock (see recoverAfter).
   */
  private adapt(state: CueState, value: number, others: number, dt: number, initialSpan: number, minSpan: number, relative: boolean, recover: number): void {
    // +1 when larger values mean a more closed eye (the blendshape), -1 for the gaps.
    const direction = state.closed > state.open ? 1 : -1;
    const tuning = EYE_TUNING;
    const span = Math.abs(state.closed - state.open);
    // The open level: a running quantile of the frames the other cues call
    // open, so it sits a little on the open side of the usual open eye.
    if (others < tuning.openGate) {
      const step = tuning.openRate * span * dt * (state.calibrated ? 0.25 : 1);
      const moreOpen = (state.open - value) * direction > 0;
      state.open += direction * (moreOpen ? -step * tuning.openQuantile : step * (1 - tuning.openQuantile));
    }
    if (recover > 0) state.open += (value - state.open) * recover;
    // The closed level: the envelope of closures the other cues agree with
    // (blinks), relaxing slowly back to a narrow span between them.
    const beyond = (value - state.closed) * direction > 0;
    if (beyond && others > tuning.closedGate) {
      state.closed += (value - state.closed) * (1 - Math.exp(-tuning.closedAttack * dt));
    } else if (!state.calibrated) {
      const relaxed = state.open + direction * (relative ? Math.abs(state.open) * initialSpan : initialSpan);
      if ((state.closed - relaxed) * direction > 0) state.closed += (relaxed - state.closed) * (1 - Math.exp(-tuning.closedRelax * dt));
    }
    const least = relative ? Math.abs(state.open) * minSpan : minSpan;
    if ((state.closed - state.open) * direction < least) state.closed = state.open + direction * least;
  }
}

/** Collects open and closed samples of both eyes for the eye calibration. */
export class EyeCalibrationCapture {
  private readonly samples: Record<'open' | 'closed', number[][]> = { open: [], closed: [] };

  add(kind: 'open' | 'closed', right: EyeCues, left: EyeCues): void {
    this.samples[kind].push([right.blink, right.gap, right.iris, left.blink, left.gap, left.iris]);
  }

  count(kind: 'open' | 'closed'): number { return this.samples[kind].length; }

  /**
   * The calibration from the samples (medians, so a blink while looking at
   * the camera or a peek while closed does not shift it), or undefined when
   * either set is short or the eyes did not change between the two.
   */
  result(now = Date.now()): EyeCalibration | undefined {
    const { open, closed } = this.samples;
    if (open.length < 8 || closed.length < 8) return undefined;
    const median = (rows: number[][], column: number): number => {
      const values = rows.map((row) => row[column]).sort((a, b) => a - b);
      return values[values.length >> 1];
    };
    const range = (offset: number): EyeRange | undefined => {
      const cue = (column: number): CueRange => ({ open: median(open, offset + column), closed: median(closed, offset + column) });
      const result = { blink: cue(0), gap: cue(1), iris: cue(2) };
      // The lid gap must have shrunk clearly, else the eyes were not closed (or not found).
      if (result.gap.closed > result.gap.open * 0.88) return undefined;
      // Each cue keeps at least its minimum span the right way round.
      result.blink.closed = Math.max(result.blink.closed, result.blink.open + EYE_TUNING.minSpan.blink);
      result.gap.closed = Math.min(result.gap.closed, result.gap.open * (1 - EYE_TUNING.minSpan.gap));
      result.iris.closed = Math.min(result.iris.closed, result.iris.open * (1 - EYE_TUNING.minSpan.iris));
      return result;
    };
    const right = range(0), left = range(3);
    return right && left ? { right, left, capturedAt: now } : undefined;
  }
}

/** A stored calibration, checked field by field (it comes from local storage or an imported file). */
export function normalizeEyeCalibration(value: unknown): EyeCalibration | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  const cue = (raw: unknown): CueRange | undefined => {
    const r = raw as Record<string, unknown> | undefined;
    return r && finite(r.open) && finite(r.closed) ? { open: r.open, closed: r.closed } : undefined;
  };
  const eye = (raw: unknown): EyeRange | undefined => {
    const r = raw as Record<string, unknown> | undefined;
    if (!r) return undefined;
    const blink = cue(r.blink), gap = cue(r.gap), iris = cue(r.iris);
    return blink && gap && iris ? { blink, gap, iris } : undefined;
  };
  const right = eye(record.right), left = eye(record.left);
  return right && left ? { right, left, capturedAt: finite(record.capturedAt) ? record.capturedAt : 0 } : undefined;
}
