import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installMemoryStorage, repoFile } from './helpers';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { HANDOVER_KEYS, handoverDocument, handoverItems, HandoverWriter, withoutSecrets } from '../src/app/handover';
import { defaultApplicationSettings } from '../src/app/app-settings';
import { defaultSettings } from '../src/app/settings';

interface Handover { app: string; kind: string; version: number; appVersion: string; createdAt: string; libraryDir?: string; localStorage: Record<string, string> }

let storage: Map<string, string>;
const written = () => invoke.mock.calls.filter(([command]) => command === 'write_handover').map(([, args]) => JSON.parse((args as { json: string }).json) as Handover);

beforeEach(() => {
  storage = installMemoryStorage();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => command === 'library_root' ? '/home/me/.local/share/VtuberLithing/library' : undefined);
});

describe('handover.json', () => {
  it('has the documented shape, with every text as it is stored', async () => {
    const profiles = JSON.stringify([{ id: 'a1', name: 'Girl', path: 'library://avatars/a-1/girl.vrm', kind: 'vrm', updatedAt: 1, settings: { armRestAngle: 60 } }]);
    storage.set('vtuber-lite-settings', '{"armRestAngle":68}');
    storage.set('vtuber-lite-settings-version', '38');
    storage.set('vtuber-lite-avatar-profiles', profiles);
    storage.set('vtuber-lite-pngtuber:abc', '{"paths":{"idle":"/home/me/mochi.png"}}');
    await new HandoverWriter().update();
    const [file] = written();
    expect(file).toMatchObject({ app: 'Vtuber-Lithing', kind: 'handover', version: 1, libraryDir: '/home/me/.local/share/VtuberLithing/library' });
    expect(new Date(file.createdAt).toISOString()).toBe(file.createdAt);
    expect(file.localStorage).toEqual(Object.fromEntries(storage));
  });

  it('never has secrets, whichever key or field they are in', async () => {
    const canary = 'CANARY-SECRET';
    for (const key of ['kyntrum-twitch-auth', 'kyntrum-youtube-api-key', 'kyntrum-obs-websocket-password', 'some-plugin:login']) storage.set(key, canary);
    storage.set('vtuber-lite-settings', '{}');
    storage.set('vtuber-lite-application-settings', JSON.stringify({ locale: 'es', vtubeStudioToken: canary }));
    storage.set('kyntrum-stream-integrations', JSON.stringify({ youtubeApiKey: canary, twitchAuto: true, rules: [{ id: 'r', accessToken: canary }] }));
    storage.set('kyntrum-obs-websocket', JSON.stringify({ host: '127.0.0.1', port: 4455, password: canary }));
    storage.set('vtuber-lite-extensions', `not json ${canary}`);
    await new HandoverWriter().update();
    const [file] = written();
    expect(JSON.stringify(file)).not.toContain(canary);
    expect(JSON.parse(file.localStorage['vtuber-lite-application-settings'])).toEqual({ locale: 'es' });
    expect(JSON.parse(file.localStorage['kyntrum-stream-integrations'])).toEqual({ twitchAuto: true, rules: [{ id: 'r' }] });
    expect(JSON.parse(file.localStorage['kyntrum-obs-websocket'])).toEqual({ host: '127.0.0.1', port: 4455 });
  });

  it('takes nothing from the settings but the VTube Studio token', () => {
    const settings = JSON.stringify(defaultSettings);
    expect(withoutSecrets(settings)).toBe(settings);
    const { vtubeStudioToken: _token, ...rest } = defaultApplicationSettings;
    expect(JSON.parse(withoutSecrets(JSON.stringify(defaultApplicationSettings))!)).toEqual(JSON.parse(JSON.stringify(rest)));
  });

  it('is written once per change, not at every look', async () => {
    const writer = new HandoverWriter();
    storage.set('vtuber-lite-settings', '{"a":1}');
    await writer.update();
    await writer.update();
    storage.set('some-plugin:counter', '2');
    await writer.update();
    expect(written()).toHaveLength(1);
    storage.set('vtuber-lite-settings', '{"a":2}');
    await writer.update();
    expect(written()).toHaveLength(2);
  });

  it('empty storage does not replace an earlier file', async () => {
    storage.set('vtuber-lite-application-settings', '{}');
    await new HandoverWriter().update();
    expect(written()).toHaveLength(0);
  });

  it('a failure never throws, and is not retried forever', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    invoke.mockImplementation(async () => { throw new Error('disk full'); });
    storage.set('vtuber-lite-settings', '{"a":1}');
    const writer = new HandoverWriter();
    for (let look = 0; look < 10; look++) await writer.update();
    expect(written()).toHaveLength(3);
    expect(written()[0], 'the library folder is optional').not.toHaveProperty('libraryDir');
    invoke.mockImplementation(async () => undefined);
    storage.set('vtuber-lite-settings', '{"a":2}');
    await writer.update();
    expect(written()).toHaveLength(4);
  });

  it('page and backend allow the same keys', () => {
    const rust = repoFile('src-tauri/src/handover.rs');
    const keys = JSON.parse(`[${/const KEYS: \[&str; \d+\] = \[([^\]]*?),?\s*\]/.exec(rust)![1]}]`) as string[];
    expect([...HANDOVER_KEYS].sort()).toEqual(keys.sort());
    storage.set('kyntrum-twitch-auth', 'x');
    storage.set('vtuber-lite-pngtuber:a', '{}');
    expect(Object.keys(handoverItems(localStorage))).toEqual(['vtuber-lite-pngtuber:a']);
    expect(JSON.parse(handoverDocument({}, { appVersion: '1', createdAt: '' }))).not.toHaveProperty('libraryDir');
  });
});
