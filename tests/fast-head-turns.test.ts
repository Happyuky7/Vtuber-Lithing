/** Tracking → Experimental → Fast head turns (1.2.0-beta.2). */
import { describe, expect, it } from 'vitest';
import { headFromBaseline, measureHeadPose } from '../src/app/head-pose';
import { NativeHeadTurns } from '../src/app/native-head-turns';
import { neutralTracking, TRACKING_KEYS, type TrackingData } from '../src/app/tracking-data';
import { TrackingFilter } from '../src/app/tracking-filter';
import { turnFollow } from '../src/app/avatar-controller';
import { measureJitter, measureTurn, seededNoise, simulate, turnAt, type TurnOptions } from './head-turn-sim';

// ---- The filter and the head formulas exactly as 1.2.0-beta.1 had them inside face-tracker.ts. Do not update them with the app. ----
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const lowPassAlpha = (delta: number, cutoff: number) => { const timeConstant = 1 / (2 * Math.PI * Math.max(0.01, cutoff)); return 1 / (1 + timeConstant / delta); };
const median3 = (a: number, b: number, c: number) => a + b + c - Math.min(a, b, c) - Math.max(a, b, c);
function stepLimitBeta1(key: keyof TrackingData, delta: number, lowLight: boolean, highLight: boolean): number {
  const lightScale = lowLight ? 0.52 : highLight ? 0.68 : 1;
  if (key === 'headYaw' || key === 'headPitch' || key === 'headRoll' || key === 'headX' || key === 'headY' || key === 'headZ') return (0.018 + delta * 2.8) * lightScale;
  if (key === 'eyeLookX' || key === 'eyeLookY') return (0.03 + delta * 4.2) * lightScale;
  if (key === 'mouthOpen') return 0.55;
  if (key === 'blinkLeft' || key === 'blinkRight') return 1;
  return 0.35;
}
function tuningBeta1(key: keyof TrackingData, stability: number): { minCutoff: number; beta: number } {
  if (key === 'blinkLeft' || key === 'blinkRight') return { minCutoff: 4.5 - stability * 1.5, beta: 1.2 - stability * 0.35 };
  if (key === 'mouthOpen') return { minCutoff: 3.2 - stability * 1.25, beta: 0.9 - stability * 0.3 };
  if (key === 'happy' || key === 'angry' || key === 'surprised') return { minCutoff: 2.4 - stability, beta: 0.7 - stability * 0.25 };
  if (key === 'eyeLookX' || key === 'eyeLookY') return { minCutoff: 2.1 - stability * 1.2, beta: 0.65 - stability * 0.28 };
  return { minCutoff: 2.6 - stability * 1.55, beta: 0.8 - stability * 0.32 };
}
class FilterBeta1 {
  filtered: TrackingData = { ...neutralTracking };
  private previous: TrackingData = { ...neutralTracking };
  private velocity: TrackingData = { ...neutralTracking };
  private last = -Infinity;
  private history: TrackingData[] = [];
  constructor(private readonly trackingStability: number, private readonly low: boolean, private readonly high: boolean) {}
  update(input: TrackingData, timestamp: number): TrackingData {
    if (!Number.isFinite(this.last) || timestamp - this.last > 500) {
      const start = { ...input };
      for (const key of TRACKING_KEYS) if (!Number.isFinite(start[key])) start[key] = neutralTracking[key];
      this.filtered = start; this.previous = { ...start }; this.velocity = { ...neutralTracking }; this.last = timestamp;
      return { ...this.filtered };
    }
    const delta = clamp((timestamp - this.last) / 1000, 1 / 240, 0.2);
    this.last = timestamp;
    const stability = clamp(this.trackingStability + (this.low ? 0.24 : this.high ? 0.14 : 0), 0, 1);
    this.history.push({ ...input });
    if (this.history.length > 3) this.history.shift();
    const source = { ...input };
    if ((this.low || this.high) && this.history.length === 3) {
      for (const key of ['headYaw', 'headPitch', 'headRoll', 'headX', 'headY', 'headZ', 'eyeLookX', 'eyeLookY'] as const) source[key] = median3(this.history[0][key], this.history[1][key], this.history[2][key]);
    }
    for (const key of Object.keys(source) as (keyof TrackingData)[]) {
      if (!Number.isFinite(source[key])) source[key] = this.filtered[key];
      const maximumStep = stepLimitBeta1(key, delta, this.low, this.high);
      const target = this.filtered[key] + clamp(source[key] - this.filtered[key], -maximumStep, maximumStep);
      const derivative = (target - this.previous[key]) / delta;
      this.velocity[key] += (derivative - this.velocity[key]) * lowPassAlpha(delta, 1.25);
      const tuning = tuningBeta1(key, stability);
      const cutoff = tuning.minCutoff + tuning.beta * Math.abs(this.velocity[key]);
      this.filtered[key] += (target - this.filtered[key]) * lowPassAlpha(delta, cutoff);
      this.previous[key] = target;
    }
    return { ...this.filtered };
  }
}
// ---- End of the 1.2.0-beta.1 copy. ----

const LIGHTS = [[false, false], [true, false], [false, true]] as const;
const RATES = [15, 30, 60];

/** Two minutes of everything: turns, noise, wild detections, lost faces, uneven times, a NaN and a stall. */
function* recording(seed: number): Generator<{ input: TrackingData | undefined; time: number }> {
  const noise = seededNoise(seed);
  let time = 1000;
  for (let index = 0; index < 4000; index++) {
    time += index === 2000 ? 900 : 30 + noise() * 6;
    const input = { ...neutralTracking };
    for (const key of TRACKING_KEYS) input[key] = Math.sin(index / 40 + key.length) * (Math.floor(index / 100) % 2 ? 0.6 : 0) + noise() * 0.02;
    if (index % 97 === 0) input.headYaw = 0.7;
    if (index === 500) input.headPitch = NaN;
    yield { input: index % 700 > 660 ? undefined : input, time };
  }
}

describe('switched off', () => {
  it.each(LIGHTS)('filters exactly as 1.2.0-beta.1 (low light %s, high light %s)', (low, high) => {
    for (const stability of [0, 0.72, 1]) {
      const old = new FilterBeta1(stability, low, high);
      const filter = new TrackingFilter();
      Object.assign(filter, { stability, lowLight: low, highLight: high });
      for (const { input, time } of recording(3)) {
        const now = filter.update(input ?? filter.value, time, input !== undefined);
        expect(now).toStrictEqual(old.update(input ?? old.filtered, time));
      }
      expect(filter.reach.size).toBe(0);
    }
  });

  it('measures the head exactly as 1.2.0-beta.1', () => {
    const noise = seededNoise(9);
    for (let run = 0; run < 200; run++) {
      const points = Array.from({ length: 478 }, () => ({ x: 0.5 + noise() * 0.1, y: 0.5 + noise() * 0.1 }));
      const average = (...indices: number[]) => ({ x: indices.reduce((sum, i) => sum + points[i].x, 0) / indices.length, y: indices.reduce((sum, i) => sum + points[i].y, 0) / indices.length });
      const leftEye = average(33, 133, 159, 145), rightEye = average(263, 362, 386, 374), nose = average(1, 4, 5, 195);
      const eyeCenter = { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2 };
      const eyeDelta = { x: rightEye.x - leftEye.x, y: rightEye.y - leftEye.y };
      const eyeDistance = Math.max(0.001, Math.hypot(eyeDelta.x, eyeDelta.y));
      const eyeAxis = { x: eyeDelta.x / eyeDistance, y: eyeDelta.y / eyeDistance };
      const down = { x: -eyeAxis.y, y: eyeAxis.x };
      const offset = { x: nose.x - eyeCenter.x, y: nose.y - eyeCenter.y };
      const yaw = -(offset.x * eyeAxis.x + offset.y * eyeAxis.y) / eyeDistance * 1.3;
      expect(measureHeadPose(points).pose).toStrictEqual({
        yaw: clamp(yaw, -0.7, 0.7), pitch: clamp(-(offset.x * down.x + offset.y * down.y) / eyeDistance * 1.1, -0.5, 0.5), roll: Math.atan2(eyeDelta.y, eyeDelta.x),
        x: eyeCenter.x, y: eyeCenter.y, size: eyeDistance / Math.max(0.6, Math.cos(Math.asin(clamp(yaw, -0.8, 0.8))))
      });
    }
  });
});

describe('switched on', () => {
  const cases = RATES.flatMap((fps) => [false, true].flatMap((lowLight) => [0.2, 0.72, 1].map((stability) => ({ fps, lowLight, stability }))));

  it.each(cases)('a 40° turn arrives sooner, without going past it: %o', (options) => {
    const before = measureTurn(options);
    const after = measureTurn({ ...options, fast: true });
    // The head itself is at 90% after 255 ms.
    expect(after.ms).toBeLessThan(options.fps === 15 ? 480 : 400);
    expect(after.ms).toBeLessThan(before.ms * 0.85);
    for (const [size, duration] of [[0.45, 200], [0.45, 60], [0.2, 200]]) expect(measureTurn({ ...options, fast: true }, size, duration).overshoot).toBeLessThan(0.01);
  }, 30_000);

  it('works with motion prediction off too', () => {
    expect(measureTurn({ fps: 30, prediction: false, fast: true }).ms).toBeLessThan(measureTurn({ fps: 30, prediction: false }).ms * 0.6);
  });

  it.each(cases)('a still head shakes no more than before: %o', (options) => {
    const noise = options.lowLight ? 0.02 : 0.01;
    expect(measureJitter({ ...options, fast: true }, noise)).toBeLessThanOrEqual(measureJitter(options, noise) * 1.0001);
  }, 30_000);

  it('one or two wild detections move the head no more than before', () => {
    const peak = (options: TurnOptions, count: number) => Math.max(...simulate((time) => (time >= 0 && time < count * 1000 / options.fps - 1 ? 0.6 : 0), -1000, 1500, options).map((frame) => frame.value));
    for (const fps of RATES) for (const lowLight of [false, true]) for (const count of [1, 2]) {
      expect(peak({ fps, lowLight, fast: true }, count), `${fps} ${lowLight} ${count}`).toBeLessThanOrEqual(peak({ fps, lowLight }, count) * 1.05 + 1e-6);
    }
  });

  it('a slow, small movement is filtered as before', () => {
    const options = { fps: 30 };
    const head = (time: number) => 0.06 * Math.sin(time / 800);
    expect(simulate(head, 0, 5000, { ...options, fast: true })).toStrictEqual(simulate(head, 0, 5000, options));
  });

  it('only the head changes', () => {
    const normal = new TrackingFilter(), fast = new TrackingFilter();
    fast.fastTurns = true;
    for (const { input, time } of recording(5)) {
      const a = normal.update(input ?? normal.value, time, input !== undefined), b = fast.update(input ?? fast.value, time, input !== undefined);
      for (const key of TRACKING_KEYS) if (!key.startsWith('head')) expect(b[key]).toBe(a[key]);
    }
  });

  it('a face found again far away is reached soon, in small steps', () => {
    for (const fps of RATES) for (const lowLight of [false, true]) {
      // Lost while turned to the side, found facing the camera 300 ms later.
      const frames = simulate((time) => (time < 0 ? 0.6 : time < 300 ? undefined : 0), -4000, 4000, { fps, lowLight, fast: true });
      expect(frames.find((frame) => frame.time > 0 && frame.value < 0.06)!.time).toBeLessThan(800);
      const found = frames.filter((frame) => frame.time > 0);
      const largest = Math.max(...found.slice(1).map((frame, index) => Math.abs(frame.value - found[index].value)));
      // Under 8° per drawn frame at 60 FPS.
      expect(largest).toBeLessThan(0.13);
      expect(Math.min(...frames.map((frame) => frame.value))).toBeGreaterThan(-0.01);
    }
  });

  it('the pose eased to neutral without a face is not a turn', () => {
    const head = (time: number) => (time < 0 ? 0.6 : undefined);
    const off = simulate(head, -4000, 3000, { fps: 30 }).filter((frame) => frame.time > 400);
    const on = simulate(head, -4000, 3000, { fps: 30, fast: true }).filter((frame) => frame.time > 400);
    for (const [index, frame] of on.entries()) expect(frame.value).toBeCloseTo(off[index].value, 1);
  });

  it('the easing of the avatar shortens only far behind the pose', () => {
    expect([turnFollow(0), turnFollow(0.1), turnFollow(-0.1)]).toEqual([1, 1, 1]);
    expect(turnFollow(0.5)).toBe(0.5);
    expect(turnFollow(-0.5)).toBe(0.5);
  });
});

/** A face mesh with only the points the head pose reads, turned by moving the nose sideways between the eyes. */
function mesh(yaw: number): { x: number; y: number }[] {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  for (const index of [33, 133, 159, 145]) points[index] = { x: 0.45, y: 0.4 };
  for (const index of [263, 362, 386, 374]) points[index] = { x: 0.55, y: 0.4 };
  for (const index of [1, 4, 5, 195]) points[index] = { x: 0.5 - yaw / 1.3 * 0.1, y: 0.45 };
  return points;
}

describe('with the native engine', () => {
  const interval = 1000 / 30;
  const calibrated = () => {
    const turns = new NativeHeadTurns();
    for (let index = 0; index < 30; index++) turns.apply({ ...neutralTracking }, mesh(0.02), index * interval);
    return turns;
  };

  it('leaves the engine\'s head alone until landmarks come', () => {
    const tracking = { ...neutralTracking, headYaw: 0.3 };
    expect(new NativeHeadTurns().apply(tracking, undefined, 0)).toBe(false);
    expect(tracking.headYaw).toBe(0.3);
  });

  it('follows a turn from the landmarks as the web tracker does, against the calibrated pose', () => {
    const turns = calibrated();
    const web = new TrackingFilter();
    web.fastTurns = true;
    const { pose: forward } = measureHeadPose(mesh(0.02));
    for (let index = 0; index < 30; index++) web.update({ ...neutralTracking }, index * interval);
    let last = neutralTracking;
    for (let index = 30; index < 60; index++) {
      const points = mesh(0.02 + turnAt((index - 30) * interval, 0.5));
      last = { ...neutralTracking, headYaw: -9, mouthOpen: 0.4, blinkLeft: 0.7 };
      expect(turns.apply(last, points, index * interval)).toBe(true);
      const expected = web.update({ ...neutralTracking, ...headFromBaseline(measureHeadPose(points).pose, forward) }, index * interval);
      expect(last.headYaw).toBeCloseTo(expected.headYaw, 6);
    }
    expect(last.headYaw).toBeGreaterThan(0.45);
    // The rest is the engine's.
    expect([last.mouthOpen, last.blinkLeft]).toEqual([0.4, 0.7]);
  });

  it('holds the pose briefly without a face, then eases to neutral', () => {
    const turns = calibrated();
    let time = 30 * interval;
    for (let index = 0; index < 30; index++, time += interval) turns.apply({ ...neutralTracking }, mesh(0.5), time);
    const read = () => { const tracking = { ...neutralTracking }; turns.apply(tracking, undefined, time); time += interval; return tracking.headYaw; };
    const held = read();
    for (let index = 0; index < 8; index++) expect(read()).toBeCloseTo(held, 2);
    let value = held;
    for (let index = 0; index < 90; index++) value = read();
    expect(value).toBeLessThan(0.02);
  });

  it('Calibrate takes the new forward pose', () => {
    const turns = calibrated();
    turns.calibrate();
    const tracking = { ...neutralTracking };
    for (let index = 0; index < 40; index++) turns.apply(tracking, mesh(0.3), 5000 + index * interval);
    expect(Math.abs(tracking.headYaw)).toBeLessThan(0.01);
  });
});

