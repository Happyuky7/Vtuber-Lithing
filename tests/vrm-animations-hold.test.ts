import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

// The tracks a clip gives, set by each test (three-vrm-animation builds them from a .vrma file).
let makeTracks: () => { rotation: Map<string, THREE.KeyframeTrack>; translation: Map<string, THREE.KeyframeTrack> };
vi.mock('@pixiv/three-vrm-animation', () => ({
  VRMAnimationLoaderPlugin: class {},
  createVRMAnimationHumanoidTracks: () => makeTracks()
}));

import { ANIMATION_FADE, VrmAnimationPlayer } from '../src/app/vrm-animations';
import type { VrmAnimationEntry } from '../src/app/vrm-animation-list';

const HIPS_REST = new THREE.Vector3(0, 1, 0);
const FRAME = 1 / 60;
const ARM_POSE = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 1.1));
const OTHER_POSE = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, 0, -0.7));
const HEAD_POSE = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0, 0));

/** A stand-in VRM: just the normalized bones the player looks up, under one scene. */
function fakeVrm() {
  const scene = new THREE.Group();
  const bones = new Map<string, THREE.Object3D>();
  for (const name of ['hips', 'leftUpperArm', 'head']) {
    const node = new THREE.Object3D();
    node.name = name;
    scene.add(node);
    bones.set(name, node);
  }
  bones.get('hips')!.position.copy(HIPS_REST);
  const humanoid = {
    getNormalizedBoneNode: (name: string) => bones.get(name) ?? null,
    normalizedRestPose: { hips: { position: HIPS_REST.toArray() } }
  };
  return { vrm: { scene, humanoid, meta: { metaVersion: '1' } }, bones };
}

function quaternionTrack(times: number[], poses: THREE.Quaternion[]): THREE.KeyframeTrack {
  return new THREE.QuaternionKeyframeTrack('.quaternion', times, poses.flatMap((pose) => pose.toArray()));
}

function entry(path: string, loop = true): VrmAnimationEntry {
  return { path, loop } as unknown as VrmAnimationEntry;
}

function setup() {
  const { vrm, bones } = fakeVrm();
  const player = new VrmAnimationPlayer({ getVrm: () => vrm as never, resolveUrl: async (path) => ({ url: path }) });
  // No .vrma file to read: the tracks come from makeTracks().
  (player as unknown as { file: (path: string) => Promise<unknown> }).file = async () => ({ duration: 2 });
  /** One app frame: undo the clip, tracking (`track`), then the clip on top. */
  const frame = (track?: () => void) => {
    player.beginFrame();
    track?.();
    player.update(FRAME);
  };
  const frames = (count: number, track?: () => void) => { for (let i = 0; i < count; i++) frame(track); };
  return { player, bones, frame, frames };
}

const settled = Math.ceil(ANIMATION_FADE / FRAME) + 5;

describe('VrmAnimationPlayer: clips that hold a pose', () => {
  beforeEach(() => {
    makeTracks = () => ({ rotation: new Map(), translation: new Map() });
  });

  it('keeps showing a constant pose (unchanged keyframes) instead of the rest pose', async () => {
    makeTracks = () => ({
      rotation: new Map([['leftUpperArm', quaternionTrack([0, 2], [ARM_POSE, ARM_POSE])]]),
      translation: new Map([['hips', new THREE.VectorKeyframeTrack('.position', [0, 2], [0, 1.2, 0, 0, 1.2, 0])]])
    });
    const { player, bones, frames } = setup();
    await player.play(entry('hold.vrma'));
    frames(settled);
    expect(bones.get('leftUpperArm')!.quaternion.angleTo(ARM_POSE)).toBeLessThan(1e-4);
    expect(bones.get('hips')!.position.distanceTo(new THREE.Vector3(0, 1.2, 0))).toBeLessThan(1e-5);
    // Many frames later (the mixer has long stopped writing), still the clip's pose.
    frames(60);
    expect(bones.get('leftUpperArm')!.quaternion.angleTo(ARM_POSE)).toBeLessThan(1e-4);
    expect(bones.get('hips')!.position.distanceTo(new THREE.Vector3(0, 1.2, 0))).toBeLessThan(1e-5);
  });

  it('holds the last keyframe of a looping clip until the loop comes round', async () => {
    makeTracks = () => ({ rotation: new Map([['leftUpperArm', quaternionTrack([0, 0.5], [new THREE.Quaternion(), ARM_POSE])]]), translation: new Map() });
    const { player, bones, frames } = setup();
    await player.play(entry('raise.vrma'));
    frames(60); // 1 s: past the last keyframe (0.5 s), the clip lasts 2 s.
    expect(bones.get('leftUpperArm')!.quaternion.angleTo(ARM_POSE)).toBeLessThan(1e-4);
  });

  it('holds the last pose of a clip played once while it fades out at the end', async () => {
    makeTracks = () => ({ rotation: new Map([['leftUpperArm', quaternionTrack([0, 0.5], [new THREE.Quaternion(), ARM_POSE])]]), translation: new Map() });
    const { player, bones, frames } = setup();
    await player.play(entry('once.vrma', false));
    frames(90); // 1.5 s: holding, before the fade-out of the last 0.25 s.
    expect(bones.get('leftUpperArm')!.quaternion.angleTo(ARM_POSE)).toBeLessThan(1e-4);
    frames(40); // Past the end: tracking (the rest pose here) again.
    expect(player.playing).toBeUndefined();
    frames(1);
    expect(bones.get('leftUpperArm')!.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-4);
  });

  it('still adds the tracked head rotation on top of a held head pose', async () => {
    makeTracks = () => ({ rotation: new Map([['head', quaternionTrack([0, 2], [HEAD_POSE, HEAD_POSE])]]), translation: new Map() });
    const { player, bones, frames } = setup();
    const tracked = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.5, 0));
    const head = bones.get('head')!;
    await player.play(entry('nod.vrma'));
    frames(settled, () => head.quaternion.copy(tracked));
    expect(head.quaternion.angleTo(HEAD_POSE.clone().multiply(tracked))).toBeLessThan(1e-4);
  });

  it('gives the bones back to tracking after stop()', async () => {
    makeTracks = () => ({ rotation: new Map([['leftUpperArm', quaternionTrack([0, 2], [ARM_POSE, ARM_POSE])]]), translation: new Map() });
    const { player, bones, frames } = setup();
    await player.play(entry('hold.vrma'));
    frames(settled);
    player.stop();
    frames(settled);
    expect(player.playing).toBeUndefined();
    expect(bones.get('leftUpperArm')!.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-4);
  });

  it('cross-fades from one held pose to the next', async () => {
    let pose = ARM_POSE;
    makeTracks = () => ({ rotation: new Map([['leftUpperArm', quaternionTrack([0, 2], [pose, pose])]]), translation: new Map() });
    const { player, bones, frame, frames } = setup();
    const arm = bones.get('leftUpperArm')!;
    await player.play(entry('a.vrma'));
    frames(settled);
    pose = OTHER_POSE;
    await player.play(entry('b.vrma'));
    frame();
    // Starts from A's pose (not the rest pose), on the way to B.
    expect(arm.quaternion.angleTo(ARM_POSE)).toBeLessThan(arm.quaternion.angleTo(OTHER_POSE));
    expect(arm.quaternion.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.5);
    frames(settled);
    expect(arm.quaternion.angleTo(OTHER_POSE)).toBeLessThan(1e-4);
  });
});
