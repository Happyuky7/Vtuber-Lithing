import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installMemoryStorage, repoJson } from './helpers';

// Avatar profiles mirror to disk through Tauri; nothing here may reach it.
const invoke = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { ACCENT_THEMES, defaultApplicationSettings, loadApplicationSettings, STREAM_RESOLUTIONS } from '../src/app/app-settings';
import {
  calibrationPatch, captureCalibration, CALIBRATION_PROFILE_VERSION, carriedCalibration, defaultCalibrationData, normalizeCalibrationData,
  normalizeCalibrationProfiles, sameCalibration, touchesCalibration
} from '../src/app/calibration-profiles';
import { deleteProfile, findProfile, loadProfiles, profileNameFromPath, saveProfile, type AvatarProfile } from '../src/app/profiles';
import { defaultSettings, normalizeSettings, type AppSettings } from '../src/app/settings';

interface AppFixture { appVersion: string; settings: Record<string, unknown> }
const app100 = repoJson<AppFixture>('tests/fixtures/app-settings/1.0.0.json');
const app110 = repoJson<AppFixture>('tests/fixtures/app-settings/1.1.0.json');
const settings110 = repoJson<{ settings: Partial<AppSettings>; settingsVersion: number }>('tests/fixtures/settings/1.1.0.json');

let store: Map<string, string>;
beforeEach(() => {
  store = installMemoryStorage();
  // A desktop browser, as android/platform.ts detects it (accessibility asks it for the text size).
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US', userAgent: 'node', maxTouchPoints: 0 });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('window', { innerWidth: 1920, innerHeight: 1080 });
  invoke.mockClear();
});

describe('app-wide settings from older versions', () => {
  it.each([app100, app110])('$appVersion: loads, keeps the user\'s values, and the first-run assistant stays closed', (fixture) => {
    store.set('vtuber-lite-application-settings', JSON.stringify(fixture.settings));
    store.set('vtuber-lite-settings', JSON.stringify(settings110.settings));
    const loaded = loadApplicationSettings() as unknown as Record<string, unknown>;
    for (const field of ['locale', 'tutorialCompleted', 'accentTheme', 'streamHotkey', 'checkForUpdates', 'skippedUpdateVersion', 'phoneCameraPort', 'hardwareSurvey']) {
      expect(loaded[field], field).toEqual(fixture.settings[field]);
    }
    // An upgrade never counts as a fresh install, and the answer is stored at once.
    expect(loaded.firstRunAssistant).toBe('done');
    expect(JSON.parse(store.get('vtuber-lite-application-settings')!).firstRunAssistant).toBe('done');
    expect(loaded.pendingUpdateVersion).toBe('');
  });

  it('1.0.0: fields added in 1.1.0 get their defaults', () => {
    store.set('vtuber-lite-application-settings', JSON.stringify(app100.settings));
    const loaded = loadApplicationSettings();
    expect(loaded.updateChannel).toBe('stable');
    expect(loaded.calibrationProfiles).toEqual([]);
    expect(loaded.activeCalibrationProfile).toBe('');
    expect(loaded.textScale).toBe(100);
  });

  it('1.1.0: the beta channel, calibration profiles and accessibility are kept', () => {
    store.set('vtuber-lite-application-settings', JSON.stringify(app110.settings));
    const loaded = loadApplicationSettings();
    expect(loaded.updateChannel).toBe('beta');
    expect(loaded.activeCalibrationProfile).toBe('night-1');
    expect(loaded.calibrationProfiles.map((profile) => profile.name)).toEqual(['Night + glasses']);
    expect(loaded.textScale).toBe(125);
    expect(loaded.reduceMotion).toBe('on');
  });

  it('a fresh install opens the first-run assistant; damaged settings fall back without it', () => {
    expect(loadApplicationSettings().firstRunAssistant).toBe('pending');
    store.clear();
    store.set('vtuber-lite-application-settings', '{oops');
    const damaged = loadApplicationSettings();
    expect(damaged.firstRunAssistant).toBe('done');
    expect(damaged.accentTheme).toBe(defaultApplicationSettings.accentTheme);
  });

  it('hand-edited values are repaired', () => {
    store.set('vtuber-lite-application-settings', JSON.stringify({ updateChannel: 'nightly', phoneCameraPort: 80, hardwareSurvey: 'maybe', locale: 'xx', activeCalibrationProfile: 'gone', firstRunAssistant: 'done' }));
    const loaded = loadApplicationSettings();
    expect(loaded.updateChannel).toBe('stable');
    expect(loaded.phoneCameraPort).toBe(defaultApplicationSettings.phoneCameraPort);
    expect(loaded.hardwareSurvey).toBe('ask');
    expect(loaded.locale).toBe('en');
    expect(loaded.activeCalibrationProfile).toBe('');
  });

  it('values of the wrong type get the default: switches, text, times and choices', () => {
    store.set('vtuber-lite-application-settings', JSON.stringify({
      firstRunAssistant: 'done', autoSave: 'no', tutorialCompleted: 1, checkForUpdates: null, enableExtensions: [], resetHotkey: 82, streamHotkey: null, trackingDeviceName: {},
      lastUpdateCheck: '2026-01-01', skippedUpdateVersion: 120, renderPowerPreference: 'fast', streamResolution: '4k', accentTheme: 'pink',
      phoneCameraEnabled: 'true', vtubeStudioToken: 5, interfaceScale: '150', highContrast: 'yes', haptics: 0
    }));
    const loaded = loadApplicationSettings();
    const d = defaultApplicationSettings;
    expect(loaded).toMatchObject({
      autoSave: d.autoSave, tutorialCompleted: d.tutorialCompleted, checkForUpdates: d.checkForUpdates, enableExtensions: d.enableExtensions, resetHotkey: d.resetHotkey, streamHotkey: d.streamHotkey,
      trackingDeviceName: '', lastUpdateCheck: 0, skippedUpdateVersion: '', renderPowerPreference: d.renderPowerPreference, streamResolution: d.streamResolution, accentTheme: d.accentTheme,
      phoneCameraEnabled: d.phoneCameraEnabled, vtubeStudioToken: '', interfaceScale: 100, highContrast: false, haptics: true
    });
  });

  it('values of the right type are kept, empty hotkeys and every listed choice included', () => {
    const kept = {
      firstRunAssistant: 'done', autoSave: false, tutorialCompleted: true, calibrationProfileHotkey: '', resetHotkey: '', lastUpdateCheck: 1_760_000_000_000,
      renderPowerPreference: 'low-power', streamResolution: 'window', accentTheme: 'orange', trackingDeviceName: 'USB Camera', graphicsAdapterName: 'integratedGpu:0'
    };
    store.set('vtuber-lite-application-settings', JSON.stringify(kept));
    expect(loadApplicationSettings()).toMatchObject(kept);
    for (const streamResolution of STREAM_RESOLUTIONS) for (const accentTheme of ACCENT_THEMES) {
      store.set('vtuber-lite-application-settings', JSON.stringify({ firstRunAssistant: 'done', streamResolution, accentTheme }));
      expect(loadApplicationSettings()).toMatchObject({ streamResolution, accentTheme });
    }
  });
});

describe('calibration profiles', () => {
  const night = (app110.settings.calibrationProfiles as unknown[])[0] as { data: Record<string, unknown> };

  it('a 1.1.0 profile loads with no hand calibration and its values kept', () => {
    const [profile] = normalizeCalibrationProfiles([night]);
    expect(profile.version).toBe(CALIBRATION_PROFILE_VERSION);
    expect(profile.data.handCalibration).toBeNull();
    for (const [field, value] of Object.entries(night.data)) expect((profile.data as unknown as Record<string, unknown>)[field], field).toEqual(value);
  });

  it('a 1.1.0 profile still matches the settings it was saved from', () => {
    const [profile] = normalizeCalibrationProfiles([night]);
    const settings = normalizeSettings({ ...defaultSettings, ...calibrationPatch(profile.data, defaultSettings) }, 37);
    expect(sameCalibration(captureCalibration(settings), profile.data)).toBe(true);
  });

  it('applying a profile and capturing it again round-trips, hand calibration included', () => {
    const handCalibration = { left: { x: 2.4, y: 2.5, depth: -0.1 }, right: { x: -2.6, y: 2.7, depth: -0.2 }, capturedAt: 5 };
    const data = normalizeCalibrationData({ ...night.data, handCalibration });
    const settings = { ...defaultSettings, ...calibrationPatch(data, defaultSettings) } as AppSettings;
    expect(captureCalibration(settings)).toEqual(data);
    expect(settings.perfectSync.tongue.sensitivity).toBe(defaultSettings.perfectSync.tongue.sensitivity);
  });

  it('the list is repaired: junk, duplicate ids and empty names dropped, names trimmed, at most 20', () => {
    const list = normalizeCalibrationProfiles([null, 1, { id: 'a', name: ' Day ', data: {} }, { id: 'a', name: 'Dupe' }, { id: 'b', name: '  ' }, { id: '', name: 'x' }, { id: 'c', name: 'x'.repeat(80), version: 99, updatedAt: 'x' }]);
    expect(list.map((profile) => [profile.id, profile.name.length])).toEqual([['a', 3], ['c', 60]]);
    expect(list[1].updatedAt).toBe(0);
    expect(normalizeCalibrationProfiles('x')).toEqual([]);
    expect(normalizeCalibrationProfiles(Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, name: `P${i}` })))).toHaveLength(20);
  });

  it('values are clamped and the two light modes exclude each other', () => {
    const data = normalizeCalibrationData({ eyeOpenness: 5, trackingStability: -1, lowLightMode: true, highLightMode: true, tongueLevels: { inLevel: 0.5, outLevel: 0.1 }, cheekLevels: { relaxedLevel: 1, puffedLevel: 0.5 } });
    expect(data.eyeOpenness).toBe(1);
    expect(data.trackingStability).toBe(0);
    expect([data.lowLightMode, data.highLightMode]).toEqual([true, false]);
    expect(data.tongueLevels.outLevel).toBeCloseTo(0.53, 9);
    expect(data.cheekLevels.puffedLevel).toBe(0);
    expect(normalizeCalibrationData('junk')).toEqual(defaultCalibrationData());
  });

  it('which settings count as calibration; carrying it only while a profile is in use', () => {
    expect(touchesCalibration({ handCalibration: null })).toBe(true);
    expect(touchesCalibration({ headSensitivity: 1 })).toBe(false);
    const from = { ...defaultSettings, eyeOpenness: 0.9 };
    expect(carriedCalibration('', from, defaultSettings)).toEqual({});
    expect(carriedCalibration('night-1', from, defaultSettings).eyeOpenness).toBe(0.9);
  });
});

describe('avatar profiles', () => {
  const profile = (id: string, settings: Partial<AppSettings>, updatedAt = 1): AvatarProfile => ({ id, name: id, path: `C:/Avatars/${id}.vrm`, updatedAt, settings: settings as AppSettings });

  it('profiles saved by 1.1.0 (profile version 15) load unchanged', () => {
    const saved = [profile('a', settings110.settings, 2), profile('b', settings110.settings, 3)];
    store.set('vtuber-lite-avatar-profiles', JSON.stringify(saved));
    store.set('vtuber-lite-avatar-profiles-version', '15');
    expect(loadProfiles()).toEqual([saved[1], saved[0]]);
  });

  it('older profiles get the missing fields and the old lighting replaced', () => {
    const legacyLighting = { ambient: 1.05, key: 1.45, fill: 0.32, rim: 0.28, toonSoftness: 0.86, darkClothesLift: 0.1 };
    store.set('vtuber-lite-avatar-profiles', JSON.stringify([profile('old', { headSensitivity: 0.8, performancePreset: 'balanced', lighting: legacyLighting, avatarTransform: { ...defaultSettings.avatarTransform, rotationY: 1 } })]));
    store.set('vtuber-lite-avatar-profiles-version', '6');
    const [loaded] = loadProfiles();
    expect(loaded.settings.headSensitivity).toBe(1.2);
    expect(loaded.settings.mirrorFaceTracking).toBe(true);
    expect(loaded.settings.accessories).toEqual([]);
    expect(loaded.settings.lighting).toEqual(defaultSettings.lighting);
    expect(loaded.settings.avatarTransform.rotationY).toBe(0);
    expect(store.get('vtuber-lite-avatar-profiles-version')).toBe('16');
    // The app then reads a profile's settings through normalizeSettings, which fills in the rest.
    expect(normalizeSettings(loaded.settings, 0).outfits).toEqual(defaultSettings.outfits);
  });

  it('damaged profiles read as none', () => {
    store.set('vtuber-lite-avatar-profiles', '{oops');
    expect(loadProfiles()).toEqual([]);
  });

  it('save, find and delete (the disk mirror is only asked, through a mocked invoke)', () => {
    const saved = saveProfile(profile('x', { headSensitivity: 1.4 }));
    expect(findProfile('x')?.settings.headSensitivity).toBe(1.4);
    // Saving the same path again updates it instead of adding a second one.
    saveProfile({ ...profile('y', { headSensitivity: 1.6 }), path: saved.path });
    expect(loadProfiles()).toHaveLength(1);
    expect(findProfile('x')?.settings.headSensitivity).toBe(1.6);
    deleteProfile('x');
    expect(loadProfiles()).toEqual([]);
    expect(invoke).toHaveBeenCalledWith('save_avatar_profile_json', expect.anything());
    expect(invoke).toHaveBeenCalledWith('delete_avatar_profile_json', { id: 'x' });
  });

  it('profile names from paths', () => {
    expect(profileNameFromPath('C:\\Avatars\\Riku.VRM')).toBe('Riku');
    expect(profileNameFromPath('')).toBe('Avatar');
  });
});
