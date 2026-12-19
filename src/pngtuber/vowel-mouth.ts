/**
 * Vowel mouths (experimental, 1.2.0): which of the five vowels A, I, U, E, O the microphone hears,
 * so a PNGTuber can show a mouth shape per vowel instead of open / closed only.
 *
 * Pure math, no DOM and no audio objects, so it can be checked on its own with synthetic spectra.
 * The input is a magnitude spectrum in dB (an AnalyserNode's getFloatFrequencyData). The two
 * lowest formants are estimated from a smoothed, pre-emphasised envelope and compared with the
 * typical formants of the five (Japanese-style) vowels in log-frequency space. It is an
 * approximation: good enough to pick a mouth sprite, not speech recognition.
 */

export type PngVowel = 'a' | 'i' | 'u' | 'e' | 'o';

export const pngVowels: readonly PngVowel[] = ['a', 'i', 'u', 'e', 'o'];

export function isPngVowel(value: unknown): value is PngVowel {
  return typeof value === 'string' && (pngVowels as readonly string[]).includes(value);
}

/** Typical first and second formants (Hz) of an average adult voice. */
export const VOWEL_FORMANTS: Readonly<Record<PngVowel, readonly [number, number]>> = {
  a: [750, 1250],
  i: [320, 2300],
  u: [360, 1400],
  e: [480, 1950],
  o: [480, 880]
};

export interface VowelEstimate {
  /** Estimated first and second formants, Hz. */
  f1: number;
  f2: number;
  /** Estimated pitch (fundamental), Hz, when the harmonics were clear enough to tell. */
  f0?: number;
  /** Likelihood of each vowel, summing to 1. */
  scores: Record<PngVowel, number>;
  best: PngVowel;
}

/** Envelope smoothing half-width: enough to steady the peaks, narrow enough to keep O's close formants apart. */
const ENVELOPE_HALF_WIDTH_HZ = 80;
/** How far around a peak its centre is looked for: about one harmonic of a high voice. */
const REFINE_REACH_HZ = 220;
/** From this pitch (Hz) up, formants are found from the harmonics around them. */
const HARMONIC_FIT_MIN_PITCH_HZ = 160;
/** Below this (dB, envelope peak) there is no voice to classify. */
const MIN_PEAK_DB = -82;
/** How far the envelope's peak must stand over its average to count as a voiced vowel. */
const MIN_CONTRAST_DB = 6;
/** Spread of each vowel in log2(Hz) for F1 and F2: about a third and a quarter of an octave. */
const SPREAD_F1 = 0.32;
const SPREAD_F2 = 0.26;

/**
 * Estimates the vowel in one spectrum, or undefined when it is too quiet or flat to tell.
 *
 * @param db       Magnitudes in dB per bin, bin 0 at 0 Hz (non-finite values count as silence).
 * @param hzPerBin Sample rate / FFT size.
 * @param voice    Scales the reference formants: below 1 for lower voices, above 1 for higher ones.
 */
export function estimateVowel(db: ArrayLike<number>, hzPerBin: number, voice = 1): VowelEstimate | undefined {
  if (!(hzPerBin > 0) || db.length < 8) return undefined;
  const scale = Math.min(1.5, Math.max(0.6, Number.isFinite(voice) ? voice : 1));
  const first = Math.max(1, Math.floor(150 / hzPerBin));
  const last = Math.min(db.length - 1, Math.ceil((3400 * scale) / hzPerBin));
  if (last - first < 6) return undefined;

  // Pre-emphasis (+6 dB per octave) flattens the voice's natural fall-off, so the second formant
  // is not drowned by the first just for being higher. Prefix sums give the moving average.
  const count = last - first + 1;
  const emphasised = new Float64Array(count);
  const prefix = new Float64Array(count + 1);
  for (let index = 0; index < count; index++) {
    const value = db[first + index];
    const level = Number.isFinite(value) ? Math.max(-140, value) : -140;
    emphasised[index] = level + 6 * Math.log2(((first + index) * hzPerBin) / 1000);
    prefix[index + 1] = prefix[index] + emphasised[index];
  }
  const half = Math.max(1, Math.round(ENVELOPE_HALF_WIDTH_HZ / hzPerBin));
  const envelope = new Float64Array(count);
  let peakRaw = -Infinity;
  let mean = 0;
  for (let index = 0; index < count; index++) {
    const from = Math.max(0, index - half);
    const to = Math.min(count, index + half + 1);
    envelope[index] = (prefix[to] - prefix[from]) / (to - from);
    mean += envelope[index];
    const raw = db[first + index];
    if (Number.isFinite(raw) && raw > peakRaw) peakRaw = raw;
  }
  mean /= count;
  if (peakRaw < MIN_PEAK_DB) return undefined;

  const binOf = (hz: number) => Math.min(count - 1, Math.max(0, Math.round(hz / hzPerBin) - first));
  const hzOf = (index: number) => (first + index) * hzPerBin;
  /** Highest local maximum of the envelope in [from, to]; the range's highest point if none. */
  const peakIn = (from: number, to: number) => {
    let best = -1;
    let fallback = from;
    for (let index = from; index <= to; index++) {
      if (envelope[index] > envelope[fallback]) fallback = index;
      const left = index > 0 ? envelope[index - 1] : -Infinity;
      const right = index < count - 1 ? envelope[index + 1] : -Infinity;
      if (envelope[index] >= left && envelope[index] > right && (best < 0 || envelope[index] > envelope[best])) best = index;
    }
    return best >= 0 ? best : fallback;
  };
  /**
   * A high voice samples the formant only at its harmonics, which can sit well off its centre:
   * the power-weighted centre of the strong bins around the peak lands between them.
   */
  const refine = (index: number, from: number, to: number) => {
    const reach = Math.max(1, Math.round(REFINE_REACH_HZ / hzPerBin));
    const lo = Math.max(from, index - reach);
    const hi = Math.min(to, index + reach);
    let top = -Infinity;
    for (let bin = lo; bin <= hi; bin++) top = Math.max(top, emphasised[bin]);
    let weight = 0;
    let sum = 0;
    for (let bin = lo; bin <= hi; bin++) {
      if (emphasised[bin] < top - 10) continue;
      const power = Math.pow(10, (emphasised[bin] - top) / 10);
      weight += power;
      sum += power * hzOf(bin);
    }
    return weight > 0 ? sum / weight : hzOf(index);
  };

  /** Level of the strongest bin within half a bin-width of hz, pre-emphasised (for the harmonic fit). */
  const levelNear = (hz: number) => {
    const centre = Math.round(hz / hzPerBin) - first;
    let level = -Infinity;
    for (let bin = Math.max(0, centre - 1); bin <= Math.min(count - 1, centre + 1); bin++) level = Math.max(level, emphasised[bin]);
    return level;
  };
  /**
   * With a known, high pitch the formant is only sampled at its harmonics: a parabola through the
   * strongest harmonic near the peak and its two neighbours finds the centre between them.
   */
  const refineHarmonic = (index: number, pitch: number | undefined) => {
    if (pitch === undefined || pitch < HARMONIC_FIT_MIN_PITCH_HZ) return undefined;
    let harmonic = Math.max(1, Math.round(hzOf(index) / pitch));
    // The strongest of the harmonics around the envelope's peak.
    const candidates = [harmonic - 1, harmonic, harmonic + 1].filter((h) => h >= 1);
    let bestLevel = -Infinity;
    for (const h of candidates) {
      const level = levelNear(h * pitch);
      if (level > bestLevel) { bestLevel = level; harmonic = h; }
    }
    if (harmonic < 2) return undefined;
    const below = levelNear((harmonic - 1) * pitch);
    const above = levelNear((harmonic + 1) * pitch);
    const curve = below - 2 * bestLevel + above;
    if (!(curve < 0)) return harmonic * pitch;
    const offset = Math.max(-0.5, Math.min(0.5, (0.5 * (below - above)) / curve));
    return (harmonic + offset) * pitch;
  };

  const f1Index = peakIn(binOf(220 * scale), binOf(1000 * scale));
  if (envelope[f1Index] - mean < MIN_CONTRAST_DB) return undefined;
  // F2 sits at least ~250 Hz over F1; back vowels (O, U) bring the two close together.
  const f2From = Math.max(f1Index + Math.max(2, Math.round((250 * scale) / hzPerBin)), binOf(650 * scale));
  const f2To = binOf(3000 * scale);
  if (f2From >= f2To) return undefined;
  const f2Index = peakIn(f2From, f2To);
  const f0 = estimatePitch(db, hzPerBin);
  const f1 = refineHarmonic(f1Index, f0) ?? refine(f1Index, 0, f2From - 1);
  const f2 = refineHarmonic(f2Index, f0) ?? refine(f2Index, f2From, count - 1);
  return { f1, f2, ...(f0 !== undefined ? { f0 } : {}), ...classifyFormants(f1, f2, scale) };
}

/** Pitch range looked for (Hz): a deep bass to a high child's voice. */
const PITCH_MIN_HZ = 70;
const PITCH_MAX_HZ = 450;
/** Harmonics compared, up to this frequency (Hz): where a voice's harmonics stand out. */
const PITCH_TOP_HZ = 2000;
/** How far (dB, on average) the harmonics must stand over the points between them. */
const PITCH_MIN_CONTRAST_DB = 5;
/** Candidates 1 % apart, from PITCH_MIN_HZ to PITCH_MAX_HZ. */
const PITCH_STEP = 1.01;
const PITCH_STEPS = Math.floor(Math.log(PITCH_MAX_HZ / PITCH_MIN_HZ) / Math.log(PITCH_STEP)) + 1;
const pitchScores = new Float64Array(PITCH_STEPS);
/** A lower pitch scoring at least this share of the best one wins (against 3x-pitch slips). */
const PITCH_LOWEST_SHARE = 0.8;

/**
 * Estimates the pitch (F0) of a voiced spectrum, or undefined when the harmonics are not clear.
 * A harmonic comb: for each candidate pitch, the level at its harmonics against the level halfway
 * between them. Half the true pitch puts every other "harmonic" in a valley and double the pitch
 * puts its "valleys" on harmonics, so only the true pitch scores high. About 200 candidates and
 * a few thousand lookups, so it is cheap enough to run on every analysis.
 */
export function estimatePitch(db: ArrayLike<number>, hzPerBin: number): number | undefined {
  if (!(hzPerBin > 0) || db.length < 8) return undefined;
  const last = db.length - 1;
  const at = (hz: number) => {
    const position = hz / hzPerBin;
    const index = Math.floor(position);
    if (index >= last) return -140;
    const low = Number.isFinite(db[index]) ? Math.max(-140, db[index]) : -140;
    const high = Number.isFinite(db[index + 1]) ? Math.max(-140, db[index + 1]) : -140;
    return low + (high - low) * (position - index);
  };
  /** Harmonics are a few bins wide: take the best of a small neighbourhood. */
  const peakAt = (hz: number) => Math.max(at(hz - hzPerBin * 0.5), at(hz), at(hz + hzPerBin * 0.5));
  const top = Math.min(PITCH_TOP_HZ, last * hzPerBin);
  const scores = pitchScores;
  let best = -1;
  for (let candidate = 0; candidate < PITCH_STEPS; candidate++) {
    const pitch = PITCH_MIN_HZ * Math.pow(PITCH_STEP, candidate);
    let sum = 0;
    let count = 0;
    for (let harmonic = pitch; harmonic <= top; harmonic += pitch) {
      sum += peakAt(harmonic) - at(harmonic - pitch / 2);
      count++;
    }
    scores[candidate] = count >= 3 ? sum / count : -Infinity;
    if (best < 0 || scores[candidate] > scores[best]) best = candidate;
  }
  if (best < 0 || !(scores[best] >= PITCH_MIN_CONTRAST_DB)) return undefined;
  // Three (or five...) times the pitch also has its "valleys" between harmonics: of the near-best
  // peaks, the lowest pitch is the true one.
  for (let candidate = 1; candidate < best; candidate++) {
    const score = scores[candidate];
    if (score >= scores[best] * PITCH_LOWEST_SHARE && score >= scores[candidate - 1] && score >= scores[candidate + 1]) {
      best = candidate;
      break;
    }
  }
  // Parabola through the best candidate and its neighbours, in log-frequency.
  let offset = 0;
  if (best > 0 && best < PITCH_STEPS - 1 && Number.isFinite(scores[best - 1]) && Number.isFinite(scores[best + 1])) {
    const curve = scores[best - 1] - 2 * scores[best] + scores[best + 1];
    if (curve < 0) offset = Math.max(-0.5, Math.min(0.5, (0.5 * (scores[best - 1] - scores[best + 1])) / curve));
  }
  return PITCH_MIN_HZ * Math.pow(PITCH_STEP, best + offset);
}

/** Voice factor range, as the panel's slider offers it. */
export const VOICE_FACTOR_MIN = 0.8;
export const VOICE_FACTOR_MAX = 1.3;
/** Pitch (Hz) of the average adult voice the reference formants are for. */
const REFERENCE_PITCH_HZ = 125;
/**
 * How formants follow pitch: a voice with twice the pitch has formants about 2^0.3 = 1.23 times
 * higher (a typical woman's voice: ~1.75x the pitch, ~1.17x the formants; a child's: ~2.4x, ~1.3x).
 */
const PITCH_TO_FORMANT_EXPONENT = 0.3;

/** The Voice factor that suits a speaker's typical pitch (Hz), within the slider's range. */
export function voiceFactorForPitch(pitch: number): number {
  if (!(pitch > 0) || !Number.isFinite(pitch)) return 1;
  const factor = Math.pow(pitch / REFERENCE_PITCH_HZ, PITCH_TO_FORMANT_EXPONENT);
  return Math.min(VOICE_FACTOR_MAX, Math.max(VOICE_FACTOR_MIN, Math.round(factor * 100) / 100));
}

/**
 * Auto voice: collects the pitch of the first seconds of speech and settles on the speaker's
 * typical pitch (the median, so the odd octave slip does not move it) and the Voice factor for it.
 * Once settled it stops collecting, so it costs nothing afterwards; reset() listens again.
 */
export class VoicePitchTracker {
  private readonly samples: number[] = [];
  private settled: { pitch: number; factor: number } | undefined;

  /** @param needed Pitch readings to collect first: at 30 analyses a second of speech, 60 is about two seconds. */
  constructor(private readonly needed = 60) {}

  /** Typical pitch (Hz), once settled. */
  get pitch(): number | undefined {
    return this.settled?.pitch;
  }

  /** Voice factor for the typical pitch, once settled. */
  get factor(): number | undefined {
    return this.settled?.factor;
  }

  /** How far the listening has got, 0..1 (1 once settled). */
  get progress(): number {
    return this.settled ? 1 : this.samples.length / this.needed;
  }

  /** Adds one analysis' pitch (undefined when none was heard). True when this reading settled it. */
  add(pitch: number | undefined): boolean {
    if (this.settled || pitch === undefined || !Number.isFinite(pitch) || pitch < PITCH_MIN_HZ || pitch > PITCH_MAX_HZ) return false;
    this.samples.push(pitch);
    if (this.samples.length < this.needed) return false;
    const sorted = [...this.samples].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    this.settled = { pitch: median, factor: voiceFactorForPitch(median) };
    this.samples.length = 0;
    return true;
  }

  reset(): void {
    this.samples.length = 0;
    this.settled = undefined;
  }
}

/** Likelihood of each vowel for a pair of formants (Hz). */
export function classifyFormants(f1: number, f2: number, voice = 1): { scores: Record<PngVowel, number>; best: PngVowel } {
  const scores = { a: 0, i: 0, u: 0, e: 0, o: 0 } as Record<PngVowel, number>;
  let total = 0;
  let best: PngVowel = 'a';
  for (const vowel of pngVowels) {
    const [r1, r2] = VOWEL_FORMANTS[vowel];
    const d1 = Math.log2(f1 / (r1 * voice)) / SPREAD_F1;
    const d2 = Math.log2(f2 / (r2 * voice)) / SPREAD_F2;
    const score = Math.exp(-(d1 * d1 + d2 * d2) / 2);
    scores[vowel] = Number.isFinite(score) ? score : 0;
    total += scores[vowel];
    if (scores[vowel] > scores[best]) best = vowel;
  }
  for (const vowel of pngVowels) scores[vowel] = total > 1e-12 ? scores[vowel] / total : 0.2;
  return { scores, best };
}

/**
 * Turns per-analysis vowel scores into a steady mouth: scores are averaged over a short time, a
 * new vowel has to win for `hold` seconds (and by a margin) before the mouth changes, and the
 * shape is forgotten shortly after the voice stops, so the next word starts fresh.
 */
export class VowelSmoother {
  private averaged: Record<PngVowel, number> = { a: 0, i: 0, u: 0, e: 0, o: 0 };
  private current: PngVowel | undefined;
  private candidate: PngVowel | undefined;
  private candidateTime = 0;
  private quietTime = 0;

  get vowel(): PngVowel | undefined {
    return this.current;
  }

  /**
   * @param scores  This analysis' scores, or undefined when nothing clear was heard.
   * @param talking Is the mouth open (the mic level over the rig's threshold).
   * @param delta   Seconds since the last step.
   * @param hold    Seconds a new vowel must win before the mouth changes (0 = at once).
   */
  step(scores: Record<PngVowel, number> | undefined, talking: boolean, delta: number, hold: number): PngVowel | undefined {
    const dt = Number.isFinite(delta) ? Math.min(0.5, Math.max(0, delta)) : 0;
    if (!talking) {
      this.quietTime += dt;
      // Short gaps between syllables keep the shape; a real pause resets it.
      if (this.quietTime > 0.18) this.reset();
      return this.current;
    }
    this.quietTime = 0;
    if (!scores) return this.current;
    const amount = 1 - Math.exp(-dt / 0.05);
    let best: PngVowel = 'a';
    for (const vowel of pngVowels) {
      const value = Number.isFinite(scores[vowel]) ? scores[vowel] : 0;
      this.averaged[vowel] = this.current === undefined && this.candidate === undefined ? value : this.averaged[vowel] + (value - this.averaged[vowel]) * amount;
      if (this.averaged[vowel] > this.averaged[best]) best = vowel;
    }
    if (this.current === undefined) {
      // The first sound of a word shows its shape at once.
      this.current = best;
      this.candidate = undefined;
      this.candidateTime = 0;
      return this.current;
    }
    if (best === this.current || this.averaged[best] < this.averaged[this.current] + 0.08) {
      this.candidate = undefined;
      this.candidateTime = 0;
      return this.current;
    }
    if (this.candidate !== best) {
      this.candidate = best;
      this.candidateTime = 0;
    }
    this.candidateTime += dt;
    if (this.candidateTime >= Math.max(0, hold)) {
      this.current = best;
      this.candidate = undefined;
      this.candidateTime = 0;
    }
    return this.current;
  }

  reset(): void {
    this.averaged = { a: 0, i: 0, u: 0, e: 0, o: 0 };
    this.current = undefined;
    this.candidate = undefined;
    this.candidateTime = 0;
    this.quietTime = 0;
  }
}

/** The talking frames for one vowel; either may be missing. */
export interface VowelFrames<T> {
  talk?: T;
  talkBlink?: T;
}

/**
 * The frame for a vowel while talking, or undefined to use the base set's talking frame (no vowel,
 * or no image for it). Blinking, a vowel without its own blink frame lets the base set's
 * talking-and-blinking frame show for the blink, so the eyes still close; without that either, the
 * vowel's mouth stays.
 */
export function pickVowelFrame<T>(frames: Partial<Record<PngVowel, VowelFrames<T>>>, vowel: PngVowel | undefined, blinking: boolean, baseTalkBlink: T | undefined): T | undefined {
  const set = vowel ? frames[vowel] : undefined;
  if (!set) return undefined;
  if (blinking) return set.talkBlink ?? baseTalkBlink ?? set.talk;
  return set.talk;
}
