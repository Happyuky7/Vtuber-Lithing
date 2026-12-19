import { describe, expect, it } from 'vitest';
import { adviceFor, CameraAssistant, CAMERA_ASSISTANT_THRESHOLDS as T, findLowLightProfile, issueCondition, landmarkBox, measureLuma, supportedIssues } from '../src/app/camera-assistant';

type Assistant = InstanceType<typeof CameraAssistant>;
type Context = Parameters<Assistant['update']>[1];
type Sample = Omit<Parameters<Assistant['update']>[0], 'time'>;

const web: Context = { engine: 'web', lowLightMode: false, keepCameraFrameRate: true, glasses: false, eyeCalibrated: false };
const native: Context = { ...web, engine: 'native' };
const good: Sample = { subjectLuma: 0.45, backgroundLuma: 0.45, faceWidth: 0.2, cameraFps: 30, cameraSetFps: 30, cameraWidth: 640, detectionMs: 12 };

/** Feeds samples every sampleMs from `from` to `to`; returns the last advice. */
function run(assistant: Assistant, from: number, to: number, sample: Sample, context = web) {
  let advice;
  for (let time = from; time <= to; time += T.sampleMs) advice = assistant.update({ ...sample, time }, context);
  return advice;
}

function started(): Assistant {
  const assistant = new CameraAssistant();
  assistant.reset(0);
  return assistant;
}

describe('Camera assistant: when hints show', () => {
  it('nothing during the warm-up, then nothing for a good camera', () => {
    expect(run(started(), 0, T.warmupMs - 1, { ...good, subjectLuma: 0.05 })).toBeUndefined();
    expect(run(started(), 0, 20000, good)).toBeUndefined();
  });

  it('low light needs enterMs to show and clearMs to go (debounce)', () => {
    const a = started();
    const dark = { ...good, subjectLuma: 0.1, backgroundLuma: 0.1 };
    const start = T.warmupMs;
    expect(run(a, start, start + T.enterMs - T.sampleMs, dark)).toBeUndefined();
    expect(run(a, start + T.enterMs, start + T.enterMs + T.sampleMs, dark)?.issue).toBe('lowLight');
    const t1 = start + T.enterMs + 2 * T.sampleMs;
    expect(run(a, t1, t1 + T.clearMs - T.sampleMs, good)?.issue).toBe('lowLight');
    expect(run(a, t1 + T.clearMs, t1 + T.clearMs + T.sampleMs, good)).toBeUndefined();
  });

  it('hysteresis: a value between enter and clear keeps the state', () => {
    const mid = (T.lowLightEnter + T.lowLightClear) / 2;
    expect(issueCondition('lowLight', { time: 0, subjectLuma: mid }, false)).toBe(false);
    expect(issueCondition('lowLight', { time: 0, subjectLuma: mid }, true)).toBe(true);
    const fps = (T.fpsEnter + T.fpsClear) / 2;
    expect(issueCondition('lowFps', { time: 0, cameraFps: fps }, false)).toBe(false);
    expect(issueCondition('lowFps', { time: 0, cameraFps: fps }, true)).toBe(true);
    const width = (T.faceWidthEnter + T.faceWidthClear) / 2;
    expect(issueCondition('tooFar', { time: 0, faceWidth: width }, false)).toBe(false);
    expect(issueCondition('tooFar', { time: 0, faceWidth: width }, true)).toBe(true);
  });

  it('a flickering value never shows a hint', () => {
    const a = started();
    let shown = false;
    for (let time = T.warmupMs, i = 0; time < 60000; time += T.sampleMs, i++) {
      const sample = i % 6 < 3 ? { ...good, subjectLuma: 0.1 } : good;
      if (a.update({ ...sample, time }, web)) shown = true;
    }
    expect(shown).toBe(false);
  });

  it('missing data: unknown issues do not show; an active one is dropped after staleMs', () => {
    expect(issueCondition('tooFar', { time: 0 }, false)).toBeUndefined();
    expect(issueCondition('lowFps', { time: 0, cameraFps: 0 }, false)).toBeUndefined();
    const a = started();
    const end = T.warmupMs + T.enterMs + T.sampleMs;
    expect(run(a, T.warmupMs, end, { ...good, faceWidth: 0.06 })?.issue).toBe('tooFar');
    const noFace = { ...good, faceWidth: undefined, backgroundLuma: undefined };
    expect(run(a, end + T.sampleMs, end + T.staleMs - T.sampleMs, noFace)?.issue).toBe('tooFar');
    expect(run(a, end + T.staleMs + T.sampleMs, end + T.staleMs + 2 * T.sampleMs, noFace)).toBeUndefined();
  });

  it('one issue at a time, by priority', () => {
    const a = started();
    const bad = { ...good, subjectLuma: 0.1, faceWidth: 0.05, cameraFps: 10 };
    expect(run(a, T.warmupMs, T.warmupMs + T.enterMs + T.sampleMs, bad)?.issue).toBe('lowLight');
    expect(a.isActive('tooFar') && a.isActive('lowFps')).toBe(true);
  });

  it('dismiss hides an issue for snoozeMs and shows the next one', () => {
    const a = started();
    const bad = { ...good, subjectLuma: 0.1, faceWidth: 0.05 };
    const t0 = T.warmupMs + T.enterMs + T.sampleMs;
    expect(run(a, T.warmupMs, t0, bad)?.issue).toBe('lowLight');
    a.dismiss('lowLight', t0);
    expect(run(a, t0 + T.sampleMs, t0 + 2 * T.sampleMs, bad)?.issue).toBe('tooFar');
    a.dismiss('tooFar', t0);
    expect(run(a, t0 + 3 * T.sampleMs, t0 + 4 * T.sampleMs, bad)).toBeUndefined();
    expect(run(a, t0 + T.snoozeMs, t0 + T.snoozeMs + T.sampleMs, bad)?.issue).toBe('lowLight');
  });

  it('backlight: bright background, darker face; not when everything is bright', () => {
    expect(issueCondition('backlight', { time: 0, subjectLuma: 0.3, backgroundLuma: 0.8 }, false)).toBe(true);
    expect(issueCondition('backlight', { time: 0, subjectLuma: 0.6, backgroundLuma: 0.9 }, false)).toBe(false);
    expect(issueCondition('backlight', { time: 0, subjectLuma: 0.1, backgroundLuma: 0.3 }, false)).toBe(false);
    expect(issueCondition('backlight', { time: 0, subjectLuma: 0.4, backgroundLuma: 0.58 }, true)).toBe(true);
    expect(issueCondition('backlight', { time: 0, subjectLuma: 0.4 }, false)).toBeUndefined();
  });

  it('native engine: only frame rate and detection time are checked', () => {
    expect([...supportedIssues('native')]).toEqual(['lowFps', 'slowDetection']);
    const advice = run(started(), T.warmupMs, T.warmupMs + T.enterMs + T.sampleMs, { ...good, subjectLuma: 0.05, faceWidth: 0.03, cameraFps: 12 }, { ...native, keepCameraFrameRate: false });
    expect(advice?.issue).toBe('lowFps');
    expect(advice?.fixes).toEqual(['keepFrameRate', 'resolution']);
    expect(advice?.action).toEqual({ kind: 'keepFrameRate' });
  });

  it('slow detection is smoothed', () => {
    const a = started();
    let shown = false;
    for (let time = T.warmupMs, i = 0; time < 30000; time += T.sampleMs, i++) if (a.update({ ...good, time, detectionMs: i % 10 === 0 ? 120 : 15 }, web)) shown = true;
    expect(shown).toBe(false);
    const advice = run(a, 30000, 40000, { ...good, detectionMs: 70 });
    expect(advice?.issue).toBe('slowDetection');
    expect(advice!.value!).toBeGreaterThan(45);
    expect(advice!.value!).toBeLessThanOrEqual(70);
  });
});

describe('Camera assistant: advice', () => {
  it('low FPS causes and fixes', () => {
    expect(adviceFor('lowFps', { time: 0, cameraFps: 15, cameraSetFps: 15 }, web)).toEqual({ issue: 'lowFps', value: 15, setFps: 15, fixes: ['cameraMode'] });
    expect(adviceFor('lowFps', { time: 0, cameraFps: 15, cameraSetFps: 30, subjectLuma: 0.2 }, web).fixes).toEqual(['dimFps', 'resolution']);
    expect(adviceFor('lowFps', { time: 0, cameraFps: 15, cameraSetFps: 30, subjectLuma: 0.5 }, web).fixes).toEqual(['resolution']);
    expect(adviceFor('lowFps', { time: 0, cameraFps: 15, cameraSetFps: 30 }, native).fixes).toEqual(['resolution']);
  });

  it('low light fixes: light, profile, low light mode, eye calibration with glasses', () => {
    const profile = { id: 'p1', name: 'Night' };
    const advice = adviceFor('lowLight', { time: 0 }, { ...web, glasses: true, lowLightProfile: profile });
    expect(advice.fixes).toEqual(['light', 'profile', 'lowLightMode', 'calibrateEyes']);
    expect(advice.action).toEqual({ kind: 'profile', id: 'p1', name: 'Night' });
    expect(advice.profileName).toBe('Night');
    const on = adviceFor('lowLight', { time: 0 }, { ...web, lowLightMode: true, glasses: true, eyeCalibrated: true });
    expect(on.fixes).toEqual(['light']);
    expect(on.action).toBeUndefined();
    expect(adviceFor('lowLight', { time: 0 }, web).action).toEqual({ kind: 'lowLightMode' });
  });

  it('findLowLightProfile prefers low light mode and a night name, never the active one', () => {
    const profiles = [
      { id: 'a', name: 'Day', lowLightMode: false },
      { id: 'b', name: 'Noche', lowLightMode: false },
      { id: 'c', name: 'Evening', lowLightMode: true },
      { id: 'd', name: 'Night + glasses', lowLightMode: true }
    ];
    expect(findLowLightProfile(profiles, '')).toEqual({ id: 'd', name: 'Night + glasses' });
    expect(findLowLightProfile(profiles, 'd')).toEqual({ id: 'c', name: 'Evening' });
    expect(findLowLightProfile(profiles.slice(0, 2), '')).toEqual({ id: 'b', name: 'Noche' });
    expect(findLowLightProfile([{ id: 'a', name: 'Day', lowLightMode: false }], '')).toBeUndefined();
    expect(findLowLightProfile([{ id: 'n', name: '夜', lowLightMode: false }], 'n')).toBeUndefined();
  });
});

describe('Camera assistant: measurements', () => {
  it('landmarkBox', () => {
    expect(landmarkBox(undefined)).toBeUndefined();
    expect(landmarkBox([{ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }])).toBeUndefined();
    expect(landmarkBox([{ x: 0.4, y: 0.3 }, { x: 0.6, y: 0.7 }, { x: 0.5, y: 0.5 }])).toEqual({ minX: 0.4, minY: 0.3, maxX: 0.6, maxY: 0.7 });
  });

  it('measureLuma: face vs background, the body below the face is not background', () => {
    const box = { minX: 0.4, minY: 0.3, maxX: 0.6, maxY: 0.7 };
    // 20x20 picture: grey 60 inside the face box, white beside/above it, black below.
    const w = 20, h = 20, pixels = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w, v = (y + 0.5) / h, i = (y * w + x) * 4;
      const value = u >= box.minX && u <= box.maxX && v >= box.minY && v <= box.maxY ? 60 : v > box.maxY ? 0 : 255;
      pixels[i] = pixels[i + 1] = pixels[i + 2] = value;
      pixels[i + 3] = 255;
    }
    const luma = measureLuma(pixels, w, h, box);
    expect(Math.abs(luma.subject! - 60 / 255)).toBeLessThan(1e-6);
    expect(Math.abs(luma.background! - 1)).toBeLessThan(1e-6);
    const noFace = measureLuma(pixels, w, h);
    expect(noFace.background).toBeUndefined();
    expect(noFace.subject).toBeGreaterThan(0);
    expect(noFace.subject).toBeLessThan(1);
  });
});
