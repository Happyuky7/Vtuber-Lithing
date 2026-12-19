import { describe, expect, it } from 'vitest';
import { repoFile, repoJson } from './helpers';
import {
  assistantAvatarKinds, assistantCanCalibrate, assistantOffersStreamMode, assistantReadyTips, assistantSteps, assistantUsesCamera, closestAssistantStep,
  assistantTrackingState, firstRunAssistantState, isFreshInstall, nextAssistantStep, parseAssistantResume, previousAssistantStep
} from '../src/app/first-run-assistant';

describe('First-run assistant: steps', () => {
  it('VRM on desktop runs every step', () => {
    expect(assistantSteps({ kind: 'vrm', platform: 'windows', mouthOnly: false })).toEqual(['welcome', 'avatarType', 'avatar', 'camera', 'microphone', 'calibrate', 'ready']);
  });

  it('PNGTuber is voice-only: no camera, no calibration', () => {
    for (const platform of ['windows', 'desktop', 'android'] as const) {
      expect(assistantSteps({ kind: 'png', platform, mouthOnly: false })).toEqual(['welcome', 'avatarType', 'avatar', 'microphone', 'ready']);
    }
    expect(assistantUsesCamera({ kind: 'png', platform: 'windows', mouthOnly: false })).toBe(false);
  });

  it('mouth-only mode skips the camera and calibration for any type', () => {
    expect(assistantSteps({ kind: 'vrm', platform: 'android', mouthOnly: true })).toEqual(['welcome', 'avatarType', 'avatar', 'microphone', 'ready']);
    expect(assistantUsesCamera({ kind: 'vts', platform: 'windows', mouthOnly: true })).toBe(false);
  });

  it('VTube Studio keeps camera and calibrate', () => {
    expect(assistantSteps({ kind: 'vts', platform: 'desktop', mouthOnly: false })).toEqual(['welcome', 'avatarType', 'avatar', 'camera', 'microphone', 'calibrate', 'ready']);
  });

  it('VTube Studio is not offered on Android', () => {
    expect(assistantAvatarKinds('android')).toEqual(['vrm', 'png']);
    expect(assistantAvatarKinds('windows')).toEqual(['vrm', 'vts', 'png']);
    expect(assistantAvatarKinds('desktop')).toEqual(['vrm', 'vts', 'png']);
  });

  it('next / previous stay inside the flow', () => {
    const steps = assistantSteps({ kind: 'png', platform: 'windows', mouthOnly: false });
    expect(nextAssistantStep(steps, 'avatar')).toBe('microphone');
    expect(nextAssistantStep(steps, 'ready')).toBe('ready');
    expect(previousAssistantStep(steps, 'microphone')).toBe('avatar');
    expect(previousAssistantStep(steps, 'welcome')).toBe('welcome');
    // A step not in the flow goes to the start.
    expect(nextAssistantStep(steps, 'camera')).toBe('welcome');
  });

  it('the closest step moves forward to one in the flow', () => {
    const png = assistantSteps({ kind: 'png', platform: 'windows', mouthOnly: false });
    expect(closestAssistantStep(png, 'camera')).toBe('microphone');
    expect(closestAssistantStep(png, 'calibrate')).toBe('ready');
    expect(closestAssistantStep(png, 'avatar')).toBe('avatar');
  });

  it('ready tips per platform', () => {
    expect(assistantReadyTips('vrm', 'windows')).toEqual(['fraReadyWindowCapture', 'fraReadyBackground', 'fraReadyVirtualCamera', 'fraReadyLeaveStream']);
    expect(assistantReadyTips('png', 'desktop')).toEqual(['fraReadyWindowCapture', 'fraReadyBackground', 'fraReadyLeaveStream']);
    expect(assistantReadyTips('vrm', 'android')).toEqual(['fraReadyAndroidRecord', 'fraReadyAndroidPcCamera']);
    expect(assistantReadyTips('vts', 'windows')).toEqual(['fraReadyVts']);
    expect(assistantOffersStreamMode('vts')).toBe(false);
    expect(assistantOffersStreamMode('png')).toBe(true);
  });
});

describe('First-run assistant: fresh install or upgrade', () => {
  it('fresh: nothing stored, or only the empty avatar list', () => {
    expect(isFreshInstall({ applicationSettings: null, settings: null, profiles: null })).toBe(true);
    expect(isFreshInstall({ applicationSettings: null, settings: null, profiles: '[]' })).toBe(true);
  });

  it('upgrades from 1.1.x never count as fresh; damaged storage is somebody\'s data', () => {
    expect(isFreshInstall({ applicationSettings: '{"tutorialCompleted":true}', settings: null, profiles: null })).toBe(false);
    expect(isFreshInstall({ applicationSettings: null, settings: '{}', profiles: null })).toBe(false);
    expect(isFreshInstall({ applicationSettings: null, settings: null, profiles: '[{"id":"a"}]' })).toBe(false);
    expect(isFreshInstall({ applicationSettings: null, settings: null, profiles: '{broken' })).toBe(false);
    expect(isFreshInstall({ applicationSettings: null, settings: null, profiles: '{}' })).toBe(false);
  });

  it('a stored state wins; a missing one is decided by freshness', () => {
    expect(firstRunAssistantState('done', true)).toBe('done');
    expect(firstRunAssistantState('pending', false)).toBe('pending');
    expect(firstRunAssistantState(undefined, true)).toBe('pending');
    expect(firstRunAssistantState(undefined, false)).toBe('done');
    expect(firstRunAssistantState('junk', true)).toBe('pending');
    expect(firstRunAssistantState(42, false)).toBe('done');
  });

  it('the resume state parses and rejects junk', () => {
    expect(parseAssistantResume('{"step":"camera","kind":"vts","dismiss":false,"manual":true}')).toEqual({ step: 'camera', kind: 'vts', dismiss: false, manual: true });
    expect(parseAssistantResume('{"step":"avatar","kind":"png"}')).toEqual({ step: 'avatar', kind: 'png', dismiss: true, manual: false });
    for (const raw of [null, '', 'not json', 'null', '{"step":"dance","kind":"vrm"}', '{"step":"ready","kind":"live2d"}']) expect(parseAssistantResume(raw)).toBeUndefined();
  });
});

describe('First-run assistant: strings', () => {
  const en = repoJson<{ strings: Record<string, string> }>('src/locales/en.json').strings;

  it('every ready tip has an English string', () => {
    for (const kind of ['vrm', 'png', 'vts'] as const) for (const platform of ['windows', 'desktop', 'android'] as const) {
      for (const tip of assistantReadyTips(kind, platform)) expect(en[tip], tip).toBeTruthy();
    }
  });

  it('every translation key the view uses exists in en.json', () => {
    const view = repoFile('src/app/first-run-assistant-view.ts');
    const used = new Set([...view.matchAll(/'(fra[A-Z][A-Za-z]+)'/g)].map((match) => match[1]));
    expect(used.size).toBeGreaterThan(30);
    for (const key of used) expect(key in en, key).toBe(true);
  });
});

describe('First-run assistant: face found, with either engine', () => {
  const blendshapes = [{ categoryName: 'jawOpen', score: 0.1 }];
  const landmarks = [{ x: 0.5, y: 0.5, z: 0 }];

  it('the web engine: landmarks and blendshapes', () => {
    expect(assistantTrackingState(true, { faceLandmarks: landmarks, blendshapes })).toBe('face');
    expect(assistantTrackingState(true, { faceLandmarks: undefined, blendshapes: undefined })).toBe('running');
  });

  it('the native engine sends no landmarks: its blendshapes say a face is found', () => {
    expect(assistantTrackingState(true, { blendshapes })).toBe('face');
    // Without a face its blendshapes are empty (native-tracker.ts keeps them undefined then).
    expect(assistantTrackingState(true, { blendshapes: [] })).toBe('running');
    expect(assistantTrackingState(true, {})).toBe('running');
  });

  it('no tracking is off, whatever was last seen', () => {
    expect(assistantTrackingState(false, { faceLandmarks: landmarks, blendshapes })).toBe('off');
    expect(assistantTrackingState(false, undefined)).toBe('off');
    expect(assistantTrackingState(true, undefined)).toBe('running');
  });

  it('Calibrate only with a face in view and not while calibrating', () => {
    expect(assistantCanCalibrate('face', 'idle')).toBe(true);
    expect(assistantCanCalibrate('face', 'done')).toBe(true);
    expect(assistantCanCalibrate('face', 'running')).toBe(false);
    expect(assistantCanCalibrate('running', 'idle')).toBe(false);
    expect(assistantCanCalibrate('off', 'idle')).toBe(false);
  });

  it('main.ts reads the face through the shared check, not landmarks alone', () => {
    const main = repoFile('src/main.ts');
    expect(main).toMatch(/trackingState: \(\) => assistantTrackingState\(/);
    expect(main).not.toMatch(/faceLandmarks\?\.length \? 'face'/);
  });
});
