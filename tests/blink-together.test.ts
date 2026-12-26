/** Tracking → Blink with both eyes (1.2.0-beta.2). */
import { describe, expect, it } from 'vitest';
import { EyeLink } from '../src/app/eye-link';
import { EyeOpenness } from '../src/app/eye-openness';
import { neutralTracking, type TrackingData } from '../src/app/tracking-data';

const FRAME = 1000 / 60;
type Eyes = [left: number, right: number];

/** Runs `eyes(time)` for `duration` ms at 60 FPS and returns the linked closure per frame. */
function run(eyes: (time: number) => Eyes, duration: number, extra: Partial<TrackingData> = {}, link = new EyeLink(), from = 0): { time: number; value: number }[] {
  const out: { time: number; value: number }[] = [];
  for (let time = 0; time < duration; time += FRAME) {
    const [blinkLeft, blinkRight] = eyes(time);
    const linked = link.apply({ ...neutralTracking, ...extra, blinkLeft, blinkRight }, true, from + time);
    expect(linked.blinkLeft).toBe(linked.blinkRight);
    out.push({ time, value: linked.blinkLeft });
  }
  return out;
}
const blink = (time: number, at: number, length = 200) => (time >= at && time < at + length ? 1 : 0);
const at = (frames: { time: number; value: number }[], time: number) => frames.find((frame) => frame.time >= time)!.value;

describe('blink with both eyes', () => {
  it('both eyes follow the more closed one, whichever it is', () => {
    for (const weak of [0, 0.3, 0.6]) for (const side of [0, 1]) {
      const frames = run((time) => { const eyes: Eyes = [0, 0]; eyes[side] = blink(time, 1000); eyes[1 - side] = blink(time, 1000) * weak; return eyes; }, 2000);
      expect(at(frames, 1100)).toBe(1);
      expect(at(frames, 900)).toBe(0);
      expect(at(frames, 1300)).toBe(0);
    }
  });

  it('both eyes closed on purpose stay closed', () => {
    const frames = run((time) => (time > 500 ? [1, 0.7] : [0, 0]), 6000);
    expect(at(frames, 5900)).toBe(1);
  });

  it('an eye that keeps reading shut does not hold both shut, and blinks still work', () => {
    const frames = run((time) => [time > 1000 ? 1 : 0, blink(time, 4000)], 6000);
    expect(at(frames, 1700)).toBe(0);
    expect(at(frames, 3900)).toBe(0);
    expect(at(frames, 4100)).toBe(1);
    // Open again right after the blink, not half a second later.
    expect(at(frames, 4250)).toBe(0);
  });

  it('an eye that reads half shut all the time does not leave both half shut, and its own blink counts', () => {
    const frames = run((time) => [Math.max(0.5, blink(time, 4000)), blink(time, 4000) * 0.3], 6000);
    expect(at(frames, 3900)).toBeLessThan(0.02);
    expect(at(frames, 4100)).toBeGreaterThan(0.85);
    expect(at(frames, 5000)).toBeLessThan(0.02);
  });

  it('with the head turned, the eye towards the camera decides', () => {
    // Mirrored: at a positive yaw the user's right eye (the avatar's left) is the far one.
    for (const [yaw, far] of [[0.6, 0], [-0.6, 1]] as const) {
      const hidden = run(() => { const eyes: Eyes = [0, 0]; eyes[far] = 1; return eyes; }, 200, { headYaw: yaw });
      expect(Math.max(...hidden.map((frame) => frame.value))).toBe(0);
      const near = run(() => { const eyes: Eyes = [0, 0]; eyes[1 - far] = 1; return eyes; }, 200, { headYaw: yaw });
      expect(near[5].value).toBe(1);
    }
  });

  it('without mirroring the far eye is the other one', () => {
    const link = new EyeLink();
    expect(link.apply({ ...neutralTracking, headYaw: 0.6, blinkLeft: 1 }, false, 0).blinkRight).toBe(1);
    expect(new EyeLink().apply({ ...neutralTracking, headYaw: 0.6, blinkRight: 1 }, false, 0).blinkRight).toBe(0);
  });

  it('leaves its input and every other channel alone', () => {
    const input = { ...neutralTracking, blinkLeft: 0.8, headYaw: 0.1, eyeLookX: 0.4, mouthOpen: 0.3 };
    const copy = { ...input };
    const linked = new EyeLink().apply(input, true, 0);
    expect(input).toEqual(copy);
    expect(linked).toEqual({ ...copy, blinkLeft: 0.8, blinkRight: 0.8 });
  });

  it('the blendshapes carry the same eyes, and none appear without a face', () => {
    const link = new EyeLink();
    const linked = link.apply({ ...neutralTracking, blinkLeft: 0.9 }, true, 0);
    const shapes = { eyeBlinkLeft: 0.6, eyeBlinkRight: 0.1, eyeSquintLeft: 0.4, eyeSquintRight: 0.2, jawOpen: 0.5 };
    const out = link.applyShapes(shapes, linked);
    expect([out.eyeBlinkLeft, out.eyeBlinkRight]).toEqual([0.9, 0.9]);
    expect(out.eyeSquintLeft).toBeCloseTo(0.3);
    expect(out.eyeSquintRight).toBeCloseTo(0.3);
    expect(out.jawOpen).toBe(0.5);
    expect(shapes.eyeBlinkLeft).toBe(0.6);
    expect(Object.keys(link.applyShapes({}, linked))).toHaveLength(0);
  });

  it('a dim room that narrows one lid gap only (glasses) does not close the eyes', () => {
    // Through the real per-eye fusion: the gap of one eye drops, its blendshape does not follow.
    const openness = new EyeOpenness(), link = new EyeLink();
    openness.setLowLight(true);
    const open = { blink: 0.12, gap: 0.27, iris: 0.62 };
    let worst = 0;
    for (let index = 0; index < 300; index++) {
      const time = index * 33;
      const narrowed = index > 100 ? { blink: 0.16, gap: 0.17, iris: 0.44 } : open;
      const [right, left] = openness.update(narrowed, open, time, [0, 0]);
      worst = Math.max(worst, link.apply({ ...neutralTracking, blinkLeft: right, blinkRight: left }, true, time).blinkLeft);
    }
    expect(worst).toBeLessThan(0.25);
  });
});
