/**
 * Follow the head (experimental, 1.2.0): the sprite tilts and shifts a little with the head the
 * camera sees. Pure math, no DOM, so it can be checked on its own.
 *
 * The pose comes in the 3D avatar's convention (after Invert head turn): yaw and headX positive
 * towards the screen's right, pitch positive looking down, headY positive up, roll positive
 * turning the avatar clockwise on screen. Angles are radians as the tracker reports them.
 */

export interface HeadPose {
  headYaw: number;
  headPitch: number;
  headRoll: number;
  headX: number;
  headY: number;
}

export interface HeadFollowSettings {
  /** Largest tilt, in degrees. */
  tilt: number;
  /** Largest shift, as a fraction of the sprite's drawn size. */
  shift: number;
  /** 0 follows at once, 1 eases slowly. */
  smoothing: number;
}

/** Tilt in degrees (clockwise on screen), shift as fractions of the sprite's width and height (down positive). */
export interface HeadOffset {
  tilt: number;
  shiftX: number;
  shiftY: number;
}

export const restingHead: HeadOffset = { tilt: 0, shiftX: 0, shiftY: 0 };

/** Head roll (radians) that already gives the full tilt: about 20 degrees. */
const FULL_ROLL = 0.35;
/** Turn and nod (radians) that give the full shift along with the face's position in the frame. */
const FULL_YAW = 0.6;
const FULL_PITCH = 0.4;

function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : 0;
}

/** Where the sprite would sit for this pose, with no smoothing. No pose: at rest. */
export function headFollowTarget(pose: HeadPose | undefined, settings: HeadFollowSettings): HeadOffset {
  if (!pose) return { ...restingHead };
  const roll = clamp(pose.headRoll / FULL_ROLL, -1, 1);
  // Moving in the frame and turning both read as the head going that way.
  const sideways = clamp(pose.headX * 0.6 + (pose.headYaw / FULL_YAW) * 0.4, -1, 1);
  const vertical = clamp(-pose.headY * 0.6 + (pose.headPitch / FULL_PITCH) * 0.4, -1, 1);
  return { tilt: roll * settings.tilt, shiftX: sideways * settings.shift, shiftY: vertical * settings.shift };
}

/**
 * Eases `current` towards `target` over `delta` seconds, independent of the frame rate. The
 * camera runs at a low detection rate for this, so the easing also fills the gaps between detections.
 */
export function stepHeadFollow(current: HeadOffset, target: HeadOffset, delta: number, smoothing: number): HeadOffset {
  const timeConstant = 0.03 + clamp(smoothing, 0, 1) ** 2 * 0.6;
  const amount = 1 - Math.exp(-Math.max(0, delta) / timeConstant);
  return {
    tilt: current.tilt + (target.tilt - current.tilt) * amount,
    shiftX: current.shiftX + (target.shiftX - current.shiftX) * amount,
    shiftY: current.shiftY + (target.shiftY - current.shiftY) * amount
  };
}
