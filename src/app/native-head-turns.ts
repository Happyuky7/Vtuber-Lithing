/**
 * Fast head turns with the native engine. The engine filters the head before
 * it reaches the page, with the same speed limit as the web tracker, and that
 * cannot be undone afterwards. While the switch is on the app asks the engine
 * for the face landmarks as well, and this measures and filters the six head
 * channels here as the web tracker does; everything else (eyes, mouth, hands,
 * blendshapes) stays the engine's. With the switch off no landmarks are sent
 * and the engine's own head is used as it comes.
 */
import { HEAD_CHANNELS, headFromBaseline, measureHeadPose, type RawHeadPose } from './head-pose';
import { neutralTracking, type TrackingData } from './tracking-data';
import { TrackingFilter } from './tracking-filter';

const CALIBRATION_FRAMES = 24;

export class NativeHeadTurns {
  readonly filter = new TrackingFilter();
  private baseline: RawHeadPose = emptyPose();
  private sum: RawHeadPose = emptyPose();
  private left = CALIBRATION_FRAMES;
  private lastSeen = -Infinity;

  constructor() { this.filter.fastTurns = true; }

  /** The forward pose is measured again over the next faces, as the engine does on start, Calibrate and a light mode change. */
  calibrate(): void {
    this.left = CALIBRATION_FRAMES;
    this.sum = emptyPose();
    this.lastSeen = -Infinity;
    this.filter.reset();
  }

  /**
   * Replaces the head of one face frame's `tracking`, taken at `timestamp` (ms). Returns false, and
   * changes nothing, until the engine has sent landmarks once (a plugin that does not send them).
   */
  apply(tracking: TrackingData, landmarks: ArrayLike<{ x: number; y: number }> | undefined, timestamp: number): boolean {
    let input: TrackingData;
    const seen = landmarks !== undefined && landmarks.length >= 468;
    if (seen) {
      this.lastSeen = timestamp;
      const { pose } = measureHeadPose(landmarks);
      if (this.left > 0) this.addSample(pose);
      input = this.left > 0 ? { ...neutralTracking } : { ...neutralTracking, ...headFromBaseline(pose, this.baseline) };
    } else {
      if (!Number.isFinite(this.lastSeen)) return false;
      // As FaceTracker.handleMissingFace: the pose is held for a moment, then eases to neutral.
      const hold = this.filter.lowLight ? 950 : this.filter.highLight ? 550 : 350;
      input = timestamp - this.lastSeen < hold ? this.filter.value : neutralTracking;
    }
    const filtered = this.filter.update(input, timestamp, seen);
    for (const key of HEAD_CHANNELS) tracking[key] = filtered[key];
    return true;
  }

  private addSample(pose: RawHeadPose): void {
    const keys = Object.keys(pose) as (keyof RawHeadPose)[];
    for (const key of keys) this.sum[key] += pose[key];
    if (--this.left === 0) for (const key of keys) this.baseline[key] = this.sum[key] / CALIBRATION_FRAMES;
  }
}

function emptyPose(): RawHeadPose { return { yaw: 0, pitch: 0, roll: 0, x: 0, y: 0, size: 0 }; }
