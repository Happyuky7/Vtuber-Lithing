/**
 * Plays VRM Animation (.vrma) clips on the avatar on top of tracking.
 *
 * Each frame tracking poses the normalized bones first (head, body, hand tracking, the hand
 * props, the relaxed arms set at load). `update()` then takes that pose as the base, lets a
 * three.js AnimationMixer write the clip's pose, and blends the two by the fade weight:
 *
 * - Arms, shoulders, legs and fingers follow the clip (hand tracking is replaced while it plays).
 * - Hips, spine, chest, neck and head add the tracked rotation on top of the clip's, so the
 *   head keeps following the face (and the body its lean) during a wave or a dance.
 * - The eyes and jaw are never animated, and expression and look-at tracks are left out:
 *   face tracking, blinks, gaze and the mouth keep working untouched.
 * - The hips' translation is added as an offset from its rest position.
 *
 * `beginFrame()`, called before tracking, puts back the base pose wherever the clip's pose is
 * still in place, so bones nobody else poses each frame (the relaxed arms with hand tracking
 * off) return to where they were and nothing feeds the clip back into tracking. A bone another
 * writer changed meanwhile (a pose reset, a new arm rest angle) keeps that change.
 *
 * The clip's pose is sampled from its tracks every frame rather than read back from the bones:
 * the mixer only writes a value that changed since its last write, so a clip holding a pose
 * (unchanged keyframes, or clamped/looping past its last one) would otherwise show the base pose
 * beginFrame() put back.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMHumanBoneList, type VRM, type VRMHumanBoneName } from '@pixiv/three-vrm';
import { VRMAnimationLoaderPlugin, createVRMAnimationHumanoidTracks, type VRMAnimation } from '@pixiv/three-vrm-animation';
import type { VrmAnimationEntry } from './vrm-animation-list';

/** Seconds to fade in, out, and between two clips. */
export const ANIMATION_FADE = 0.25;
/** Face bones: tracking keeps them. */
const FACE_BONES = new Set<VRMHumanBoneName>(['leftEye', 'rightEye', 'jaw']);
/** The tracked rotation is added on top of the clip's on these (see the comment above). */
const ADDITIVE_BONES = new Set<VRMHumanBoneName>(['hips', 'spine', 'chest', 'upperChest', 'neck', 'head']);

export interface ResolvedAnimationUrl {
  url: string;
  /** Called once the file was read (a blob URL is revoked). */
  release?: () => void;
}

interface BoneSlot {
  name: VRMHumanBoneName;
  node: THREE.Object3D;
  additive: boolean;
  /** The pose tracking gave this frame. */
  base: THREE.Quaternion;
  /** What update() wrote (beginFrame puts `base` back only where this is still in place). */
  written: THREE.Quaternion;
  /** The shown pose when a new clip took over, blended out over the fade. */
  from: THREE.Quaternion;
  scratch: THREE.Quaternion;
}

/**
 * A clip ready to play on one avatar. The samplers read the clip's own pose at a time: the
 * mixer writes a bone only when its value changed since its last write, so while a clip holds
 * a pose it writes nothing, and beginFrame() has meanwhile put the base pose back.
 */
interface PreparedClip {
  clip: THREE.AnimationClip;
  /** Bone nodes the clip moves, with the sampler of each one's rotation. */
  rotations: Map<THREE.Object3D, THREE.Interpolant>;
  /** The sampler of the hips' translation, when the clip moves the hips. */
  translation?: THREE.Interpolant;
}

interface Playback {
  entry: VrmAnimationEntry;
  action: THREE.AnimationAction;
  clip: THREE.AnimationClip;
  /** Bone nodes the clip moves, with the sampler of each one's rotation. */
  rotations: Map<THREE.Object3D, THREE.Interpolant>;
  translation?: THREE.Interpolant;
  loop: boolean;
  elapsed: number;
  /** Elapsed time when stop() was asked; undefined while playing. */
  stopAt?: number;
  /** Blending from the previous clip's last shown pose instead of fading in from tracking. */
  crossFade: boolean;
}

export interface VrmAnimationPlayerOptions {
  /** The loaded avatar (read each frame; a new one detaches the old). */
  getVrm(): VRM | undefined;
  /** The URL to read a saved path from. */
  resolveUrl(path: string): Promise<ResolvedAnimationUrl>;
  /** The playing entry changed (undefined: nothing plays). */
  onChange?(playing: VrmAnimationEntry | undefined): void;
}

export class VrmAnimationPlayer {
  private readonly loader = new GLTFLoader();
  private readonly files = new Map<string, Promise<VRMAnimation>>();
  private readonly clips = new Map<string, PreparedClip>();
  private vrm?: VRM;
  private mixer?: THREE.AnimationMixer;
  private slots: BoneSlot[] = [];
  private hips?: THREE.Object3D;
  private readonly hipsRest = new THREE.Vector3();
  private readonly hipsBase = new THREE.Vector3();
  private readonly hipsWritten = new THREE.Vector3();
  private readonly hipsFrom = new THREE.Vector3();
  private readonly hipsScratch = new THREE.Vector3();
  private playback?: Playback;
  /** update() wrote a pose that beginFrame() has to undo. */
  private posed = false;
  private requestId = 0;

  constructor(private readonly options: VrmAnimationPlayerOptions) {
    this.loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  }

  /** The entry playing (or fading out), if any. */
  get playing(): VrmAnimationEntry | undefined { return this.playback?.entry; }

  /** Loads (once) and plays `entry`; a clip already playing hands over with a cross-fade. */
  async play(entry: VrmAnimationEntry): Promise<void> {
    const request = ++this.requestId;
    const animation = await this.file(entry.path);
    if (request !== this.requestId) return;
    const vrm = this.attach();
    if (!vrm?.humanoid || !this.mixer) throw new Error('No VRM avatar is loaded.');
    const prepared = this.clipFor(entry.path, animation, vrm);
    const previous = this.playback;
    const crossFade = Boolean(previous && this.posed);
    if (crossFade) {
      for (const slot of this.slots) slot.from.copy(slot.written);
      this.hipsFrom.copy(this.hipsWritten);
    }
    if (previous) this.releaseAction(previous);
    const action = this.mixer.clipAction(prepared.clip);
    action.reset();
    action.setLoop(entry.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    action.clampWhenFinished = true;
    action.setEffectiveWeight(1);
    action.play();
    this.playback = { entry, action, clip: prepared.clip, rotations: prepared.rotations, translation: prepared.translation, loop: entry.loop, elapsed: 0, crossFade };
    this.options.onChange?.(entry);
  }

  /** Fades the playing clip out (with `immediate`, tracking takes over on the next frame). */
  stop(immediate = false): void {
    this.requestId++;
    const playback = this.playback;
    if (!playback) return;
    if (immediate) { this.finish(); return; }
    playback.stopAt ??= playback.elapsed;
  }

  /** Forgets a file (removed from the list); stops it when it plays. */
  forget(path: string): void {
    if (this.playback?.entry.path === path) this.stop(true);
    this.files.delete(path);
    const cached = this.clips.get(path);
    if (cached) { this.mixer?.uncacheClip(cached.clip); this.clips.delete(path); }
  }

  /** Before tracking poses the avatar: undoes the clip's pose of the last frame. */
  beginFrame(): void {
    if (!this.posed) return;
    this.posed = false;
    if (this.options.getVrm() !== this.vrm) return;
    for (const slot of this.slots) if (slot.node.quaternion.equals(slot.written)) slot.node.quaternion.copy(slot.base);
    if (this.hips?.position.equals(this.hipsWritten)) this.hips.position.copy(this.hipsBase);
  }

  /** After tracking (and the hands and props), before vrm.update(): blends the clip in. */
  update(delta: number): void {
    const playback = this.playback;
    if (!playback) return;
    if (this.options.getVrm() !== this.vrm || !this.mixer) { this.finish(); return; }
    const step = Math.max(0, Math.min(delta, 0.1));
    playback.elapsed += step;
    for (const slot of this.slots) slot.base.copy(slot.node.quaternion);
    if (this.hips) this.hipsBase.copy(this.hips.position);
    // The mixer keeps the clock (loop, clamp at the end); the pose is read from the clip itself.
    this.mixer.update(step);
    const time = playback.action.time;

    const duration = playback.clip.duration;
    const fadeIn = playback.crossFade ? 1 : Math.min(1, playback.elapsed / ANIMATION_FADE);
    const ended = !playback.loop && playback.action.time >= duration - 1e-4 && playback.elapsed >= ANIMATION_FADE;
    const fadeOutClip = playback.loop ? 1 : Math.min(1, Math.max(0, duration - playback.action.time) / ANIMATION_FADE);
    const fadeOutStop = playback.stopAt === undefined ? 1 : 1 - (playback.elapsed - playback.stopAt) / ANIMATION_FADE;
    const done = ended || fadeOutStop <= 0;
    // A clip shorter than two fades never reaches full weight; it still plays out.
    const weight = done ? 0 : smooth(Math.min(fadeIn, fadeOutClip, fadeOutStop));
    const handover = playback.crossFade ? smooth(Math.min(1, playback.elapsed / ANIMATION_FADE)) : 1;
    if (playback.crossFade && handover >= 1) playback.crossFade = false;

    for (const slot of this.slots) {
      const shown = slot.scratch;
      const sampler = playback.rotations.get(slot.node);
      if (sampler) {
        // The clip's rotation; the additive bones put the tracked one on top.
        shown.fromArray(sampler.evaluate(time)).normalize();
        if (slot.additive) shown.multiply(slot.base);
        shown.copy(slot.base.clone().slerp(shown, weight));
      } else shown.copy(slot.base);
      if (handover < 1) shown.copy(slot.from.clone().slerp(shown, handover));
      slot.node.quaternion.copy(shown);
      slot.written.copy(shown);
    }
    if (this.hips) {
      const shown = this.hipsScratch.copy(this.hipsBase);
      if (playback.translation) {
        const offset = new THREE.Vector3().fromArray(playback.translation.evaluate(time)).sub(this.hipsRest);
        shown.addScaledVector(offset, weight);
      }
      if (handover < 1) shown.copy(this.hipsFrom.clone().lerp(shown, handover));
      this.hips.position.copy(shown);
      this.hipsWritten.copy(shown);
    }
    this.posed = true;
    if (done) this.finish();
  }

  /** Stops and forgets the avatar's clips (a new avatar, the app going home). */
  detach(): void {
    this.stop(true);
    if (this.mixer && this.vrm) this.mixer.uncacheRoot(this.vrm.scene);
    for (const { clip } of this.clips.values()) this.mixer?.uncacheClip(clip);
    this.clips.clear();
    this.mixer = undefined;
    this.vrm = undefined;
    this.slots = [];
    this.hips = undefined;
    this.posed = false;
  }

  private attach(): VRM | undefined {
    const vrm = this.options.getVrm();
    if (vrm === this.vrm) return vrm;
    this.detach();
    if (!vrm?.humanoid) return vrm;
    this.vrm = vrm;
    this.mixer = new THREE.AnimationMixer(vrm.scene);
    for (const name of VRMHumanBoneList) {
      if (FACE_BONES.has(name)) continue;
      const node = vrm.humanoid.getNormalizedBoneNode(name);
      if (!node) continue;
      this.slots.push({ name, node, additive: ADDITIVE_BONES.has(name), base: node.quaternion.clone(), written: new THREE.Quaternion(NaN, NaN, NaN, NaN), from: node.quaternion.clone(), scratch: new THREE.Quaternion() });
    }
    this.hips = vrm.humanoid.getNormalizedBoneNode('hips') ?? undefined;
    const rest = vrm.humanoid.normalizedRestPose.hips?.position;
    if (rest) this.hipsRest.fromArray(rest);
    else if (this.hips) this.hipsRest.copy(this.hips.position);
    this.hipsWritten.set(NaN, NaN, NaN);
    return vrm;
  }

  private file(path: string): Promise<VRMAnimation> {
    let request = this.files.get(path);
    if (!request) {
      request = (async () => {
        const { url, release } = await this.options.resolveUrl(path);
        try {
          const gltf = await this.loader.loadAsync(url);
          const animation = (gltf.userData.vrmAnimations as VRMAnimation[] | undefined)?.[0];
          if (!animation) throw new Error('The file has no VRM animation.');
          return animation;
        } finally {
          release?.();
        }
      })();
      this.files.set(path, request);
      request.catch(() => { if (this.files.get(path) === request) this.files.delete(path); });
    }
    return request;
  }

  private clipFor(path: string, animation: VRMAnimation, vrm: VRM): PreparedClip {
    const cached = this.clips.get(path);
    if (cached) return cached;
    const humanoid = vrm.humanoid;
    const metaVersion = vrm.meta?.metaVersion === '0' ? '0' : '1';
    const { rotation, translation } = createVRMAnimationHumanoidTracks(animation, humanoid, metaVersion);
    const tracks: THREE.KeyframeTrack[] = [];
    const rotations = new Map<THREE.Object3D, THREE.Interpolant>();
    for (const [name, track] of rotation) {
      const node = humanoid.getNormalizedBoneNode(name);
      if (!node || FACE_BONES.has(name)) continue;
      // Bound by uuid: node names may hold characters PropertyBinding reads as paths.
      track.name = `${node.uuid}.quaternion`;
      tracks.push(track);
      // The same interpolation the mixer uses for this track.
      rotations.set(node, track.createInterpolant());
    }
    const hipsTrack = translation.get('hips');
    const hips = humanoid.getNormalizedBoneNode('hips');
    let translationSampler: THREE.Interpolant | undefined;
    if (hipsTrack && hips) {
      hipsTrack.name = `${hips.uuid}.position`;
      tracks.push(hipsTrack);
      translationSampler = hipsTrack.createInterpolant();
    }
    const prepared: PreparedClip = { clip: new THREE.AnimationClip(path, animation.duration, tracks), rotations, translation: translationSampler };
    this.clips.set(path, prepared);
    return prepared;
  }

  /**
   * Stops the action. The mixer then hands its bindings back, which writes the pose they had
   * when first bound: the pose shown goes back on, so beginFrame() still recognizes it.
   */
  private releaseAction(playback: Playback): void {
    playback.action.stop();
    if (!this.posed || this.options.getVrm() !== this.vrm) return;
    for (const slot of this.slots) slot.node.quaternion.copy(slot.written);
    this.hips?.position.copy(this.hipsWritten);
  }

  /** Ends the playback; the next beginFrame() hands the bones back to tracking. */
  private finish(): void {
    const playback = this.playback;
    if (!playback) return;
    this.playback = undefined;
    this.releaseAction(playback);
    this.options.onChange?.(undefined);
  }
}

function smooth(value: number): number {
  const x = Math.min(1, Math.max(0, value));
  return x * x * (3 - 2 * x);
}
