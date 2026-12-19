import type * as THREE from 'three';
import type { VRMPose } from '@pixiv/three-vrm';

/**
 * three-vrm's normalized humanoid space is not the same in both VRM versions: a VRM 0.x rig faces
 * -Z (its left arm points to -X), a VRM 1.0 rig faces +Z (left arm to +X). The two differ by half
 * a turn about Y, which is why `VRMUtils.rotateVRM0` turns VRM 0.x scenes around and why three-vrm
 * flips the x and z of VRM animation tracks for VRM 0.x.
 *
 * Every hand-made pose in the app (the relaxed arms, the head and body following the face, the
 * body sway, the prop holding arm) was written for VRM 0.x. On a VRM 1.0 rig the same numbers turn
 * the other way: the arms went up instead of down. Those poses are written through these helpers,
 * which leave them as they are on VRM 0.x and turn them half a turn about Y on VRM 1.0.
 */

/** What the helpers need of a VRM: its meta version (a whole VRM fits). */
export interface VrmVersioned {
  meta?: { metaVersion?: string } | null;
}

/**
 * 1 when the avatar's normalized bones use the VRM 0.x axes the app's poses are written in, -1
 * when they use VRM 1.0's (X and Z reversed). Decided as three-vrm does (rotateVRM0, VRMA tracks):
 * metaVersion '0' is VRM 0.x, anything else VRM 1.0. Without an avatar, 1 (the values as written).
 */
export function normalizedAxisSign(vrm: VrmVersioned | undefined | null): 1 | -1 {
  if (!vrm) return 1;
  return vrm.meta?.metaVersion === '0' ? 1 : -1;
}

/** Sets an Euler rotation written for VRM 0.x axes on a normalized bone: X and Z turn the other way on VRM 1.0. */
export function setVrm0Rotation(object: THREE.Object3D, sign: 1 | -1, x: number, y: number, z: number, order: THREE.EulerOrder = 'XYZ'): void {
  object.rotation.set(x * sign, y, z * sign, order);
}

/** Converts, in place, a quaternion written for VRM 0.x axes to the avatar's (negates x and z on VRM 1.0). */
export function toAvatarQuaternion<T extends THREE.Quaternion>(quaternion: T, sign: 1 | -1): T {
  if (sign < 0) quaternion.set(-quaternion.x, quaternion.y, -quaternion.z, quaternion.w);
  return quaternion;
}

/** The same for a quaternion as an [x, y, z, w] array (setNormalizedPose). Returns a new array. */
export function toAvatarQuaternionArray(rotation: readonly [number, number, number, number], sign: 1 | -1): [number, number, number, number] {
  return [rotation[0] * sign, rotation[1], rotation[2] * sign, rotation[3]];
}

/**
 * The relaxed A-pose of the arms (`restArmAngle` degrees down from the T-pose, elbows a little
 * bent) as normalized bone rotations for an avatar with the given axis sign.
 */
export function relaxedArmPose(restArmAngle: number, sign: 1 | -1): VRMPose {
  const halfAngle = restArmAngle * Math.PI / 360;
  // Half the elbow's turn (a quaternion holds half angles): the elbow bends PI / 20.
  const elbow = Math.PI / 40;
  return {
    leftUpperArm: { rotation: toAvatarQuaternionArray([0, 0, Math.sin(halfAngle), Math.cos(halfAngle)], sign) },
    rightUpperArm: { rotation: toAvatarQuaternionArray([0, 0, -Math.sin(halfAngle), Math.cos(halfAngle)], sign) },
    leftLowerArm: { rotation: toAvatarQuaternionArray([0, 0, Math.sin(elbow), Math.cos(elbow)], sign) },
    rightLowerArm: { rotation: toAvatarQuaternionArray([0, 0, -Math.sin(elbow), Math.cos(elbow)], sign) }
  };
}

/** Converts, in place, a direction or offset written for VRM 0.x axes to the avatar's (negates x and z on VRM 1.0). */
export function toAvatarVector<T extends THREE.Vector3>(vector: T, sign: 1 | -1): T {
  if (sign < 0) vector.set(-vector.x, vector.y, -vector.z);
  return vector;
}
