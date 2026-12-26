/**
 * Blink with both eyes (no winks): for people who never wink, both of the
 * avatar's eyes follow the more closed one. Works on the finished tracking, so
 * the web and the native engine, and everything that reads the blinks (VRM,
 * Perfect Sync, the expression mapping, VTube Studio, VRChat, PNGTuber), get
 * the same eyes; the eye calibration reads its own raw cues and never sees it.
 *
 * The levels that arrive are already checked per eye (combineEyes in
 * eye-openness.ts): one eye alone counts as closed only when its blendshape and
 * its lid gap agree. What that cannot tell is an eye that keeps reading closed
 * or narrowed (a glasses frame, hair, a dim room), which would now shut both:
 *
 * - An eye that has been more closed than the other for longer than a blink is
 *   misread by that much, since this user does not wink. Only what it closes
 *   beyond that counts, so it still takes part in the next blink.
 * - With the head turned, the eye on the far side is hidden first: when it is
 *   the more closed one, the eye towards the camera decides.
 */
import type { TrackingData } from './tracking-data';

export const EYE_LINK_TUNING = {
  /** One eye alone more closed for this long (ms) is a misread, not a blink; it is let go over `easeMs`. */
  blinkMs: 450,
  easeMs: 150,
  /** With the more open eye past this closure both are closing: says nothing about a misread eye. */
  closing: 0.35,
  /** Head turn (radians) from which the far eye counts less, and where it no longer does. */
  turnFrom: 0.3,
  turnTo: 0.45
};

/** The smallest value over the last `blinkMs`: how much more closed an eye has stayed all that time. */
class SteadyExcess {
  private times: number[] = [0];
  private values: number[] = [0];
  level = 0;

  reset(): void { this.times = [0]; this.values = [0]; this.level = 0; }

  update(excess: number, clock: number, delta: number): void {
    while (this.values.length && this.values[this.values.length - 1] >= excess) { this.values.pop(); this.times.pop(); }
    this.values.push(excess);
    this.times.push(clock);
    while (this.times.length > 1 && this.times[0] < clock - EYE_LINK_TUNING.blinkMs) { this.times.shift(); this.values.shift(); }
    // The eye reading open again counts at once; a misread is let go gently.
    this.level = Math.min(this.values[0], this.level + delta / EYE_LINK_TUNING.easeMs);
  }
}

export class EyeLink {
  private readonly steady = [new SteadyExcess(), new SteadyExcess()];
  /** Runs only while the more open eye is open (ms). */
  private clock = 0;
  private lastTime = -Infinity;
  private readonly out = {} as TrackingData;
  private readonly shapes: Record<string, number> = {};

  reset(): void {
    for (const steady of this.steady) steady.reset();
    this.clock = 0;
    this.lastTime = -Infinity;
  }

  /** `data` with both eyes linked, at `now` (ms), in a reused object. `mirrored`: the avatar's left eye is the user's right one. */
  apply(data: TrackingData, mirrored: boolean, now: number): TrackingData {
    const elapsed = now - this.lastTime;
    if (!(elapsed >= 0 && elapsed < 500)) this.reset();
    const delta = Number.isFinite(this.lastTime) ? Math.min(100, now - this.lastTime) : 0;
    this.lastTime = now;
    const eyes = [data.blinkLeft, data.blinkRight];
    // The head's own right turns away from the camera at a positive yaw.
    const far = (data.headYaw > 0) === mirrored ? 0 : 1;
    const hidden = clamp01((Math.abs(data.headYaw) - EYE_LINK_TUNING.turnFrom) / (EYE_LINK_TUNING.turnTo - EYE_LINK_TUNING.turnFrom));
    if (eyes[far] > eyes[1 - far]) eyes[far] += (eyes[1 - far] - eyes[far]) * hidden;
    const low = Math.min(eyes[0], eyes[1]);
    const learning = low <= EYE_LINK_TUNING.closing;
    if (learning) this.clock += delta;
    let closure = low;
    for (let eye = 0; eye < 2; eye++) {
      const steady = this.steady[eye];
      if (learning) steady.update(eyes[eye] - low, this.clock, delta);
      // What is left of its range above the misread part (0.9: full closures are let go gradually too).
      closure = Math.max(closure, Math.min(1, (eyes[eye] - steady.level) / (1 - 0.9 * steady.level)));
    }
    Object.assign(this.out, data);
    this.out.blinkLeft = this.out.blinkRight = closure;
    return this.out;
  }

  /**
   * The blendshapes to go with it, in a reused object: the linked blink on both sides, and one
   * level of squint and wide eyes, which move the lids too. Without a face (no shapes) nothing changes.
   */
  applyShapes(shapes: Readonly<Record<string, number>>, linked: TrackingData): Readonly<Record<string, number>> {
    if (shapes.eyeBlinkLeft === undefined) return shapes;
    const out = this.shapes;
    for (const name in out) if (!(name in shapes)) delete out[name];
    Object.assign(out, shapes);
    out.eyeBlinkLeft = out.eyeBlinkRight = linked.blinkLeft;
    out.eyeSquintLeft = out.eyeSquintRight = ((shapes.eyeSquintLeft ?? 0) + (shapes.eyeSquintRight ?? 0)) / 2;
    out.eyeWideLeft = out.eyeWideRight = ((shapes.eyeWideLeft ?? 0) + (shapes.eyeWideRight ?? 0)) / 2;
    return out;
  }
}

function clamp01(value: number): number { return Math.min(1, Math.max(0, value)); }
