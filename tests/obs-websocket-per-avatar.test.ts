import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installMemoryStorage } from './helpers';

// Avatar profiles mirror to disk through Tauri; nothing here may reach it.
const invoke = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import {
  defaultObsAvatarSettings, hasObsAvatarSettings, legacyObsAvatarSettings, normalizeObsAvatarSettings, OBS_STORAGE_KEY,
  obsConnectionSettings, obsRuleFields, storedObsConnection
} from '../src/extensions/obs-websocket/avatar-settings';
import { loadProfiles } from '../src/app/profiles';
import { defaultSettings, loadSettings, normalizeSettings } from '../src/app/settings';

/** What 1.2.0-beta.1 stored app-wide under kyntrum-obs-websocket. */
const beta1Config = {
  host: '192.168.1.20',
  port: 4460,
  autoConnect: true,
  hotkeys: [{ id: 1, key: 'F9', scene: 'Just chatting' }],
  rules: [
    { id: 1, enabled: true, scene: 'BRB', expression: 'happy', pngEmotion: 'happy' },
    { id: 2, enabled: false, scene: 'Game', expression: 'angry', pngEmotion: '' }
  ],
  streamEnterScene: 'Live',
  streamLeaveScene: 'Ending'
};

let store: Map<string, string>;
beforeEach(() => {
  store = installMemoryStorage();
  vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US', userAgent: 'node', maxTouchPoints: 0 });
  invoke.mockClear();
});

describe('OBS per-avatar settings: sanitize', () => {
  it('anything that is not an object gives the empty setup', () => {
    for (const junk of [undefined, null, 'rules', 42, [], true]) expect(normalizeObsAvatarSettings(junk)).toEqual(defaultObsAvatarSettings());
  });

  it('keeps well-formed rows and repairs or drops the rest', () => {
    const settings = normalizeObsAvatarSettings({
      hotkeys: [{ id: 3, key: 'F1', scene: 'A' }, 'junk', { id: 3, key: 7, scene: 'B' }, null],
      rules: [{ id: 'x', scene: 'C', expression: 'happy', pngEmotion: 5 }, { id: 2, enabled: false, scene: 'D' }],
      streamEnterScene: 12,
      streamLeaveScene: 'Bye'
    });
    // Duplicate or missing ids get fresh unique ones; non-text fields become ''.
    expect(settings.hotkeys).toEqual([{ id: 3, key: 'F1', scene: 'A' }, { id: 4, key: '', scene: 'B' }]);
    expect(settings.rules).toEqual([
      { id: 1, enabled: true, scene: 'C', expression: 'happy', pngEmotion: '' },
      { id: 2, enabled: false, scene: 'D', expression: '', pngEmotion: '' }
    ]);
    expect(settings.streamEnterScene).toBe('');
    expect(settings.streamLeaveScene).toBe('Bye');
  });

  it('a valid setup comes back unchanged', () => {
    const { host: _host, port: _port, autoConnect: _auto, ...avatar } = beta1Config;
    expect(normalizeObsAvatarSettings(structuredClone(avatar))).toEqual(avatar);
    expect(hasObsAvatarSettings(normalizeObsAvatarSettings(avatar))).toBe(true);
    expect(hasObsAvatarSettings(defaultObsAvatarSettings())).toBe(false);
  });
});

describe('OBS connection stays app-wide', () => {
  it('reads the connection of a beta.1 configuration', () => {
    expect(obsConnectionSettings(JSON.stringify(beta1Config))).toEqual({ host: '192.168.1.20', port: 4460, autoConnect: true });
  });

  it('falls back to the defaults for missing or damaged data', () => {
    const fallback = { host: '127.0.0.1', port: 4455, autoConnect: false };
    expect(obsConnectionSettings(null)).toEqual(fallback);
    expect(obsConnectionSettings('{broken')).toEqual(fallback);
    expect(obsConnectionSettings(JSON.stringify({ host: '  ', port: 70000, autoConnect: 'yes' }))).toEqual(fallback);
  });

  it('saving the connection keeps the beta.1 per-avatar fields (a downgrade keeps its setup)', () => {
    const saved = JSON.parse(storedObsConnection(JSON.stringify(beta1Config), { host: 'pc.local', port: 4455, autoConnect: false }));
    expect(saved).toEqual({ ...beta1Config, host: 'pc.local', port: 4455, autoConnect: false });
    expect(JSON.parse(storedObsConnection(null, { host: 'a', port: 1, autoConnect: true }))).toEqual({ host: 'a', port: 1, autoConnect: true });
  });
});

describe('OBS rule fields by avatar type', () => {
  it('3D avatar: only the 3D expression; PNGTuber: only the emotion; none: both', () => {
    expect(obsRuleFields('vrm')).toEqual({ expression: true, pngEmotion: false });
    expect(obsRuleFields('png')).toEqual({ expression: false, pngEmotion: true });
    expect(obsRuleFields('none')).toEqual({ expression: true, pngEmotion: true });
  });
});

describe('migration of the beta.1 app-wide OBS setup', () => {
  it('legacyObsAvatarSettings takes the per-avatar parts, or nothing when there were none', () => {
    const legacy = legacyObsAvatarSettings(JSON.stringify(beta1Config));
    expect(legacy?.rules).toHaveLength(2);
    expect(legacy?.hotkeys).toEqual(beta1Config.hotkeys);
    expect(legacy?.streamEnterScene).toBe('Live');
    expect(legacyObsAvatarSettings(JSON.stringify({ host: '127.0.0.1', port: 4455, autoConnect: false, hotkeys: [], rules: [] }))).toBeUndefined();
    expect(legacyObsAvatarSettings(null)).toBeUndefined();
    expect(legacyObsAvatarSettings('not json')).toBeUndefined();
  });

  it('settings of version 37 (beta.1) adopt it; newer settings keep their own', () => {
    const legacy = legacyObsAvatarSettings(JSON.stringify(beta1Config));
    expect(normalizeSettings({}, 37, legacy).obsScenes).toEqual(legacy);
    expect(normalizeSettings({}, 38, legacy).obsScenes).toEqual(defaultObsAvatarSettings());
    const own = { ...defaultObsAvatarSettings(), streamEnterScene: 'Mine' };
    expect(normalizeSettings({ obsScenes: own }, 37, legacy).obsScenes).toEqual(own);
    // Without a beta.1 setup, nothing changes for anyone.
    expect(normalizeSettings({}, 37).obsScenes).toEqual(defaultObsAvatarSettings());
    expect(defaultSettings.obsScenes).toEqual(defaultObsAvatarSettings());
  });

  it('loadSettings reads the stored beta.1 setup for older settings only', () => {
    store.set(OBS_STORAGE_KEY, JSON.stringify(beta1Config));
    store.set('vtuber-lite-settings', JSON.stringify({ locale: 'es' }));
    store.set('vtuber-lite-settings-version', '37');
    expect(loadSettings().obsScenes.rules.map((rule) => rule.scene)).toEqual(['BRB', 'Game']);
    store.set('vtuber-lite-settings-version', '38');
    expect(loadSettings().obsScenes).toEqual(defaultObsAvatarSettings());
  });

  it('every existing profile (3D and PNGTuber) adopts it once; the library order is kept', () => {
    store.set(OBS_STORAGE_KEY, JSON.stringify(beta1Config));
    const mine = { ...defaultObsAvatarSettings(), streamLeaveScene: 'Own' };
    store.set('vtuber-lite-avatar-profiles', JSON.stringify([
      { id: 'a', name: 'Liqu', path: 'C:/a.vrm', kind: 'vrm', updatedAt: 3, settings: { ...defaultSettings, obsScenes: undefined } },
      { id: 'b', name: 'Sprite', path: 'png://rig', kind: 'png', updatedAt: 2, settings: { locale: 'en' } },
      { id: 'c', name: 'Already', path: 'C:/c.vrm', kind: 'vrm', updatedAt: 1, settings: { locale: 'en', obsScenes: mine } }
    ]));
    store.set('vtuber-lite-avatar-profiles-version', '15');
    const profiles = loadProfiles();
    expect(profiles.map((profile) => profile.id)).toEqual(['a', 'b', 'c']);
    expect(profiles.map((profile) => profile.updatedAt)).toEqual([3, 2, 1]);
    expect(profiles[0].settings.obsScenes.rules).toHaveLength(2);
    expect(profiles[1].settings.obsScenes.streamEnterScene).toBe('Live');
    expect(profiles[2].settings.obsScenes).toEqual(mine);
    expect(store.get('vtuber-lite-avatar-profiles-version')).toBe('16');
    // Each profile has its own copy: changing one does not change another.
    expect(profiles[0].settings.obsScenes).not.toBe(profiles[1].settings.obsScenes);
  });

  it('profiles already on version 16 are left alone', () => {
    store.set(OBS_STORAGE_KEY, JSON.stringify(beta1Config));
    store.set('vtuber-lite-avatar-profiles', JSON.stringify([{ id: 'a', name: 'A', path: 'C:/a.vrm', updatedAt: 1, settings: { locale: 'en' } }]));
    store.set('vtuber-lite-avatar-profiles-version', '16');
    expect(loadProfiles()[0].settings.obsScenes).toBeUndefined();
  });
});
