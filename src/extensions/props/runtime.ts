/**
 * Puts the active prop in the avatar's hand and animates it: the grip (prop
 * placed in the palm, fingers closed around it through the controller's grip
 * hook), a hold pose when the hand is not tracked, drinking (prop brought to
 * the mouth, tilted, mouth shape, liquid going down) and a little sway.
 *
 * Poses are written after AvatarController.applyHands and before the VRM
 * update, blended over whatever the arm already has, so tracking keeps
 * working underneath and every transition is smooth.
 */
import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import type { AvatarController } from '../../app/avatar-controller';
import type { HandPose } from '../../app/face-tracker';
import { ARTICULATION_SIZE, type HandArticulation } from '../../app/hand-pose';
import { normalizedAxisSign, toAvatarQuaternion, toAvatarVector } from '../../app/vrm-axes';
import { buildProp, type BuiltProp } from './builder';
import { drinkTilt, type PropDefinition, type PropHand, type PropsSettings } from './model';

/** Owner id of the drink mouth shape in the controller's expression pool. */
const EXPRESSION_OWNER = 'host:hand-props';
const RAISE_SECONDS = 0.6;
const SIP_SECONDS = 1.7;

type BoneName = Parameters<NonNullable<VRM['humanoid']>['getNormalizedBoneNode']>[0];

interface PalmFrame {
  /** Hand-local axes: towards the middle knuckle, towards the thumb side, out of the palm. */
  forward: THREE.Vector3;
  across: THREE.Vector3;
  palm: THREE.Vector3;
  /** Distance from the wrist to the middle knuckle, hand-local units. */
  knuckle: number;
  /** Each finger (index to little): knuckle position and its three segment lengths, hand-local. */
  fingers: Array<{ knuckle: THREE.Vector3; lengths: [number, number, number] }>;
}

export interface PropFrameInput {
  vrm: VRM;
  hands: readonly HandPose[];
  /** Hand tracking is running this frame (applyHands ran). */
  handsActive: boolean;
  restArmAngle: number;
  delta: number;
}

export class PropHolder {
  private built?: BuiltProp;
  private builtFor = '';
  private building = 0;
  /** Holds the built prop under the hand: grip offset (`mount`), then sway (`pivot`). */
  private readonly mount = new THREE.Group();
  private readonly pivot = new THREE.Group();
  private attachedTo?: THREE.Object3D;
  private vrm?: VRM;
  private palm?: { vrm: VRM; side: PropHand; frame: PalmFrame };
  private mouth?: { vrm: VRM; local: THREE.Vector3 };
  private side: PropHand = 'right';
  /** 0-1 shown (scale pops in and out). */
  private shown = 0;
  private wantShown = false;
  /** Untracked hold pose weight, drink pose weight, sip weight. */
  private holdWeight = 0;
  private drinkWeight = 0;
  private sipWeight = 0;
  private drinkTimer = 0;
  private drinkSource: 'none' | 'timed' | 'tracked' = 'none';
  private sipTime = 0;
  private fill = 1;
  private emptyTime = 0;
  private gripWeight = 0;
  private readonly grip = new Float32Array(ARTICULATION_SIZE) as HandArticulation;
  private gripKey = '';
  /** Props are sized for an adult hand; `fit` scales them to this rig's hand (see PropsSettings.fitToHand). */
  private fit = 1;
  private fitToHand = true;
  /** Where the prop's axis passes through the grip, hand-local. */
  private readonly gripCenter = new THREE.Vector3();
  private gripReleased = true;
  private armWritten = false;
  private swayAngle = new THREE.Vector3();
  private swayVelocity = new THREE.Vector3();
  private lastPosition?: THREE.Vector3;
  private lastVelocity = new THREE.Vector3();
  private definition?: PropDefinition;

  constructor(private readonly controller: AvatarController) {
    this.mount.name = 'HandPropMount';
    this.mount.add(this.pivot);
    this.mount.visible = false;
  }

  get isShown(): boolean { return this.wantShown; }
  get isDrinking(): boolean { return this.drinkSource !== 'none'; }
  get fillLevel(): number { return this.fill; }
  /** The prop as it sits in the hand, for the editor's camera. */
  get object(): THREE.Object3D { return this.mount; }

  /** Shows or hides the prop in the hand. */
  setShown(shown: boolean): void {
    this.wantShown = shown && Boolean(this.definition);
    if (!this.wantShown) this.stopDrinking();
  }

  /** Starts one timed drink (hotkey, button), raising the arm if it is not up already. */
  drink(): void {
    if (!this.definition || !drinkTilt(this.definition.template)) return;
    if (!this.wantShown) this.setShown(true);
    this.drinkSource = 'timed';
    this.drinkTimer = 0;
  }

  stopDrinking(): void { this.drinkSource = 'none'; }

  /** Rebuilds the prop when its definition changed. */
  async setDefinition(definition: PropDefinition | undefined): Promise<void> {
    const previous = this.definition;
    this.definition = definition;
    // A different prop, or a new level set in the editor, starts at that level.
    if (definition?.id !== previous?.id || definition?.liquid.fill !== previous?.liquid.fill) this.fill = definition?.liquid.fill ?? 1;
    if (!definition) this.setShown(false);
    const key = definition ? JSON.stringify(definition) : '';
    if (key === this.builtFor) return;
    this.builtFor = key;
    const request = ++this.building;
    const built = definition ? await buildProp(definition).catch(() => undefined) : undefined;
    if (request !== this.building) { built?.dispose(); return; }
    if (this.built) { this.built.root.removeFromParent(); this.built.dispose(); }
    this.built = built;
    if (built) this.pivot.add(built.root);
    this.applyGripTransform();
  }

  /** Refills the drink to the level set in the editor. */
  refill(): void { this.fill = this.definition?.liquid.fill ?? 1; }

  setSide(side: PropHand): void {
    if (side === this.side) return;
    this.releaseGrip();
    this.side = side;
    this.attachedTo = undefined;
  }

  /** The avatar changed: forget everything measured on the old one. */
  onAvatarChanged(): void {
    this.mount.removeFromParent();
    this.attachedTo = undefined;
    this.palm = undefined;
    this.mouth = undefined;
    this.vrm = undefined;
    this.armWritten = false;
    this.lastPosition = undefined;
    this.releaseGrip();
  }

  dispose(): void {
    this.controller.clearExtensionExpressions(EXPRESSION_OWNER);
    this.releaseGrip();
    this.mount.removeFromParent();
    this.built?.dispose();
    this.built = undefined;
  }

  /**
   * One frame. `settings` gives the hold and drink options; the returned flag
   * says whether the hand came up to the mouth (for the panel's state).
   */
  update(input: PropFrameInput, settings: PropsSettings): void {
    const { vrm, delta } = input;
    if (vrm !== this.vrm) { this.onAvatarChanged(); this.vrm = vrm; }
    if (settings.fitToHand !== this.fitToHand) {
      this.fitToHand = settings.fitToHand;
      this.applyGripTransform();
    }
    const handNode = vrm.humanoid?.getNormalizedBoneNode(`${this.side}Hand`);
    if (!handNode) return;
    if (this.attachedTo !== handNode) {
      handNode.add(this.mount);
      this.attachedTo = handNode;
      this.palm = undefined;
      this.applyGripTransform();
    }
    const definition = this.definition;
    const ease = (time: number) => 1 - Math.exp(-Math.max(0, delta) / time);
    this.shown += ((this.wantShown && this.built ? 1 : 0) - this.shown) * ease(0.07);
    if (this.shown < 0.002 && !this.wantShown) this.shown = 0;
    const visible = this.shown > 0.002 && Boolean(this.built);
    this.mount.visible = visible;
    this.pivot.scale.setScalar(Math.max(0.001, easeOutBack(this.shown)));
    if (!definition) { this.relax(input); return; }

    // Drinking: a timed drink runs raise → sip → lower; a tracked one lasts
    // while the hand stays at the mouth.
    const tracked = input.handsActive ? input.hands.find((hand) => hand.handedness === this.side) : undefined;
    const canDrink = drinkTilt(definition.template) > 0;
    const atMouth = Boolean(tracked && settings.autoDrink && canDrink && this.wantShown && Math.hypot(tracked.faceX, tracked.faceY - 1.6) < settings.mouthDistance);
    if (atMouth && this.drinkSource === 'none') { this.drinkSource = 'tracked'; this.drinkTimer = 0; }
    if (this.drinkSource === 'tracked' && !atMouth) this.drinkSource = 'none';
    let drinkTarget = 0;
    let sipTarget = 0;
    if (this.drinkSource !== 'none') {
      this.drinkTimer += delta;
      drinkTarget = 1;
      sipTarget = this.drinkTimer > RAISE_SECONDS * 0.7 ? 1 : 0;
      if (this.drinkSource === 'timed' && this.drinkTimer > RAISE_SECONDS + SIP_SECONDS) this.drinkSource = 'none';
    }
    this.drinkWeight += (drinkTarget - this.drinkWeight) * ease(drinkTarget > this.drinkWeight ? 0.16 : 0.2);
    this.sipWeight += (sipTarget - this.sipWeight) * ease(0.12);
    if (this.sipWeight > 0.5 && definition.liquid.enabled) {
      this.sipTime += delta;
      this.fill = Math.max(0, this.fill - settings.sipRate * delta);
    } else this.sipTime = Math.max(0, this.sipTime - delta * 2);
    if (this.drinkWeight < 0.05 && settings.refillSeconds > 0 && definition.liquid.enabled) {
      if (this.fill <= 0.001) {
        this.emptyTime += delta;
        if (this.emptyTime > 1.5) this.fill = 0.0011;
      } else if (this.fill < definition.liquid.fill) {
        this.emptyTime = 0;
        this.fill = Math.min(definition.liquid.fill, this.fill + definition.liquid.fill * delta / settings.refillSeconds);
      }
    }

    // Holds the prop up in front of the chest whenever the hand is not tracked.
    const holdTarget = this.wantShown && !tracked ? 1 : 0;
    this.holdWeight += (holdTarget - this.holdWeight) * ease(0.18);
    this.gripWeight += ((this.wantShown ? 1 : 0) - this.gripWeight) * ease(0.08);

    const palm = this.palmFrame(vrm);
    if (palm && this.built) this.updateGrip(palm, definition);
    if (this.gripWeight > 0.002) {
      this.controller.setGripPose(this.side, this.grip, this.gripWeight);
      this.gripReleased = false;
    } else this.releaseGrip();
    if (!input.handsActive) this.controller.applyGripPoses(vrm);

    const headTilt = this.sipWeight * (definition.template === 'boba' ? 0.04 : 0.16);
    if (headTilt > 0.001) tiltHead(vrm, headTilt);
    this.poseArm(input, settings, definition);
    this.updateExpressions(definition);
    if (this.built) {
      if (visible) this.updateSway(settings.sway && this.drinkWeight < 0.5, delta);
      this.built.setFill(definition.liquid.enabled ? this.fill : 0);
      // Nobody drinks through the cap: it comes off while the bottle is up.
      const cap = this.built.root.getObjectByName('prop-cap');
      if (cap) cap.visible = this.drinkWeight < 0.3;
    }
  }

  /** Lets go of the arm and fingers when there is nothing to hold. */
  private relax(input: PropFrameInput): void {
    this.drinkWeight = this.holdWeight = this.sipWeight = 0;
    this.controller.clearExtensionExpressions(EXPRESSION_OWNER);
    if (this.armWritten) this.poseArm(input, undefined, undefined);
    this.releaseGrip();
    if (!input.handsActive) this.controller.applyGripPoses(input.vrm);
  }

  private releaseGrip(): void {
    if (this.gripReleased) return;
    this.controller.setGripPose(this.side, undefined);
    this.gripReleased = true;
    this.gripWeight = 0;
  }

  /** The prop's place in the palm: across the palm, thumb side up, label towards the fingertips. */
  private applyGripTransform(): void {
    const definition = this.definition;
    const palm = this.palm?.frame;
    if (!definition || !palm || !this.built) return;
    const fit = this.fitToHand ? THREE.MathUtils.clamp(palm.knuckle / REFERENCE_KNUCKLE, 0.5, 1.25) : 1;
    this.fit = fit;
    const radius = this.built.gripRadius * fit;
    const pad = palm.knuckle * 0.16;
    const basis = new THREE.Matrix4().makeBasis(palm.forward.clone().cross(palm.across), palm.across, palm.forward.clone().negate());
    const rotation = new THREE.Quaternion().setFromRotationMatrix(basis);
    const extra = new THREE.Euler(...definition.grip.rotation.map((value) => THREE.MathUtils.degToRad(value)) as [number, number, number]);
    // The extra rotation is about the palm axes (x fingertips, y thumb, z out of the palm).
    const palmBasis = new THREE.Matrix4().makeBasis(palm.forward, palm.across, palm.palm);
    const extraTurn = new THREE.Quaternion().setFromRotationMatrix(palmBasis.clone().multiply(new THREE.Matrix4().makeRotationFromEuler(extra)).multiply(palmBasis.clone().transpose()));
    rotation.premultiply(extraTurn);
    const gripPoint = palm.forward.clone().multiplyScalar(palm.knuckle * 0.82)
      .addScaledVector(palm.palm, radius + pad)
      .addScaledVector(palm.across, -palm.knuckle * 0.06);
    const [x, y, z] = definition.grip.offset;
    gripPoint.addScaledVector(palm.forward, x).addScaledVector(palm.across, y).addScaledVector(palm.palm, z);
    this.gripCenter.copy(gripPoint);
    this.gripKey = '';
    const along = new THREE.Vector3(0, definition.grip.height * this.built.height * fit, 0).applyQuaternion(rotation);
    this.mount.position.copy(gripPoint.sub(along));
    this.mount.quaternion.copy(rotation);
    this.mount.scale.setScalar(fit);
  }

  /** Measures the rig's palm once per avatar and side. */
  private palmFrame(vrm: VRM): PalmFrame | undefined {
    if (this.palm?.vrm === vrm && this.palm.side === this.side) return this.palm.frame;
    const node = (name: BoneName) => vrm.humanoid?.getNormalizedBoneNode(name) ?? undefined;
    const middle = node(`${this.side}MiddleProximal`);
    const index = node(`${this.side}IndexProximal`);
    const little = node(`${this.side}LittleProximal`) ?? node(`${this.side}RingProximal`);
    let frame: PalmFrame;
    if (middle && index && little && middle.position.lengthSq() > 1e-10) {
      const forward = middle.position.clone().normalize();
      const across = index.position.clone().sub(little.position);
      across.addScaledVector(forward, -across.dot(forward)).normalize();
      const palm = forward.clone().cross(across).multiplyScalar(this.side === 'left' ? 1 : -1).normalize();
      const knuckle = middle.position.length();
      const fingers = (['Index', 'Middle', 'Ring', 'Little'] as const).map((finger) => {
        const proximal = node(`${this.side}${finger}Proximal`);
        const intermediate = node(`${this.side}${finger}Intermediate`);
        const distal = node(`${this.side}${finger}Distal`);
        const first = intermediate?.position.length() || knuckle * 0.45;
        const second = distal?.position.length() || first * 0.65;
        // No bone ends the finger: the last segment is taken a little shorter than the one before.
        return { knuckle: (proximal ?? middle).position.clone(), lengths: [first, second, second * 0.85] as [number, number, number] };
      });
      frame = { forward, across, palm, knuckle, fingers };
    } else {
      // No finger bones: guess from the forearm (the hand points away from the elbow).
      const hand = node(`${this.side}Hand`);
      const forward = hand?.position.clone().normalize() ?? new THREE.Vector3(this.side === 'left' ? 1 : -1, 0, 0);
      // A guess in VRM 0.x axes, turned for VRM 1.0 rigs (see vrm-axes.ts).
      const across = toAvatarVector(new THREE.Vector3(0, 0, 1), normalizedAxisSign(vrm));
      across.addScaledVector(forward, -across.dot(forward)).normalize();
      const palm = forward.clone().cross(across).multiplyScalar(this.side === 'left' ? 1 : -1).normalize();
      const knuckle = (hand?.position.length() ?? 0.25) * 0.33;
      const fingers = [0.01, 0, -0.01, -0.02].map((offset) => ({ knuckle: forward.clone().multiplyScalar(knuckle).addScaledVector(across, offset), lengths: [knuckle * 0.45, knuckle * 0.3, knuckle * 0.25] as [number, number, number] }));
      frame = { forward, across, palm, knuckle, fingers };
    }
    this.palm = { vrm, side: this.side, frame };
    this.applyGripTransform();
    return frame;
  }

  /**
   * Fingers wrapped around the prop: each finger is walked out from its
   * knuckle, every joint bending just enough for the segment to end on a
   * circle around the prop's axis (its radius plus half a finger's thickness).
   * Measured on the rig, so short anime fingers close as far as long ones.
   */
  private updateGrip(palm: PalmFrame, definition: PropDefinition): void {
    const radius = (this.built?.gripRadius ?? 0.03) * this.fit;
    const key = `${radius}|${definition.grip.tightness}|${definition.template}|${this.gripCenter.toArray().join(',')}`;
    if (key === this.gripKey) return;
    this.gripKey = key;
    const card = definition.template === 'card';
    const tight = definition.grip.tightness;
    this.grip[0] = card ? 0.25 : 0.5;
    this.grip[1] = card ? 0.35 : 0.65;
    this.grip[2] = card ? 0.15 : 0.2 + 0.2 * tight;
    this.grip[3] = card ? 0.1 : 0.2 + 0.25 * tight;
    // The finger plane: x along the palm towards the fingertips, y out of the palm.
    const centerX = this.gripCenter.dot(palm.forward);
    const centerY = this.gripCenter.dot(palm.palm);
    const spreads = [0.05, 0, -0.06, -0.13];
    palm.fingers.forEach((finger, index) => {
      const thickness = finger.lengths[0] * 0.32;
      const circle = radius + thickness * (1.25 - 0.5 * tight);
      let x = finger.knuckle.dot(palm.forward) - centerX;
      let y = finger.knuckle.dot(palm.palm) - centerY;
      let heading = 0;
      const offset = 4 + index * 4;
      for (let segment = 0; segment < 3; segment++) {
        const length = finger.lengths[segment];
        const reach = (bend: number) => Math.hypot(x + Math.cos(heading + bend) * length, y + Math.sin(heading + bend) * length);
        // Bend until the segment's end touches the circle (the distance falls as it bends towards the prop).
        let low = 0;
        let high = segment === 0 ? 1.55 : 1.75;
        if (reach(low) <= circle) high = 0;
        else if (reach(high) > circle) low = high;
        for (let step = 0; step < 18 && high - low > 1e-3; step++) {
          const middle = (low + high) / 2;
          if (reach(middle) > circle) low = middle; else high = middle;
        }
        const bend = (low + high) / 2;
        heading += bend;
        x += Math.cos(heading) * length;
        y += Math.sin(heading) * length;
        this.grip[offset + segment] = card ? Math.min(1.6, bend + 0.35) : bend;
      }
      this.grip[offset + 3] = spreads[index];
    });
  }

  /**
   * Places the prop in world space and solves the arm for it: in front of the
   * chest when the hand is not tracked, at the mouth when drinking. Blended
   * over the arm's current pose.
   */
  private poseArm(input: PropFrameInput, settings: PropsSettings | undefined, definition: PropDefinition | undefined): void {
    const { vrm } = input;
    const humanoid = vrm.humanoid;
    const upper = humanoid?.getNormalizedBoneNode(`${this.side}UpperArm`);
    const lower = humanoid?.getNormalizedBoneNode(`${this.side}LowerArm`);
    const hand = humanoid?.getNormalizedBoneNode(`${this.side}Hand`);
    if (!upper || !lower || !hand) return;
    const weight = Math.max(this.holdWeight, this.drinkWeight);
    if (weight <= 0.002 && !this.armWritten) return;
    // Without hand tracking nothing else writes the arm each frame, so start
    // from the relaxed pose the loader gives it (see VrmLoader.applyRelaxedPose).
    if (!input.handsActive) {
      const direction = this.side === 'left' ? 1 : -1;
      // Written for VRM 0.x axes; turned for VRM 1.0 rigs (see vrm-axes.ts).
      const sign = normalizedAxisSign(vrm);
      toAvatarQuaternion(upper.quaternion.setFromAxisAngle(Z_AXIS, direction * THREE.MathUtils.degToRad(THREE.MathUtils.clamp(input.restArmAngle, 15, 88))), sign);
      toAvatarQuaternion(lower.quaternion.setFromAxisAngle(Z_AXIS, direction * Math.PI / 40), sign);
      hand.quaternion.identity();
    }
    this.armWritten = weight > 0.002;
    if (!settings || !definition || !this.built || weight <= 0.002) return;
    const frame = bodyFrame(vrm);
    if (!frame) return;
    // Where the prop goes: the hold spot in front of the chest, blended
    // towards the mouth with the bottle tilting as the sip goes on.
    const span = frame.span;
    const outward = this.side === 'left' ? 1 : -1;
    const holdPosition = frame.origin.clone()
      .addScaledVector(frame.left, outward * span * 0.32)
      .addScaledVector(frame.up, -span * 0.95)
      .addScaledVector(frame.front, span * 0.75);
    const tiltEnd = THREE.MathUtils.degToRad(drinkTilt(definition.template));
    const tilt = this.drinkWeight * tiltEnd * (0.55 + 0.45 * Math.min(1, this.sipTime / SIP_SECONDS * 1.5 + this.sipWeight * 0.3));
    const head = humanoid?.getNormalizedBoneNode('head');
    const faceFront = head ? headFront(vrm, head, frame) : frame.front;
    // The bottom rises forward and out to the hand's side rather than straight
    // at the camera, so the face stays in view while drinking.
    const away = faceFront.clone().multiplyScalar(0.55).addScaledVector(frame.left, outward * 0.8).normalize();
    const axis = frame.up.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(away, -Math.sin(tilt));
    const faceSide = away.clone().multiplyScalar(-Math.cos(tilt)).addScaledVector(frame.up, -Math.sin(tilt));
    // Hold: label towards the camera.
    const holdSide = frame.front.clone().negate();
    const blend = this.drinkWeight;
    const propY = axis.normalize();
    const propZ = holdSide.clone().lerp(faceSide, blend).normalize();
    propZ.addScaledVector(propY, -propZ.dot(propY)).normalize();
    const propX = propY.clone().cross(propZ);
    const propRotation = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(propX, propY, propZ));
    const mouth = this.mouthPosition(vrm, frame, settings);
    // The drink point meets the lips from a little in front, so nothing passes through the face.
    const lips = mouth.clone().addScaledVector(faceFront, span * 0.035);
    const handScale = hand.getWorldScale(new THREE.Vector3()).x;
    const drinkPoint = this.built.drinkPoint.clone().multiplyScalar(handScale * this.fit).applyQuaternion(propRotation);
    const drinkPosition = lips.sub(drinkPoint);
    const propPosition = holdPosition.lerp(drinkPosition, blend);
    // The hand that puts the prop there: prop = hand × mount × pivot.
    const mountMatrix = new THREE.Matrix4().compose(this.mount.position, this.mount.quaternion, this.mount.scale);
    const propScale = handScale * this.fit;
    const propMatrix = new THREE.Matrix4().compose(propPosition, propRotation, new THREE.Vector3(propScale, propScale, propScale));
    const handMatrix = propMatrix.multiply(mountMatrix.invert());
    const wrist = new THREE.Vector3();
    const handRotation = new THREE.Quaternion();
    handMatrix.decompose(wrist, handRotation, new THREE.Vector3());
    const restUpper = upper.quaternion.clone();
    const restLower = lower.quaternion.clone();
    const restHand = hand.quaternion.clone();
    solveArm(frame, this.side, upper, lower, hand, wrist);
    upper.quaternion.copy(restUpper.slerp(upper.quaternion, weight));
    lower.quaternion.copy(restLower.slerp(lower.quaternion, weight));
    const parent = hand.parent!;
    parent.updateWorldMatrix(true, false);
    const local = parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(handRotation);
    hand.quaternion.copy(restHand.slerp(local, weight));
  }

  /** The mouth in world space: measured from the avatar's "aa" mouth shape once, then carried by the head. */
  private mouthPosition(vrm: VRM, frame: BodyFrame, settings: PropsSettings): THREE.Vector3 {
    const head = vrm.humanoid?.getNormalizedBoneNode('head');
    if (!head) return frame.origin.clone().addScaledVector(frame.up, frame.span * 0.45);
    if (this.mouth?.vrm !== vrm) this.mouth = { vrm, local: measureMouth(vrm, head, frame) };
    head.updateWorldMatrix(true, false);
    const position = head.localToWorld(this.mouth.local.clone());
    const scale = head.getWorldScale(new THREE.Vector3()).x;
    return position.addScaledVector(frame.up, settings.mouthOffset[0] * scale).addScaledVector(headFront(vrm, head, frame), settings.mouthOffset[1] * scale);
  }

  private updateExpressions(definition: PropDefinition): void {
    const straw = definition.template === 'boba';
    const open = this.drinkWeight * (1 - this.sipWeight) * 0.3;
    this.controller.setExtensionExpression(EXPRESSION_OWNER, 'aa', open + this.sipWeight * (straw ? 0 : 0.18));
    this.controller.setExtensionExpression(EXPRESSION_OWNER, 'ou', this.sipWeight * (straw ? 0.75 : 0.5));
  }

  /** A damped spring tilting the prop against the hand's acceleration. */
  private updateSway(enabled: boolean, delta: number): void {
    const step = Math.min(0.05, Math.max(1e-4, delta));
    const position = this.mount.getWorldPosition(new THREE.Vector3());
    const velocity = this.lastPosition ? position.clone().sub(this.lastPosition).divideScalar(step) : new THREE.Vector3();
    const acceleration = velocity.clone().sub(this.lastVelocity).divideScalar(step);
    this.lastPosition = position;
    this.lastVelocity.copy(velocity);
    acceleration.y = 0;
    if (!enabled || acceleration.length() > 60) acceleration.set(0, 0, 0);
    // Axis turning the top away from where the hand accelerates.
    const push = new THREE.Vector3(-acceleration.z, 0, acceleration.x).multiplyScalar(2.4 * step);
    this.swayVelocity.add(push).addScaledVector(this.swayAngle, -120 * step).multiplyScalar(Math.exp(-9 * step));
    this.swayAngle.addScaledVector(this.swayVelocity, step);
    if (this.swayAngle.length() > 0.3) this.swayAngle.setLength(0.3);
    const angle = this.swayAngle.length();
    const parent = this.pivot.parent;
    if (!parent || angle < 1e-5) { this.pivot.quaternion.identity(); return; }
    const world = new THREE.Quaternion().setFromAxisAngle(this.swayAngle.clone().divideScalar(angle), angle);
    const parentRotation = parent.getWorldQuaternion(new THREE.Quaternion());
    this.pivot.quaternion.copy(parentRotation.clone().invert().multiply(world).multiply(parentRotation));
  }
}

const Z_AXIS = new THREE.Vector3(0, 0, 1);
/** Wrist to middle knuckle of an adult hand, metres: props are made for a hand this size. */
const REFERENCE_KNUCKLE = 0.085;

function easeOutBack(t: number): number {
  const c = 1.4;
  const x = THREE.MathUtils.clamp(t, 0, 1) - 1;
  return 1 + (c + 1) * x * x * x + c * x * x;
}

type BodyFrame = { origin: THREE.Vector3; left: THREE.Vector3; up: THREE.Vector3; front: THREE.Vector3; span: number };

/** Body axes in world space from the shoulders, as AvatarController measures them. */
function bodyFrame(vrm: VRM): BodyFrame | undefined {
  const leftArm = vrm.humanoid?.getNormalizedBoneNode('leftUpperArm');
  const rightArm = vrm.humanoid?.getNormalizedBoneNode('rightUpperArm');
  if (!leftArm || !rightArm) return undefined;
  const leftShoulder = leftArm.getWorldPosition(new THREE.Vector3());
  const rightShoulder = rightArm.getWorldPosition(new THREE.Vector3());
  const left = leftShoulder.clone().sub(rightShoulder);
  const span = left.length();
  if (span < 1e-4) return undefined;
  left.divideScalar(span);
  const up = new THREE.Vector3(0, 1, 0).addScaledVector(left, -left.y).normalize();
  const front = left.clone().cross(up).normalize();
  const neck = vrm.humanoid?.getNormalizedBoneNode('neck');
  const origin = neck ? neck.getWorldPosition(new THREE.Vector3()) : leftShoulder.add(rightShoulder).multiplyScalar(0.5);
  return { origin, left, up, front, span };
}

/** Where the face points: the body's front turned with the neck and head. */
function headFront(vrm: VRM, head: THREE.Object3D, frame: BodyFrame): THREE.Vector3 {
  const humanoid = vrm.humanoid;
  const chest = humanoid?.getNormalizedBoneNode('upperChest') ?? humanoid?.getNormalizedBoneNode('chest') ?? head.parent;
  const headRotation = head.getWorldQuaternion(new THREE.Quaternion());
  const chestRotation = chest?.getWorldQuaternion(new THREE.Quaternion()) ?? new THREE.Quaternion();
  // The turn from the chest (which the shoulders, and so `frame`, follow) to the head, in world space.
  const turn = headRotation.multiply(chestRotation.invert());
  const front = frame.front.clone().applyQuaternion(turn);
  front.y = Math.max(front.y, -0.3);
  return front.normalize();
}

/** Tips the head back a little, about the body's left axis, for a sip. */
function tiltHead(vrm: VRM, angle: number): void {
  const head = vrm.humanoid?.getNormalizedBoneNode('head');
  const frame = bodyFrame(vrm);
  if (!head?.parent || !frame) return;
  const axis = frame.front.clone().cross(frame.up).normalize();
  const world = new THREE.Quaternion().setFromAxisAngle(axis, angle);
  const parentRotation = head.parent.getWorldQuaternion(new THREE.Quaternion());
  head.quaternion.premultiply(parentRotation.clone().invert().multiply(world).multiply(parentRotation));
}

/**
 * Finds the mouth from the vertices the "aa" expression moves, in the head's
 * local space. Falls back to a point between the eyes and the chin.
 */
function measureMouth(vrm: VRM, head: THREE.Object3D, frame: BodyFrame): THREE.Vector3 {
  vrm.scene.updateMatrixWorld(true);
  const expression = vrm.expressionManager?.getExpression('aa');
  const sum = new THREE.Vector3();
  let total = 0;
  const vertex = new THREE.Vector3();
  for (const bind of expression?.binds ?? []) {
    const morph = bind as unknown as { primitives?: THREE.Mesh[]; index?: number };
    if (!Array.isArray(morph.primitives) || typeof morph.index !== 'number') continue;
    for (const mesh of morph.primitives) {
      const deltas = mesh.geometry.morphAttributes.position?.[morph.index];
      if (!deltas) continue;
      let max = 0;
      for (let index = 0; index < deltas.count; index++) max = Math.max(max, vertex.fromBufferAttribute(deltas, index).lengthSq());
      if (max <= 0) continue;
      const threshold = max * 0.09;
      const step = Math.max(1, Math.floor(deltas.count / 6000));
      for (let index = 0; index < deltas.count; index += step) {
        const moved = vertex.fromBufferAttribute(deltas, index).lengthSq();
        if (moved < threshold) continue;
        (mesh as THREE.SkinnedMesh).getVertexPosition(index, vertex);
        mesh.localToWorld(vertex);
        const weight = Math.sqrt(moved);
        sum.addScaledVector(vertex, weight);
        total += weight;
      }
    }
  }
  if (total > 0) {
    const mouth = sum.divideScalar(total);
    // The moving vertices sit at the lower lip and jaw: come up to the lip line.
    mouth.addScaledVector(frame.up, frame.span * 0.03);
    return head.worldToLocal(mouth);
  }
  const leftEye = vrm.humanoid?.getNormalizedBoneNode('leftEye');
  const rightEye = vrm.humanoid?.getNormalizedBoneNode('rightEye');
  const headPosition = head.getWorldPosition(new THREE.Vector3());
  const eyes = leftEye && rightEye
    ? leftEye.getWorldPosition(new THREE.Vector3()).add(rightEye.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5)
    : headPosition.clone().addScaledVector(frame.up, frame.span * 0.35);
  const mouth = eyes.addScaledVector(frame.up, -frame.span * 0.22).addScaledVector(frame.front, frame.span * 0.2);
  return head.worldToLocal(mouth);
}

/**
 * Two-bone IK to a world wrist position, elbow down and out (the same
 * solution AvatarController uses for tracked hands).
 */
function solveArm(frame: BodyFrame, side: PropHand, upperArm: THREE.Object3D, lowerArm: THREE.Object3D, hand: THREE.Object3D, wristTarget: THREE.Vector3): void {
  const outward = frame.left.clone().multiplyScalar(side === 'left' ? 1 : -1);
  upperArm.quaternion.identity();
  lowerArm.quaternion.identity();
  const shoulder = upperArm.getWorldPosition(new THREE.Vector3());
  const elbowRest = lowerArm.getWorldPosition(new THREE.Vector3());
  const upperLength = elbowRest.distanceTo(shoulder);
  const lowerLength = hand.getWorldPosition(new THREE.Vector3()).distanceTo(elbowRest);
  if (upperLength < 1e-4 || lowerLength < 1e-4) return;
  const reach = upperLength + lowerLength;
  const toWrist = wristTarget.clone().sub(shoulder);
  const distance = THREE.MathUtils.clamp(toWrist.length(), Math.abs(upperLength - lowerLength) + 1e-3, reach * 0.985);
  const along = toWrist.lengthSq() > 1e-8 ? toWrist.normalize() : frame.front.clone();
  const pole = frame.up.clone().negate().addScaledVector(outward, 0.45).addScaledVector(frame.front, -0.1);
  const bend = pole.addScaledVector(along, -pole.dot(along));
  if (bend.lengthSq() < 1e-8) bend.copy(outward);
  bend.normalize();
  const cosShoulder = THREE.MathUtils.clamp((upperLength ** 2 + distance ** 2 - lowerLength ** 2) / (2 * upperLength * distance), -1, 1);
  const elbow = shoulder.clone().addScaledVector(along, upperLength * cosShoulder).addScaledVector(bend, upperLength * Math.sqrt(1 - cosShoulder ** 2));
  aimBone(upperArm, lowerArm, elbow);
  aimBone(lowerArm, hand, shoulder.clone().addScaledVector(along, distance));
}

function aimBone(bone: THREE.Object3D, child: THREE.Object3D, point: THREE.Vector3): void {
  if (!bone.parent) return;
  const origin = bone.getWorldPosition(new THREE.Vector3());
  const current = child.getWorldPosition(new THREE.Vector3()).sub(origin).normalize();
  const wanted = point.clone().sub(origin).normalize();
  const worldTurn = new THREE.Quaternion().setFromUnitVectors(current, wanted);
  const parentRotation = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.premultiply(parentRotation.clone().invert().multiply(worldTurn).multiply(parentRotation));
}
