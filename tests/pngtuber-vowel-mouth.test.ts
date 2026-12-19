import { describe, expect, it } from 'vitest';
import type { Translate } from '../src/locales';
import { autoVoiceText } from '../src/pngtuber/vowel-panel';
import { classifyFormants, estimatePitch, estimateVowel, isPngVowel, pickVowelFrame, pngVowels, voiceFactorForPitch, VoicePitchTracker, VOWEL_FORMANTS, VowelSmoother, type PngVowel } from '../src/pngtuber/vowel-mouth';

const sampleRate = 48000, fftSize = 2048, hzPerBin = sampleRate / fftSize, bins = fftSize / 2;

/** Deterministic pseudo-random numbers, so the synthetic voices are the same on every run. */
function random(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
}

/** Synthetic voiced spectrum in dB: harmonics of f0 through formant resonances, Hann-like leakage, noise floor. */
function spectrum(rand: () => number, f0: number, formants: number[], level = -35, noise = 2): Float32Array {
  const lin = new Float64Array(bins);
  for (let h = f0; h < sampleRate / 2; h += f0) {
    let gain = f0 / h; // -6 dB/oct net (source + radiation)
    formants.forEach((F, i) => {
      const bw = 60 + 30 * i + F * 0.05;
      gain *= 1 / Math.sqrt(Math.pow(1 - (h / F) ** 2, 2) + Math.pow((h * bw) / (F * F), 2));
    });
    const centre = h / hzPerBin;
    for (let k = Math.max(0, Math.floor(centre) - 3); k <= Math.min(bins - 1, Math.ceil(centre) + 3); k++) {
      const d = k - centre;
      lin[k] += gain * gain * Math.exp(-(d * d) / 1.2);
    }
  }
  let max = 0;
  for (const v of lin) max = Math.max(max, v);
  const out = new Float32Array(bins);
  for (let k = 0; k < bins; k++) out[k] = Math.max(-110, level + 10 * Math.log10(lin[k] / max + 1e-12)) + (rand() - 0.5) * noise;
  return out;
}

describe('PNGTuber vowel mouths: formant classification', () => {
  it('reference formants classify as themselves', () => {
    for (const v of pngVowels) {
      const [a, b] = VOWEL_FORMANTS[v];
      expect(classifyFormants(a, b).best).toBe(v);
    }
  });

  it('scores sum to 1', () => {
    const scores = classifyFormants(600, 1500).scores;
    expect(Math.abs(Object.values(scores).reduce((a, b) => a + b, 0) - 1)).toBeLessThan(1e-9);
  });

  it('the voice scale shifts the references', () => {
    expect(classifyFormants(750 * 1.2, 1250 * 1.2, 1.2).best).toBe('a');
    expect(classifyFormants(320 * 1.2, 2300 * 1.2, 1.2).best).toBe('i');
  });
});

describe('PNGTuber vowel mouths: synthetic voices', () => {
  const voices: Array<[string, number, number, number]> = [['low male', 105, 0.9, 0.9], ['male', 125, 1, 1], ['female', 210, 1.15, 1.15], ['female, default voice', 210, 1.1, 1]];
  for (const [name, f0, formantScale, voiceSetting] of voices) {
    for (const v of pngVowels) {
      it(`${name}: ${v} mostly right`, () => {
        const rand = random(7 + f0 + v.charCodeAt(0));
        const [F1, F2] = VOWEL_FORMANTS[v];
        const N = 20;
        let right = 0;
        for (let i = 0; i < N; i++) {
          const est = estimateVowel(spectrum(rand, f0 * (1 + (rand() - 0.5) * 0.1), [F1 * formantScale * (1 + (rand() - 0.5) * 0.12), F2 * formantScale * (1 + (rand() - 0.5) * 0.12), 2900 * formantScale, 3500 * formantScale]), hzPerBin, voiceSetting);
          if (est?.best === v) right++;
        }
        // A female voice on the default Voice setting used to confuse o with a half the time (1.2.0-beta.1).
        expect(right / N).toBeGreaterThanOrEqual(0.7);
      });
    }
  }

  /** One synthetic vowel of a voice: pitch and formants jittered like a real speaker's. */
  const utterance = (rand: () => number, f0: number, formantScale: number, v: PngVowel, pitchJitter = 0.1) => {
    const [F1, F2] = VOWEL_FORMANTS[v];
    return spectrum(rand, f0 * (1 + (rand() - 0.5) * pitchJitter), [F1 * formantScale * (1 + (rand() - 0.5) * 0.12), F2 * formantScale * (1 + (rand() - 0.5) * 0.12), 2900 * formantScale, 3500 * formantScale]);
  };

  // Typical pitch and formant scale: a deep man, a man, a woman, a child-like high voice.
  const autoVoices: Array<[string, number, number]> = [['low male', 100, 0.9], ['male', 125, 1], ['female', 210, 1.15], ['child-like high', 300, 1.3]];

  it('the pitch is found within a few percent, on every vowel', () => {
    for (const [, f0, formantScale] of autoVoices) {
      const rand = random(3 + f0);
      for (const v of pngVowels) {
        for (let i = 0; i < 6; i++) {
          const pitch = f0 * (1 + (rand() - 0.5) * 0.1);
          const [F1, F2] = VOWEL_FORMANTS[v];
          const found = estimatePitch(spectrum(rand, pitch, [F1 * formantScale, F2 * formantScale, 2900 * formantScale, 3500 * formantScale]), hzPerBin);
          expect(found).toBeDefined();
          expect(Math.abs(found! / pitch - 1)).toBeLessThan(0.06);
        }
      }
    }
  });

  it('no pitch in silence, flat noise or bad input', () => {
    const rand = random(5);
    expect(estimatePitch(new Float32Array(bins).fill(-120), hzPerBin)).toBeUndefined();
    expect(estimatePitch(new Float32Array(bins).fill(-Infinity), hzPerBin)).toBeUndefined();
    const noise = new Float32Array(bins);
    for (let k = 0; k < bins; k++) noise[k] = -50 + (rand() - 0.5) * 3;
    expect(estimatePitch(noise, hzPerBin)).toBeUndefined();
    expect(estimatePitch([], hzPerBin)).toBeUndefined();
    expect(estimatePitch(new Float32Array(bins), 0)).toBeUndefined();
  });

  it('the Voice factor follows the pitch, within the slider', () => {
    expect(voiceFactorForPitch(125)).toBe(1);
    expect(voiceFactorForPitch(210)).toBeGreaterThan(1.1);
    expect(voiceFactorForPitch(210)).toBeLessThan(1.22);
    expect(voiceFactorForPitch(100)).toBeLessThan(1);
    expect(voiceFactorForPitch(60)).toBe(0.8);
    expect(voiceFactorForPitch(1000)).toBe(1.3);
    expect(voiceFactorForPitch(NaN)).toBe(1);
    expect(voiceFactorForPitch(0)).toBe(1);
  });

  it('Auto voice settles on the median pitch and then stops', () => {
    const tracker = new VoicePitchTracker(10);
    expect(tracker.factor).toBeUndefined();
    for (let i = 0; i < 9; i++) expect(tracker.add(i === 3 ? 420 : i === 6 ? undefined : 200 + i)).toBe(false);
    expect(tracker.progress).toBeCloseTo(0.8);
    expect(tracker.add(NaN)).toBe(false);
    expect(tracker.add(30)).toBe(false);
    expect(tracker.add(205)).toBe(false);
    // The tenth valid reading settles it; the octave slip (420) does not move the median.
    expect(tracker.add(206)).toBe(true);
    expect(tracker.pitch).toBeGreaterThan(200);
    expect(tracker.pitch).toBeLessThan(210);
    expect(tracker.factor).toBe(voiceFactorForPitch(tracker.pitch!));
    expect(tracker.progress).toBe(1);
    expect(tracker.add(400)).toBe(false);
    expect(tracker.pitch).toBeLessThan(210);
    tracker.reset();
    expect(tracker.factor).toBeUndefined();
    expect(tracker.progress).toBe(0);
  });

  for (const [name, f0, formantScale] of autoVoices) {
    it(`Auto voice, ${name}: every vowel at least 85 %`, () => {
      // The first seconds of speech: a mix of vowels with the Voice left at 1, as Auto starts.
      const listen = random(99 + f0);
      const tracker = new VoicePitchTracker();
      for (let i = 0; i < 300 && tracker.factor === undefined; i++) {
        tracker.add(estimateVowel(utterance(listen, f0, formantScale, pngVowels[i % 5], 0.25), hzPerBin, 1)?.f0);
      }
      expect(tracker.factor).toBeDefined();
      expect(Math.abs(tracker.factor! - formantScale)).toBeLessThan(0.08);
      for (const v of pngVowels) {
        const rand = random(7 + f0 + v.charCodeAt(0));
        const N = 40;
        let right = 0;
        for (let i = 0; i < N; i++) if (estimateVowel(utterance(rand, f0, formantScale, v), hzPerBin, tracker.factor)?.best === v) right++;
        expect(right / N, `${name} ${v}`).toBeGreaterThanOrEqual(0.85);
      }
    });
  }

  it('silence, -Infinity bins and flat noise are no vowel', () => {
    const rand = random(11);
    expect(estimateVowel(new Float32Array(bins).fill(-120), hzPerBin)).toBeUndefined();
    expect(estimateVowel(new Float32Array(bins).fill(-Infinity), hzPerBin)).toBeUndefined();
    const noise = new Float32Array(bins);
    for (let k = 0; k < bins; k++) noise[k] = -50 + (rand() - 0.5) * 3 - 6 * Math.log2(Math.max(1, k * hzPerBin) / 1000);
    expect(estimateVowel(noise, hzPerBin)).toBeUndefined();
  });

  it('bad inputs are no vowel', () => {
    expect(estimateVowel([], hzPerBin)).toBeUndefined();
    expect(estimateVowel(new Float32Array(10), 0)).toBeUndefined();
    expect(estimateVowel(new Float32Array(bins), NaN)).toBeUndefined();
  });
});

describe('PNGTuber vowel mouths: smoother', () => {
  const one = (v: PngVowel, p = 0.9) => {
    const s = { a: 0, i: 0, u: 0, e: 0, o: 0 } as Record<PngVowel, number>;
    for (const k of pngVowels) s[k] = (1 - p) / 4;
    s[v] = p;
    return s;
  };

  it('the first sound shows at once', () => {
    expect(new VowelSmoother().step(one('o'), true, 1 / 30, 0.1)).toBe('o');
  });

  it('the hold stops flicker', () => {
    const s = new VowelSmoother();
    s.step(one('a'), true, 1 / 30, 0.1);
    expect(s.step(one('i'), true, 1 / 30, 0.1)).toBe('a');
    expect(s.step(one('a'), true, 1 / 30, 0.1)).toBe('a');
    let changes = 0, last = s.vowel;
    for (let i = 0; i < 60; i++) {
      const v = s.step(one(i % 2 ? 'i' : 'a'), true, 1 / 30, 0.1);
      if (v !== last) changes++;
      last = v;
    }
    expect(changes).toBeLessThanOrEqual(1);
  });

  it('a steady new vowel takes over after the hold', () => {
    const s = new VowelSmoother();
    s.step(one('a'), true, 1 / 30, 0.1);
    let t = 0;
    while (s.vowel === 'a' && t < 1) { s.step(one('u'), true, 1 / 30, 0.1); t += 1 / 30; }
    expect(s.vowel).toBe('u');
    expect(t).toBeGreaterThanOrEqual(0.1);
    expect(t).toBeLessThan(0.35);
  });

  it('hold 0 changes within a few frames', () => {
    const s = new VowelSmoother();
    s.step(one('a'), true, 1 / 30, 0);
    let n = 0;
    while (s.vowel !== 'e' && n < 20) { s.step(one('e'), true, 1 / 30, 0); n++; }
    expect(n).toBeLessThanOrEqual(3);
  });

  it('is frame-rate independent', () => {
    const time = (dt: number) => {
      const s = new VowelSmoother();
      s.step(one('a'), true, dt, 0.1);
      let t = 0;
      while (s.vowel === 'a' && t < 2) { s.step(one('o'), true, dt, 0.1); t += dt; }
      return t;
    };
    expect(Math.abs(time(1 / 30) - time(1 / 120))).toBeLessThan(0.07);
  });

  it('a short gap keeps the shape, a pause resets it', () => {
    const s = new VowelSmoother();
    s.step(one('e'), true, 1 / 30, 0.1);
    s.step(undefined, false, 0.1, 0.1);
    expect(s.vowel).toBe('e');
    s.step(undefined, false, 0.2, 0.1);
    expect(s.vowel).toBeUndefined();
    expect(s.step(one('i'), true, 1 / 30, 0.1)).toBe('i');
  });

  it('an unclear analysis keeps the current vowel', () => {
    const s = new VowelSmoother();
    s.step(one('o'), true, 1 / 30, 0.1);
    expect(s.step(undefined, true, 1 / 30, 0.1)).toBe('o');
  });

  it('NaN delta and scores are safe', () => {
    const bad = one('a');
    bad.i = NaN;
    expect(new VowelSmoother().step(bad, true, NaN, NaN)).toBe('a');
  });
});

describe('PNGTuber vowel mouths: frames', () => {
  it('pickVowelFrame falls back to the normal talking frames', () => {
    const frames = { a: { talk: 'A', talkBlink: 'AB' }, o: { talk: 'O' }, u: { talkBlink: 'UB' } };
    expect(pickVowelFrame(frames, 'a', false, 'TB')).toBe('A');
    expect(pickVowelFrame(frames, 'a', true, 'TB')).toBe('AB');
    expect(pickVowelFrame(frames, 'o', true, 'TB')).toBe('TB');
    expect(pickVowelFrame(frames, 'o', true, undefined)).toBe('O');
    expect(pickVowelFrame(frames, 'i', false, 'TB')).toBeUndefined();
    expect(pickVowelFrame(frames, undefined, false, 'TB')).toBeUndefined();
    expect(pickVowelFrame(frames, 'u', false, 'TB')).toBeUndefined();
    expect(pickVowelFrame(frames, 'u', true, 'TB')).toBe('UB');
  });

  it('isPngVowel', () => {
    expect(isPngVowel('a')).toBe(true);
    expect(isPngVowel('aa')).toBe(false);
    expect(isPngVowel(1)).toBe(false);
  });
});

describe('PNGTuber vowel mouths: Auto voice line', () => {
  const t = ((key: string) => ({ pngVowelVoiceAutoListening: 'listening {percent}%', pngVowelVoiceAutoDone: '{hz} Hz ×{factor}' })[key] ?? key) as Translate;
  it('says what Auto is doing, nothing when it is off', () => {
    expect(autoVoiceText(t, false, { progress: 0.5 }, 1)).toBe('');
    expect(autoVoiceText(t, true, { progress: 0.456 }, 1)).toBe('listening 46%');
    expect(autoVoiceText(t, true, { progress: 2 }, 1)).toBe('listening 100%');
    expect(autoVoiceText(t, true, { progress: 1, pitch: 211.6 }, 1.17)).toBe('212 Hz ×1.17');
  });
});
