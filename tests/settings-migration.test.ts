import { beforeEach, describe, expect, it } from 'vitest';
import { installMemoryStorage, repoJson } from './helpers';
import { supportedLocales } from '../src/locales';
import { avatarSettingsFile, defaultSettings, LOCALES, loadSettings, machineSettings, normalizeSettings, saveSettings, settingsFromFile, validGestureBindings, type AppSettings } from '../src/app/settings';

interface SettingsFixture { appVersion: string; source: string; settingsVersion: number; settings: Record<string, unknown> }

/** Settings as each released version saved them (tests/fixtures/settings, see `source` in each file). */
const fixtures = ['1.0.0-early-tag', '1.0.0', '1.1.0'].map((name) => repoJson<SettingsFixture>(`tests/fixtures/settings/${name}.json`));
/** The settings version this build writes (saveSettings stores it next to the settings). */
const CURRENT_VERSION = (() => {
  const written = installMemoryStorage();
  saveSettings(defaultSettings);
  return Number(written.get('vtuber-lite-settings-version'));
})();

/**
 * Fields a migration deliberately rewrites for settings saved by an older settings version
 * (see normalizeSettings): they are checked on their own below, not as "kept".
 */
function migratedOnPurpose(version: number): Set<string> {
  const fields = new Set<string>();
  // Version 29 replaced the mapping checkboxes with expressionMapping (built from them).
  if (version < 29) fields.add('expressionMapping');
  return fields;
}

let store: Map<string, string>;
beforeEach(() => { store = installMemoryStorage(); });

describe.each(fixtures)('settings saved by $appVersion (settings version $settingsVersion)', (fixture) => {
  const stored = fixture.settings as Partial<AppSettings>;

  it('load through localStorage without throwing', () => {
    store.set('vtuber-lite-settings', JSON.stringify(stored));
    store.set('vtuber-lite-settings-version', String(fixture.settingsVersion));
    expect(() => loadSettings()).not.toThrow();
    expect(loadSettings()).toEqual(normalizeSettings(structuredClone(stored), fixture.settingsVersion));
  });

  it('keep every value the user had', () => {
    const loaded = normalizeSettings(structuredClone(stored), fixture.settingsVersion) as unknown as Record<string, unknown>;
    const skip = migratedOnPurpose(fixture.settingsVersion);
    for (const [field, value] of Object.entries(stored)) {
      if (skip.has(field)) continue;
      expect(loaded[field], field).toEqual(value);
    }
  });

  it('get the defaults for every field added since', () => {
    const loaded = normalizeSettings(structuredClone(stored), fixture.settingsVersion) as unknown as Record<string, unknown>;
    const added = Object.keys(defaultSettings).filter((field) => !(field in stored));
    for (const field of added) {
      if (field === 'expressionMapping') continue; // built from the old checkboxes, checked below
      expect(loaded[field], field).toEqual((defaultSettings as unknown as Record<string, unknown>)[field]);
    }
    // 1.2.0 features are off / empty for anyone upgrading.
    expect(loaded.outfits).toEqual({ sets: [], active: '' });
    expect(loaded.handCalibration).toBeNull();
    expect(loaded.vrchatExpressionMappings).toEqual({});
    expect(loaded.invertHeadTurn).toBe(false);
    expect(loaded.experimentalAxisLock).toBe(false);
    expect(loaded.cameraAssistant).toBe(false);
    expect([loaded.blinkTogether, loaded.fastHeadTurns]).toEqual([false, false]);
  });

  it('have every current field, and nothing but JSON', () => {
    const loaded = normalizeSettings(structuredClone(stored), fixture.settingsVersion);
    for (const field of Object.keys(defaultSettings)) expect(loaded, field).toHaveProperty(field);
    expect(JSON.parse(JSON.stringify(loaded))).toEqual(loaded);
  });

  it('are stable after saving and loading again with this version', () => {
    const once = normalizeSettings(structuredClone(stored), fixture.settingsVersion);
    saveSettings(once);
    expect(store.get('vtuber-lite-settings-version')).toBe(String(CURRENT_VERSION));
    const twice = loadSettings();
    expect(twice).toEqual(once);
  });
});

describe('settings migration details', () => {
  it('settings before version 29 keep their mapping checkboxes as the expression mapping', () => {
    const early = fixtures[0];
    expect(early.settingsVersion).toBeLessThan(29);
    const loaded = normalizeSettings(structuredClone(early.settings) as Partial<AppSettings>, early.settingsVersion);
    expect(loaded.expressionMapping).toBeTruthy();
    expect(loaded.expressionTracking).toEqual(early.settings.expressionTracking);
  });

  it('no fixture is newer than this build', () => {
    expect(CURRENT_VERSION).toBeGreaterThanOrEqual(37);
    for (const fixture of fixtures) expect(fixture.settingsVersion).toBeLessThanOrEqual(CURRENT_VERSION);
  });

  it('nothing stored gives the defaults', () => {
    expect(loadSettings()).toEqual(normalizeSettings({}, 0));
    const fresh = loadSettings();
    expect(fresh.outfits).toEqual(defaultSettings.outfits);
    expect(fresh.locale).toBe(defaultSettings.locale);
  });

  it('damaged JSON falls back to the defaults', () => {
    for (const raw of ['{oops', 'null', '']) {
      store.set('vtuber-lite-settings', raw);
      store.set('vtuber-lite-settings-version', String(CURRENT_VERSION));
      const loaded = loadSettings();
      expect(loaded.headSensitivity, raw).toBe(defaultSettings.headSensitivity);
      expect(loaded.outfits, raw).toEqual(defaultSettings.outfits);
    }
  });

  it('a damaged version number migrates nothing', () => {
    store.set('vtuber-lite-settings', JSON.stringify({ headSensitivity: 0.5 }));
    store.set('vtuber-lite-settings-version', 'junk');
    // NaN compares false against every `version < n`, so nothing is migrated: the stored value stays.
    expect(loadSettings().headSensitivity).toBe(0.5);
  });

  it('partial settings keep what they have and fill the rest', () => {
    const loaded = normalizeSettings({ headSensitivity: 1.5, locale: 'ko' } as Partial<AppSettings>, CURRENT_VERSION);
    expect(loaded.headSensitivity).toBe(1.5);
    expect(loaded.locale).toBe('ko');
    expect(loaded.mouthThreshold).toBe(defaultSettings.mouthThreshold);
    expect(loaded.avatarTransform).toEqual(defaultSettings.avatarTransform);
  });

  it('damaged 1.2.0 fields fall back to off / empty', () => {
    const loaded = normalizeSettings({
      outfits: 'broken', handCalibration: { left: 1 }, vrchatExpressionMappings: [1, 2], invertHeadTurn: 'yes', experimentalAxisLock: 1, cameraAssistant: 'true', blinkTogether: 'yes', fastHeadTurns: 1
    } as never, CURRENT_VERSION);
    expect(loaded.outfits).toEqual({ sets: [], active: '' });
    expect(loaded.handCalibration).toBeNull();
    expect(loaded.vrchatExpressionMappings).toEqual({});
    expect([loaded.invertHeadTurn, loaded.experimentalAxisLock, loaded.cameraAssistant]).toEqual([false, false, false]);
    expect([loaded.blinkTogether, loaded.fastHeadTurns]).toEqual([false, false]);
  });

  it('saved 1.2.0 fields are kept', () => {
    const outfits = { sets: [{ id: 'a', name: 'A', key: 'G', hidden: ['mesh:Cap/Hood#0'], shapes: [] }], active: 'a' };
    const handCalibration = { left: { x: 2.4, y: 2.5, depth: -0.1 }, right: { x: -2.6, y: 2.7, depth: -0.2 }, capturedAt: 5 };
    const vrchatExpressionMappings = { avtr_abc: [{ expression: 'happy', parameter: 'Smile', kind: 'bool', on: 1, off: 0 }] };
    const loaded = normalizeSettings({ outfits, handCalibration, vrchatExpressionMappings, invertHeadTurn: true, experimentalAxisLock: true, cameraAssistant: true, blinkTogether: true, fastHeadTurns: true } as never, CURRENT_VERSION);
    expect(loaded.outfits).toEqual(outfits);
    expect(loaded.handCalibration).toEqual(handCalibration);
    expect(loaded.vrchatExpressionMappings).toEqual(vrchatExpressionMappings);
    expect([loaded.invertHeadTurn, loaded.experimentalAxisLock, loaded.cameraAssistant]).toEqual([true, true, true]);
    expect([loaded.blinkTogether, loaded.fastHeadTurns]).toEqual([true, true]);
  });

  it('the two light modes never stay on together', () => {
    const loaded = normalizeSettings({ lowLightMode: true, highLightMode: true }, CURRENT_VERSION);
    expect([loaded.lowLightMode, loaded.highLightMode]).toEqual([true, false]);
  });

  it('VRChat address and port are validated', () => {
    expect(normalizeSettings({ vrchatOscHost: '  ', vrchatOscPort: 0 }, CURRENT_VERSION)).toMatchObject({ vrchatOscHost: '127.0.0.1', vrchatOscPort: 9000 });
    expect(normalizeSettings({ vrchatOscHost: ' 10.0.0.2 ', vrchatOscPort: 9001 }, CURRENT_VERSION)).toMatchObject({ vrchatOscHost: '10.0.0.2', vrchatOscPort: 9001 });
    expect(normalizeSettings({ vrchatOscPort: 70000 }, CURRENT_VERSION).vrchatOscPort).toBe(9000);
  });

  it('gesture bindings: a bare gesture (before version 30) listens to either hand; unknown ones are dropped', () => {
    expect(validGestureBindings({ happy: 'victory', sad: 'dance', angry: { gesture: 'fist', hand: 'nose' }, both: { gesture: 'open', hand: 'both', rightGesture: 'open' }, '': 'fist' })).toEqual({
      happy: { gesture: 'victory', hand: 'any' },
      angry: { gesture: 'fist', hand: 'any' },
      both: { gesture: 'open', hand: 'both' }
    });
    expect(validGestureBindings([1])).toEqual({});
    expect(normalizeSettings({ expressionGestures: { happy: 'victory' } } as never, 27).expressionGestures).toEqual({});
  });
});

describe('avatar settings files', () => {
  const current = normalizeSettings({ cameraId: 'this-pc-camera', locale: 'de', headSensitivity: 1.3 } as Partial<AppSettings>, CURRENT_VERSION);

  it('a normal export leaves this PC\'s settings out and an import keeps this PC\'s', () => {
    const other = normalizeSettings({ cameraId: 'other-camera', locale: 'fr', headSensitivity: 1.9 } as Partial<AppSettings>, CURRENT_VERSION);
    const file = avatarSettingsFile('Riku', other);
    expect(file.settings).not.toHaveProperty('cameraId');
    expect(file.settingsVersion).toBe(CURRENT_VERSION);
    const imported = settingsFromFile(JSON.stringify(file), current);
    expect(imported.complete).toBe(false);
    expect(imported.settings.headSensitivity).toBe(1.9);
    expect(imported.settings.cameraId).toBe('this-pc-camera');
    expect(imported.settings.locale).toBe('de');
  });

  it('a 1.1.0 export imports with the 1.2.0 features off', () => {
    const old = fixtures[2];
    const file = { app: 'Vtuber-Lithing', kind: 'avatar-settings', version: 1, settingsVersion: old.settingsVersion, avatarName: 'Old', exportedAt: '2026-11-30T00:00:00.000Z', settings: old.settings };
    const imported = settingsFromFile(JSON.stringify(file), current).settings;
    expect(imported.headSensitivity).toBe(old.settings.headSensitivity);
    expect(imported.outfits).toEqual({ sets: [], active: '' });
    expect(imported.cameraId).toBe('this-pc-camera');
  });

  it('a complete export carries this PC\'s settings and the app-wide ones', () => {
    const file = avatarSettingsFile('Riku', current, true, { accentTheme: 'red' });
    const imported = settingsFromFile(JSON.stringify(file), defaultSettings);
    expect(imported.complete).toBe(true);
    expect(imported.settings.cameraId).toBe('this-pc-camera');
    expect(imported.applicationSettings).toEqual({ accentTheme: 'red' });
  });

  it('files that are not ours are refused', () => {
    for (const text of ['{}', '{"settings":[]}', '{"kind":"other","settings":{}}', '[1]']) expect(() => settingsFromFile(text, current), text).toThrow();
    expect(() => settingsFromFile('{oops', current)).toThrow();
  });

  it('machine settings include the 1.2.0 per-PC fields', () => {
    expect(Object.keys(machineSettings(defaultSettings))).toEqual(expect.arrayContaining(['cameraAssistant', 'handCalibration', 'vrchatExpressionMappings']));
  });
});

describe('settings with values of the wrong type (hand-edited or damaged)', () => {
  const load = (stored: Record<string, unknown>, version = CURRENT_VERSION) => normalizeSettings(stored as Partial<AppSettings>, version);

  it('numbers that are not finite numbers get the default', () => {
    for (const bad of ['1.5', '', null, true, [], {}, 'NaN']) {
      const loaded = load({ headSensitivity: bad, mouthMax: bad, renderFpsLimit: bad, trackingFrameSkip: bad, armRestAngle: bad, vrchatOscPort: bad });
      expect(loaded.headSensitivity, String(bad)).toBe(defaultSettings.headSensitivity);
      expect(loaded.mouthMax).toBe(defaultSettings.mouthMax);
      expect(loaded.renderFpsLimit).toBe(defaultSettings.renderFpsLimit);
      expect(loaded.trackingFrameSkip).toBe(defaultSettings.trackingFrameSkip);
      expect(loaded.armRestAngle).toBe(defaultSettings.armRestAngle);
      expect(loaded.vrchatOscPort).toBe(defaultSettings.vrchatOscPort);
    }
    // JSON cannot hold NaN or Infinity, but an import through code can.
    expect(load({ eyeSensitivity: Number.NaN }).eyeSensitivity).toBe(defaultSettings.eyeSensitivity);
    expect(load({ faceTrackingFps: Number.POSITIVE_INFINITY }).faceTrackingFps).toBe(defaultSettings.faceTrackingFps);
  });

  it('a string head sensitivity from before version 8 also gets the default', () => {
    expect(load({ headSensitivity: 'abc' }, 5).headSensitivity).toBe(defaultSettings.headSensitivity);
    expect(load({ headSensitivity: 0.8 }, 5).headSensitivity).toBe(1.2);
  });

  it('slider values are kept inside the slider range; values inside it are untouched', () => {
    const high = load({ mouthSensitivity: 9, mouthThreshold: 2, mouthMax: 5, mouthSmoothing: 3, headSensitivity: 50, bodyMovementRange: 7, eyeSensitivity: 9, faceTrackingFps: 1000, trackingStability: 4, microphoneSensitivity: 10, handTrackingFps: 500, handArmSensitivity: 5, handMovementRange: 9, handDepthSensitivity: 9, armRestAngle: 179, eyeOpenness: 3 });
    expect(high).toMatchObject({ mouthSensitivity: 2, mouthThreshold: 0.4, mouthMax: 1, mouthSmoothing: 0.5, headSensitivity: 5, bodyMovementRange: 3, eyeSensitivity: 2.5, faceTrackingFps: 240, trackingStability: 1, microphoneSensitivity: 3, handTrackingFps: 60, handArmSensitivity: 1.8, handMovementRange: 3, handDepthSensitivity: 2, armRestAngle: 88, eyeOpenness: 1 });
    const low = load({ mouthSensitivity: -1, mouthMax: 0, mouthSmoothing: 0, headSensitivity: 0, faceTrackingFps: 0, handTrackingFps: 1, armRestAngle: -20, renderFpsLimit: -30, trackingFrameSkip: -1 });
    expect(low).toMatchObject({ mouthSensitivity: 0.5, mouthMax: 0.2, mouthSmoothing: 0.05, headSensitivity: 0.3, faceTrackingFps: 5, handTrackingFps: 4, armRestAngle: 15, renderFpsLimit: 0, trackingFrameSkip: 0 });
    // Ends of each range, and values only code sets (camera framing, frame rate) beyond any slider.
    const kept = { mouthSensitivity: 0.5, mouthThreshold: 0, headSensitivity: 5, faceTrackingFps: 240, armRestAngle: 15, renderFpsLimit: 144, trackingFrameSkip: 3, cameraFraming: { height: 9, distance: 30, fov: 120 }, avatarTransform: { ...defaultSettings.avatarTransform, scale: 12, positionX: -40 } };
    expect(load(kept)).toMatchObject(kept);
  });

  it('switches that are not true/false and text that is not text get the default', () => {
    const loaded = load({ handTracking: 'yes', mirrorFaceTracking: 0, idleAnimation: null, springBones: 'false', alwaysOnTop: 1, lowLightMode: 'on', virtualCameraMirror: [], cameraId: 42, microphoneId: {}, chromaColor: 255, virtualCameraBackgroundImage: false, vtubeStudioModelId: 7 });
    expect(loaded).toMatchObject({
      handTracking: defaultSettings.handTracking, mirrorFaceTracking: defaultSettings.mirrorFaceTracking, idleAnimation: defaultSettings.idleAnimation, springBones: defaultSettings.springBones,
      alwaysOnTop: defaultSettings.alwaysOnTop, lowLightMode: defaultSettings.lowLightMode, virtualCameraMirror: defaultSettings.virtualCameraMirror,
      cameraId: '', microphoneId: '', chromaColor: defaultSettings.chromaColor, virtualCameraBackgroundImage: '', vtubeStudioModelId: ''
    });
    expect(load({ handTracking: true, mirrorFaceTracking: false, cameraId: 'cam-1', chromaColor: '#ff00ff' })).toMatchObject({ handTracking: true, mirrorFaceTracking: false, cameraId: 'cam-1', chromaColor: '#ff00ff' });
  });

  it('choices this version does not know get the default; known ones are kept', () => {
    const bad = load({ performancePreset: 'ultra', trackingDelegate: 'NPU', locale: 'xx', backgroundMode: 'green', virtualCameraResolution: '4k', virtualCameraFps: 61, shadingRepair: 1, quality: 'HIGH', handTrackingQuality: 'max', detectionThread: 'gpu', trackingEngine: 1 });
    expect(bad).toMatchObject({
      performancePreset: defaultSettings.performancePreset, trackingDelegate: defaultSettings.trackingDelegate, locale: defaultSettings.locale, backgroundMode: defaultSettings.backgroundMode,
      virtualCameraResolution: defaultSettings.virtualCameraResolution, virtualCameraFps: defaultSettings.virtualCameraFps, shadingRepair: defaultSettings.shadingRepair, quality: defaultSettings.quality,
      handTrackingQuality: defaultSettings.handTrackingQuality, detectionThread: 'auto', trackingEngine: 'web'
    });
    expect(load({ virtualCameraFps: '60' }).virtualCameraFps).toBe(defaultSettings.virtualCameraFps);
    const good = { performancePreset: 'mobile-quality', trackingDelegate: 'CPU', locale: 'zh-CN', backgroundMode: 'chroma', virtualCameraResolution: '1920x1080', virtualCameraFps: 120, shadingRepair: 'extended', quality: 'high' };
    expect(load(good)).toMatchObject(good);
  });

  it('the language list matches the translations shipped', () => {
    expect([...LOCALES].sort()).toEqual([...supportedLocales].sort());
  });

  it('nested values: transform, framing and lighting numbers, the old mapping checkboxes, hotkeys and active expressions', () => {
    const loaded = load({
      avatarTransform: { positionX: '1', scale: null, rotationY: 30 },
      cameraFraming: { height: 'top', distance: 3 },
      lighting: { ambient: 'bright', key: 1.1, mode: 'type9', custom: 'yes', savedCustom: { ambient: 'x', key: 2 } },
      expressionTracking: { mouth: 'true', blink: false },
      expressionHotkeys: { happy: 'H', sad: 5, angry: null },
      activeExpressions: ['happy', 3, null, 'sad']
    });
    expect(loaded.avatarTransform).toEqual({ ...defaultSettings.avatarTransform, rotationY: 30 });
    expect(loaded.cameraFraming).toEqual({ ...defaultSettings.cameraFraming, distance: 3 });
    expect(loaded.lighting).toEqual({ ...defaultSettings.lighting, key: 1.1, savedCustom: { ambient: defaultSettings.lighting.ambient, key: 2 } });
    expect(loaded.expressionTracking).toEqual({ ...defaultSettings.expressionTracking, blink: false });
    expect(loaded.expressionHotkeys).toEqual({ happy: 'H' });
    expect(loaded.activeExpressions).toEqual(['happy', 'sad']);
    // Whole objects of the wrong type.
    const junk = load({ avatarTransform: 5, cameraFraming: 'far', lighting: [], expressionTracking: 'all', expressionHotkeys: 'H', activeExpressions: 'happy' });
    expect(junk.avatarTransform).toEqual(defaultSettings.avatarTransform);
    expect(junk.cameraFraming).toEqual(defaultSettings.cameraFraming);
    expect(junk.lighting).toEqual(defaultSettings.lighting);
    expect(junk.expressionTracking).toEqual(defaultSettings.expressionTracking);
    expect(junk.expressionHotkeys).toEqual({});
    expect(junk.activeExpressions).toEqual([]);
    // A valid lighting mode and custom flag are kept.
    expect(load({ lighting: { ...defaultSettings.lighting, mode: 'type3', custom: true } }).lighting).toMatchObject({ mode: 'type3', custom: true });
  });

  it('the defaults, and every fixture once loaded, pass through unchanged', () => {
    expect(load(structuredClone(defaultSettings) as unknown as Record<string, unknown>)).toEqual(defaultSettings);
    for (const fixture of fixtures) {
      const once = normalizeSettings(structuredClone(fixture.settings) as Partial<AppSettings>, fixture.settingsVersion);
      expect(normalizeSettings(structuredClone(once), CURRENT_VERSION), fixture.appVersion).toEqual(once);
    }
  });
});
