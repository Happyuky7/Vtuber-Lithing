import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { VRMHumanoid, type VRM, type VRMHumanBoneName } from '@pixiv/three-vrm';
import { normalizedAxisSign, relaxedArmPose, setVrm0Rotation, toAvatarQuaternion, toAvatarQuaternionArray, toAvatarVector } from '../src/app/vrm-axes';
import { AvatarController, type ExpressionInput } from '../src/app/avatar-controller';
import type { TrackingData } from '../src/app/face-tracker';

describe('normalizedAxisSign', () => {
  it('is 1 for VRM 0.x, -1 for VRM 1.0 (and anything not marked 0, as three-vrm decides)', () => {
    expect(normalizedAxisSign({ meta: { metaVersion: '0' } })).toBe(1);
    expect(normalizedAxisSign({ meta: { metaVersion: '1' } })).toBe(-1);
    expect(normalizedAxisSign({ meta: null })).toBe(-1);
  });

  it('is 1 without an avatar: values stay as written', () => {
    expect(normalizedAxisSign(undefined)).toBe(1);
    expect(normalizedAxisSign(null)).toBe(1);
  });
});

describe('VRM 0.x to avatar axes', () => {
  it('leaves everything as it is on VRM 0.x', () => {
    const quaternion = new THREE.Quaternion(0.1, 0.2, 0.3, 0.9).normalize();
    const before = quaternion.clone();
    expect(toAvatarQuaternion(quaternion, 1).equals(before)).toBe(true);
    expect(toAvatarVector(new THREE.Vector3(1, 2, 3), 1).toArray()).toEqual([1, 2, 3]);
    expect(toAvatarQuaternionArray([0.1, 0.2, 0.3, 0.9], 1)).toEqual([0.1, 0.2, 0.3, 0.9]);
    const object = new THREE.Object3D();
    setVrm0Rotation(object, 1, 0.1, 0.2, 0.3, 'YXZ');
    expect([object.rotation.x, object.rotation.y, object.rotation.z, object.rotation.order]).toEqual([0.1, 0.2, 0.3, 'YXZ']);
  });

  it('on VRM 1.0 is the same rotation seen half a turn about Y', () => {
    const halfTurn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
    const authored = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -0.7, 1.1, 'YXZ'));
    const expected = halfTurn.clone().multiply(authored).multiply(halfTurn.clone().invert());
    expect(Math.abs(toAvatarQuaternion(authored.clone(), -1).dot(expected))).toBeCloseTo(1, 9);
    const object = new THREE.Object3D();
    setVrm0Rotation(object, -1, 0.4, -0.7, 1.1, 'YXZ');
    expect(Math.abs(object.quaternion.dot(expected))).toBeCloseTo(1, 9);
    const vector = new THREE.Vector3(0.3, 0.5, -0.2);
    const turned = vector.clone().applyQuaternion(halfTurn);
    const converted = toAvatarVector(vector.clone(), -1);
    expect(converted.distanceTo(turned)).toBeCloseTo(0, 9);
  });

  it('relaxedArmPose on VRM 0.x is exactly the pose the loader always used', () => {
    const half = 68 * Math.PI / 360;
    const pose = relaxedArmPose(68, 1);
    expect(pose.leftUpperArm?.rotation).toEqual([0, 0, Math.sin(half), Math.cos(half)]);
    expect(pose.rightUpperArm?.rotation).toEqual([0, 0, -Math.sin(half), Math.cos(half)]);
    expect(pose.leftLowerArm?.rotation).toEqual([0, 0, Math.sin(Math.PI / 40), Math.cos(Math.PI / 40)]);
    expect(pose.rightLowerArm?.rotation).toEqual([0, 0, -Math.sin(Math.PI / 40), Math.cos(Math.PI / 40)]);
  });
});

/**
 * A minimal humanoid in T-pose, laid out as each VRM version stores it: VRM 1.0 faces +Z with the
 * left arm along +X; VRM 0.x faces -Z with the left arm along -X (three-vrm then turns its scene
 * around with rotateVRM0). A "nose" marks the front of the head.
 */
function makeAvatar(version: '0' | '1'): { vrm: VRM; nose: THREE.Object3D; raw: Record<string, THREE.Object3D> } {
  const flip = version === '0' ? -1 : 1;
  const scene = new THREE.Group();
  const raw: Record<string, THREE.Object3D> = {};
  const bone = (name: string, parent: THREE.Object3D, x: number, y: number, z: number) => {
    const node = new THREE.Object3D();
    node.name = name;
    node.position.set(x * flip, y, z * flip);
    parent.add(node);
    raw[name] = node;
    return node;
  };
  const hips = bone('hips', scene, 0, 1, 0);
  const spine = bone('spine', hips, 0, 0.1, 0);
  const chest = bone('chest', spine, 0, 0.15, 0);
  const neck = bone('neck', chest, 0, 0.2, 0);
  bone('head', neck, 0, 0.08, 0);
  for (const [side, dir] of [['left', 1], ['right', -1]] as const) {
    const upper = bone(`${side}UpperArm`, chest, dir * 0.18, 0.15, 0);
    const lower = bone(`${side}LowerArm`, upper, dir * 0.25, 0, 0);
    bone(`${side}Hand`, lower, dir * 0.23, 0, 0);
  }
  const nose = new THREE.Object3D();
  nose.position.set(0, 0.05, 0.1 * flip);
  raw.head.add(nose);
  const humanBones = Object.fromEntries(Object.entries(raw).map(([name, node]) => [name, { node }])) as Record<VRMHumanBoneName, { node: THREE.Object3D }>;
  const humanoid = new VRMHumanoid(humanBones as never);
  scene.add(humanoid.normalizedHumanBonesRoot);
  // What VRMUtils.rotateVRM0 does.
  if (version === '0') scene.rotation.y = Math.PI;
  const vrm = { scene, humanoid, meta: { metaVersion: version } } as unknown as VRM;
  return { vrm, nose, raw };
}

function settle(vrm: VRM): void {
  vrm.humanoid.update();
  vrm.scene.updateMatrixWorld(true);
}

const world = (node: THREE.Object3D) => node.getWorldPosition(new THREE.Vector3());

describe('relaxed arms on both VRM versions', () => {
  for (const version of ['0', '1'] as const) {
    it(`VRM ${version === '0' ? '0.x' : '1.0'}: the hands hang below the shoulders`, () => {
      const { vrm, raw } = makeAvatar(version);
      vrm.humanoid.setNormalizedPose(relaxedArmPose(68, normalizedAxisSign(vrm)));
      settle(vrm);
      for (const side of ['left', 'right']) {
        const shoulder = world(raw[`${side}UpperArm`]);
        const hand = world(raw[`${side}Hand`]);
        expect(hand.y).toBeLessThan(shoulder.y - 0.3);
      }
    });
  }

  it('both versions end up in the same pose in the world', () => {
    const v0 = makeAvatar('0');
    const v1 = makeAvatar('1');
    for (const { vrm } of [v0, v1]) {
      vrm.humanoid.setNormalizedPose(relaxedArmPose(55, normalizedAxisSign(vrm)));
      settle(vrm);
    }
    for (const name of ['leftHand', 'rightHand', 'leftLowerArm', 'rightLowerArm']) {
      expect(world(v0.raw[name]).distanceTo(world(v1.raw[name]))).toBeCloseTo(0, 6);
    }
  });

  it('the old, unconverted pose raised the arms of a VRM 1.0 avatar (the reported bug)', () => {
    const { vrm, raw } = makeAvatar('1');
    vrm.humanoid.setNormalizedPose(relaxedArmPose(68, 1));
    settle(vrm);
    expect(world(raw.leftHand).y).toBeGreaterThan(world(raw.leftUpperArm).y);
  });
});

const tracking = (patch: Partial<TrackingData>): TrackingData => ({
  headYaw: 0, headPitch: 0, headRoll: 0, headX: 0, headY: 0, headZ: 0, mouthOpen: 0, blinkLeft: 0, blinkRight: 0,
  eyeLookX: 0, eyeLookY: 0, happy: 0, angry: 0, surprised: 0, ...patch
});

function track(vrm: VRM, source: TrackingData): void {
  const controller = new AvatarController();
  for (let frame = 0; frame < 120; frame++) {
    controller.apply(vrm, source, 1, 1.35, 1, 0, 1, 0.3, 1, {} as ExpressionInput, 1 / 60, undefined, false);
  }
  controller.applyHands(vrm, [], 68);
  settle(vrm);
}

describe('head and body tracking on both VRM versions', () => {
  const cases: Array<[string, Partial<TrackingData>]> = [
    ['nod (pitch)', { headPitch: 0.4 }],
    ['tilt (roll)', { headRoll: 0.5 }],
    ['turn (yaw)', { headYaw: 0.6 }],
    ['sway and lean', { headX: 0.6, headZ: 0.5, headY: -0.4 }],
    ['all together', { headPitch: -0.3, headRoll: -0.4, headYaw: 0.5, headX: -0.3 }]
  ];
  for (const [label, patch] of cases) {
    it(`${label}: the head and hands move the same way`, () => {
      const v0 = makeAvatar('0');
      const v1 = makeAvatar('1');
      track(v0.vrm, tracking(patch));
      track(v1.vrm, tracking(patch));
      expect(world(v0.nose).distanceTo(world(v1.nose))).toBeCloseTo(0, 5);
      expect(world(v0.raw.hips).distanceTo(world(v1.raw.hips))).toBeCloseTo(0, 5);
      for (const name of ['leftHand', 'rightHand']) {
        expect(world(v0.raw[name]).distanceTo(world(v1.raw[name]))).toBeCloseTo(0, 5);
        expect(world(v1.raw[name]).y).toBeLessThan(world(v1.raw.neck).y);
      }
    });
  }

  it('a positive pitch moves the nose the same way on both versions (and it moves)', () => {
    const rest = makeAvatar('1');
    settle(rest.vrm);
    const restNose = world(rest.nose);
    const v0 = makeAvatar('0');
    const v1 = makeAvatar('1');
    track(v0.vrm, tracking({ headPitch: 0.4 }));
    track(v1.vrm, tracking({ headPitch: 0.4 }));
    const moved0 = world(v0.nose).sub(restNose).y;
    const moved1 = world(v1.nose).sub(restNose).y;
    expect(Math.abs(moved0)).toBeGreaterThan(0.005);
    expect(Math.sign(moved1)).toBe(Math.sign(moved0));
  });
});
