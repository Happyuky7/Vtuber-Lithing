/**
 * Simulated head turns through the code that runs in the app: detections → the stability filter →
 * motion prediction → the avatar's easing, drawn at 60 FPS. No camera and no avatar.
 */
import type { VRM } from '@pixiv/three-vrm';
import { AvatarController } from '../src/app/avatar-controller';
import { MotionPredictor } from '../src/app/motion-predictor';
import { neutralTracking, samplePrediction, TRACKING_KEYS, type TrackingData } from '../src/app/face-tracker';
import { TrackingFilter } from '../src/app/tracking-filter';
import { defaultExpressionMapping } from '../src/app/expression-mapping';

/** 40° as the tracker reports it (radians, just inside its 0.7 limit). */
export const TURN = 40 * Math.PI / 180;

export interface TurnOptions {
  fps: number;
  lowLight?: boolean;
  stability?: number;
  fast?: boolean;
  /** Motion prediction and its spring (the default) or the classic blend. */
  prediction?: boolean;
}

/** The same numbers every run: a small seeded generator, roughly normal. */
export function seededNoise(seed: number): () => number {
  let state = seed;
  const next = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
  return () => (next() + next() + next() + next() - 2) * Math.sqrt(3);
}

/** The head's real position over time for a turn of `size` that starts at 0 and takes `duration` ms (smooth start and stop). */
export function turnAt(time: number, size = TURN, duration = 350): number {
  const t = Math.min(1, Math.max(0, time / duration));
  return size * t * t * t * (10 - 15 * t + 6 * t * t);
}

const bareVrm = { meta: { metaVersion: '0' } } as unknown as VRM;

/**
 * Runs `head(time)` (undefined: no face in that detection) from `from` to `to` ms; returns the avatar's
 * headYaw per drawn frame. The first detections settle the filter.
 */
export function simulate(head: (time: number) => number | undefined, from: number, to: number, options: TurnOptions): { time: number; value: number }[] {
  const filter = new TrackingFilter();
  filter.stability = options.stability ?? 0.72;
  filter.lowLight = options.lowLight ?? false;
  filter.fastTurns = options.fast ?? false;
  const controller = new AvatarController();
  const prediction = options.prediction ?? true;
  controller.setMotionSmoothing(prediction ? 0.03 + 0.03 * filter.stability : 0);
  controller.setFastHeadTurns(options.fast ?? false);
  const predictor = new MotionPredictor(TRACKING_KEYS.length);
  const scratch = new Float64Array(TRACKING_KEYS.length);
  const predicted = { ...neutralTracking };
  let tracking: TrackingData = { ...neutralTracking };
  let lastSeen = from;
  const hold = filter.lowLight ? 950 : 350;
  const interval = 1000 / options.fps;
  let nextDetection = from;
  const frames: { time: number; value: number }[] = [];
  const mapping = defaultExpressionMapping();
  for (let index = 0; from + index * 1000 / 60 <= to; index++) {
    const now = from + index * 1000 / 60;
    while (nextDetection <= now) {
      const yaw = head(nextDetection);
      if (yaw !== undefined) lastSeen = nextDetection;
      // As FaceTracker.handleMissingFace: the pose is held for a moment, then eases to neutral.
      const input = yaw !== undefined ? { ...neutralTracking, headYaw: Math.min(0.7, Math.max(-0.7, yaw)) } : nextDetection - lastSeen < hold ? filter.value : neutralTracking;
      const filtered = filter.update(input, nextDetection, yaw !== undefined);
      predictor.push(TRACKING_KEYS.map((key) => filtered[key]), nextDetection);
      if (!prediction) tracking = filtered;
      nextDetection += interval;
    }
    if (prediction) tracking = samplePrediction(predictor, now, scratch, predicted, filter.reach);
    controller.apply(bareVrm, tracking, 1, 1, 1, 0, 1, 0.3, 1, { mapping, blendshapes: {}, microphone: 0 }, 1 / 60, undefined, false);
    frames.push({ time: now, value: controller.smoothedTracking.headYaw });
  }
  return frames;
}

/** Time from the start of the turn until the avatar is at 90% of it, and how far it goes past the end. */
export function measureTurn(options: TurnOptions, size = TURN, duration = 350): { ms: number; overshoot: number } {
  // The detections do not start in step with the turn: the average over several offsets.
  let ms = 0, overshoot = 0;
  const offsets = 8;
  for (let offset = 0; offset < offsets; offset++) {
    const shift = offset / offsets * 1000 / options.fps;
    const frames = simulate((time) => turnAt(time, size, duration), -1500 - shift, 5000, options);
    ms += (frames.find((frame) => frame.value >= size * 0.9)?.time ?? Infinity) / offsets;
    overshoot = Math.max(overshoot, Math.max(...frames.map((frame) => frame.value)) / size - 1);
  }
  return { ms, overshoot };
}

/** Standard deviation of the avatar's still head (radians) with noisy detections. */
export function measureJitter(options: TurnOptions, noise: number, seed = 7): number {
  const random = seededNoise(seed);
  const values = simulate(() => random() * noise, -1000, 20_000, options).filter((frame) => frame.time > 0).map((frame) => frame.value);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}
