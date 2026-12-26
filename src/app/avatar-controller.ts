import * as THREE from 'three';
import { VRMLookAtBoneApplier, type VRM } from '@pixiv/three-vrm';
import type { HandPose, TrackingData } from './face-tracker';
import { ARTICULATION_SIZE, CANONICAL_POSES, clampArticulation, type HandArticulation, type HandGesture } from './hand-pose';
import type { GestureBinding } from './settings';
import { ExpressionMapper, resolveExpressionName, type Blendshapes, type ExpressionMappingSettings, type MappingSignal } from './expression-mapping';
import { STUDIO_PREVIEW_EXPRESSION } from './custom-expressions';
import { normalizedAxisSign, setVrm0Rotation } from './vrm-axes';

export type Expression = string;

/** What the automatic expression mapping works from, besides TrackingData. */
export interface ExpressionInput {
  mapping: ExpressionMappingSettings;
  /** Avatar-side blendshapes of the last face frame; empty when the camera is off. */
  blendshapes: Blendshapes;
  /** Microphone mouth level, 0 when it is off. Never gated by the camera mouth mapping. */
  microphone: number;
  /** Mapping signals that send nothing this frame: Perfect Sync drives those face parts (see suppressedSignals). */
  suppressed?: ReadonlySet<MappingSignal>;
}

/** How the avatar's fingers follow the tracked hand. */
export interface FingerOptions {
  /** Drive every finger joint from the tracked hand; off leaves the fingers relaxed. */
  tracking: boolean;
  /** Blend towards a clean pose of a recognised gesture, by up to `snapStrength` (0-1). */
  snapping: boolean;
  snapStrength: number;
}

const defaultFingerOptions: FingerOptions = { tracking: true, snapping: true, snapStrength: 0.6 };
/** Owner id of the expressions hand gestures hold, in the same pool as extension expressions. */
const GESTURE_EXPRESSION_OWNER = 'host:hand-gestures';

interface FingerState {
  /** Pose on the avatar now, eased towards `target` every frame. */
  current: HandArticulation;
  target: HandArticulation;
  /** How much of the tracked pose is shown, versus the rig's rest pose. */
  weight: number;
  snap: number;
  snapPose?: HandArticulation;
}

export class AvatarController {
  private smoothed: TrackingData = { headYaw: 0, headPitch: 0, headRoll: 0, headX: 0, headY: 0, headZ: 0, mouthOpen: 0, blinkLeft: 0, blinkRight: 0, eyeLookX: 0, eyeLookY: 0, happy: 0, angry: 0, surprised: 0 };
  private readonly manualExpressions = new Set<Expression>();
  private readonly appliedManualExpressions = new Set<Expression>();
  /** Expressions held by extensions, by extension id. */
  private readonly extensionExpressions = new Map<string, Map<Expression, number>>();
  private readonly appliedExtensionExpressions = new Set<Expression>();
  private idlePhase = 0;
  private handDepth = { left: 0, right: 0 };
  /**
   * Hands are detected at 10-30 Hz, far below the render rate. Easing to each detection made the
   * arm move in steps, and stretching the easing to the gap made it lag. Instead the arm target is
   * predicted between detections from the velocity of the last ones (dead reckoning, capped to
   * one detection interval), and only lightly eased.
   */
  private handInterval = { left: 1 / 30, right: 1 / 30 };
  private lastHandSample = { left: { x: NaN, y: NaN, at: 0 }, right: { x: NaN, y: NaN, at: 0 } };
  private handMotion = {
    left: { target: new THREE.Vector3(), velocity: new THREE.Vector3(), at: 0, fresh: false },
    right: { target: new THREE.Vector3(), velocity: new THREE.Vector3(), at: 0, fresh: false }
  };
  private readonly predicted = new THREE.Vector3();
  private readonly armTarget = new THREE.Vector3();
  private readonly scratch = new THREE.Vector3();
  private hipsRest?: { vrm: VRM; position: THREE.Vector3 };
  /** Smoothed wrist target in avatar body space and how much the IK pose is blended in. */
  private armState: Partial<Record<'left' | 'right', { target: THREE.Vector3; weight: number }>> = {};
  private fingerState: Record<'left' | 'right', FingerState> = { left: createFingerState(), right: createFingerState() };
  private readonly gestureExpressionWeights = new Map<Expression, number>();
  /** Turns face tracking into expression weights; also holds the live meter levels. */
  readonly mapper = new ExpressionMapper();
  /** Expressions the mapping set last frame, to release the ones it no longer drives. */
  private readonly appliedTrackedExpressions = new Set<Expression>();
  /** Expression Studio preview: shown at full weight, optionally with the tracked expressions paused. */
  private studioPreview?: { pauseTracking: boolean };
  private targetCache?: { vrm: VRM; count: number; names: string[]; resolved: Map<string, string | undefined> };
  /** Finger poses held over tracking (see setGripPose). */
  private readonly gripPoses: Partial<Record<'left' | 'right', { pose: HandArticulation; weight: number }>> = {};
  private readonly gripScratch: FingerState = createFingerState();
  /**
   * With motion prediction the input already moves every frame (see FaceTracker.predict), so it is
   * followed by a critically damped spring instead of the per-frame blend: the spring has no corner
   * in its velocity where a new detection arrives. `springTime` is its smoothing time for the head.
   */
  private springTime = 0;
  private readonly springVelocity: TrackingData = { ...neutral };
  /** Fast head turns: the head's follow shortens while it is far behind the tracked pose (see turnFollow). */
  private fastTurns = false;
  /** Time apply() spent in the expression mapping, for the Debug tab's frame breakdown. */
  mappingMs = 0;

  /** Turns the spring follow on (`smoothTime` > 0, in seconds, for the head) or off (0: the classic blend). */
  setMotionSmoothing(smoothTime: number): void {
    this.springTime = Math.max(0, smoothTime);
    if (!this.springTime) for (const key in this.springVelocity) this.springVelocity[key as keyof TrackingData] = 0;
  }

  /** Tracking → Experimental → Fast head turns: also shortens the easing here, on large movements only. */
  setFastHeadTurns(enabled: boolean): void { this.fastTurns = enabled; }

  apply(vrm: VRM, source: TrackingData, headSensitivity: number, bodyMovementRange: number, mouthSensitivity: number, mouthThreshold: number, mouthMax: number, mouthSmoothing: number, eyeSensitivity: number, expressionInput: ExpressionInput, delta: number, mouseLook?: { x: number; y: number }, idleAnimation = true): void {
    if (idleAnimation) this.idlePhase += delta * 1.6;
    const step = Math.max(0, delta);
    for (const key of TRACKING_KEYS) {
      const follow = this.fastTurns && HEAD_CHANNELS.has(key) ? turnFollow(source[key] - this.smoothed[key]) : 1;
      const referenceAlpha = key === 'mouthOpen' ? mouthSmoothing : key === 'blinkLeft' || key === 'blinkRight' ? 0.38 : 0.22;
      if (this.springTime > 0) {
        // The same lag as the classic blend for the mouth (its own setting); blinks stay quick.
        const time = key === 'mouthOpen' ? -1 / (60 * Math.log(1 - clampRange(referenceAlpha, 0.01, 0.95)))
          : key === 'blinkLeft' || key === 'blinkRight' ? 0.03
          : key === 'eyeLookX' || key === 'eyeLookY' ? this.springTime * 0.8
          : this.springTime * follow;
        this.smoothed[key] = smoothDamp(this.smoothed[key], source[key], this.springVelocity, key, time, step);
      } else {
        const frameIndependentAlpha = 1 - Math.pow(1 - referenceAlpha, step * 60 / follow);
        this.smoothed[key] += (source[key] - this.smoothed[key]) * frameIndependentAlpha;
      }
    }
    const mouseX = mouseLook ? mouseLook.x * 0.18 : 0;
    const mouseY = mouseLook ? mouseLook.y * 0.12 : 0;
    const gazeX = clampRange(this.smoothed.eyeLookX * eyeSensitivity + mouseX, -0.55, 0.55);
    const gazeY = clampRange(this.smoothed.eyeLookY * eyeSensitivity + mouseY - 0.03, -0.45, 0.45);
    const idleYaw = idleAnimation ? Math.sin(this.idlePhase) * 0.03 : 0;
    const idlePitch = idleAnimation ? Math.sin(this.idlePhase * 0.73) * 0.02 : 0;
    const headYaw = clampRange(this.smoothed.headYaw * headSensitivity * 0.82 + gazeX * 0.02 + idleYaw, -1.05, 1.05);
    const headPitch = clampRange(this.smoothed.headPitch * headSensitivity * 0.72 - gazeY * 0.03 + idlePitch, -0.65, 0.65);
    const bodyRange = clampRange(bodyMovementRange, 0, 3);
    const trackedRoll = clampRange(this.smoothed.headRoll * headSensitivity * 0.92, -0.75, 0.75);
    // Normalized bones are hierarchical, so their rotations add up. Distribute
    // one tracked pose across the chain instead of applying the full pitch to
    // the head and then adding almost half of it again through the torso.
    const bodyYaw = clampRange(headYaw * 0.12 * bodyRange, -0.14, 0.14);
    const bodyPitch = headPitch * bodyRange;
    const bodyRoll = trackedRoll * bodyRange;
    // Follow where the face sits in the frame, not only where it points: a
    // sideways move sways the torso over the hips and leaning in bends it
    // forward, so the body stays under the head instead of standing rigid.
    const swayScale = bodyRange / 1.35;
    const sway = clampRange(this.smoothed.headX, -1, 1) * swayScale;
    const leanIn = clampRange(this.smoothed.headZ, -1, 1) * swayScale;
    const rise = clampRange(this.smoothed.headY, -1, 1) * swayScale;
    const swayRoll = -sway * 0.16;
    const leanPitch = leanIn * 0.12 - Math.min(0, rise) * 0.05;
    const hips = vrm.humanoid?.getNormalizedBoneNode('hips');
    const spine = vrm.humanoid?.getNormalizedBoneNode('spine');
    const chest = vrm.humanoid?.getNormalizedBoneNode('chest');
    const upperChest = vrm.humanoid?.getNormalizedBoneNode('upperChest');
    const neck = vrm.humanoid?.getNormalizedBoneNode('neck');
    const head = vrm.humanoid?.getNormalizedBoneNode('head');
    // The poses below are written for VRM 0.x axes: X (pitch) and Z (roll, sideways) turn the other way on VRM 1.0.
    const sign = normalizedAxisSign(vrm);
    if (hips) {
      if (this.hipsRest?.vrm !== vrm) this.hipsRest = { vrm, position: hips.position.clone() };
      const rest = this.hipsRest.position;
      hips.position.set(rest.x + sign * sway * 0.035, rest.y + Math.min(0, rise) * 0.015, rest.z + sign * leanIn * 0.01);
      setVrm0Rotation(hips, sign, bodyPitch * 0.006 + leanPitch * 0.1, bodyYaw * 0.15, -bodyRoll * 0.008 + swayRoll * 0.15, 'YXZ');
    }
    if (spine) setVrm0Rotation(spine, sign, bodyPitch * 0.02 + leanPitch * 0.35, bodyYaw * 0.2, -bodyRoll * 0.018 + swayRoll * 0.35, 'YXZ');
    if (chest) setVrm0Rotation(chest, sign, bodyPitch * 0.055 + leanPitch * 0.3, bodyYaw * 0.25, -bodyRoll * 0.035 + swayRoll * 0.3, 'YXZ');
    if (upperChest) setVrm0Rotation(upperChest, sign, bodyPitch * 0.04 + leanPitch * 0.25, bodyYaw * 0.15, -bodyRoll * 0.03 + swayRoll * 0.2, 'YXZ');
    // Give most of the sway back at the neck so the head stays near upright,
    // as a real body does when shifting its weight.
    if (neck) setVrm0Rotation(neck, sign, headPitch * 0.22 - leanPitch * 0.45, headYaw * 0.22, -trackedRoll * 0.18 - swayRoll * 0.45, 'YXZ');
    if (head) setVrm0Rotation(head, sign, headPitch * 0.62 - leanPitch * 0.25, headYaw * 0.72, -trackedRoll * 0.65 - swayRoll * 0.25, 'YXZ');
    const expressions = vrm.expressionManager;
    if (!expressions) return;
    const mappingStart = performance.now();
    const tracked = this.mapper.update({
      blendshapes: expressionInput.blendshapes,
      // Raw: the tracker already filters it and the mapper smooths it with the microphone.
      cameraMouth: source.mouthOpen,
      microphone: expressionInput.microphone,
      blinkLeft: clamp(this.smoothed.blinkLeft),
      blinkRight: clamp(this.smoothed.blinkRight),
      gazeX,
      gazeY
    }, expressionInput.mapping, { sensitivity: mouthSensitivity, threshold: mouthThreshold, max: mouthMax, smoothing: mouthSmoothing }, delta, expressionInput.suppressed);
    // Bone look-at rigs have no look presets: turn the eye bones instead.
    const rules = expressionInput.mapping.rules;
    const lookAt = vrm.lookAt;
    if (lookAt?.applier instanceof VRMLookAtBoneApplier) {
      const applier = lookAt.applier;
      // Perfect Sync moving the eyes with the avatar's own gaze shapes: the bones stay centred.
      const look = expressionInput.suppressed?.has('lookLeft') ? 0 : 1;
      const horizontal = ((rules.lookLeft.enabled ? this.mapper.outputs.lookLeft : 0) - (rules.lookRight.enabled ? this.mapper.outputs.lookRight : 0)) * look;
      const vertical = ((rules.lookDown.enabled ? this.mapper.outputs.lookDown : 0) - (rules.lookUp.enabled ? this.mapper.outputs.lookUp : 0)) * look;
      const yaw = horizontal * applier.rangeMapHorizontalOuter.inputMaxValue;
      const pitch = vertical * (vertical > 0 ? applier.rangeMapVerticalDown : applier.rangeMapVerticalUp).inputMaxValue;
      if (Math.abs(lookAt.yaw - yaw) > 0.01 || Math.abs(lookAt.pitch - pitch) > 0.01) { lookAt.yaw = yaw; lookAt.pitch = pitch; }
    }
    if (this.studioPreview?.pauseTracking) tracked.clear();
    for (const name of this.appliedTrackedExpressions) if (!tracked.has(name)) expressions.setValue(name, 0);
    this.appliedTrackedExpressions.clear();
    for (const [target, weight] of tracked) {
      const name = this.resolveTarget(vrm, target);
      if (!name) continue;
      // Two targets can resolve to one expression ("surprised" and "Surprised"): keep the stronger.
      expressions.setValue(name, Math.max(weight, this.appliedTrackedExpressions.has(name) ? expressions.getValue(name) ?? 0 : 0));
      this.appliedTrackedExpressions.add(name);
    }
    for (const name of this.appliedManualExpressions) if (!this.manualExpressions.has(name) && !this.appliedTrackedExpressions.has(name)) expressions.setValue(name, 0);
    this.appliedManualExpressions.clear();
    for (const name of this.manualExpressions) {
      expressions.setValue(name, 1);
      this.appliedManualExpressions.add(name);
    }
    // Extensions add on top: the avatar shows the strongest of tracking, the
    // user's own expressions and every extension, so none of them can mute another.
    const requested = this.extensionExpressionWeights();
    for (const name of this.appliedExtensionExpressions) {
      if (!requested.has(name) && !this.manualExpressions.has(name) && !this.appliedTrackedExpressions.has(name)) expressions.setValue(name, 0);
    }
    this.appliedExtensionExpressions.clear();
    for (const [name, weight] of requested) {
      expressions.setValue(name, Math.max(expressions.getValue(name) ?? 0, weight));
      this.appliedExtensionExpressions.add(name);
    }
    if (this.studioPreview) expressions.setValue(STUDIO_PREVIEW_EXPRESSION, 1);
    this.mappingMs = performance.now() - mappingStart;
  }

  /** Mapping target → expression on this avatar (see resolveExpressionName), cached until the expression list changes. */
  private resolveTarget(vrm: VRM, target: string): string | undefined {
    const manager = vrm.expressionManager!;
    if (this.targetCache?.vrm !== vrm || this.targetCache.count !== manager.expressions.length) {
      this.targetCache = { vrm, count: manager.expressions.length, names: manager.expressions.map((expression) => expression.expressionName), resolved: new Map() };
    }
    const cache = this.targetCache;
    if (!cache.resolved.has(target)) cache.resolved.set(target, resolveExpressionName(cache.names, target));
    return cache.resolved.get(target);
  }

  /**
   * Holds `side`'s fingers in `pose` (an articulation, see hand-pose.ts) over
   * the tracked hand, by `weight` (0-1), e.g. wrapped around a held prop.
   * Undefined releases it. applyHands applies it; without hand tracking call
   * applyGripPoses each frame instead.
   */
  setGripPose(side: 'left' | 'right', pose: HandArticulation | undefined, weight = 1): void {
    if (pose && weight > 0) this.gripPoses[side] = { pose, weight: clamp(weight) };
    // Weight 0 is applied once more, to put the fingers back at rest.
    else if (this.gripPoses[side]) this.gripPoses[side] = { pose: this.gripPoses[side].pose, weight: 0 };
  }

  /** Applies the grip poses when applyHands does not run (hand tracking off). */
  applyGripPoses(vrm: VRM): void {
    for (const side of ['left', 'right'] as const) {
      const grip = this.gripPoses[side];
      if (!grip) continue;
      this.gripScratch.current.set(grip.pose);
      this.gripScratch.weight = grip.weight;
      applyFingers(vrm, side, this.gripScratch);
      if (grip.weight <= 0) delete this.gripPoses[side];
    }
  }

  /** The side's finger state with its grip pose (if any) blended over the tracked pose. */
  private gripped(side: 'left' | 'right'): FingerState {
    const state = this.fingerState[side];
    const grip = this.gripPoses[side];
    if (!grip) return state;
    if (grip.weight <= 0) { delete this.gripPoses[side]; return state; }
    const scratch = this.gripScratch;
    const base = state.weight > 0.001 ? state.current : grip.pose;
    for (let index = 0; index < ARTICULATION_SIZE; index++) scratch.current[index] = base[index] + (grip.pose[index] - base[index]) * grip.weight;
    scratch.weight = state.weight + (1 - state.weight) * grip.weight;
    return scratch;
  }

  /** Shows the Expression Studio's draft at full weight; `pauseTracking` holds the tracked expressions at rest meanwhile. */
  setStudioPreview(preview: { pauseTracking: boolean } | undefined): void { this.studioPreview = preview; }

  /** True while the Expression Studio holds tracked expressions at rest; Perfect Sync rests too. */
  get trackingPaused(): boolean { return Boolean(this.studioPreview?.pauseTracking); }

  /** The smoothed tracking of the last apply() (blinks for Perfect Sync), by reference. */
  get smoothedTracking(): Readonly<TrackingData> { return this.smoothed; }

  /** Holds `name` at `weight` for `owner` (an extension id). Weight 0 releases it. */
  setExtensionExpression(owner: string, name: Expression, weight: number): void {
    const owned = this.extensionExpressions.get(owner) ?? new Map<Expression, number>();
    const value = clamp(Number.isFinite(weight) ? weight : 0);
    if (value > 0) owned.set(name, value);
    else owned.delete(name);
    if (owned.size) this.extensionExpressions.set(owner, owned);
    else this.extensionExpressions.delete(owner);
  }

  /** Releases one expression of `owner`, or all of them. */
  clearExtensionExpressions(owner: string, name?: Expression): void {
    if (name === undefined) {
      this.extensionExpressions.delete(owner);
      return;
    }
    this.setExtensionExpression(owner, name, 0);
  }

  private readonly requestedWeights = new Map<Expression, number>();

  private extensionExpressionWeights(): Map<Expression, number> {
    const weights = this.requestedWeights;
    weights.clear();
    for (const owned of this.extensionExpressions.values()) {
      for (const [name, weight] of owned) weights.set(name, Math.max(weights.get(name) ?? 0, weight));
    }
    return weights;
  }

  setExpression(expression: Expression, enabled: boolean): void {
    if (expression === 'neutral') {
      this.manualExpressions.clear();
      return;
    }
    if (enabled) this.manualExpressions.add(expression);
    else this.manualExpressions.delete(expression);
  }

  restoreExpressions(expressions: readonly string[]): void {
    this.manualExpressions.clear();
    for (const expression of expressions) if (expression !== 'neutral') this.manualExpressions.add(expression);
  }

  /**
   * How strongly `name` shows now (0-1), for VRChat's expression mappings: the
   * avatar's own weight after apply() (tracking, hotkeys, gestures and extensions
   * together), or without a VRM the user's and the extensions' expressions.
   */
  expressionLevel(vrm: VRM | undefined, name: Expression): number {
    const manager = vrm?.expressionManager;
    if (vrm && manager) {
      const resolved = this.resolveTarget(vrm, name);
      return resolved ? clamp(manager.getValue(resolved) ?? 0) : 0;
    }
    let level = this.manualExpressions.has(name) ? 1 : 0;
    for (const owned of this.extensionExpressions.values()) level = Math.max(level, owned.get(name) ?? 0);
    return level;
  }

  reset(): void {
    this.manualExpressions.clear();
    this.smoothed = { ...neutral };
    for (const key of TRACKING_KEYS) this.springVelocity[key] = 0;
    this.idlePhase = 0;
    this.handDepth = { left: 0, right: 0 };
    this.armState = {};
    this.fingerState = { left: createFingerState(), right: createFingerState() };
    this.gestureExpressionWeights.clear();
    this.clearExtensionExpressions(GESTURE_EXPRESSION_OWNER);
    this.mapper.reset();
    this.appliedTrackedExpressions.clear();
  }

  /**
   * Turns on each expression in `bindings` while the hand it names holds its
   * gesture (see GestureBinding), fading in and out over about 0.15 s.
   */
  updateGestureExpressions(bindings: Readonly<Record<string, GestureBinding>>, hands: readonly HandPose[], delta: number): void {
    const alpha = 1 - Math.exp(-Math.max(0, delta) / 0.06);
    for (const name of this.gestureExpressionWeights.keys()) {
      if (bindings[name]) continue;
      this.gestureExpressionWeights.delete(name);
      this.setExtensionExpression(GESTURE_EXPRESSION_OWNER, name, 0);
    }
    let left: HandGesture = 'none';
    let right: HandGesture = 'none';
    for (const hand of hands) {
      if (hand.userHand === 'left') left = hand.gesture;
      else right = hand.gesture;
    }
    for (const name in bindings) {
      const wanted = gestureHeld(bindings[name], left, right) ? 1 : 0;
      const previous = this.gestureExpressionWeights.get(name) ?? 0;
      if (wanted === 0 && previous === 0) continue;
      const weight = Math.abs(wanted - previous) < 0.01 ? wanted : previous + (wanted - previous) * alpha;
      if (weight > 0) this.gestureExpressionWeights.set(name, weight);
      else this.gestureExpressionWeights.delete(name);
      this.setExtensionExpression(GESTURE_EXPRESSION_OWNER, name, weight);
    }
  }

  applyHands(vrm: VRM, hands: readonly HandPose[], restArmAngle = 68, sensitivity = 1, depthSensitivity = 1, movementRange = 1.35, fingerOptions: FingerOptions = defaultFingerOptions, delta = 1 / 60): void {
    const frame = armFrame(vrm);
    const sign = normalizedAxisSign(vrm);
    // Frame-rate independent easing (the time constants match the per-frame
    // blends this used at 60 FPS). A lost hand is held by the tracker for a
    // moment, then its arm eases down over about half a second; a hand found
    // again blends back in from wherever the arm is.
    const ease = (seconds: number) => 1 - Math.exp(-Math.max(0, delta) / seconds);
    for (const side of ['left', 'right'] as const) {
      // A hand with a non-finite number is no hand: NaN would stay in the arm's state for good.
      const found = hands.find((candidate) => candidate.handedness === side);
      const hand = found && finiteHand(found) ? found : undefined;
      const direction = side === 'left' ? 1 : -1;
      const upperArm = vrm.humanoid?.getNormalizedBoneNode(`${side}UpperArm`);
      const lowerArm = vrm.humanoid?.getNormalizedBoneNode(`${side}LowerArm`);
      const handBone = vrm.humanoid?.getNormalizedBoneNode(`${side}Hand`);
      const state = this.armState[side] ??= { target: new THREE.Vector3(0, -0.6, 0.35), weight: 0 };
      if (!Number.isFinite(state.target.x + state.target.y + state.target.z + state.weight + this.handDepth[side])) {
        state.target.set(0, -0.6, 0.35);
        state.weight = 0;
        this.handDepth[side] = 0;
        this.handMotion[side].velocity.set(0, 0, 0);
        this.handMotion[side].fresh = false;
      }
      const newSample = hand ? this.measureHandInterval(side, hand) : false;
      const interval = this.handInterval[side];
      if (hand) {
        // Map the wrist relative to the user's eyes onto the avatar, in avatar
        // shoulder spans from the neck (x, y) and arm lengths in front (z).
        // A webcam only sees hands that are raised, so the visible range is
        // mapped low: hands at eye level reach the chin, hands at the user's
        // chest sit in front of the avatar's chest, close to the body.
        this.handDepth[side] = THREE.MathUtils.lerp(this.handDepth[side], clampRange(hand.wristDepth * depthSensitivity, -0.45, 1.25), ease(0.05));
        const gain = sensitivity * movementRange / 1.35;
        const target = this.armTarget.set(
          clampRange(hand.faceX / 4.8 * gain, -1.6, 1.6),
          clampRange(-0.15 + (0.4 - hand.faceY * 0.2) * gain, -1.4, 0.45),
          0.24 + clampRange(this.handDepth[side], 0, 1) * 0.16
        );
        // Keep the hand out of the face and chest when it comes towards the centre.
        target.z += Math.max(0, 0.45 - Math.abs(target.x)) * 0.18;
        // Past the midline (arms crossed) the forearm has to pass in front of
        // the chest, and the hand nearer the camera in front of the other one.
        const crossing = Math.min(0.8, Math.max(0, -direction * target.x));
        if (crossing > 0) {
          const other = side === 'left' ? 'right' : 'left';
          target.z += crossing * 0.24 + clampRange(this.handDepth[side] - this.handDepth[other], -0.3, 0.3) * crossing * 0.2;
        }
        const motion = this.handMotion[side];
        const now = performance.now();
        if (newSample || !motion.fresh) {
          if (motion.fresh && motion.at > 0) {
            const seconds = Math.max(0.005, (now - motion.at) / 1000);
            this.scratch.copy(target).sub(motion.target).divideScalar(seconds);
            // Damp the velocity estimate so one noisy detection doesn't throw the arm.
            if (this.scratch.lengthSq() < 64) motion.velocity.lerp(this.scratch, 0.5);
          } else motion.velocity.set(0, 0, 0);
          motion.target.copy(target);
          motion.at = now;
          motion.fresh = true;
        }
        const ahead = Math.min((now - motion.at) / 1000, interval);
        this.predicted.copy(motion.target).addScaledVector(motion.velocity, ahead);
        state.target.lerp(this.predicted, state.weight < 0.05 ? 1 : ease(0.03));
        state.weight = THREE.MathUtils.lerp(state.weight, 1, ease(0.075));
      } else {
        this.handMotion[side].fresh = false;
        this.handDepth[side] = THREE.MathUtils.lerp(this.handDepth[side], 0, ease(0.13));
        state.weight = THREE.MathUtils.lerp(state.weight, 0, ease(0.16));
      }
      if (!upperArm || !lowerArm) continue;
      // The relaxed arm, in VRM 0.x axes (see vrm-axes.ts): about Z, down from the T-pose.
      setVrm0Rotation(upperArm, sign, 0, 0, direction * THREE.MathUtils.degToRad(restArmAngle));
      setVrm0Rotation(lowerArm, sign, 0, 0, direction * Math.PI / 20);
      if (frame && handBone && state.weight > 0.002) {
        const restUpper = scratchRestUpper.copy(upperArm.quaternion);
        const restLower = scratchRestLower.copy(lowerArm.quaternion);
        solveArm(frame, side, upperArm, lowerArm, handBone, state.target);
        upperArm.quaternion.copy(restUpper.slerp(upperArm.quaternion, state.weight));
        lowerArm.quaternion.copy(restLower.slerp(lowerArm.quaternion, state.weight));
      }
      if (!handBone) continue;
      if (frame && hand) orientHand(vrm, side, handBone, frame, hand, ease(Math.max(0.018, interval * 0.35)));
      else handBone.quaternion.slerp(IDENTITY, ease(0.16));
      this.updateFingers(side, hand, fingerOptions, delta);
      applyFingers(vrm, side, this.gripped(side));
    }
  }

  /** Tracks the detection rate; true when `hand` is a new detection. */
  private measureHandInterval(side: 'left' | 'right', hand: HandPose): boolean {
    const last = this.lastHandSample[side];
    if (hand.faceX === last.x && hand.faceY === last.y) return false;
    const now = performance.now();
    const seconds = (now - last.at) / 1000;
    // Gaps longer than a lost-hand hold are re-acquisitions, not the detection rate.
    if (last.at > 0 && seconds > 0.005 && seconds < 0.25) {
      this.handInterval[side] += (Math.min(0.12, seconds) - this.handInterval[side]) * 0.15;
    }
    last.x = hand.faceX;
    last.y = hand.faceY;
    last.at = now;
    return true;
  }

  /** Eases the side's finger pose towards the tracked hand, snapped towards its gesture. */
  private updateFingers(side: 'left' | 'right', hand: HandPose | undefined, options: FingerOptions, delta: number): void {
    const state = this.fingerState[side];
    // Frame-rate independent easing. Hands are detected at their own, lower
    // rate; this fills the frames in between without adding much lag.
    const step = Math.max(0, delta);
    const follow = 1 - Math.exp(-step / Math.max(0.04, this.handInterval[side] * 0.5));
    const fade = 1 - Math.exp(-step / 0.12);
    if (hand && options.tracking && hand.fingers.length === ARTICULATION_SIZE && hand.fingers.every(Number.isFinite)) {
      state.target.set(hand.fingers);
      clampArticulation(state.target);
      const canonical = hand.gesture !== 'none' ? CANONICAL_POSES[hand.gesture] : undefined;
      const wanted = options.snapping && canonical ? clampRange(options.snapStrength, 0, 1) * clampRange(hand.gestureConfidence, 0, 1) : 0;
      if (canonical) state.snapPose = canonical;
      state.snap += (wanted - state.snap) * (1 - Math.exp(-step / 0.08));
      if (state.snapPose && state.snap > 0.001) {
        for (let index = 0; index < ARTICULATION_SIZE; index++) state.target[index] += (state.snapPose[index] - state.target[index]) * state.snap;
      }
      // Coming back from the rest pose, start from the tracked pose instead
      // of sweeping through whatever was shown last.
      if (state.weight < 0.01 || !state.current.every(Number.isFinite)) state.current.set(state.target);
      else for (let index = 0; index < ARTICULATION_SIZE; index++) state.current[index] += (state.target[index] - state.current[index]) * follow;
      state.weight += (1 - state.weight) * fade;
    } else {
      state.snap = 0;
      state.weight -= state.weight * fade;
      if (state.weight < 0.001) state.weight = 0;
    }
  }
}

/** Whether the user's hands hold what `binding` asks for. `left` and `right` are their gestures now. */
function gestureHeld(binding: GestureBinding, left: HandGesture, right: HandGesture): boolean {
  switch (binding.hand) {
    case 'left': return left === binding.gesture;
    case 'right': return right === binding.gesture;
    case 'both': return left === binding.gesture && right === (binding.rightGesture ?? binding.gesture);
    default: return left === binding.gesture || right === binding.gesture;
  }
}

function createFingerState(): FingerState {
  return { current: new Float32Array(ARTICULATION_SIZE), target: new Float32Array(ARTICULATION_SIZE), weight: 0, snap: 0 };
}

type ArmFrame = { origin: THREE.Vector3; left: THREE.Vector3; up: THREE.Vector3; front: THREE.Vector3; span: number };

/**
 * Body axes in world space, taken from the shoulders rather than assumed:
 * VRM 0.x and 1.0 normalized rigs face opposite ways in local space, and the
 * torso may be leaning from the body sway.
 */
/** Filled by armFrame() every frame instead of allocating one. */
const ARM_FRAME: ArmFrame = { origin: new THREE.Vector3(), left: new THREE.Vector3(), up: new THREE.Vector3(), front: new THREE.Vector3(), span: 0 };
const scratchShoulder = new THREE.Vector3();
const scratchRestUpper = new THREE.Quaternion();
const scratchRestLower = new THREE.Quaternion();

function armFrame(vrm: VRM): ArmFrame | undefined {
  const leftArm = vrm.humanoid?.getNormalizedBoneNode('leftUpperArm');
  const rightArm = vrm.humanoid?.getNormalizedBoneNode('rightUpperArm');
  if (!leftArm || !rightArm) return undefined;
  const frame = ARM_FRAME;
  const leftShoulder = leftArm.getWorldPosition(frame.origin);
  const rightShoulder = rightArm.getWorldPosition(scratchShoulder);
  const left = frame.left.copy(leftShoulder).sub(rightShoulder);
  const span = left.length();
  if (span < 1e-4) return undefined;
  left.divideScalar(span);
  frame.span = span;
  frame.up.set(0, 1, 0).addScaledVector(left, -left.y).normalize();
  frame.front.copy(left).cross(frame.up).normalize();
  const neck = vrm.humanoid?.getNormalizedBoneNode('neck');
  if (neck) neck.getWorldPosition(frame.origin);
  else frame.origin.add(rightShoulder).multiplyScalar(0.5);
  return frame;
}

/**
 * Two-bone IK: puts the wrist on `target` (body space, see applyHands) with
 * the elbow hanging down and out, the way VSeeFace and Leap Motion rigs hold
 * hands up in front of the chest.
 */
function solveArm(frame: ArmFrame, side: 'left' | 'right', upperArm: THREE.Object3D, lowerArm: THREE.Object3D, hand: THREE.Object3D, target: THREE.Vector3): void {
  const outward = frame.left.clone().multiplyScalar(side === 'left' ? 1 : -1);
  upperArm.quaternion.identity();
  lowerArm.quaternion.identity();
  const shoulder = upperArm.getWorldPosition(new THREE.Vector3());
  const elbowRest = lowerArm.getWorldPosition(new THREE.Vector3());
  const upperLength = elbowRest.distanceTo(shoulder);
  const lowerLength = hand.getWorldPosition(new THREE.Vector3()).distanceTo(elbowRest);
  if (upperLength < 1e-4 || lowerLength < 1e-4) return;
  const reach = upperLength + lowerLength;
  const wrist = frame.origin.clone()
    .addScaledVector(frame.left, target.x * frame.span)
    .addScaledVector(frame.up, target.y * frame.span)
    .addScaledVector(frame.front, target.z * reach);
  const toWrist = wrist.sub(shoulder);
  const distance = THREE.MathUtils.clamp(toWrist.length(), Math.abs(upperLength - lowerLength) + 1e-3, reach * 0.97);
  const along = toWrist.lengthSq() > 1e-8 ? toWrist.normalize() : frame.front.clone();
  // Reaching across the body (arms crossed) the elbow swings forward and in
  // rather than out to the side, which would twist the shoulder.
  const crossing = THREE.MathUtils.clamp(-(side === 'left' ? 1 : -1) * target.x / 0.6, 0, 1);
  const pole = frame.up.clone().negate().addScaledVector(outward, 0.55 - crossing * 0.4).addScaledVector(frame.front, -0.15 + crossing * 0.45);
  const bendDirection = pole.addScaledVector(along, -pole.dot(along));
  if (bendDirection.lengthSq() < 1e-8) bendDirection.copy(outward);
  bendDirection.normalize();
  const cosShoulder = THREE.MathUtils.clamp((upperLength ** 2 + distance ** 2 - lowerLength ** 2) / (2 * upperLength * distance), -1, 1);
  const elbow = shoulder.clone()
    .addScaledVector(along, upperLength * cosShoulder)
    .addScaledVector(bendDirection, upperLength * Math.sqrt(1 - cosShoulder ** 2));
  aimBone(upperArm, lowerArm, elbow);
  aimBone(lowerArm, hand, shoulder.clone().addScaledVector(along, distance));
}

const IDENTITY = new THREE.Quaternion();
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'] as const;
type BoneName = Parameters<NonNullable<VRM['humanoid']>['getNormalizedBoneNode']>[0];

function fingerBoneNames(side: 'left' | 'right', finger: typeof FINGERS[number]): BoneName[] {
  const segments = finger === 'Thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal'];
  return segments.map((segment) => `${side}${finger}${segment}` as BoneName);
}

/**
 * Turns the hand so its knuckles point and face the way the tracked hand
 * does. Measured from the rig's own finger bones, so it works whatever the
 * rig's local axes are; the forearm placement from the IK is left as is.
 */
function orientHand(vrm: VRM, side: 'left' | 'right', handBone: THREE.Object3D, frame: ArmFrame, hand: HandPose, follow: number): void {
  const node = (name: BoneName) => vrm.humanoid?.getNormalizedBoneNode(name);
  const middle = node(`${side}MiddleProximal`);
  const index = node(`${side}IndexProximal`);
  const little = node(`${side}LittleProximal`) ?? node(`${side}RingProximal`);
  if (!middle || !index || !little || !handBone.parent) return;
  const previous = handBone.quaternion.clone();
  handBone.quaternion.identity();
  const wrist = handBone.getWorldPosition(new THREE.Vector3());
  const currentForward = middle.getWorldPosition(new THREE.Vector3()).sub(wrist);
  const currentAcross = index.getWorldPosition(new THREE.Vector3()).sub(little.getWorldPosition(new THREE.Vector3()));
  const toWorld = (vector: readonly number[]) => new THREE.Vector3()
    .addScaledVector(frame.left, vector[0]).addScaledVector(frame.up, vector[1]).addScaledVector(frame.front, vector[2]);
  const worldTurn = basisTurn(currentForward, currentAcross, toWorld(hand.direction), toWorld(hand.across));
  if (!worldTurn) { handBone.quaternion.copy(previous); return; }
  const parentRotation = handBone.parent.getWorldQuaternion(new THREE.Quaternion());
  const local = parentRotation.clone().invert().multiply(worldTurn).multiply(parentRotation);
  // A wrist cannot fold all the way back; past that, part of the turn is
  // better left to the forearm than shown as a broken joint.
  const angle = 2 * Math.acos(Math.min(1, Math.abs(local.w)));
  const limit = 1.75;
  if (angle > limit) local.copy(new THREE.Quaternion().slerp(local, limit / angle));
  handBone.quaternion.copy(previous.slerp(local, follow));
}

/** World rotation taking the frame (forward, across) onto (wantedForward, wantedAcross). */
function basisTurn(forward: THREE.Vector3, across: THREE.Vector3, wantedForward: THREE.Vector3, wantedAcross: THREE.Vector3): THREE.Quaternion | undefined {
  const basis = (main: THREE.Vector3, side: THREE.Vector3) => {
    const x = main.clone().normalize();
    const z = x.clone().cross(side).normalize();
    if (z.lengthSq() < 1e-8 || !Number.isFinite(z.x)) return undefined;
    const y = z.clone().cross(x);
    return new THREE.Matrix4().makeBasis(x, y, z);
  };
  const from = basis(forward, across);
  const to = basis(wantedForward, wantedAcross);
  if (!from || !to) return undefined;
  return new THREE.Quaternion().setFromRotationMatrix(to.multiply(from.transpose()));
}

interface RigFinger {
  bones: Array<THREE.Object3D | undefined>;
  /** Rest direction of the first bone, towards its child. */
  direction: THREE.Vector3;
  /** Flexion axis of each joint in its parent's (rest) space: turning about it bends towards the palm. */
  axes: THREE.Vector3[];
}

interface RigHand {
  /** Palm frame of the rig hand: forward to the middle knuckle, across towards the thumb side, out of the palm. */
  forward: THREE.Vector3;
  across: THREE.Vector3;
  palm: THREE.Vector3;
  /** Spread axis: turning about it moves a finger towards the thumb side. */
  spread: THREE.Vector3;
  thumb: RigFinger;
  fingers: RigFinger[];
}

const rigHands = new WeakMap<VRM, Partial<Record<'left' | 'right', RigHand | null>>>();

/**
 * The rig's hand frame and finger axes, measured once from its own bone
 * layout. Normalized VRM bones rest with identity rotation, so the hand's
 * local frame is also every finger bone's; the frame is taken from where the
 * knuckles are rather than assumed, which keeps VRM 0.x and 1.0 rigs and
 * both sides right. Left and right hands are mirror images, hence the sign.
 */
function rigHand(vrm: VRM, side: 'left' | 'right'): RigHand | null {
  const cached = rigHands.get(vrm) ?? {};
  const known = cached[side];
  if (known !== undefined) return known;
  rigHands.set(vrm, cached);
  const node = (name: BoneName) => vrm.humanoid?.getNormalizedBoneNode(name) ?? undefined;
  const middle = node(`${side}MiddleProximal`);
  const index = node(`${side}IndexProximal`);
  const little = node(`${side}LittleProximal`) ?? node(`${side}RingProximal`);
  if (!middle || !index || !little || middle.position.lengthSq() < 1e-10) return cached[side] = null;
  const forward = middle.position.clone().normalize();
  const across = index.position.clone().sub(little.position);
  across.addScaledVector(forward, -across.dot(forward));
  if (across.lengthSq() < 1e-10) return cached[side] = null;
  across.normalize();
  const spread = forward.clone().cross(across).normalize();
  const palm = spread.clone().multiplyScalar(side === 'left' ? 1 : -1);
  // A thumb folds across the palm, mostly towards the little finger.
  const thumbCurl = palm.clone().multiplyScalar(0.45).addScaledVector(across, -0.9).normalize();
  const chain = (finger: typeof FINGERS[number], towards: THREE.Vector3): RigFinger => {
    const bones = fingerBoneNames(side, finger).map(node);
    const axes: THREE.Vector3[] = [];
    let direction = bones[0]?.position.clone().normalize() ?? forward.clone();
    let first: THREE.Vector3 | undefined;
    bones.forEach((_, segment) => {
      const child = bones[segment + 1];
      if (child && child.position.lengthSq() > 1e-10) direction = child.position.clone().normalize();
      first ??= direction.clone();
      const axis = direction.clone().cross(towards);
      axes.push(axis.lengthSq() > 1e-8 ? axis.normalize() : spread.clone());
    });
    return { bones, direction: first ?? forward.clone(), axes };
  };
  return cached[side] = {
    forward, across, palm, spread,
    thumb: chain('Thumb', thumbCurl),
    fingers: (['Index', 'Middle', 'Ring', 'Little'] as const).map((finger) => chain(finger, palm))
  };
}

const scratchDirection = new THREE.Vector3();
const scratchAxis = new THREE.Vector3();
const scratchSpread = new THREE.Quaternion();
const scratchBend = new THREE.Quaternion();

/**
 * Poses every finger bone from the joint angles in `state` (layout in
 * hand-pose.ts), blended with the rig's rest pose by `state.weight`.
 */
function applyFingers(vrm: VRM, side: 'left' | 'right', state: FingerState): void {
  const rig = rigHand(vrm, side);
  if (!rig) return;
  const values = state.current;
  const weight = state.weight;
  const pose = (bone: THREE.Object3D | undefined, rotation: THREE.Quaternion) => {
    if (!bone) return;
    if (weight >= 0.999) bone.quaternion.copy(rotation);
    else bone.quaternion.copy(IDENTITY).slerp(rotation, weight);
  };
  // Thumb: aim the metacarpal along the measured direction in the palm frame
  // (this is where opposition comes from), then bend its two joints.
  const thumb = rig.thumb;
  const yaw = values[0];
  const pitch = values[1];
  scratchDirection.copy(rig.forward).multiplyScalar(Math.cos(yaw)).addScaledVector(rig.across, Math.sin(yaw))
    .multiplyScalar(Math.cos(pitch)).addScaledVector(rig.palm, Math.sin(pitch));
  pose(thumb.bones[0], scratchBend.setFromUnitVectors(thumb.direction, scratchDirection.normalize()));
  pose(thumb.bones[1], scratchBend.setFromAxisAngle(thumb.axes[1], values[2]));
  pose(thumb.bones[2], scratchBend.setFromAxisAngle(thumb.axes[2], values[3]));
  for (let finger = 0; finger < 4; finger++) {
    const chain = rig.fingers[finger];
    const offset = 4 + finger * 4;
    // Knuckle: spread in the palm plane first, then bend about the axis
    // across the spread finger.
    scratchSpread.setFromAxisAngle(rig.spread, values[offset + 3]);
    scratchDirection.copy(chain.direction).applyQuaternion(scratchSpread);
    scratchAxis.crossVectors(scratchDirection, rig.palm);
    if (scratchAxis.lengthSq() < 1e-8) scratchAxis.copy(chain.axes[0]);
    scratchBend.setFromAxisAngle(scratchAxis.normalize(), values[offset]);
    pose(chain.bones[0], scratchBend.multiply(scratchSpread));
    pose(chain.bones[1], scratchBend.setFromAxisAngle(chain.axes[1], values[offset + 1]));
    pose(chain.bones[2], scratchBend.setFromAxisAngle(chain.axes[2], values[offset + 2]));
  }
}

/** Rotates `bone` so that `child` lies in the direction of `point`. */
function aimBone(bone: THREE.Object3D, child: THREE.Object3D, point: THREE.Vector3): void {
  if (!bone.parent) return;
  const origin = bone.getWorldPosition(new THREE.Vector3());
  const current = child.getWorldPosition(new THREE.Vector3()).sub(origin).normalize();
  const wanted = point.clone().sub(origin).normalize();
  const worldTurn = new THREE.Quaternion().setFromUnitVectors(current, wanted);
  const parentRotation = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  const localTurn = parentRotation.clone().invert().multiply(worldTurn).multiply(parentRotation);
  bone.quaternion.premultiply(localTurn);
}

/** Expressions apply() writes from tracking every frame, so they never need zeroing by hand. */

const neutral: TrackingData = { headYaw: 0, headPitch: 0, headRoll: 0, headX: 0, headY: 0, headZ: 0, mouthOpen: 0, blinkLeft: 0, blinkRight: 0, eyeLookX: 0, eyeLookY: 0, happy: 0, angry: 0, surprised: 0 };
const TRACKING_KEYS = Object.keys(neutral) as (keyof TrackingData)[];

/**
 * Critically damped spring towards `target` (the closed form Unity's SmoothDamp uses, stable at any
 * frame time): reaches a moving target `smoothTime` seconds behind, with no overshoot and no
 * corners in its velocity. The velocity is kept in `velocities[key]`.
 */
const HEAD_CHANNELS: ReadonlySet<keyof TrackingData> = new Set(['headYaw', 'headPitch', 'headRoll', 'headX', 'headY', 'headZ']);
/**
 * Fast head turns: how much of the easing time is left when the head is `behind` the tracked
 * pose. All of it for a still head and small movements, half of it in the middle of a turn.
 */
export function turnFollow(behind: number): number {
  return 1 - 0.5 * Math.min(1, Math.max(0, (Math.abs(behind) - 0.12) / 0.1));
}

function smoothDamp(current: number, target: number, velocities: TrackingData, key: keyof TrackingData, smoothTime: number, delta: number): number {
  if (delta <= 0) return current;
  const omega = 2 / Math.max(0.001, smoothTime);
  const x = omega * delta;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocities[key] + omega * change) * delta;
  velocities[key] = (velocities[key] - omega * temp) * decay;
  return target + (change + temp) * decay;
}

function clamp(value: number): number { return Math.min(1, Math.max(0, value)); }

function clampRange(value: number, min: number, max: number): number { return Math.min(max, Math.max(min, value)); }

/** Whether a tracked hand's numbers are all finite (see applyHands). */
function finiteHand(hand: HandPose): boolean {
  return Number.isFinite(hand.faceX + hand.faceY + hand.wristDepth)
    && Number.isFinite(hand.direction[0] + hand.direction[1] + hand.direction[2] + hand.across[0] + hand.across[1] + hand.across[2]);
}

