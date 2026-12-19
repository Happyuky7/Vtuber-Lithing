/**
 * The pure parts of dragging the avatar with the mouse (main.ts, installMouseControls) and of
 * Turn the head like me, kept apart so they can be tested on their own.
 */
import type { AvatarTransform } from './settings';

export type RotationAxis = 'x' | 'y' | 'z';

/** Invert head turn (experimental): left/right turn, tilt and sway follow you instead of mirroring you; the body follows the head. */
export function invertTurn<T extends { headYaw: number; headRoll: number; headX: number }>(tracking: T): T {
  return { ...tracking, headYaw: -tracking.headYaw, headRoll: -tracking.headRoll, headX: -tracking.headX };
}

/** The axis a held key locks (X, Y or Z, by physical key; not with Ctrl, Meta or Alt, which are shortcuts). */
export function axisForKey(event: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey'>): RotationAxis | undefined {
  const key = event.code === 'KeyX' ? 'x' : event.code === 'KeyY' ? 'y' : event.code === 'KeyZ' ? 'z' : undefined;
  return key && !event.ctrlKey && !event.metaKey && !event.altKey ? key : undefined;
}

/**
 * The transform a drag gives, from the transform at its start and the pointer's travel in pixels.
 * With an axis locked (Blender-style) only that axis changes. Rotating: X with a vertical drag,
 * Y and Z with a horizontal one. Moving: X with a horizontal drag, Y (up/down) and Z (depth: drag
 * down to bring the avatar closer) with a vertical one. `rotateRoll` is Shift + right drag.
 */
export function dragTransformPatch(mode: 'move' | 'rotate', axis: RotationAxis | undefined, rotateRoll: boolean, start: AvatarTransform, deltaX: number, deltaY: number): Partial<AvatarTransform> {
  if (mode === 'move' && axis === 'x') return { positionX: clamp(start.positionX + deltaX * 0.004, -5, 5) };
  if (mode === 'move' && axis === 'y') return { positionY: clamp(start.positionY - deltaY * 0.004, -10, 10) };
  if (mode === 'move' && axis === 'z') return { positionZ: clamp(start.positionZ + deltaY * 0.004, -5, 5) };
  if (axis === 'x') return { rotationX: clamp(start.rotationX + deltaY * 0.32, -180, 180) };
  if (axis === 'y') return { rotationY: clamp(start.rotationY + deltaX * 0.4, -180, 180) };
  if (axis === 'z') return { rotationZ: clamp(start.rotationZ + deltaX * 0.4, -180, 180) };
  if (mode === 'move') {
    return {
      positionX: clamp(start.positionX + deltaX * 0.004, -5, 5),
      positionY: clamp(start.positionY - deltaY * 0.004, -10, 10)
    };
  }
  if (rotateRoll) return { rotationZ: clamp(start.rotationZ + deltaX * 0.4, -180, 180) };
  return {
    rotationX: clamp(start.rotationX + deltaY * 0.32, -180, 180),
    rotationY: clamp(start.rotationY + deltaX * 0.4, -180, 180)
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
