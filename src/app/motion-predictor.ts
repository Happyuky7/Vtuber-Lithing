/**
 * Fills the render frames between face detections. Detections come 15-60
 * times a second and the avatar is drawn at up to the monitor's rate; holding
 * each detection until the next one and easing towards it made the head move
 * in small surges at every detection and trail behind. Here every channel
 * carries on from its last detection at the velocity it had (dead reckoning),
 * for at most one detection interval, so the next detection lands close to
 * where the prediction already is.
 *
 * Overshoot on a sudden stop is what makes prediction feel wrong, so a
 * channel slowing down or turning back takes the new velocity at once; only
 * speeding up is smoothed (against one noisy detection throwing it).
 */
export class MotionPredictor {
  readonly value: Float64Array;
  readonly velocity: Float64Array;
  private time = -Infinity;
  /** Typical time between detections, in milliseconds. */
  private interval = 1000 / 30;
  readonly size: number;

  constructor(size: number) {
    this.size = size;
    this.value = new Float64Array(size);
    this.velocity = new Float64Array(size);
  }

  /** Average detection interval the prediction is capped to, in milliseconds. */
  get detectionInterval(): number { return this.interval; }

  /** When the last detection was taken (performance.now() time). */
  get lastTime(): number { return this.time; }

  reset(): void {
    this.time = -Infinity;
    this.velocity.fill(0);
  }

  /** A new filtered detection `values`, taken at `time` (ms). */
  push(values: ArrayLike<number>, time: number): void {
    const elapsed = time - this.time;
    const continuous = elapsed > 0.5 && elapsed < 160;
    if (continuous) this.interval += (Math.min(70, elapsed) - this.interval) * 0.15;
    for (let index = 0; index < this.size; index++) {
      const next = values[index];
      if (!continuous) { this.velocity[index] = 0; this.value[index] = next; continue; }
      const measured = (next - this.value[index]) / elapsed;
      const previous = this.velocity[index];
      // Slowing or reversing: follow at once. Speeding up: half way, so one outlier cannot fling it.
      this.velocity[index] = measured * previous <= 0 || Math.abs(measured) < Math.abs(previous) ? measured : previous + (measured - previous) * 0.6;
      this.value[index] = next;
    }
    this.time = time;
  }

  /**
   * The channels at `time`: the last detection moved on by its velocity for
   * up to one interval, scaled per channel by `gains` (0 holds the channel).
   */
  sample(time: number, out: Float64Array | number[], gains?: ArrayLike<number>): void {
    const ahead = Number.isFinite(this.time) ? Math.max(0, Math.min(time - this.time, this.interval)) : 0;
    for (let index = 0; index < this.size; index++) {
      const gain = gains ? gains[index] : 1;
      out[index] = this.value[index] + this.velocity[index] * ahead * gain;
    }
  }
}
