/**
 * Perfect Sync: drives an avatar's own face-tracking shape keys straight from
 * the tracked blendshapes, instead of through the handful of VRM expressions.
 *
 * Three naming conventions are recognised on any mesh of the avatar:
 *  - ARKit's 52 blendshapes (eyeBlinkLeft, jawOpen, cheekPuff, tongueOut…),
 *    which "Perfect Sync" VRoid models (e.g. HinzkaPerfectSync) ship, also
 *    with prefixes ("blendShape.cheekPuff") or _L/_R suffixes;
 *  - HTC SRanipal (Eye_Left_Blink, Jaw_Open, Cheek_Puff_Left, Tongue_LongStep1…),
 *    common on VRChat avatars made for face tracking;
 *  - VRCFaceTracking Unified Expressions v2 (EyeClosedLeft, CheekPuffLeft,
 *    MouthCornerPullLeft, TongueOut…), base and blended shapes.
 *
 * Every shape name maps to a small weighted sum of "sources": MediaPipe's 52
 * ARKit-style scores plus derived signals (cheek puff split by side, tongue
 * steps and directions from the tongue detector). Shapes the tracker cannot
 * see (pupil dilation, cheek suck, tongue roll…) are recognised but not driven.
 *
 * How it composes with three-vrm: VRMExpressionManager.update() zeroes every
 * morph target an expression binds and then adds the expression weights. The
 * driver runs right after it (after vrm.update) and writes its value on top:
 * added (and clamped) for a morph some expression also binds, so a hotkey or
 * Studio expression using the same shape still shows; set outright for a
 * morph no expression binds, since nothing else resets those. Nothing is
 * registered on the expression manager, so the expression lists stay as they
 * were and nothing fights over the same influence.
 */
import type * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';
import { listMorphMeshes } from './custom-expressions';
import type { MappingSignal } from './expression-mapping';

/** MediaPipe's (ARKit's) 52 blendshapes, in its order. */
export const ARKIT_BLENDSHAPES = [
  'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
  'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight',
  'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft', 'eyeLookDownRight', 'eyeLookInLeft', 'eyeLookInRight',
  'eyeLookOutLeft', 'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight', 'eyeWideLeft', 'eyeWideRight',
  'jawForward', 'jawLeft', 'jawOpen', 'jawRight',
  'mouthClose', 'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight', 'mouthFunnel', 'mouthLeft',
  'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthPressLeft', 'mouthPressRight', 'mouthPucker', 'mouthRight',
  'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper', 'mouthSmileLeft', 'mouthSmileRight',
  'mouthStretchLeft', 'mouthStretchRight', 'mouthUpperUpLeft', 'mouthUpperUpRight',
  'noseSneerLeft', 'noseSneerRight', 'tongueOut'
] as const;

/** Signals derived from the blendshapes and the tongue detector. */
const DERIVED_SOURCES = [
  'cheekPuffLeft', 'cheekPuffRight', 'tongueStep1', 'tongueStep2',
  'tongueUp', 'tongueDown', 'tongueLeft', 'tongueRight',
  'tongueUpLeft', 'tongueUpRight', 'tongueDownLeft', 'tongueDownRight'
] as const;

export type FaceSource = typeof ARKIT_BLENDSHAPES[number] | typeof DERIVED_SOURCES[number];
export const FACE_SOURCES: readonly FaceSource[] = [...ARKIT_BLENDSHAPES, ...DERIVED_SOURCES];
const SOURCE_INDEX = new Map<FaceSource, number>(FACE_SOURCES.map((name, index) => [name, index]));
const S = (name: FaceSource): number => SOURCE_INDEX.get(name)!;

export type Convention = 'arkit' | 'unified' | 'sranipal';
export const CONVENTIONS: readonly Convention[] = ['arkit', 'unified', 'sranipal'];
const ARKIT = 1;
const UNIFIED = 2;
const SRANIPAL = 4;
const CONVENTION_BIT: Record<Convention, number> = { arkit: ARKIT, unified: UNIFIED, sranipal: SRANIPAL };

/**
 * What part of the face a shape moves. Perfect Sync mode turns off the
 * expression mapping for the parts it drives; Hybrid drives only the parts
 * VRM presets have no expression for.
 */
export type ShapeGroup = 'blink' | 'look' | 'brows' | 'nose' | 'cheeks' | 'jaw' | 'jawSide' | 'mouth' | 'mouthSide' | 'tongue';
const HYBRID_GROUPS: ReadonlySet<ShapeGroup> = new Set(['brows', 'nose', 'cheeks', 'jawSide', 'mouthSide', 'tongue']);

/** One recognised shape name: what drives it and which conventions use the name. */
export interface ConventionEntry {
  /** The name as the convention spells it. */
  name: string;
  conventions: number;
  /** Weighted sources, summed then clamped. Empty: recognised but not trackable from a webcam. */
  terms: ReadonlyArray<readonly [number, number]>;
  group: ShapeGroup;
  /** Combined shapes are skipped when the avatar has these more detailed ones (lookup keys), which would move the same geometry. */
  unless?: readonly string[];
}

type Terms = ReadonlyArray<readonly [FaceSource, number]>;
const table = new Map<string, ConventionEntry>();
const sranipalTable = new Map<string, ConventionEntry>();

function define(target: Map<string, ConventionEntry>, conventions: number, name: string, terms: Terms, group: ShapeGroup, unless?: readonly string[]): void {
  const key = name.toLowerCase();
  const existing = target.get(key);
  // ARKit and Unified Expressions share many names with the same meaning.
  if (existing) {
    existing.conventions |= conventions;
    if (unless && !existing.unless) existing.unless = unless.map((entry) => entry.toLowerCase());
    return;
  }
  target.set(key, { name, conventions, terms: terms.map(([source, weight]) => [S(source), weight] as const), group, unless: unless?.map((entry) => entry.toLowerCase()) });
}

function arkitGroup(name: string): ShapeGroup {
  if (/^eye(Blink|Squint|Wide)/.test(name)) return 'blink';
  if (name.startsWith('eyeLook')) return 'look';
  if (name.startsWith('brow')) return 'brows';
  if (name.startsWith('nose')) return 'nose';
  if (name.startsWith('cheek')) return 'cheeks';
  if (name === 'jawOpen' || name === 'mouthClose') return 'jaw';
  if (name.startsWith('jaw')) return 'jawSide';
  if (name === 'mouthLeft' || name === 'mouthRight' || name === 'mouthPucker') return 'mouthSide';
  if (name.startsWith('tongue')) return 'tongue';
  return 'mouth';
}

// ARKit: every blendshape drives the shape of the same name.
for (const name of ARKIT_BLENDSHAPES) define(table, ARKIT, name, [[name, 1]], arkitGroup(name));

// VRCFaceTracking Unified Expressions v2 (docs.vrcft.io, "Unified Blendshapes").
{
  const u = (name: string, terms: Terms, group: ShapeGroup, unless?: readonly string[]) => define(table, UNIFIED, name, terms, group, unless);
  const both = (base: string, terms: (side: 'Left' | 'Right') => Terms, group: ShapeGroup) => {
    u(`${base}Left`, terms('Left'), group);
    u(`${base}Right`, terms('Right'), group);
  };
  const pair = (left: FaceSource, right: FaceSource): Terms => [[left, 0.5], [right, 0.5]];
  // Base shapes. Gaze and lids.
  for (const direction of ['Out', 'In', 'Up', 'Down'] as const) both(`EyeLook${direction}`, (side) => [[`eyeLook${direction}${side}`, 1]], 'look');
  both('EyeClosed', (side) => [[`eyeBlink${side}`, 1]], 'blink');
  both('EyeSquint', (side) => [[`eyeSquint${side}`, 1]], 'blink');
  both('EyeWide', (side) => [[`eyeWide${side}`, 1]], 'blink');
  for (const shape of ['EyeDilation', 'EyeConstrict']) both(shape, () => [], 'blink');
  // Brows: MediaPipe has one inner-brow raise for both sides.
  both('BrowPinch', (side) => [[`browDown${side}`, 0.6]], 'brows');
  both('BrowLowerer', (side) => [[`browDown${side}`, 1]], 'brows');
  both('BrowInnerUp', () => [['browInnerUp', 1]], 'brows');
  both('BrowOuterUp', (side) => [[`browOuterUp${side}`, 1]], 'brows');
  both('NoseSneer', (side) => [[`noseSneer${side}`, 1]], 'nose');
  for (const shape of ['NasalDilation', 'NasalConstrict']) both(shape, () => [], 'nose');
  both('CheekSquint', (side) => [[`cheekSquint${side}`, 1]], 'cheeks');
  both('CheekPuff', (side) => [[`cheekPuff${side}`, 1]], 'cheeks');
  both('CheekSuck', () => [], 'cheeks');
  u('JawOpen', [['jawOpen', 1]], 'jaw');
  u('MouthClosed', [['mouthClose', 1]], 'jaw');
  u('JawRight', [['jawRight', 1]], 'jawSide');
  u('JawLeft', [['jawLeft', 1]], 'jawSide');
  u('JawForward', [['jawForward', 1]], 'jawSide');
  for (const shape of ['JawBackward', 'JawClench', 'JawMandibleRaise']) u(shape, [], 'jawSide');
  both('LipSuckUpper', () => [['mouthRollUpper', 1]], 'mouth');
  both('LipSuckLower', () => [['mouthRollLower', 1]], 'mouth');
  both('LipSuckCorner', () => [], 'mouth');
  both('LipFunnelUpper', () => [['mouthFunnel', 1]], 'mouth');
  both('LipFunnelLower', () => [['mouthFunnel', 1]], 'mouth');
  both('LipPuckerUpper', () => [['mouthPucker', 1]], 'mouthSide');
  both('LipPuckerLower', () => [['mouthPucker', 1]], 'mouthSide');
  both('MouthUpperUp', (side) => [[`mouthUpperUp${side}`, 1]], 'mouth');
  both('MouthLowerDown', (side) => [[`mouthLowerDown${side}`, 1]], 'mouth');
  both('MouthUpperDeepen', () => [], 'mouth');
  both('MouthUpper', (side) => [[`mouth${side}`, 1]], 'mouthSide');
  both('MouthLower', (side) => [[`mouth${side}`, 1]], 'mouthSide');
  both('MouthCornerPull', (side) => [[`mouthSmile${side}`, 1]], 'mouth');
  both('MouthCornerSlant', (side) => [[`mouthSmile${side}`, 0.6]], 'mouth');
  both('MouthFrown', (side) => [[`mouthFrown${side}`, 1]], 'mouth');
  both('MouthStretch', (side) => [[`mouthStretch${side}`, 1]], 'mouth');
  both('MouthDimple', (side) => [[`mouthDimple${side}`, 1]], 'mouth');
  u('MouthRaiserUpper', [['mouthShrugUpper', 1]], 'mouth');
  u('MouthRaiserLower', [['mouthShrugLower', 1]], 'mouth');
  both('MouthPress', (side) => [[`mouthPress${side}`, 1]], 'mouth');
  both('MouthTightener', (side) => [[`mouthPress${side}`, 0.5]], 'mouth');
  u('TongueOut', [['tongueOut', 1]], 'tongue');
  u('TongueUp', [['tongueUp', 1]], 'tongue');
  u('TongueDown', [['tongueDown', 1]], 'tongue');
  u('TongueRight', [['tongueRight', 1]], 'tongue');
  u('TongueLeft', [['tongueLeft', 1]], 'tongue');
  for (const shape of ['TongueRoll', 'TongueBendDown', 'TongueCurlUp', 'TongueSquish', 'TongueFlat', 'TongueTwistRight', 'TongueTwistLeft']) u(shape, [], 'tongue');
  // Blended shapes: only when the avatar lacks the base shapes they combine.
  const blended = (name: string, terms: Terms, group: ShapeGroup, parts: readonly string[]) => u(name, terms, group, parts);
  blended('EyeClosed', pair('eyeBlinkLeft', 'eyeBlinkRight'), 'blink', ['EyeClosedLeft', 'EyeClosedRight']);
  blended('EyeWide', pair('eyeWideLeft', 'eyeWideRight'), 'blink', ['EyeWideLeft', 'EyeWideRight']);
  blended('EyeSquint', pair('eyeSquintLeft', 'eyeSquintRight'), 'blink', ['EyeSquintLeft', 'EyeSquintRight']);
  blended('BrowDownLeft', [['browDownLeft', 1]], 'brows', ['BrowLowererLeft']);
  blended('BrowDownRight', [['browDownRight', 1]], 'brows', ['BrowLowererRight']);
  blended('BrowDown', pair('browDownLeft', 'browDownRight'), 'brows', ['BrowLowererLeft', 'BrowLowererRight', 'BrowDownLeft', 'BrowDownRight']);
  blended('BrowInnerUp', [['browInnerUp', 1]], 'brows', ['BrowInnerUpLeft', 'BrowInnerUpRight']);
  blended('BrowUpLeft', [['browOuterUpLeft', 0.6], ['browInnerUp', 0.4]], 'brows', ['BrowOuterUpLeft']);
  blended('BrowUpRight', [['browOuterUpRight', 0.6], ['browInnerUp', 0.4]], 'brows', ['BrowOuterUpRight']);
  blended('BrowUp', [['browOuterUpLeft', 0.3], ['browOuterUpRight', 0.3], ['browInnerUp', 0.4]], 'brows', ['BrowOuterUpLeft', 'BrowOuterUpRight', 'BrowUpLeft', 'BrowUpRight']);
  blended('NoseSneer', pair('noseSneerLeft', 'noseSneerRight'), 'nose', ['NoseSneerLeft', 'NoseSneerRight']);
  blended('CheekPuff', [['cheekPuff', 1]], 'cheeks', ['CheekPuffLeft', 'CheekPuffRight']);
  blended('CheekSquint', pair('cheekSquintLeft', 'cheekSquintRight'), 'cheeks', ['CheekSquintLeft', 'CheekSquintRight']);
  blended('LipSuckUpper', [['mouthRollUpper', 1]], 'mouth', ['LipSuckUpperLeft', 'LipSuckUpperRight']);
  blended('LipSuckLower', [['mouthRollLower', 1]], 'mouth', ['LipSuckLowerLeft', 'LipSuckLowerRight']);
  blended('LipSuck', [['mouthRollUpper', 0.5], ['mouthRollLower', 0.5]], 'mouth', ['LipSuckUpper', 'LipSuckLower', 'LipSuckUpperLeft', 'LipSuckLowerLeft']);
  blended('LipFunnelUpper', [['mouthFunnel', 1]], 'mouth', ['LipFunnelUpperLeft', 'LipFunnelUpperRight']);
  blended('LipFunnelLower', [['mouthFunnel', 1]], 'mouth', ['LipFunnelLowerLeft', 'LipFunnelLowerRight']);
  blended('LipFunnel', [['mouthFunnel', 1]], 'mouth', ['LipFunnelUpper', 'LipFunnelLower', 'LipFunnelUpperLeft', 'LipFunnelLowerLeft']);
  blended('LipPuckerUpper', [['mouthPucker', 1]], 'mouthSide', ['LipPuckerUpperLeft', 'LipPuckerUpperRight']);
  blended('LipPuckerLower', [['mouthPucker', 1]], 'mouthSide', ['LipPuckerLowerLeft', 'LipPuckerLowerRight']);
  blended('LipPucker', [['mouthPucker', 1]], 'mouthSide', ['LipPuckerUpper', 'LipPuckerLower', 'LipPuckerUpperLeft', 'LipPuckerLowerLeft']);
  blended('MouthUpperUp', pair('mouthUpperUpLeft', 'mouthUpperUpRight'), 'mouth', ['MouthUpperUpLeft', 'MouthUpperUpRight']);
  blended('MouthLowerDown', pair('mouthLowerDownLeft', 'mouthLowerDownRight'), 'mouth', ['MouthLowerDownLeft', 'MouthLowerDownRight']);
  blended('MouthOpen', [['mouthUpperUpLeft', 0.25], ['mouthUpperUpRight', 0.25], ['mouthLowerDownLeft', 0.25], ['mouthLowerDownRight', 0.25]], 'mouth', ['MouthUpperUpLeft', 'MouthLowerDownLeft', 'MouthUpperUp', 'MouthLowerDown']);
  blended('MouthRight', [['mouthRight', 1]], 'mouthSide', ['MouthUpperRight', 'MouthLowerRight']);
  blended('MouthLeft', [['mouthLeft', 1]], 'mouthSide', ['MouthUpperLeft', 'MouthLowerLeft']);
  blended('MouthSmileRight', [['mouthSmileRight', 1]], 'mouth', ['MouthCornerPullRight']);
  blended('MouthSmileLeft', [['mouthSmileLeft', 1]], 'mouth', ['MouthCornerPullLeft']);
  blended('MouthSmile', pair('mouthSmileLeft', 'mouthSmileRight'), 'mouth', ['MouthCornerPullLeft', 'MouthCornerPullRight', 'MouthSmileLeft', 'MouthSmileRight']);
  blended('MouthSadRight', [['mouthFrownRight', 1]], 'mouth', ['MouthFrownRight']);
  blended('MouthSadLeft', [['mouthFrownLeft', 1]], 'mouth', ['MouthFrownLeft']);
  blended('MouthSad', pair('mouthFrownLeft', 'mouthFrownRight'), 'mouth', ['MouthFrownLeft', 'MouthFrownRight', 'MouthSadLeft', 'MouthSadRight']);
  blended('MouthStretch', pair('mouthStretchLeft', 'mouthStretchRight'), 'mouth', ['MouthStretchLeft', 'MouthStretchRight']);
  blended('MouthDimple', pair('mouthDimpleLeft', 'mouthDimpleRight'), 'mouth', ['MouthDimpleLeft', 'MouthDimpleRight']);
  blended('MouthTightener', pair('mouthPressLeft', 'mouthPressRight'), 'mouth', ['MouthTightenerLeft', 'MouthTightenerRight']);
  blended('MouthPress', pair('mouthPressLeft', 'mouthPressRight'), 'mouth', ['MouthPressLeft', 'MouthPressRight']);
}

// HTC SRanipal (VIVE facial tracker and eye tracking SDK), as VRChat avatars name them.
{
  const s = (name: string, terms: Terms, group: ShapeGroup, unless?: readonly string[]) => define(sranipalTable, SRANIPAL, name, terms, group, unless);
  for (const side of ['Left', 'Right'] as const) {
    const other = side === 'Left' ? 'Right' : 'Left';
    s(`Eye_${side}_Blink`, [[`eyeBlink${side}`, 1]], 'blink');
    s(`Eye_${side}_Squeeze`, [[`eyeSquint${side}`, 1]], 'blink');
    s(`Eye_${side}_Wide`, [[`eyeWide${side}`, 1]], 'blink');
    s(`Eye_${side}_Up`, [[`eyeLookUp${side}`, 1]], 'look');
    s(`Eye_${side}_Down`, [[`eyeLookDown${side}`, 1]], 'look');
    // An eye looking towards its own side looks outwards.
    s(`Eye_${side}_${side}`, [[`eyeLookOut${side}`, 1]], 'look');
    s(`Eye_${side}_${other}`, [[`eyeLookIn${side}`, 1]], 'look');
    s(`Eye_${side}_Dilation`, [], 'blink');
    s(`Eye_${side}_Constrict`, [], 'blink');
    s(`Eye_${side}_Frown`, [], 'blink');
    s(`Jaw_${side}`, [[`jaw${side}`, 1]], 'jawSide');
    s(`Mouth_${side}`, [[`mouth${side}`, 1]], 'mouthSide', [`Mouth_Upper_${side}`, `Mouth_Lower_${side}`]);
    s(`Mouth_Upper_${side}`, [[`mouth${side}`, 1]], 'mouthSide');
    s(`Mouth_Lower_${side}`, [[`mouth${side}`, 1]], 'mouthSide');
    s(`Mouth_Smile_${side}`, [[`mouthSmile${side}`, 1]], 'mouth');
    s(`Mouth_Sad_${side}`, [[`mouthFrown${side}`, 1]], 'mouth');
    s(`Cheek_Puff_${side}`, [[`cheekPuff${side}`, 1]], 'cheeks');
    s(`Cheek_Suck_${side}`, [], 'cheeks');
    s(`Mouth_Upper_Up${side}`, [[`mouthUpperUp${side}`, 1]], 'mouth');
    s(`Mouth_Lower_Down${side}`, [[`mouthLowerDown${side}`, 1]], 'mouth');
    s(`Brow_Inner_Up${side}`, [['browInnerUp', 1]], 'brows');
    s(`Brow_Outer_Up${side}`, [[`browOuterUp${side}`, 1]], 'brows');
    s(`Brow_Down_${side}`, [[`browDown${side}`, 1]], 'brows');
    s(`Tongue_${side}`, [[`tongue${side}`, 1]], 'tongue');
    s(`Tongue_Up${side}_Morph`, [[`tongueUp${side}`, 1]], 'tongue');
    s(`Tongue_Down${side}_Morph`, [[`tongueDown${side}`, 1]], 'tongue');
  }
  s('Jaw_Open', [['jawOpen', 1]], 'jaw');
  s('Jaw_Forward', [['jawForward', 1]], 'jawSide');
  // Mouth_Ape_Shape: jaw open with the lips held shut (ARKit mouthClose). "Aoe" is a common misspelling.
  s('Mouth_Ape_Shape', [['mouthClose', 1]], 'jaw');
  s('Mouth_Aoe_Shape', [['mouthClose', 1]], 'jaw');
  s('Mouth_Smile', [['mouthSmileLeft', 0.5], ['mouthSmileRight', 0.5]], 'mouth', ['Mouth_Smile_Left', 'Mouth_Smile_Right']);
  s('Mouth_Sad', [['mouthFrownLeft', 0.5], ['mouthFrownRight', 0.5]], 'mouth', ['Mouth_Sad_Left', 'Mouth_Sad_Right']);
  s('Cheek_Puff', [['cheekPuff', 1]], 'cheeks', ['Cheek_Puff_Left', 'Cheek_Puff_Right']);
  s('Cheek_Suck', [], 'cheeks', ['Cheek_Suck_Left', 'Cheek_Suck_Right']);
  s('Mouth_Pout', [['mouthPucker', 1]], 'mouthSide');
  s('Mouth_O_Shape', [['mouthFunnel', 1]], 'mouth');
  s('Mouth_Upper_Inside', [['mouthRollUpper', 1]], 'mouth');
  s('Mouth_Lower_Inside', [['mouthRollLower', 1]], 'mouth');
  s('Mouth_Lower_Overlay', [['mouthShrugLower', 0.6]], 'mouth');
  // The lips turning outwards; most of an "o" already comes from Mouth_O_Shape.
  s('Mouth_Upper_Overturn', [['mouthFunnel', 0.4]], 'mouth');
  s('Mouth_Lower_Overturn', [['mouthFunnel', 0.4]], 'mouth');
  s('Mouth_Upper_Up', [['mouthUpperUpLeft', 0.5], ['mouthUpperUpRight', 0.5]], 'mouth', ['Mouth_Upper_UpLeft', 'Mouth_Upper_UpRight']);
  s('Mouth_Lower_Down', [['mouthLowerDownLeft', 0.5], ['mouthLowerDownRight', 0.5]], 'mouth', ['Mouth_Lower_DownLeft', 'Mouth_Lower_DownRight']);
  s('Brow_Inner_Up', [['browInnerUp', 1]], 'brows', ['Brow_Inner_UpLeft', 'Brow_Inner_UpRight']);
  s('Tongue_LongStep1', [['tongueStep1', 1]], 'tongue');
  s('Tongue_LongStep2', [['tongueStep2', 1]], 'tongue');
  s('Tongue_Up', [['tongueUp', 1]], 'tongue');
  s('Tongue_Down', [['tongueDown', 1]], 'tongue');
  s('Tongue_Roll', [], 'tongue');
}

/**
 * The convention entry a shape-key name stands for, or undefined. Prefixes
 * such as "blendShape." or "ARKit_" and ARKit _L/_R suffixes are allowed.
 * Names with underscores are only ever SRanipal: "EYE_BLINK_LEFT" on an
 * avatar's own set is not ARKit's eyeBlinkLeft.
 */
export function lookupShape(name: string): ConventionEntry | undefined {
  const key = shapeKey(name);
  return key ? table.get(key) ?? sranipalTable.get(key) : undefined;
}

/** Normalized lookup key of a shape name (lower case), or '' when it cannot be one of ours. */
export function shapeKey(name: string): string {
  let base = name.trim();
  const dot = base.lastIndexOf('.');
  if (dot >= 0) base = base.slice(dot + 1);
  base = base.replace(/^(?:arkit|bs|blendshape\d*|ps|face)[_-]/i, '');
  const sided = /^([a-z][A-Za-z]+)_([LR])$/.exec(base);
  if (sided) base = `${sided[1]}${sided[2] === 'L' ? 'Left' : 'Right'}`;
  if (!base || base.length > 40) return '';
  if (base.includes('_')) return sranipalTable.has(base.toLowerCase()) ? base.toLowerCase() : '';
  return table.has(base.toLowerCase()) ? base.toLowerCase() : '';
}

/** A shape found on the avatar, with every primitive that carries it. */
export interface DetectedShape {
  /** Shape-key name as the avatar spells it (the settings key). */
  morph: string;
  entry: ConventionEntry;
  /** One (primitives, index) per mesh that has this name. */
  targets: Array<{ primitives: THREE.Mesh[]; index: number }>;
  /** Whether the tracker can drive it at all. */
  trackable: boolean;
}

export interface PerfectSyncDetection {
  /** The convention most of the avatar's shapes follow; undefined when none were found. */
  convention?: Convention;
  /** Recognised shape names per convention (one name counts for ARKit and Unified when both use it). */
  counts: Record<Convention, number>;
  /** Shapes of the main convention, in table order (unique names). */
  shapes: DetectedShape[];
  /** Face parts the trackable shapes move. */
  groups: ReadonlySet<ShapeGroup>;
}

export const EMPTY_DETECTION: PerfectSyncDetection = { counts: { arkit: 0, unified: 0, sranipal: 0 }, shapes: [], groups: new Set() };

/** Finds the face-tracking shape keys on every mesh of `vrm`. */
export function detectPerfectSync(vrm: VRM): PerfectSyncDetection {
  const found = new Map<string, { morph: string; entry: ConventionEntry; targets: DetectedShape['targets'] }>();
  for (const mesh of listMorphMeshes(vrm)) {
    mesh.morphs.forEach((morph, index) => {
      const key = shapeKey(morph);
      if (!key) return;
      const entry = table.get(key) ?? sranipalTable.get(key)!;
      const shape = found.get(key) ?? { morph, entry, targets: [] };
      shape.targets.push({ primitives: mesh.primitives, index });
      found.set(key, shape);
    });
  }
  return detectionFromShapes(found);
}

/** The detection for shapes already found by key (exported for tests). */
export function detectionFromShapes(found: ReadonlyMap<string, { morph: string; entry: ConventionEntry; targets: DetectedShape['targets'] }>): PerfectSyncDetection {
  const counts: Record<Convention, number> = { arkit: 0, unified: 0, sranipal: 0 };
  for (const { entry } of found.values()) for (const convention of CONVENTIONS) if (entry.conventions & CONVENTION_BIT[convention]) counts[convention]++;
  let convention: Convention | undefined;
  for (const candidate of CONVENTIONS) if (counts[candidate] > 0 && (!convention || counts[candidate] > counts[convention])) convention = candidate;
  if (!convention) return { counts, shapes: [], groups: new Set() };
  const bit = CONVENTION_BIT[convention];
  const shapes: DetectedShape[] = [];
  const groups = new Set<ShapeGroup>();
  const signals = new Set<number>();
  for (const [, shape] of found) {
    if (!(shape.entry.conventions & bit)) continue;
    // A combined shape next to its parts would move the same geometry twice.
    if (shape.entry.unless?.some((part) => found.has(part))) continue;
    const trackable = shape.entry.terms.length > 0;
    if (trackable) groups.add(shape.entry.group);
    for (const [signal] of shape.entry.terms) signals.add(signal);
    shapes.push({ ...shape, trackable });
  }
  // Shapes named after another convention that add something the main one lacks: an ARKit
  // avatar with per-side cheek puffs or tongue directions (ARKit only has cheekPuff and
  // tongueOut). Kept only when nothing above already reads the same signals.
  for (const [, shape] of found) {
    if (shape.entry.conventions & bit || !shape.entry.terms.length) continue;
    if (shape.entry.unless?.some((part) => found.has(part))) continue;
    if (shape.entry.terms.some(([signal]) => signals.has(signal))) continue;
    groups.add(shape.entry.group);
    for (const [signal] of shape.entry.terms) signals.add(signal);
    shapes.push({ ...shape, trackable: true });
  }
  return { convention, counts, shapes, groups };
}

export type FaceDriveMode = 'expressions' | 'perfectSync' | 'hybrid';
export const FACE_DRIVE_MODES: readonly FaceDriveMode[] = ['expressions', 'perfectSync', 'hybrid'];

export interface PerfectSyncShapeSettings {
  enabled: boolean;
  /** Gain after the threshold. */
  gain: number;
  /** Level below which the shape stays at rest. */
  threshold: number;
  /** Exponent on the result: below 1 brings small movements out, above 1 calms them. */
  curve: number;
}

/** Tongue detector tuning; levels are the detector's raw extension (mouth widths). */
export interface TongueCalibration {
  sensitivity: number;
  inLevel: number;
  outLevel: number;
  /**
   * 0-1: how much the lip shapes MediaPipe confuses with a tongue held out
   * (pucker, funnel, rolled / shrugged lips, mouthClose) are held back while
   * the tongue is out. See TongueLipGuard.
   */
  lipDamping: number;
}

/**
 * Cheek puff tuning. The levels are the cheek detector's raw width (cheek
 * width over the eye span) with the cheeks relaxed and puffed; 0 means not
 * captured yet (the detector learns the relaxed width on its own and assumes
 * a puff a few percent wider). See cheek-detector.ts.
 */
export interface CheekCalibration {
  sensitivity: number;
  relaxedLevel: number;
  puffedLevel: number;
}

export interface PerfectSyncSettings {
  mode: FaceDriveMode;
  /** 0-0.9: smoothing of the directly driven shapes. */
  smoothing: number;
  /** 0.5-2: overall strength; above 1 exaggerates shapes beyond what the model authored. */
  strength: number;
  /** Changes from the defaults, by shape-key name. */
  shapes: Record<string, PerfectSyncShapeSettings>;
  /** The avatar's face shapes were pointed out once; do not again. */
  suggestionDismissed: boolean;
  /**
   * Low light / glasses stabiliser: calms the jitter of the camera's scores and learns their
   * resting level, which dim light and lens glare raise. Only acts while one of those tracking
   * modes is on. See FaceSteadier.
   */
  steady: boolean;
  tongue: TongueCalibration;
  cheeks: CheekCalibration;
}

export function defaultTongueCalibration(): TongueCalibration { return { sensitivity: 1, inLevel: 0.08, outLevel: 0.46, lipDamping: 0.8 }; }
export function defaultCheekCalibration(): CheekCalibration { return { sensitivity: 1, relaxedLevel: 0, puffedLevel: 0 }; }

export function defaultPerfectSync(): PerfectSyncSettings {
  return { mode: 'expressions', smoothing: 0.35, strength: 1, shapes: {}, suggestionDismissed: false, steady: true, tongue: defaultTongueCalibration(), cheeks: defaultCheekCalibration() };
}

/**
 * Defaults by what drives a shape: MediaPipe's cheek scores are weak (cheekPuff is
 * fused with the cheek geometry, see cheek-detector.ts, but still boosted a little),
 * its side-to-side jaw and mouth small.
 */
export function defaultShapeSettings(entry: ConventionEntry): PerfectSyncShapeSettings {
  let gain = 1;
  let threshold = 0.03;
  for (const [source] of entry.terms) {
    const name = FACE_SOURCES[source];
    if (name.startsWith('cheekPuff')) { gain = 1.8; threshold = 0.05; }
    else if (name.startsWith('cheekSquint')) gain = Math.max(gain, 1.6);
    else if (name === 'jawLeft' || name === 'jawRight' || name === 'mouthLeft' || name === 'mouthRight') gain = Math.max(gain, 1.6);
    else if (name.startsWith('brow') || name.startsWith('eyeWide')) gain = Math.max(gain, 1.3);
    else if (name.startsWith('tongue')) threshold = 0;
    else if (name.startsWith('eyeBlink')) threshold = 0;
  }
  return { enabled: true, gain, threshold, curve: 1 };
}

export function normalizePerfectSync(value: unknown): PerfectSyncSettings {
  const defaults = defaultPerfectSync();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults;
  const stored = value as Partial<PerfectSyncSettings>;
  const shapes: Record<string, PerfectSyncShapeSettings> = {};
  if (stored.shapes && typeof stored.shapes === 'object' && !Array.isArray(stored.shapes)) {
    for (const [name, shape] of Object.entries(stored.shapes).slice(0, 400)) {
      if (!name || name.length > 80 || !shape || typeof shape !== 'object') continue;
      shapes[name] = {
        enabled: typeof shape.enabled === 'boolean' ? shape.enabled : true,
        gain: finite(shape.gain, 0, 4, 1),
        threshold: finite(shape.threshold, 0, 0.9, 0),
        curve: finite(shape.curve, 0.3, 3, 1)
      };
    }
  }
  const tongue = stored.tongue && typeof stored.tongue === 'object' ? stored.tongue : undefined;
  const tongueDefaults = defaults.tongue;
  const inLevel = finite(tongue?.inLevel, 0, 1, tongueDefaults.inLevel);
  const cheeks = stored.cheeks && typeof stored.cheeks === 'object' ? stored.cheeks : undefined;
  const relaxedLevel = finite(cheeks?.relaxedLevel, 0, 4, 0);
  const puffedLevel = finite(cheeks?.puffedLevel, 0, 4, 0);
  return {
    mode: FACE_DRIVE_MODES.includes(stored.mode as FaceDriveMode) ? stored.mode as FaceDriveMode : defaults.mode,
    smoothing: finite(stored.smoothing, 0, 0.9, defaults.smoothing),
    strength: finite(stored.strength, 0.5, 2, defaults.strength),
    shapes,
    suggestionDismissed: typeof stored.suggestionDismissed === 'boolean' ? stored.suggestionDismissed : false,
    // Added after version 36: on unless switched off.
    steady: stored.steady !== false,
    tongue: {
      sensitivity: finite(tongue?.sensitivity, 0.2, 4, tongueDefaults.sensitivity),
      inLevel,
      outLevel: Math.max(inLevel + 0.03, finite(tongue?.outLevel, 0, 2, tongueDefaults.outLevel)),
      lipDamping: finite(tongue?.lipDamping, 0, 1, tongueDefaults.lipDamping)
    },
    // Added after version 35: older settings get the defaults (nothing captured).
    cheeks: {
      sensitivity: finite(cheeks?.sensitivity, 0.2, 4, 1),
      relaxedLevel,
      puffedLevel: relaxedLevel > 0 && puffedLevel > relaxedLevel ? puffedLevel : 0
    }
  };
}

function finite(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/** Inputs of the driver besides the blendshapes; reused by the caller. */
export interface FaceSourceExtras {
  /** The tracker's blink (landmark geometry + blendshape, calibrated), steadier than the raw score. */
  blinkLeft: number;
  blinkRight: number;
  /** Microphone level: opens the jaw when it is louder than the camera mouth. */
  microphone: number;
  /** How hard the picture is to read: 0 normal, 1 low light or glasses mode, 2 both. */
  difficulty?: number;
}

/**
 * Fills `out` (one value per FACE_SOURCES entry) from the avatar-side
 * blendshapes, with the neutral face taken off. Allocation-free.
 */
export function computeFaceSources(blendshapes: Readonly<Record<string, number>>, neutral: Readonly<Record<string, number>>, extras: FaceSourceExtras | undefined, out: Float32Array, floor?: Float32Array): void {
  for (let index = 0; index < ARKIT_BLENDSHAPES.length; index++) {
    const name = ARKIT_BLENDSHAPES[index];
    const rest = Math.min(0.6, Math.max(neutral[name] ?? 0, floor ? floor[index] : 0));
    out[index] = clamp01(((blendshapes[name] ?? 0) - rest) / (1 - rest));
  }
  if (extras) {
    out[S('eyeBlinkLeft')] = clamp01(extras.blinkLeft);
    out[S('eyeBlinkRight')] = clamp01(extras.blinkRight);
    out[S('jawOpen')] = Math.max(out[S('jawOpen')], clamp01(extras.microphone) * 0.7);
  }
  // One cheek puffed pushes the lips towards the other side; split the single score by that.
  const puff = out[S('cheekPuff')];
  const bias = clampRange((out[S('mouthRight')] - out[S('mouthLeft')]) * 3, -1, 1);
  out[S('cheekPuffLeft')] = puff * clamp01(1 + bias);
  out[S('cheekPuffRight')] = puff * clamp01(1 - bias);
  // The tongue: the detector's values arrive as blendshapes (see FaceTracker).
  const tongue = out[S('tongueOut')];
  out[S('tongueStep1')] = clamp01(tongue * 2);
  out[S('tongueStep2')] = clamp01(tongue * 2 - 1);
  const direction = (name: string) => clamp01(blendshapes[name] ?? 0) * Math.min(1, tongue * 2);
  const up = direction('tongueUp');
  const down = direction('tongueDown');
  const left = direction('tongueLeft');
  const right = direction('tongueRight');
  out[S('tongueUp')] = up;
  out[S('tongueDown')] = down;
  out[S('tongueLeft')] = left;
  out[S('tongueRight')] = right;
  out[S('tongueUpLeft')] = Math.sqrt(up * left);
  out[S('tongueUpRight')] = Math.sqrt(up * right);
  out[S('tongueDownLeft')] = Math.sqrt(down * left);
  out[S('tongueDownRight')] = Math.sqrt(down * right);
}

/** Value of one entry from the sources, before its gain and threshold. */
export function entryLevel(entry: ConventionEntry, sources: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < entry.terms.length; index++) sum += sources[entry.terms[index][0]] * entry.terms[index][1];
  return clamp01(sum);
}

/** Threshold, gain, then curve. */
export function shapeResponse(level: number, shape: PerfectSyncShapeSettings): number {
  const threshold = Math.min(0.9, Math.max(0, shape.threshold));
  const value = clamp01((level - threshold) / (1 - threshold) * shape.gain);
  return shape.curve === 1 ? value : Math.pow(value, shape.curve);
}

/** Whether `mode` drives shapes of `group` at all. */
export function drivesGroup(mode: FaceDriveMode, group: ShapeGroup): boolean {
  return mode === 'perfectSync' || (mode === 'hybrid' && HYBRID_GROUPS.has(group));
}

/**
 * Mapping signals the expression mapping should leave alone while shapes of
 * the same face parts are driven directly, so the same geometry is not moved twice.
 */
export function suppressedSignals(mode: FaceDriveMode, groups: ReadonlySet<ShapeGroup>, into: Set<MappingSignal>): Set<MappingSignal> {
  into.clear();
  if (mode === 'expressions') return into;
  const driven = (group: ShapeGroup) => groups.has(group) && drivesGroup(mode, group);
  if (driven('cheeks')) for (const signal of ['cheekPuff', 'cheekSquintLeft', 'cheekSquintRight'] as const) into.add(signal);
  if (driven('tongue')) for (const signal of ['tongueOut', 'tongueLeft', 'tongueRight', 'tongueUp', 'tongueDown'] as const) into.add(signal);
  if (mode !== 'perfectSync') return into;
  if (driven('jaw') || driven('mouth')) for (const signal of ['mouthOpen', 'visemeAa', 'visemeIh', 'visemeOu', 'visemeEe', 'visemeOh'] as const) into.add(signal);
  if (driven('blink')) for (const signal of ['blinkLeft', 'blinkRight', 'squintLeft', 'squintRight'] as const) into.add(signal);
  if (driven('look')) for (const signal of ['lookUp', 'lookDown', 'lookLeft', 'lookRight'] as const) into.add(signal);
  // The face's own shapes already show the emotion the presets would add on top.
  if (driven('mouth') || driven('brows')) for (const signal of ['happy', 'angry', 'sad', 'surprised', 'relaxed'] as const) into.add(signal);
  return into;
}

/**
 * Low light and glasses: MediaPipe's scores jitter, and their resting level drifts up (dim light
 * reads a relaxed mouth as a pucker, lens glare a relaxed eye as a squint), so a face at rest
 * twitches and holds half expressions. Two corrections, both off in a normal picture:
 *
 *  - a learned resting level per score, a floor that follows the score down at once and up
 *    slowly, taken off like the calibrated neutral face (whichever is higher). It assumes the
 *    face is at rest for the first seconds it is seen, as the neutral calibration does;
 *  - a calm band: changes smaller than the band are followed slowly, larger ones at once, so
 *    jitter is held without delaying a real expression.
 *
 * Not for the scores with their own estimator or that are held on purpose: blinks (calibrated
 * by the tracker), the jaw, the gaze, the cheek puff and the tongue.
 */
export class FaceSteadier {
  /** Learned resting level of each ARKit score (by ARKIT_BLENDSHAPES index); 0 where not learned. */
  readonly floor = new Float32Array(ARKIT_BLENDSHAPES.length);
  private readonly calm = new Float32Array(FACE_SOURCES.length);
  private seen = 0;
  private calmed = false;

  reset(): void { this.floor.fill(0); this.calm.fill(0); this.seen = 0; this.calmed = false; }

  /** Before computeFaceSources: moves the resting levels with this frame's raw scores. */
  learn(blendshapes: Readonly<Record<string, number>>, difficulty: number, delta: number): void {
    if (difficulty <= 0) { if (this.seen) { this.floor.fill(0); this.seen = 0; } return; }
    this.seen += delta;
    // The first seconds learn quickly (the face is taken to be at rest), then the level creeps.
    const rise = 1 - Math.exp(-delta / (this.seen < STEADY_WARMUP ? 0.6 : STEADY_RISE));
    const fall = 1 - Math.exp(-delta / 0.35);
    for (let index = 0; index < ARKIT_BLENDSHAPES.length; index++) {
      if (!STEADY_FLOOR[index]) continue;
      const value = clamp01(blendshapes[ARKIT_BLENDSHAPES[index]] ?? 0);
      const floor = this.floor[index];
      this.floor[index] = Math.min(STEADY_MAX_FLOOR, floor + (value - floor) * (value < floor ? fall : rise));
    }
  }

  /** After computeFaceSources: holds the jitter of `sources` in place. */
  settle(sources: Float32Array, difficulty: number, delta: number): void {
    const band = difficulty >= 2 ? 0.11 : difficulty === 1 ? 0.075 : 0;
    if (band <= 0) { this.calmed = false; return; }
    if (!this.calmed) { this.calm.set(sources); this.calmed = true; return; }
    for (let index = 0; index < sources.length; index++) {
      if (!STEADY_CALM[index]) continue;
      const change = sources[index] - this.calm[index];
      const size = Math.abs(change);
      if (size >= band) this.calm[index] = sources[index];
      else this.calm[index] += change * Math.min(1, 1 - Math.exp(-delta / 0.14 * Math.max(0.2, size / band) ** 2));
      sources[index] = this.calm[index];
    }
  }
}

const STEADY_WARMUP = 3;
const STEADY_RISE = 60;
const STEADY_MAX_FLOOR = 0.45;
const steadyExcluded = (name: string) => name.startsWith('eyeBlink') || name.startsWith('eyeLook') || name.startsWith('jaw') || name.startsWith('cheekPuff') || name.startsWith('tongue');
const STEADY_FLOOR = Uint8Array.from(ARKIT_BLENDSHAPES, (name) => steadyExcluded(name) ? 0 : 1);
const STEADY_CALM = Uint8Array.from(FACE_SOURCES, (name) => name.startsWith('eyeBlink') || name.startsWith('tongue') ? 0 : 1);

interface DriveTarget { mesh: THREE.Mesh; index: number; shape: number; bound: boolean }

/**
 * Drives the detected shapes each frame. update() computes the values from
 * the tracking; write() puts them on the meshes after vrm.update().
 */
export class PerfectSyncDriver {
  detection: PerfectSyncDetection = EMPTY_DETECTION;
  /** Source values of the last update, by FACE_SOURCES index. */
  readonly sources = new Float32Array(FACE_SOURCES.length);
  /** Level (before gain) and output of each detected shape, by detection.shapes index. */
  levels = new Float32Array(0);
  outputs = new Float32Array(0);
  private vrm?: VRM;
  private targets: DriveTarget[] = [];
  private expressionCount = -1;
  /** Per detected shape: settings in effect, refreshed when the settings object changes. */
  private shapeSettings: PerfectSyncShapeSettings[] = [];
  private driven = new Uint8Array(0);
  private settingsSeen?: PerfectSyncSettings;
  private wrote = false;
  readonly steadier = new FaceSteadier();

  /** Finds the avatar's face-tracking shapes; undefined forgets the avatar. */
  attach(vrm: VRM | undefined): PerfectSyncDetection {
    this.release();
    this.vrm = vrm;
    this.detection = vrm ? detectPerfectSync(vrm) : EMPTY_DETECTION;
    const count = this.detection.shapes.length;
    this.levels = new Float32Array(count);
    this.outputs = new Float32Array(count);
    this.driven = new Uint8Array(count);
    this.targets = [];
    this.detection.shapes.forEach((shape, index) => {
      for (const target of shape.targets) for (const mesh of target.primitives) this.targets.push({ mesh, index: target.index, shape: index, bound: false });
    });
    this.expressionCount = -1;
    this.settingsSeen = undefined;
    this.steadier.reset();
    return this.detection;
  }

  /** The settings each detected shape uses now (defaults with the user's changes). */
  shapeSettingsFor(index: number): PerfectSyncShapeSettings { return this.shapeSettings[index] ?? defaultShapeSettings(this.detection.shapes[index].entry); }

  /**
   * Computes this frame's shape values. `active` is false while there is no
   * face (or tracking is paused), which eases every shape back to rest.
   */
  update(blendshapes: Readonly<Record<string, number>>, neutral: Readonly<Record<string, number>>, extras: FaceSourceExtras, settings: PerfectSyncSettings, active: boolean, delta: number): void {
    const shapes = this.detection.shapes;
    if (!shapes.length) return;
    if (settings !== this.settingsSeen) this.refreshSettings(settings);
    const difficulty = settings.steady && active ? extras.difficulty ?? 0 : 0;
    if (active) this.steadier.learn(blendshapes, difficulty, delta);
    computeFaceSources(blendshapes, neutral, extras, this.sources, difficulty > 0 ? this.steadier.floor : undefined);
    if (active) this.steadier.settle(this.sources, difficulty, delta);
    const alpha = 1 - Math.pow(Math.min(0.9, Math.max(0, settings.smoothing)), Math.max(0, delta) * 60);
    const strength = Math.min(MAX_STRENGTH, Math.max(0, settings.strength));
    for (let index = 0; index < shapes.length; index++) {
      const level = active ? entryLevel(shapes[index].entry, this.sources) : 0;
      this.levels[index] = level;
      // Strength above 1 pushes shapes past their authored extent, for models whose shapes are subtle.
      const wanted = active && this.driven[index] ? shapeResponse(level, this.shapeSettings[index]) * strength : 0;
      const current = this.outputs[index];
      const next = current + (wanted - current) * alpha;
      this.outputs[index] = next < 0.001 ? 0 : next;
    }
  }

  /** Writes the values on the meshes. Call after vrm.update() (which runs the expression manager). */
  write(): void {
    const vrm = this.vrm;
    if (!vrm || !this.targets.length) return;
    this.refreshBound(vrm);
    for (let index = 0; index < this.targets.length; index++) {
      const target = this.targets[index];
      const influences = target.mesh.morphTargetInfluences;
      if (!influences || target.index >= influences.length) continue;
      const value = this.outputs[target.shape];
      if (target.bound) { if (value > 0) influences[target.index] = Math.min(Math.max(1, value), influences[target.index] + value); }
      else influences[target.index] = value;
    }
    this.wrote = true;
  }

  /** Puts every shape the driver wrote back at rest (the mode was switched off or the avatar changes). */
  release(): void {
    this.outputs.fill(0);
    if (!this.wrote) return;
    for (const target of this.targets) {
      const influences = target.mesh.morphTargetInfluences;
      if (influences && !target.bound && target.index < influences.length) influences[target.index] = 0;
    }
    this.wrote = false;
  }

  get writing(): boolean { return this.wrote; }

  /** How many detected shapes the current mode and settings drive. */
  get drivenCount(): number {
    let count = 0;
    for (let index = 0; index < this.driven.length; index++) count += this.driven[index];
    return count;
  }

  private refreshSettings(settings: PerfectSyncSettings): void {
    this.settingsSeen = settings;
    this.shapeSettings = this.detection.shapes.map((shape) => settings.shapes[shape.morph] ?? defaultShapeSettings(shape.entry));
    this.detection.shapes.forEach((shape, index) => {
      this.driven[index] = shape.trackable && this.shapeSettings[index].enabled && drivesGroup(settings.mode, shape.entry.group) ? 1 : 0;
    });
  }

  /** Which targets an expression also binds (so three-vrm resets them every frame). */
  private refreshBound(vrm: VRM): void {
    const manager = vrm.expressionManager;
    const count = manager?.expressions.length ?? 0;
    if (count === this.expressionCount) return;
    this.expressionCount = count;
    const bound = new Set<string>();
    for (const expression of manager?.expressions ?? []) {
      for (const bind of expression.binds) {
        const morph = bind as unknown as { primitives?: THREE.Mesh[]; index?: number };
        if (!Array.isArray(morph.primitives) || typeof morph.index !== 'number') continue;
        for (const mesh of morph.primitives) bound.add(`${mesh.uuid}:${morph.index}`);
      }
    }
    for (const target of this.targets) {
      const wasBound = target.bound;
      target.bound = bound.has(`${target.mesh.uuid}:${target.index}`);
      // No longer reset by an expression: clear what was added on top.
      if (wasBound && !target.bound && target.mesh.morphTargetInfluences) target.mesh.morphTargetInfluences[target.index] = 0;
    }
  }
}

/**
 * Lip shapes MediaPipe reports for a tongue held out: the lip landmarks wrap
 * around the tongue and read as a pucker, a funnel, rolled or shrugged lips
 * or lips pressed shut over an open jaw (measured on CC footage: mouthPucker
 * 0.01 → 0.31 with the tongue out, 0.20 → 0.50 in dim light). jawOpen is not
 * among them: the jaw does open.
 */
export const TONGUE_CONFUSED_LIP_SHAPES = ['mouthPucker', 'mouthFunnel', 'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper', 'mouthClose', 'mouthPressLeft', 'mouthPressRight'] as const;

/**
 * Holds back the confused lip shapes (see TONGUE_CONFUSED_LIP_SHAPES) while
 * the tongue detector is confident the tongue is out, before the blendshapes
 * reach Perfect Sync and the expression mapping (visemes Ou / Oh), so the
 * avatar's lips do not deform around a tongue it shows anyway. Eases in over
 * about 70 ms and out over about 250 ms. Reuses one output record.
 */
export class TongueLipGuard {
  /** 0-1: how much the confused lip shapes are held back now. */
  level = 0;
  private readonly guarded: Record<string, number> = {};

  apply(blendshapes: Readonly<Record<string, number>>, damping: number, delta: number): Readonly<Record<string, number>> {
    const tongue = blendshapes.tongueOut ?? 0;
    // From about where the detector calls the tongue out (0.5 after its in/out calibration),
    // fully held back a little past it; the detector's onset check keeps flashes of red out.
    const target = clamp01(damping) * clamp01((tongue - 0.2) / 0.35);
    const time = target > this.level ? 0.07 : 0.25;
    this.level += (target - this.level) * (1 - Math.exp(-Math.max(0, delta) / time));
    if (this.level < 0.002 && target === 0) { this.level = 0; return blendshapes; }
    const guarded = this.guarded;
    for (const name in guarded) if (!(name in blendshapes)) delete guarded[name];
    Object.assign(guarded, blendshapes);
    const keep = 1 - this.level;
    for (const name of TONGUE_CONFUSED_LIP_SHAPES) if (name in guarded) guarded[name] *= keep;
    return guarded;
  }

  reset(): void { this.level = 0; }
}

/** Influences above 1 extrapolate the authored shape; past about 2 most meshes tear. */
const MAX_STRENGTH = 2;

function clamp01(value: number): number { return Math.min(1, Math.max(0, value)); }
function clampRange(value: number, min: number, max: number): number { return Math.min(max, Math.max(min, value)); }
