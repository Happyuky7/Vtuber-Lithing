/**
 * Automatic mapping from face tracking to avatar expressions.
 *
 * MediaPipe gives 52 ARKit-style blendshapes per frame. They are turned into a
 * small set of signals (visemes, winks, squints, gaze, emotions), each of which
 * drives one target expression through its own threshold and sensitivity. The
 * target is any expression the avatar has: a VRM preset, one of the VRM's own
 * custom expressions or one made in the Expression Studio.
 */

export type VisemeName = 'aa' | 'ih' | 'ou' | 'ee' | 'oh';
export const VISEMES: readonly VisemeName[] = ['aa', 'ih', 'ou', 'ee', 'oh'];

export type MappingSignal =
  | 'mouthOpen'
  | 'visemeAa' | 'visemeIh' | 'visemeOu' | 'visemeEe' | 'visemeOh'
  | 'blinkLeft' | 'blinkRight' | 'squintLeft' | 'squintRight'
  | 'lookUp' | 'lookDown' | 'lookLeft' | 'lookRight'
  | 'happy' | 'angry' | 'sad' | 'surprised' | 'relaxed'
  | 'cheekPuff' | 'cheekSquintLeft' | 'cheekSquintRight'
  | 'tongueOut' | 'tongueLeft' | 'tongueRight' | 'tongueUp' | 'tongueDown';

export const MAPPING_GROUPS: ReadonlyArray<{ id: 'mouth' | 'eyes' | 'emotions' | 'cheeksTongue'; signals: readonly MappingSignal[] }> = [
  { id: 'mouth', signals: ['mouthOpen', 'visemeAa', 'visemeIh', 'visemeOu', 'visemeEe', 'visemeOh'] },
  { id: 'eyes', signals: ['blinkLeft', 'blinkRight', 'squintLeft', 'squintRight', 'lookUp', 'lookDown', 'lookLeft', 'lookRight'] },
  { id: 'emotions', signals: ['happy', 'angry', 'sad', 'surprised', 'relaxed'] },
  { id: 'cheeksTongue', signals: ['cheekPuff', 'cheekSquintLeft', 'cheekSquintRight', 'tongueOut', 'tongueLeft', 'tongueRight', 'tongueUp', 'tongueDown'] }
];
export const MAPPING_SIGNALS: readonly MappingSignal[] = MAPPING_GROUPS.flatMap((group) => group.signals);

const visemeSignals: Record<VisemeName, MappingSignal> = { aa: 'visemeAa', ih: 'visemeIh', ou: 'visemeOu', ee: 'visemeEe', oh: 'visemeOh' };
const emotionSignals = ['happy', 'angry', 'sad', 'surprised', 'relaxed'] as const;
type Emotion = typeof emotionSignals[number];
/**
 * Cheeks and tongue: off with no target by default, since VRM has no preset
 * for them; point them at an Expression Studio expression made from the
 * avatar's own cheek or tongue shapes. The tongue signals come from the
 * tracker's tongue detector, which only runs while one of them is in use.
 */
export const CHEEK_TONGUE_SIGNALS = ['cheekPuff', 'cheekSquintLeft', 'cheekSquintRight', 'tongueOut', 'tongueLeft', 'tongueRight', 'tongueUp', 'tongueDown'] as const;
type CheekTongueSignal = typeof CHEEK_TONGUE_SIGNALS[number];
export const TONGUE_SIGNALS: readonly MappingSignal[] = ['tongueOut', 'tongueLeft', 'tongueRight', 'tongueUp', 'tongueDown'];

export interface MappingRule {
  enabled: boolean;
  /** Expression this signal drives; empty drives nothing. */
  target: string;
  /** Gain applied after the threshold. */
  sensitivity: number;
  /** Signal level below which the target stays at zero. */
  threshold: number;
}

export interface ExpressionMappingSettings {
  /** 'single' is the classic camera mouth → one expression (Aa); 'visemes' shapes the mouth into aa/ih/ou/ee/oh. */
  mouthMode: 'single' | 'visemes';
  /**
   * With visemes on, the microphone's loudness opens the shape the camera sees
   * instead of always Aa. The microphone itself is never gated by the camera
   * mouth toggle: it works whenever it is enabled.
   */
  micVisemes: boolean;
  /** Smile suppresses sad/angry, surprise suppresses angry, happy squint suppresses blinks. */
  conflicts: boolean;
  /** 0-0.95: how much the emotions and squints are smoothed. */
  smoothing: number;
  rules: Record<MappingSignal, MappingRule>;
  /** Resting blendshape scores captured with "neutral face"; subtracted before mapping. */
  neutral: Record<string, number>;
}

const rule = (enabled: boolean, target: string, sensitivity = 1, threshold = 0): MappingRule => ({ enabled, target, sensitivity, threshold });

export function defaultExpressionMapping(): ExpressionMappingSettings {
  return {
    mouthMode: 'visemes',
    micVisemes: true,
    conflicts: true,
    smoothing: 0.72,
    rules: {
      mouthOpen: rule(true, 'aa'),
      visemeAa: rule(true, 'aa'),
      visemeIh: rule(true, 'ih'),
      visemeOu: rule(true, 'ou'),
      visemeEe: rule(true, 'ee'),
      visemeOh: rule(true, 'oh'),
      blinkLeft: rule(true, 'blinkLeft'),
      blinkRight: rule(true, 'blinkRight'),
      // VRM has no squint preset; a squint narrows the eyes through the blink shapes.
      squintLeft: rule(false, 'blinkLeft', 0.6, 0.15),
      squintRight: rule(false, 'blinkRight', 0.6, 0.15),
      lookUp: rule(true, 'lookUp'),
      lookDown: rule(true, 'lookDown'),
      lookLeft: rule(true, 'lookLeft'),
      lookRight: rule(true, 'lookRight'),
      happy: rule(false, 'happy', 1.2, 0.18),
      angry: rule(false, 'angry', 1.3, 0.22),
      sad: rule(false, 'sad', 1.4, 0.2),
      surprised: rule(false, 'surprised', 1.3, 0.28),
      relaxed: rule(false, 'relaxed', 1.2, 0.3),
      // MediaPipe's cheek puff seldom passes 0.3 even with full cheeks; the tracker fuses it
      // with the cheek geometry (cheek-detector.ts), which reaches 1 at a calibrated puff.
      cheekPuff: rule(false, '', 1.8, 0.08),
      cheekSquintLeft: rule(false, '', 1.6, 0.1),
      cheekSquintRight: rule(false, '', 1.6, 0.1),
      tongueOut: rule(false, '', 1, 0.1),
      tongueLeft: rule(false, '', 1, 0.2),
      tongueRight: rule(false, '', 1, 0.2),
      tongueUp: rule(false, '', 1, 0.2),
      tongueDown: rule(false, '', 1, 0.2)
    },
    neutral: {}
  };
}

/** The pre-mapping checkboxes (settings version < 29). */
export interface LegacyExpressionTracking { mouth: boolean; blink: boolean; happy: boolean; angry: boolean; surprised: boolean; }

/**
 * Same behaviour as the old checkboxes: one camera mouth → Aa, blinks, and the
 * three emotions with no threshold, as they used to work.
 */
export function mappingFromLegacy(legacy: Partial<LegacyExpressionTracking> | undefined): ExpressionMappingSettings {
  const mapping = defaultExpressionMapping();
  mapping.mouthMode = 'single';
  mapping.micVisemes = false;
  mapping.conflicts = false;
  mapping.rules.mouthOpen.enabled = legacy?.mouth ?? true;
  mapping.rules.blinkLeft.enabled = mapping.rules.blinkRight.enabled = legacy?.blink ?? true;
  for (const emotion of ['happy', 'angry', 'surprised'] as const) {
    mapping.rules[emotion] = rule(legacy?.[emotion] ?? false, emotion, 1, 0);
  }
  return mapping;
}

/** Fills in and clamps a stored mapping, so an imported file cannot carry anything unexpected. */
export function normalizeExpressionMapping(value: unknown): ExpressionMappingSettings {
  const defaults = defaultExpressionMapping();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults;
  const stored = value as Partial<ExpressionMappingSettings>;
  const rules = {} as Record<MappingSignal, MappingRule>;
  for (const signal of MAPPING_SIGNALS) {
    const fallback = defaults.rules[signal];
    const candidate = (stored.rules as Partial<Record<MappingSignal, Partial<MappingRule>>> | undefined)?.[signal];
    rules[signal] = {
      enabled: typeof candidate?.enabled === 'boolean' ? candidate.enabled : fallback.enabled,
      target: typeof candidate?.target === 'string' ? candidate.target.slice(0, 80) : fallback.target,
      sensitivity: finite(candidate?.sensitivity, 0, 4, fallback.sensitivity),
      threshold: finite(candidate?.threshold, 0, 0.95, fallback.threshold)
    };
  }
  const neutral: Record<string, number> = {};
  if (stored.neutral && typeof stored.neutral === 'object') {
    for (const [name, score] of Object.entries(stored.neutral)) if (/^[A-Za-z_]{1,40}$/.test(name) && typeof score === 'number' && Number.isFinite(score)) neutral[name] = Math.min(0.6, Math.max(0, score));
  }
  return {
    mouthMode: stored.mouthMode === 'single' ? 'single' : stored.mouthMode === 'visemes' ? 'visemes' : defaults.mouthMode,
    micVisemes: typeof stored.micVisemes === 'boolean' ? stored.micVisemes : defaults.micVisemes,
    conflicts: typeof stored.conflicts === 'boolean' ? stored.conflicts : defaults.conflicts,
    smoothing: finite(stored.smoothing, 0, 0.95, defaults.smoothing),
    rules,
    neutral
  };
}

function finite(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export type Blendshapes = Readonly<Record<string, number>>;

/**
 * The expression a mapping target means on this avatar: the exact name, or
 * else one that differs only in case. VRM 0.x avatars often ship "Surprised"
 * as a custom expression where VRM 1.0 has the "surprised" preset.
 */
export function resolveExpressionName(names: readonly string[], target: string): string | undefined {
  if (names.includes(target)) return target;
  const lower = target.toLowerCase();
  return names.find((name) => name.toLowerCase() === lower);
}

/** Subtracts the resting value and rescales, so a resting face reads as zero and a full movement still reaches one. */
export function neutralize(blendshapes: Blendshapes, neutral: Readonly<Record<string, number>>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const name in blendshapes) {
    const rest = Math.min(0.6, neutral[name] ?? 0);
    result[name] = clamp01((blendshapes[name] - rest) / (1 - rest));
  }
  return result;
}

const pair = (b: Blendshapes, name: string) => ((b[`${name}Left`] ?? 0) + (b[`${name}Right`] ?? 0)) / 2;

/**
 * Mouth openness and shape from the mouth blendshapes. `shape` sums to one
 * (or is all zero when the mouth is closed) and says how the opening divides
 * between the five Japanese vowels VRM uses:
 *  aa あ open jaw, ih い spread lips with teeth nearly closed, ou う pursed,
 *  ee え spread lips with the jaw half open, oh お rounded and open.
 */
export function computeVisemes(b: Blendshapes): { open: number; shape: Record<VisemeName, number> } {
  const jaw = b.jawOpen ?? 0;
  const close = b.mouthClose ?? 0;
  const funnel = b.mouthFunnel ?? 0;
  const pucker = b.mouthPucker ?? 0;
  const stretch = pair(b, 'mouthStretch');
  const smile = pair(b, 'mouthSmile');
  const lipsApart = (pair(b, 'mouthUpperUp') + pair(b, 'mouthLowerDown')) / 2;
  // mouthClose rises when the lips are shut over an open jaw.
  const jawOpen = clamp01(jaw - close * 0.6);
  const round = clamp01(Math.max(funnel, pucker));
  const spread = clamp01(Math.max(stretch * 1.4, smile * 0.35) * (1 - round));
  const open = clamp01(Math.max(jawOpen, lipsApart * 0.9, pucker * 0.75, funnel * 0.8));
  const scores: Record<VisemeName, number> = {
    aa: jawOpen * (1 - round) * (1 - spread * 0.7),
    ih: spread * clamp01(1.1 - jawOpen * 2.2),
    ou: pucker * clamp01(1.2 - jawOpen * 1.6),
    ee: spread * clamp01(jawOpen * 2.4) * 0.9,
    oh: funnel * clamp01(0.25 + jawOpen * 1.5) * (1 - pucker * 0.4)
  };
  const total = VISEMES.reduce((sum, name) => sum + scores[name], 0);
  const shape = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  if (total > 0.02) for (const name of VISEMES) shape[name] = scores[name] / total;
  return { open, shape };
}

/** Raw emotion levels (0-1) from the (neutralized) blendshapes, before thresholds. */
export function computeEmotions(b: Blendshapes): Record<Emotion, number> {
  const smile = pair(b, 'mouthSmile');
  const cheek = pair(b, 'cheekSquint');
  const browDown = pair(b, 'browDown');
  const browOuterUp = pair(b, 'browOuterUp');
  const browInnerUp = b.browInnerUp ?? 0;
  const press = pair(b, 'mouthPress');
  const sneer = pair(b, 'noseSneer');
  const frown = pair(b, 'mouthFrown');
  const eyeWide = pair(b, 'eyeWide');
  const eyeSquint = pair(b, 'eyeSquint');
  const jaw = b.jawOpen ?? 0;
  return {
    happy: clamp01(smile + cheek * 0.5),
    angry: clamp01(browDown * 0.75 + press * 0.35 + sneer * 0.3),
    // Sad brows rise in the middle only; surprise raises the outer brows too.
    sad: clamp01(Math.max(0, browInnerUp - browOuterUp * 0.7) * 1.1 + frown * 1.1 - smile * 0.5),
    // An open mouth alone is talking, not surprise: it needs the brows or wide eyes.
    surprised: clamp01(browOuterUp * 0.45 + browInnerUp * 0.15 + eyeWide * 0.45 + jaw * 0.2),
    relaxed: clamp01((eyeSquint * 0.8 + Math.min(smile, 0.4) * 0.5) * (1 - jaw))
  };
}

/** Threshold, then gain: the target stays at zero until the signal passes the threshold. */
export function shapeSignal(value: number, mapping: Pick<MappingRule, 'threshold' | 'sensitivity'>): number {
  const threshold = Math.min(0.95, Math.max(0, mapping.threshold));
  return clamp01((value - threshold) / (1 - threshold) * mapping.sensitivity);
}

/** Emotions that contradict each other: a smile is not sad, surprise is not anger. Returns new levels. */
export function resolveEmotionConflicts(levels: Record<Emotion, number>): Record<Emotion, number> {
  const { happy, surprised } = levels;
  return {
    happy,
    surprised,
    sad: levels.sad * clamp01(1 - happy * 2) * (1 - surprised * 0.5),
    angry: levels.angry * (1 - happy * 0.8) * (1 - surprised * 0.7),
    relaxed: levels.relaxed * clamp01(1 - happy * 1.5)
  };
}

export interface MappingInput {
  /** Avatar-side blendshapes of the last face frame (empty without a face). */
  blendshapes: Blendshapes;
  /** Smoothed camera mouth of the classic path (TrackingData.mouthOpen). */
  cameraMouth: number;
  /** Microphone level, 0 when the microphone mouth is off. */
  microphone: number;
  blinkLeft: number;
  blinkRight: number;
  /** Gaze already scaled by the gaze intensity, ±0.55 horizontally and ±0.45 vertically. */
  gazeX: number;
  gazeY: number;
}

export interface MouthOptions { sensitivity: number; threshold: number; max: number; smoothing: number; }

/**
 * Turns tracking into expression weights every frame. Keeps the smoothing
 * state, the live meter levels and the neutral-face capture.
 */
export class ExpressionMapper {
  /** Level of each signal before its threshold (for the meters). */
  readonly signals = {} as Record<MappingSignal, number>;
  /** What each rule sends to its target after threshold, gain, conflicts and smoothing. */
  readonly outputs = {} as Record<MappingSignal, number>;
  private mouth = 0;
  private shape: Record<VisemeName, number> = { aa: 1, ih: 0, ou: 0, ee: 0, oh: 0 };
  private smoothedEmotion: Record<Emotion | 'squintLeft' | 'squintRight' | CheekTongueSignal, number> = {
    happy: 0, angry: 0, sad: 0, surprised: 0, relaxed: 0, squintLeft: 0, squintRight: 0,
    cheekPuff: 0, cheekSquintLeft: 0, cheekSquintRight: 0, tongueOut: 0, tongueLeft: 0, tongueRight: 0, tongueUp: 0, tongueDown: 0
  };
  private capture?: { remaining: number; samples: number; sum: Record<string, number>; done: (neutral: Record<string, number>) => void };
  /**
   * The face-derived values only change with a new face frame (the tracker replaces its
   * blendshapes object) or a new neutral face, so they are kept between render frames.
   */
  private derivedFrom?: { blendshapes: Blendshapes; neutral: Readonly<Record<string, number>> };
  private derived: { b: Record<string, number>; visemes: ReturnType<typeof computeVisemes>; emotions: Record<Emotion, number>; hasFace: boolean } = { b: {}, visemes: computeVisemes({}), emotions: computeEmotions({}), hasFace: false };
  /** Reused every frame for the returned weights. */
  private readonly weights = new Map<string, number>();

  constructor() {
    for (const signal of MAPPING_SIGNALS) { this.signals[signal] = 0; this.outputs[signal] = 0; }
  }

  reset(): void {
    this.mouth = 0;
    this.shape = { aa: 1, ih: 0, ou: 0, ee: 0, oh: 0 };
    for (const key in this.smoothedEmotion) this.smoothedEmotion[key as keyof typeof this.smoothedEmotion] = 0;
    for (const signal of MAPPING_SIGNALS) { this.signals[signal] = 0; this.outputs[signal] = 0; }
  }

  /**
   * Averages the next `frames` face frames as the resting face. Frames with no
   * face are skipped. `done` receives the averages (capped so a squint or a
   * smile held during the capture cannot disable a mapping).
   */
  captureNeutral(frames: number, done: (neutral: Record<string, number>) => void): void {
    this.capture = { remaining: frames, samples: 0, sum: {}, done };
  }

  get capturing(): boolean { return Boolean(this.capture); }

  /**
   * Expression name → weight for this frame. Several signals on one target
   * combine by maximum. Signals in `suppressed` are measured (meters, bone
   * look-at) but send nothing: Perfect Sync drives those face parts itself.
   */
  update(input: MappingInput, mapping: ExpressionMappingSettings, mouth: MouthOptions, delta: number, suppressed?: ReadonlySet<MappingSignal>): Map<string, number> {
    this.collectNeutral(input.blendshapes);
    const rules = mapping.rules;
    if (this.derivedFrom?.blendshapes !== input.blendshapes || this.derivedFrom.neutral !== mapping.neutral) {
      this.derivedFrom = { blendshapes: input.blendshapes, neutral: mapping.neutral };
      const neutralized = neutralize(input.blendshapes, mapping.neutral);
      let hasEntries = false;
      for (const _ in input.blendshapes) { hasEntries = true; break; }
      this.derived = { b: neutralized, visemes: computeVisemes(neutralized), emotions: hasEntries ? computeEmotions(neutralized) : NO_EMOTIONS, hasFace: hasEntries };
    }
    const { b, visemes, hasFace } = this.derived;
    const step = (alpha: number) => 1 - Math.pow(1 - alpha, Math.max(0, delta) * 60);

    // Mouth: the camera is gated by its own toggle, the microphone never is.
    const cameraOpen = !rules.mouthOpen.enabled ? 0
      : mapping.mouthMode === 'visemes' && hasFace ? visemes.open
      : clamp01((input.cameraMouth - Math.min(0.6, mapping.neutral.jawOpen ?? 0)) / (1 - Math.min(0.6, mapping.neutral.jawOpen ?? 0)));
    const open = Math.max(cameraOpen, input.microphone);
    this.mouth += (open - this.mouth) * step(mouth.smoothing);
    const level = Math.min(mouth.max, clamp01((this.mouth - mouth.threshold) / Math.max(0.01, 1 - mouth.threshold)) * mouth.sensitivity);
    this.signals.mouthOpen = open;
    const weights = this.weights;
    weights.clear();
    const put = (signal: MappingSignal, value: number) => {
      const target = rules[signal].target;
      this.outputs[signal] = value;
      if (!rules[signal].enabled || !target || value < 0.001 || suppressed?.has(signal)) return;
      weights.set(target, Math.max(weights.get(target) ?? 0, Math.min(1, value)));
    };
    if (mapping.mouthMode === 'single') {
      for (const name of VISEMES) { this.signals[visemeSignals[name]] = 0; this.outputs[visemeSignals[name]] = 0; }
      put('mouthOpen', level);
    } else {
      this.outputs.mouthOpen = level;
      // Shape from the camera when it sees one; the microphone alone (or with
      // micVisemes off) opens Aa as it always has.
      const micLeads = input.microphone > cameraOpen;
      const cameraShape = rules.mouthOpen.enabled && hasFace && VISEMES.some((name) => visemes.shape[name] > 0) && (!micLeads || mapping.micVisemes);
      const wanted = cameraShape ? visemes.shape : OPEN_SHAPE;
      const shapeAlpha = step(0.35);
      for (const name of VISEMES) {
        this.shape[name] += (wanted[name] - this.shape[name]) * shapeAlpha;
        const signal = visemeSignals[name];
        this.signals[signal] = this.shape[name];
        // A viseme rule's threshold is the share of the mouth it needs before it shows.
        const share = this.shape[name] < rules[signal].threshold ? 0 : this.shape[name];
        put(signal, Math.min(mouth.max, level * share * rules[signal].sensitivity));
      }
    }

    // Emotions, with optional conflict handling, then smoothing.
    const raw = this.derived.emotions;
    let shaped = {} as Record<Emotion, number>;
    for (const emotion of emotionSignals) {
      this.signals[emotion] = raw[emotion];
      shaped[emotion] = rules[emotion].enabled ? shapeSignal(raw[emotion], rules[emotion]) : 0;
    }
    if (mapping.conflicts) shaped = resolveEmotionConflicts(shaped);
    const emotionAlpha = step(1 - Math.min(0.95, mapping.smoothing));
    for (const emotion of emotionSignals) {
      this.smoothedEmotion[emotion] += (shaped[emotion] - this.smoothedEmotion[emotion]) * emotionAlpha;
      put(emotion, this.smoothedEmotion[emotion] < 0.002 ? 0 : this.smoothedEmotion[emotion]);
    }

    // Eyes. A happy squint closes most avatars' eyes already; blinking on top
    // of it makes the lids twitch.
    const happyHold = mapping.conflicts && rules.happy.enabled ? this.smoothedEmotion.happy : 0;
    const eyeScale = 1 - clamp01(happyHold * 1.2) * 0.85;
    for (const side of ['Left', 'Right'] as const) {
      const blink = side === 'Left' ? input.blinkLeft : input.blinkRight;
      const blinkSignal = `blink${side}` as const;
      this.signals[blinkSignal] = blink;
      put(blinkSignal, shapeSignal(blink, rules[blinkSignal]) * eyeScale);
      const squintSignal = `squint${side}` as const;
      const squint = hasFace ? b[`eyeSquint${side}`] ?? 0 : 0;
      this.signals[squintSignal] = squint;
      const squintTarget = rules[squintSignal].enabled ? shapeSignal(squint, rules[squintSignal]) * eyeScale : 0;
      this.smoothedEmotion[squintSignal] += (squintTarget - this.smoothedEmotion[squintSignal]) * emotionAlpha;
      put(squintSignal, this.smoothedEmotion[squintSignal]);
    }
    const look = (signal: MappingSignal, value: number) => {
      this.signals[signal] = value;
      put(signal, shapeSignal(value, rules[signal]));
    };
    look('lookLeft', clamp01(-input.gazeX));
    look('lookRight', clamp01(input.gazeX));
    look('lookUp', clamp01(input.gazeY));
    look('lookDown', clamp01(-input.gazeY));
    // Cheeks and tongue, smoothed like the emotions.
    for (const signal of CHEEK_TONGUE_SIGNALS) {
      const value = hasFace ? b[signal] ?? 0 : 0;
      this.signals[signal] = value;
      const wanted = rules[signal].enabled ? shapeSignal(value, rules[signal]) : 0;
      this.smoothedEmotion[signal] += (wanted - this.smoothedEmotion[signal]) * emotionAlpha;
      put(signal, this.smoothedEmotion[signal] < 0.002 ? 0 : this.smoothedEmotion[signal]);
    }
    return weights;
  }

  private collectNeutral(blendshapes: Blendshapes): void {
    const capture = this.capture;
    if (!capture) return;
    const names = Object.keys(blendshapes);
    if (names.length) {
      for (const name of names) capture.sum[name] = (capture.sum[name] ?? 0) + blendshapes[name];
      capture.samples++;
    }
    if (--capture.remaining > 0 && capture.samples < 90) return;
    this.capture = undefined;
    const neutral: Record<string, number> = {};
    if (capture.samples > 0) {
      for (const name in capture.sum) {
        const average = capture.sum[name] / capture.samples;
        // Blinks are calibrated by the tracker itself; tiny values are noise.
        if (average >= 0.02 && !name.startsWith('eyeBlink')) neutral[name] = Math.round(Math.min(0.6, average) * 1000) / 1000;
      }
    }
    capture.done(neutral);
  }
}

function clamp01(value: number): number { return Math.min(1, Math.max(0, value)); }
const OPEN_SHAPE: Readonly<Record<VisemeName, number>> = { aa: 1, ih: 0, ou: 0, ee: 0, oh: 0 };
const NO_EMOTIONS: Readonly<Record<Emotion, number>> = { happy: 0, angry: 0, sad: 0, surprised: 0, relaxed: 0 };
