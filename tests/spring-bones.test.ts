import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { VRMSpringBoneJoint, VRMSpringBoneManager } from '@pixiv/three-vrm';
import { settleSpringBones } from '../src/app/spring-bones';

/**
 * A one-joint "shirt hem": a bone a little in front of the body whose tip hangs down and
 * forward, set up (as three-vrm does while loading) with the avatar at the origin, unturned.
 */
function hem() {
  const scene = new THREE.Group();
  const bone = new THREE.Object3D();
  bone.position.set(0, 1, 0.1);
  const child = new THREE.Object3D();
  child.position.set(0, -0.3, 0.15);
  bone.add(child);
  scene.add(bone);
  scene.updateMatrixWorld(true);
  const joint = new VRMSpringBoneJoint(bone, child, { stiffness: 1, gravityPower: 0, dragForce: 0.4, hitRadius: 0 });
  const springBoneManager = new VRMSpringBoneManager();
  springBoneManager.addJoint(joint);
  springBoneManager.setInitState();
  const rest = bone.quaternion.clone();
  return { scene, bone, rest, springBoneManager };
}

/** What the loader does to a VRM 0.x avatar after loading: half a turn, then the saved transform. */
function placeLikeTheLoader(scene: THREE.Object3D): void {
  scene.rotation.set(THREE.MathUtils.degToRad(-4), Math.PI, 0, 'YXZ');
  scene.position.set(0.2, -0.08, 0.3);
  scene.scale.setScalar(1.1);
}

function stepFrames(manager: VRMSpringBoneManager, frames: number): void {
  for (let frame = 0; frame < frames; frame++) manager.update(1 / 60);
}

describe('settleSpringBones', () => {
  it('reproduces the bug: without it the hem swings away from rest after the avatar is turned', () => {
    const { scene, bone, rest, springBoneManager } = hem();
    placeLikeTheLoader(scene);
    stepFrames(springBoneManager, 3);
    expect(bone.quaternion.angleTo(rest)).toBeGreaterThan(0.3);
  });

  it('keeps the hem at rest once the avatar is turned and placed (VRM 0.x load)', () => {
    const { scene, bone, rest, springBoneManager } = hem();
    placeLikeTheLoader(scene);
    settleSpringBones({ scene, springBoneManager });
    stepFrames(springBoneManager, 30);
    expect(bone.quaternion.angleTo(rest)).toBeLessThan(1e-3);
  });

  it('does no harm when nothing moved (VRM 1.0 with the default transform)', () => {
    const { scene, bone, rest, springBoneManager } = hem();
    settleSpringBones({ scene, springBoneManager });
    stepFrames(springBoneManager, 30);
    expect(bone.quaternion.angleTo(rest)).toBeLessThan(1e-3);
  });

  it('updates the raw bones and world matrices before resetting', () => {
    const calls: string[] = [];
    const scene = new THREE.Group();
    vi.spyOn(scene, 'updateMatrixWorld').mockImplementation(() => { calls.push('matrices'); });
    settleSpringBones({
      scene,
      humanoid: { update: () => calls.push('humanoid') },
      springBoneManager: { reset: () => calls.push('reset') }
    });
    expect(calls).toEqual(['humanoid', 'matrices', 'reset']);
  });

  it('accepts an avatar without spring bones, and no avatar', () => {
    expect(() => settleSpringBones({ scene: new THREE.Group(), humanoid: null, springBoneManager: null })).not.toThrow();
    expect(() => settleSpringBones(undefined)).not.toThrow();
  });
});
