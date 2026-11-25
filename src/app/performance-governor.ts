/**
 * Automatic performance (the "Adaptive performance" switch). Once a second it
 * looks at how the last second went and moves one step down when something is
 * short, one step up when there is room. Rendering and detection are watched
 * apart, because they run short for different reasons and relieving one does
 * not help the other:
 *
 * - Rendering is short when frames are missed against the render cap or the
 *   app's own work fills most of each frame. It gives up, in order, the render
 *   resolution, the render rate, and how often the spring bones (hair,
 *   clothes) step.
 * - Detection is short when it falls behind the rate asked for while the
 *   camera does deliver it and the detector is busy most of the time (a weak
 *   CPU, or a game sharing the GPU and CPU). It gives up the hand rate first,
 *   then the face rate. Lowering the render for it only made the avatar choppy
 *   without detecting any faster.
 *
 * Going down takes two short seconds in a row; coming back up takes several
 * comfortable ones, and longer after each step that had to be taken back, so
 * it settles instead of see-sawing.
 */
export interface PerformanceLevel {
  /** Fraction of the render size kept (see AvatarRenderer.setRenderScale). */
  renderScale: number;
  /** Highest render rate (0 = no extra cap). */
  fpsCap: number;
  /** Spring bone steps per second (0 = every frame). */
  springRate: number;
  /** Fractions of the hand and face detection rates kept. */
  handRate: number;
  faceRate: number;
}

type RenderStep = Pick<PerformanceLevel, 'renderScale' | 'fpsCap' | 'springRate'>;
type DetectionStep = Pick<PerformanceLevel, 'handRate' | 'faceRate'>;

const RENDER_STEPS: readonly RenderStep[] = [
  { renderScale: 1, fpsCap: 0, springRate: 0 },
  { renderScale: 0.85, fpsCap: 0, springRate: 0 },
  { renderScale: 0.7, fpsCap: 0, springRate: 0 },
  { renderScale: 0.7, fpsCap: 45, springRate: 0 },
  { renderScale: 0.7, fpsCap: 30, springRate: 0 },
  { renderScale: 0.7, fpsCap: 30, springRate: 30 },
  { renderScale: 0.6, fpsCap: 30, springRate: 20 },
  { renderScale: 0.5, fpsCap: 24, springRate: 15 }
];

const DETECTION_STEPS: readonly DetectionStep[] = [
  { handRate: 1, faceRate: 1 },
  { handRate: 0.75, faceRate: 1 },
  { handRate: 0.5, faceRate: 1 },
  { handRate: 0.5, faceRate: 0.8 },
  { handRate: 0.5, faceRate: 0.65 }
];

/** What one second of running looked like. */
export interface PerformanceSample {
  /** Frames rendered, and the most the render cap (or the display) allows. */
  renderFps: number;
  targetFps: number;
  /** The render rate without this governor's own cap: room is judged against it. */
  fullTargetFps: number;
  /** 95th percentile of the main thread's work per frame, in milliseconds. */
  frameWorkP95: number;
  /** Detections per second done and asked for (0 asked: not running). */
  faceFps: number;
  faceWanted: number;
  handFps: number;
  handWanted: number;
  /** Frames per second the camera delivers. */
  cameraFps: number;
  /** Fraction of the last second the detector spent detecting (face and hands). */
  detectionBusy: number;
  /** Fraction of the last second the main thread spent detecting (0 with detection on the worker). */
  mainThreadDetection: number;
}

/** One ladder: its step, and when to move along it. */
class Ladder {
  step = 0;
  private short = 0;
  private room = 0;
  /** Seconds of room needed before stepping back up; doubles when a step up had to be undone. */
  private patience = 5;
  private lastRaise = -Infinity;

  constructor(readonly steps: number) {}

  reset(): void {
    this.step = 0;
    this.short = 0;
    this.room = 0;
    this.patience = 5;
    this.lastRaise = -Infinity;
  }

  /** Returns true when the step changed. */
  sample(second: number, pressure: boolean, headroom: boolean): boolean {
    this.short = pressure ? this.short + 1 : 0;
    this.room = headroom ? this.room + 1 : 0;
    if (this.short >= 2 && this.step < this.steps - 1) {
      // Short again soon after going up: that step was too much, wait longer before the next try.
      if (second - this.lastRaise < 15) this.patience = Math.min(120, this.patience * 2);
      this.step++;
      this.short = 0;
      this.room = 0;
      return true;
    }
    if (this.room >= this.patience && this.step > 0) {
      this.step--;
      this.lastRaise = second;
      this.room = 0;
      return true;
    }
    // A long calm stretch earns back the quick return.
    if (second - this.lastRaise > 120) this.patience = 5;
    return false;
  }
}

export class PerformanceGovernor {
  private readonly render = new Ladder(RENDER_STEPS.length);
  private readonly detection = new Ladder(DETECTION_STEPS.length);
  private second = 0;
  private level: PerformanceLevel = { ...RENDER_STEPS[0], ...DETECTION_STEPS[0] };

  get current(): PerformanceLevel { return this.level; }
  /** Steps taken down, rendering and detection (0 = full quality). */
  get renderStep(): number { return this.render.step; }
  get detectionStep(): number { return this.detection.step; }
  get renderSteps(): number { return RENDER_STEPS.length - 1; }
  get detectionSteps(): number { return DETECTION_STEPS.length - 1; }

  reset(): void {
    this.render.reset();
    this.detection.reset();
    this.update();
  }

  /** Takes one second's sample; returns true when the level changed. */
  sample(sample: PerformanceSample): boolean {
    this.second++;
    const budget = 1000 / Math.max(1, sample.targetFps);
    // Frames lost to detection on the main thread are not the render's doing: a smaller or
    // slower render would not get them back, only make the avatar choppier.
    const framesShort = sample.targetFps > 0 && sample.renderFps < sample.targetFps * 0.88 && sample.mainThreadDetection < 0.25;
    const workHeavy = sample.frameWorkP95 > budget * 0.85;
    const renderRoom = !framesShort && !workHeavy && sample.renderFps >= sample.targetFps * 0.96 && sample.frameWorkP95 < 1000 / Math.max(1, sample.fullTargetFps) * 0.45;
    // Detection only counts as short when the camera itself is not what holds it back.
    const short = (wanted: number, done: number) => wanted > 0 && done < wanted * 0.8 && sample.cameraFps >= wanted * 0.9;
    const detectionShort = sample.detectionBusy > 0.75 && (short(sample.faceWanted, sample.faceFps) || short(sample.handWanted, sample.handFps));
    const detectionRoom = !detectionShort && sample.detectionBusy < 0.45;
    const renderChanged = this.render.sample(this.second, framesShort || workHeavy, renderRoom);
    const detectionChanged = this.detection.sample(this.second, detectionShort, detectionRoom);
    const changed = renderChanged || detectionChanged;
    if (changed) this.update();
    return changed;
  }

  private update(): void {
    this.level = { ...RENDER_STEPS[this.render.step], ...DETECTION_STEPS[this.detection.step] };
  }
}
