import { describe, expect, it } from 'vitest';
import { axisForKey, dragTransformPatch, invertTurn } from '../src/app/avatar-drag';
import { defaultSettings } from '../src/app/settings';

const start = { ...defaultSettings.avatarTransform, rotationX: 10, rotationY: 20, rotationZ: 30 };
const key = (code: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {}) => ({ code, ctrlKey: false, metaKey: false, altKey: false, ...mods });

describe('Turn the head like me (invert head turn)', () => {
  it('flips turn, tilt and sideways sway; keeps everything else', () => {
    const tracking = { headYaw: 0.3, headRoll: -0.1, headX: 0.2, headPitch: 0.15, headY: 0.05, mouthOpen: 0.4 };
    expect(invertTurn(tracking)).toEqual({ headYaw: -0.3, headRoll: 0.1, headX: -0.2, headPitch: 0.15, headY: 0.05, mouthOpen: 0.4 });
    expect(invertTurn(invertTurn(tracking))).toEqual(tracking);
    expect(tracking.headYaw).toBe(0.3);
  });
});

describe('Axis lock when rotating', () => {
  it('X, Y and Z by physical key; not with Ctrl, Meta or Alt', () => {
    expect(axisForKey(key('KeyX'))).toBe('x');
    expect(axisForKey(key('KeyY'))).toBe('y');
    expect(axisForKey(key('KeyZ'))).toBe('z');
    expect(axisForKey(key('KeyA'))).toBeUndefined();
    expect(axisForKey(key('KeyZ', { ctrlKey: true }))).toBeUndefined();
    expect(axisForKey(key('KeyX', { metaKey: true }))).toBeUndefined();
    expect(axisForKey(key('KeyY', { altKey: true }))).toBeUndefined();
  });

  it('a locked axis turns that axis only: X with a vertical drag, Y and Z with a horizontal one', () => {
    expect(dragTransformPatch('rotate', 'x', false, start, 100, 50)).toEqual({ rotationX: 10 + 50 * 0.32 });
    expect(dragTransformPatch('rotate', 'y', false, start, 100, 50)).toEqual({ rotationY: 20 + 100 * 0.4 });
    expect(dragTransformPatch('rotate', 'z', false, start, 100, 50)).toEqual({ rotationZ: 30 + 100 * 0.4 });
  });

  it('a locked axis moves along that axis only: X horizontal, Y and Z vertical', () => {
    const x = dragTransformPatch('move', 'x', false, start, 100, 50);
    expect(Object.keys(x)).toEqual(['positionX']);
    expect(x.positionX).toBeCloseTo(start.positionX + 0.4, 12);
    const y = dragTransformPatch('move', 'y', false, start, 100, 50);
    expect(Object.keys(y)).toEqual(['positionY']);
    expect(y.positionY).toBeCloseTo(start.positionY - 0.2, 12);
    const z = dragTransformPatch('move', 'z', false, start, 100, 50);
    expect(Object.keys(z)).toEqual(['positionZ']);
    expect(z.positionZ).toBeCloseTo(start.positionZ + 0.2, 12);
    expect(dragTransformPatch('move', 'z', false, start, 0, 10_000)).toEqual({ positionZ: 5 });
  });

  it('without a lock the drag works as before', () => {
    expect(dragTransformPatch('rotate', undefined, false, start, 100, 50)).toEqual({ rotationX: 10 + 50 * 0.32, rotationY: 20 + 100 * 0.4 });
    expect(dragTransformPatch('rotate', undefined, true, start, 100, 50)).toEqual({ rotationZ: 30 + 100 * 0.4 });
    const moved = dragTransformPatch('move', undefined, false, start, 100, 50);
    expect(moved.positionX).toBeCloseTo(start.positionX + 0.4, 12);
    expect(moved.positionY).toBeCloseTo(start.positionY - 0.2, 12);
  });

  it('rotations and positions are clamped', () => {
    expect(dragTransformPatch('rotate', 'y', false, start, 10_000, 0)).toEqual({ rotationY: 180 });
    expect(dragTransformPatch('rotate', 'x', false, start, 0, -10_000)).toEqual({ rotationX: -180 });
    expect(dragTransformPatch('move', undefined, false, start, 10_000, -10_000)).toEqual({ positionX: 5, positionY: 10 });
  });
});
