/**
 * VRChat (OSC, Beta): sends our face tracking to VRChat as the avatar
 * parameters VRCFaceTracking uses ("Unified Expressions" v2, docs.vrcft.io),
 * so an avatar made for face tracking moves with just a webcam on desktop.
 *
 * The Rust side (vrchat_osc.rs) owns the UDP socket and writes each value to
 * `/avatar/parameters/FT/v2/<name>` and `/avatar/parameters/v2/<name>`; VRChat
 * ignores the parameters an avatar does not have. Values are sent as floats
 * only: avatars that sync binary-encoded copies still need their float
 * parameters to read them (see otros/notes/vrchat-osc.md).
 */
import { invoke } from '@tauri-apps/api/core';
import type { TrackingData } from './face-tracker';
import { computeFaceSources, FACE_SOURCES, type FaceSource, type FaceSourceExtras } from './perfect-sync';

export type VrchatOscState =
  /** Switched off. */
  | 'off'
  /** On, but no face to send (tracking off or the face is lost). */
  | 'waiting'
  /** Sending tracking. */
  | 'sending'
  /** The host or the port was refused, or the socket failed; see the message. */
  | 'error';

/** The worn VRChat avatar, from its OSC config on this PC ('' name when unknown). */
export interface VrchatAvatar { name: string; faceTracking: boolean }

export const VRCHAT_OSC_DEFAULT_HOST = '127.0.0.1';
/** VRChat's default OSC input port (docs.vrchat.com/docs/osc-overview). */
export const VRCHAT_OSC_DEFAULT_PORT = 9000;

/** About 45 updates per second: above the webcam's rate, well under what a frame costs to send. */
const SEND_INTERVAL_MS = 1000 / 45;
/** Smaller changes are not worth a packet. */
const EPSILON = 0.004;
/** Everything is sent again this often, so an avatar switched in VRChat (or OSC turned on late) catches up. */
const REFRESH_MS = 2000;

const SOURCE_INDEX = new Map<FaceSource, number>(FACE_SOURCES.map((name, index) => [name, index]));
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const SIDES = ['Left', 'Right'] as const;

interface EyeInput { blinkLeft: number; blinkRight: number; x: number; y: number }

/**
 * The parameters, by their VRCFT v2 name (docs.vrcft.io → Unified Expressions
 * parameters). Base and simplified ones are both sent: an avatar uses one set
 * or the other. Sides are the avatar's (the tracker already mirrors them);
 * signed values follow VRCFT: +X right, +Y up, +Z forward.
 */
function fillParameters(s: (name: FaceSource) => number, eyes: EyeInput, set: (name: string, value: number) => void): void {
  const avg = (a: number, b: number) => (a + b) / 2;
  // Gaze: one direction for both eyes (the tracker measures a single gaze).
  for (const side of SIDES) {
    set(`Eye${side}X`, eyes.x);
    set(`Eye${side}Y`, eyes.y);
  }
  set('EyeX', eyes.x);
  set('EyeY', eyes.y);
  // EyeLid: 0..0.75 is how open the eye is, 0.75..1 widens it.
  const lid = (blink: number, wide: number) => (1 - blink) * (0.75 + 0.25 * wide);
  const lidLeft = lid(eyes.blinkLeft, s('eyeWideLeft'));
  const lidRight = lid(eyes.blinkRight, s('eyeWideRight'));
  set('EyeLidLeft', lidLeft);
  set('EyeLidRight', lidRight);
  set('EyeLid', avg(lidLeft, lidRight));
  set('EyeSquintLeft', s('eyeSquintLeft'));
  set('EyeSquintRight', s('eyeSquintRight'));
  set('EyeSquint', avg(s('eyeSquintLeft'), s('eyeSquintRight')));
  // Brows: MediaPipe has one inner raise for both sides.
  const inner = s('browInnerUp');
  for (const side of SIDES) {
    const down = s(`browDown${side}`);
    const outer = s(`browOuterUp${side}`);
    set(`BrowPinch${side}`, down * 0.6);
    set(`BrowLowerer${side}`, down);
    set(`BrowInnerUp${side}`, inner);
    set(`BrowOuterUp${side}`, outer);
    set(`BrowDown${side}`, down);
    set(`BrowExpression${side}`, clamp(avg(inner, outer) - down, -1, 1));
  }
  set('BrowInnerUp', inner);
  set('BrowOuterUp', avg(s('browOuterUpLeft'), s('browOuterUpRight')));
  set('BrowUp', clamp(inner * 0.4 + (s('browOuterUpLeft') + s('browOuterUpRight')) * 0.3, 0, 1));
  set('BrowExpression', clamp(avg(avg(inner, s('browOuterUpLeft')) - s('browDownLeft'), avg(inner, s('browOuterUpRight')) - s('browDownRight')), -1, 1));
  // Nose and cheeks. The puff is split by side from the lips (computeFaceSources); a webcam cannot see a suck.
  for (const side of SIDES) {
    set(`NoseSneer${side}`, s(`noseSneer${side}`));
    set(`CheekSquint${side}`, s(`cheekSquint${side}`));
    set(`CheekPuffSuck${side}`, s(`cheekPuff${side}`));
  }
  set('NoseSneer', avg(s('noseSneerLeft'), s('noseSneerRight')));
  set('CheekSquint', avg(s('cheekSquintLeft'), s('cheekSquintRight')));
  set('CheekPuffSuck', s('cheekPuff'));
  // Jaw.
  set('JawOpen', s('jawOpen'));
  set('MouthClosed', s('mouthClose'));
  set('JawX', clamp(s('jawRight') - s('jawLeft'), -1, 1));
  set('JawZ', s('jawForward'));
  set('JawForward', s('jawForward'));
  // Lips: MediaPipe measures each lip as a whole, so both sides get the same value.
  for (const side of SIDES) {
    set(`LipSuckUpper${side}`, s('mouthRollUpper'));
    set(`LipSuckLower${side}`, s('mouthRollLower'));
    set(`LipFunnelUpper${side}`, s('mouthFunnel'));
    set(`LipFunnelLower${side}`, s('mouthFunnel'));
    set(`LipPuckerUpper${side}`, s('mouthPucker'));
    set(`LipPuckerLower${side}`, s('mouthPucker'));
  }
  set('LipSuckUpper', s('mouthRollUpper'));
  set('LipSuckLower', s('mouthRollLower'));
  set('LipSuck', avg(s('mouthRollUpper'), s('mouthRollLower')));
  set('LipFunnelUpper', s('mouthFunnel'));
  set('LipFunnelLower', s('mouthFunnel'));
  set('LipFunnel', s('mouthFunnel'));
  set('LipPuckerUpper', s('mouthPucker'));
  set('LipPuckerLower', s('mouthPucker'));
  set('LipPucker', s('mouthPucker'));
  // Mouth.
  const mouthX = clamp(s('mouthRight') - s('mouthLeft'), -1, 1);
  set('MouthUpperX', mouthX);
  set('MouthLowerX', mouthX);
  set('MouthX', mouthX);
  for (const side of SIDES) {
    const smile = s(`mouthSmile${side}`);
    const frown = s(`mouthFrown${side}`);
    set(`MouthUpperUp${side}`, s(`mouthUpperUp${side}`));
    set(`MouthLowerDown${side}`, s(`mouthLowerDown${side}`));
    set(`MouthCornerPull${side}`, smile);
    set(`MouthCornerSlant${side}`, smile * 0.6);
    set(`MouthDimple${side}`, s(`mouthDimple${side}`));
    set(`MouthFrown${side}`, frown);
    set(`MouthStretch${side}`, s(`mouthStretch${side}`));
    set(`MouthPress${side}`, s(`mouthPress${side}`));
    set(`MouthTightener${side}`, s(`mouthPress${side}`) * 0.5);
    set(`MouthSmile${side}`, smile);
    set(`MouthSad${side}`, frown);
    set(`SmileFrown${side}`, clamp(smile - frown, -1, 1));
    set(`SmileSad${side}`, clamp(smile - frown, -1, 1));
  }
  set('MouthRaiserUpper', s('mouthShrugUpper'));
  set('MouthRaiserLower', s('mouthShrugLower'));
  const upperUp = avg(s('mouthUpperUpLeft'), s('mouthUpperUpRight'));
  const lowerDown = avg(s('mouthLowerDownLeft'), s('mouthLowerDownRight'));
  set('MouthUpperUp', upperUp);
  set('MouthLowerDown', lowerDown);
  set('MouthOpen', clamp(Math.max(avg(upperUp, lowerDown), s('jawOpen')), 0, 1));
  const smileFrown = clamp(avg(s('mouthSmileLeft') - s('mouthFrownLeft'), s('mouthSmileRight') - s('mouthFrownRight')), -1, 1);
  set('SmileFrown', smileFrown);
  set('SmileSad', smileFrown);
  // Tongue: out from MediaPipe and the tongue detector; its direction from the detector.
  set('TongueOut', s('tongueOut'));
  set('TongueX', clamp(s('tongueRight') - s('tongueLeft'), -1, 1));
  set('TongueY', clamp(s('tongueUp') - s('tongueDown'), -1, 1));
}

export class VrchatOscLink {
  private enabled = false;
  private host = '';
  private port = 0;
  /** The Rust side accepted the last configuration. */
  private ready = false;
  private state: VrchatOscState = 'off';
  private error = '';
  /** The VRChat avatar the values are laid out for (its OSC config on this PC), when known, and whether it has face tracking parameters. */
  private avatar = '';
  private faceTracking = true;
  private inFlight = false;
  private lastSent = -Infinity;
  private lastRefresh = -Infinity;
  private hadFace = false;
  private readonly sources = new Float32Array(FACE_SOURCES.length);
  private readonly extras: FaceSourceExtras = { blinkLeft: 0, blinkRight: 0, microphone: 0 };
  /** Last value sent, by name. */
  private readonly sent = new Map<string, number>();
  private readonly onState: (state: VrchatOscState, error: string, avatar: VrchatAvatar) => void;

  constructor(onState: (state: VrchatOscState, error: string, avatar: VrchatAvatar) => void) { this.onState = onState; }

  get current(): VrchatOscState { return this.state; }
  /** The sender's message while the state is 'error'. */
  get lastError(): string { return this.error; }
  /** The VRChat avatar being driven ('' name when unknown). */
  get avatarInfo(): VrchatAvatar { return { name: this.avatar, faceTracking: this.faceTracking }; }

  /** Applies the settings; does nothing when they did not change. */
  configure(enabled: boolean, host: string, port: number): void {
    host = host.trim() || VRCHAT_OSC_DEFAULT_HOST;
    if (enabled === this.enabled && host === this.host && port === this.port) return;
    this.enabled = enabled;
    this.host = host;
    this.port = port;
    this.ready = false;
    this.sent.clear();
    this.hadFace = false;
    invoke('vrchat_osc_configure', { enabled, host, port }).then(() => {
      // A later configure() superseded this one.
      if (enabled !== this.enabled || host !== this.host || port !== this.port) return;
      this.ready = enabled;
      this.setState(enabled ? 'waiting' : 'off');
    }, (error: unknown) => {
      if (enabled !== this.enabled || host !== this.host || port !== this.port) return;
      this.setState('error', String(error));
    });
  }

  /**
   * One frame of tracking: the avatar-side ARKit blendshapes (empty without
   * a face), the neutral face to take off, and the tracker's blinks and gaze.
   * Without a face the neutral pose is sent once, then nothing.
   */
  send(blendshapes: Readonly<Record<string, number>>, neutral: Readonly<Record<string, number>>, tracking: TrackingData, faceFound: boolean, now: number, micLevel = 0, gazeGain = 1): void {
    if (!this.ready || this.inFlight) return;
    if (!faceFound && !this.hadFace) {
      if (this.state === 'sending') this.setState('waiting');
      return;
    }
    if (now - this.lastSent < SEND_INTERVAL_MS) return;
    this.lastSent = now;
    const refresh = now - this.lastRefresh > REFRESH_MS;
    if (refresh) this.lastRefresh = now;
    this.extras.blinkLeft = faceFound ? tracking.blinkLeft : 0;
    this.extras.blinkRight = faceFound ? tracking.blinkRight : 0;
    this.extras.microphone = micLevel;
    computeFaceSources(faceFound ? blendshapes : {}, neutral, this.extras, this.sources);
    const sources = this.sources;
    const eyes: EyeInput = {
      blinkLeft: this.extras.blinkLeft,
      blinkRight: this.extras.blinkRight,
      x: faceFound ? clamp(tracking.eyeLookX * gazeGain, -1, 1) : 0,
      y: faceFound ? clamp(tracking.eyeLookY * gazeGain, -1, 1) : 0
    };
    const batch: Array<[string, number]> = [];
    fillParameters((name) => sources[SOURCE_INDEX.get(name)!], eyes, (name, value) => {
      const rounded = Math.round(value * 1000) / 1000;
      const previous = this.sent.get(name);
      // Exact zeros and ones still go out, so a closed mouth or a full blink is never left a hair off.
      if (!refresh && previous !== undefined && Math.abs(previous - rounded) < EPSILON && !(previous !== rounded && (rounded === 0 || Math.abs(rounded) === 1))) return;
      this.sent.set(name, rounded);
      batch.push([name, rounded]);
    });
    this.hadFace = faceFound;
    if (faceFound) this.setState('sending');
    else this.setState('waiting');
    if (!batch.length) return;
    this.inFlight = true;
    invoke<VrchatAvatar | null>('vrchat_osc_send', { values: batch }).then((avatar) => {
      const name = avatar?.name ?? '';
      const faceTracking = avatar?.faceTracking ?? true;
      if (name === this.avatar && faceTracking === this.faceTracking) return;
      // Another avatar: everything goes out again, laid out for it.
      this.avatar = name;
      this.faceTracking = faceTracking;
      this.sent.clear();
      this.onState(this.state, this.error, this.avatarInfo);
    }, (error: unknown) => this.setState('error', String(error))).finally(() => { this.inFlight = false; });
  }

  private setState(state: VrchatOscState, error = ''): void {
    if (state === this.state && error === this.error) return;
    this.state = state;
    this.error = error;
    this.onState(state, error, this.avatarInfo);
  }
}
