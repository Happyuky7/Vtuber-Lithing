/**
 * Where each rendered frame's time goes, for the Debug tab. main.ts times the
 * stages of its loop only while the tab is open (`enabled`); the samples go
 * into fixed rings, so recording allocates nothing, and the percentiles are
 * worked out only when the tab redraws its text.
 */
export const FRAME_STAGES = ['face', 'hands', 'tracker', 'apply', 'mapping', 'arms', 'perfectSync', 'props', 'vrm', 'render', 'total', 'interval'] as const;
export type FrameStage = typeof FRAME_STAGES[number];

/** About four seconds at 60 FPS, one at 240. */
const WINDOW = 240;

export interface StageStats { p50: number; p95: number; max: number }

export class FrameProfiler {
  /** Set while someone reads the numbers (the Debug tab is open). */
  enabled = false;
  private readonly rings = new Float32Array(FRAME_STAGES.length * WINDOW);
  private readonly current = new Float32Array(FRAME_STAGES.length);
  private readonly sortScratch = new Float32Array(WINDOW);
  private count = 0;
  private head = 0;
  private stageStart = 0;
  private lastFrameEnd = 0;

  /** Starts timing a stage; `end(stage)` adds the time since. */
  begin(): void { this.stageStart = performance.now(); }

  end(stage: FrameStage): void {
    const now = performance.now();
    this.current[FRAME_STAGES.indexOf(stage)] += now - this.stageStart;
    this.stageStart = now;
  }

  /** Adds a time measured elsewhere (a detection the tracker timed). */
  add(stage: FrameStage, ms: number): void { this.current[FRAME_STAGES.indexOf(stage)] += ms; }

  /** Closes the frame that began at `frameStart`. */
  commit(frameStart: number): void {
    const now = performance.now();
    const current = this.current;
    current[FRAME_STAGES.indexOf('total')] = now - frameStart;
    current[FRAME_STAGES.indexOf('interval')] = this.lastFrameEnd > 0 ? Math.min(1000, frameStart - this.lastFrameEnd) : 0;
    this.lastFrameEnd = frameStart;
    for (let stage = 0; stage < FRAME_STAGES.length; stage++) {
      this.rings[stage * WINDOW + this.head] = current[stage];
      current[stage] = 0;
    }
    this.head = (this.head + 1) % WINDOW;
    if (this.count < WINDOW) this.count++;
  }

  /** Forgets the window (e.g. when the tab reopens after a while). */
  reset(): void {
    this.count = 0;
    this.head = 0;
    this.lastFrameEnd = 0;
    this.current.fill(0);
  }

  /** p50 / p95 / max of a stage over the window, into `out`. */
  stats(stage: FrameStage, out: StageStats): StageStats {
    const count = this.count;
    if (!count) { out.p50 = out.p95 = out.max = 0; return out; }
    const offset = FRAME_STAGES.indexOf(stage) * WINDOW;
    const sorted = this.sortScratch.subarray(0, count);
    sorted.set(this.rings.subarray(offset, offset + count));
    sorted.sort();
    out.p50 = sorted[Math.floor(count * 0.5)];
    out.p95 = sorted[Math.min(count - 1, Math.floor(count * 0.95))];
    out.max = sorted[count - 1];
    return out;
  }
}
