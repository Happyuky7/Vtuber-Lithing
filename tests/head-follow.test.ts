import { describe, expect, it } from 'vitest';
import { headFollowTarget, restingHead, stepHeadFollow, type HeadPose } from '../src/pngtuber/head-follow';

const settings = { tilt: 12, shift: 0.06, smoothing: 0.5 };
const pose = (p: Partial<HeadPose>): HeadPose => ({ headYaw: 0, headPitch: 0, headRoll: 0, headX: 0, headY: 0, ...p });

describe('PNGTuber follow the head: target', () => {
  it('no pose and a neutral pose are at rest', () => {
    expect(headFollowTarget(undefined, settings)).toEqual(restingHead);
    const neutral = headFollowTarget(pose({}), settings);
    expect(neutral.tilt).toBeCloseTo(0, 9);
    expect(neutral.shiftX).toBeCloseTo(0, 9);
    expect(neutral.shiftY).toBeCloseTo(0, 9);
  });

  it('roll tilts clockwise-positive and saturates at the configured tilt', () => {
    expect(headFollowTarget(pose({ headRoll: 0.175 }), settings).tilt).toBeCloseTo(6, 9);
    expect(headFollowTarget(pose({ headRoll: 2 }), settings).tilt).toBeCloseTo(12, 9);
    expect(headFollowTarget(pose({ headRoll: -2 }), settings).tilt).toBeCloseTo(-12, 9);
  });

  it('moving right in the frame and turning right both shift right, capped at shift', () => {
    expect(headFollowTarget(pose({ headX: 0.5 }), settings).shiftX).toBeGreaterThan(0);
    expect(headFollowTarget(pose({ headYaw: 0.3 }), settings).shiftX).toBeGreaterThan(0);
    expect(headFollowTarget(pose({ headX: 5, headYaw: 5 }), settings).shiftX).toBeCloseTo(0.06, 9);
  });

  it('up in the frame moves up (negative y), looking down moves down', () => {
    expect(headFollowTarget(pose({ headY: 0.5 }), settings).shiftY).toBeLessThan(0);
    expect(headFollowTarget(pose({ headPitch: 0.2 }), settings).shiftY).toBeGreaterThan(0);
  });

  it('strength 0 moves nothing', () => {
    const zero = headFollowTarget(pose({ headRoll: 0.3, headX: 1, headY: 1 }), { tilt: 0, shift: 0, smoothing: 0 });
    expect([zero.tilt, zero.shiftX, zero.shiftY].map((v) => Math.abs(v))).toEqual([0, 0, 0]);
  });

  it('bad input never yields NaN', () => {
    const bad = headFollowTarget(pose({ headRoll: NaN, headX: Infinity }), settings);
    expect([bad.tilt, bad.shiftX, bad.shiftY].every(Number.isFinite)).toBe(true);
  });
});

describe('PNGTuber follow the head: smoothing', () => {
  const target = { tilt: 10, shiftX: 0.05, shiftY: -0.05 };

  it('moves towards the target, never past it', () => {
    const one = stepHeadFollow(restingHead, target, 1 / 30, 0.5);
    expect(one.tilt).toBeGreaterThan(0);
    expect(one.tilt).toBeLessThan(10);
  });

  it('is frame-rate independent', () => {
    let a = { ...restingHead };
    for (let i = 0; i < 60; i++) a = stepHeadFollow(a, target, 1 / 60, 0.5);
    let b = { ...restingHead };
    for (let i = 0; i < 30; i++) b = stepHeadFollow(b, target, 1 / 30, 0.5);
    expect(a.tilt).toBeCloseTo(b.tilt, 9);
  });

  it('more smoothing is slower', () => {
    expect(stepHeadFollow(restingHead, target, 1 / 60, 0.9).tilt).toBeLessThan(stepHeadFollow(restingHead, target, 1 / 60, 0.1).tilt);
  });

  it('smoothing 0 nearly snaps; with the head lost it settles back to rest', () => {
    let c = { ...restingHead };
    for (let i = 0; i < 10; i++) c = stepHeadFollow(c, target, 1 / 60, 0);
    expect(Math.abs(c.tilt - 10)).toBeLessThan(0.05);
    for (let i = 0; i < 600; i++) c = stepHeadFollow(c, headFollowTarget(undefined, settings), 1 / 60, 1);
    expect(Math.abs(c.tilt)).toBeLessThan(1e-3);
  });

  it('a zero or negative delta changes nothing', () => {
    const one = stepHeadFollow(restingHead, target, 1 / 30, 0.5);
    expect(stepHeadFollow(one, target, 0, 0.5)).toEqual(one);
    expect(stepHeadFollow(one, target, -1, 0.5)).toEqual(one);
  });
});
