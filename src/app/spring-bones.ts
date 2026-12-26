import type * as THREE from 'three';

/** What settleSpringBones needs of a VRM (a whole VRM fits). */
export interface SpringBoneAvatar {
  scene: THREE.Object3D;
  humanoid?: { update(): void } | null;
  springBoneManager?: { reset(): void } | null;
}

/**
 * Puts the spring bones (hair, clothes, tails) back at rest where the avatar stands now.
 *
 * three-vrm remembers where each spring bone's tip was in world space. When the whole avatar is
 * placed somewhere else in one go (VRM 0.x turned half a turn at load, the saved position, scale
 * and rotation applied, centering, the preview view), the tips stay behind at the old place and
 * the next update swings them towards it: a VRM 0.x shirt hem stayed flipped up after loading.
 * Call this after such a jump (not while the user drags the avatar: there the swing is wanted).
 *
 * The humanoid's raw bones and every world matrix are brought up to date first, since the reset
 * reads the bones' parents' world matrices.
 */
export function settleSpringBones(vrm: SpringBoneAvatar | undefined | null): void {
  if (!vrm) return;
  vrm.humanoid?.update();
  vrm.scene.updateMatrixWorld(true);
  vrm.springBoneManager?.reset();
}
