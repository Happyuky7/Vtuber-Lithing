import { beforeEach, describe, expect, it, vi } from 'vitest';
import { repoFile, repoJson } from './helpers';

// The backend (app_updates.rs) is mocked; announce-only builds read the manifests through a mocked fetch. No network.
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => undefined) }));

import { checkForUpdate, compareVersions, officialDownloadPage, UpdateProblem } from '../src/app/update-checker';
import { APP_RELEASE_CHANNEL, APP_VERSION } from '../src/app/version';

describe('compareVersions', () => {
  it('compares releases numerically', () => {
    expect(compareVersions('1.2.0', '1.1.9')).toBe(1);
    expect(compareVersions('1.10.0', '1.9.0')).toBe(1);
    expect(compareVersions('1.1.0', '1.1.0')).toBe(0);
    expect(compareVersions('1.1', '1.1.0')).toBe(0);
    expect(compareVersions('v1.2.0', '1.2.0')).toBe(0);
    expect(compareVersions(' 1.2.0 ', '1.2.0+build.5')).toBe(0);
    expect(compareVersions('0.9.9', '1.0.0')).toBe(-1);
  });

  it('a pre-release sorts before its release and after the one before', () => {
    expect(compareVersions('1.2.0-beta.1', '1.2.0')).toBe(-1);
    expect(compareVersions('1.2.0', '1.2.0-beta.1')).toBe(1);
    expect(compareVersions('1.2.0-beta.1', '1.1.1')).toBe(1);
    expect(compareVersions('1.1.1-beta.2', '1.1.0')).toBe(1);
  });

  it('pre-release parts compare as semver', () => {
    expect(compareVersions('1.1.0-beta.10', '1.1.0-beta.2')).toBe(1);
    expect(compareVersions('1.1.0-alpha', '1.1.0-beta')).toBe(-1);
    expect(compareVersions('1.1.0-beta', '1.1.0-beta.1')).toBe(-1);
    expect(compareVersions('1.1.0-1', '1.1.0-beta')).toBe(-1);
    expect(compareVersions('1.1.0-rc.1', '1.1.0-beta.9')).toBe(1);
    expect(compareVersions('1.2.0-beta.1', '1.2.0-beta.1')).toBe(0);
  });

  it('is antisymmetric over a list of versions in order', () => {
    const ordered = ['1.0.0', '1.1.0-beta.1', '1.1.0-beta.2', '1.1.0-beta.10', '1.1.0', '1.1.1-beta.1', '1.1.1-beta.2', '1.1.1', '1.2.0-alpha.1', '1.2.0-beta.1', '1.2.0'];
    for (let i = 0; i < ordered.length; i++) for (let j = 0; j < ordered.length; j++) {
      expect(compareVersions(ordered[i], ordered[j]), `${ordered[i]} vs ${ordered[j]}`).toBe(Math.sign(i - j));
    }
  });
});

describe('the app version', () => {
  it('is the same in version.ts, package.json, tauri.conf.json and Cargo.toml', () => {
    expect(repoJson<{ version: string }>('package.json').version).toBe(APP_VERSION);
    expect(repoJson<{ version: string }>('src-tauri/tauri.conf.json').version).toBe(APP_VERSION);
    expect(repoFile('src-tauri/Cargo.toml').match(/^version = "([^"]+)"/m)?.[1]).toBe(APP_VERSION);
  });

  it('a pre-release is on the beta channel', () => {
    expect(APP_RELEASE_CHANNEL).toBe(APP_VERSION.includes('-') ? 'beta' : 'stable');
  });
});

describe('checkForUpdate', () => {
  const manifests: Record<string, unknown> = {};
  beforeEach(() => {
    for (const key of Object.keys(manifests)) delete manifests[key];
    invoke.mockReset();
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const name = url.endsWith('/beta.json') ? 'beta' : 'stable';
      const body = manifests[name];
      return body === undefined ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => body };
    }));
  });

  it('an official build takes the backend\'s answer', async () => {
    invoke.mockResolvedValueOnce({ version: '1.2.0', notes: 'n', downgrade: false });
    expect(await checkForUpdate('1.1.1', 'stable')).toMatchObject({ version: '1.2.0', installable: true, downgrade: false });
    expect(invoke).toHaveBeenCalledWith('update_check', { channel: 'stable' });
    invoke.mockResolvedValueOnce(null);
    expect(await checkForUpdate('1.2.0', 'stable')).toBeUndefined();
  });

  it('backend problems keep their code', async () => {
    invoke.mockRejectedValueOnce('paused: updates stopped');
    await expect(checkForUpdate('1.1.1')).rejects.toMatchObject({ code: 'paused' });
    invoke.mockRejectedValueOnce('weird');
    await expect(checkForUpdate('1.1.1')).rejects.toBeInstanceOf(UpdateProblem);
  });

  describe('a build that only announces (unsupported / manual)', () => {
    beforeEach(() => { invoke.mockRejectedValue('unsupported: not an official build'); });

    it('stable channel: a newer stable is offered, a beta is not', async () => {
      manifests.stable = { version: 'v1.2.0', notes: 'stable notes' };
      manifests.beta = { version: '1.3.0-beta.1' };
      expect(await checkForUpdate('1.1.1', 'stable')).toEqual({ version: '1.2.0', notes: 'stable notes', url: officialDownloadPage });
      expect(await checkForUpdate('1.2.0', 'stable')).toBeUndefined();
    });

    it('beta channel: the newer of beta and stable', async () => {
      manifests.stable = { version: '1.2.0' };
      manifests.beta = { version: '1.3.0-beta.1' };
      expect((await checkForUpdate('1.2.0', 'beta'))?.version).toBe('1.3.0-beta.1');
      manifests.beta = { version: '1.2.0-beta.3' };
      expect((await checkForUpdate('1.2.0-beta.3', 'beta'))?.version).toBe('1.2.0');
      // A missing beta.json is not an error.
      delete manifests.beta;
      expect((await checkForUpdate('1.1.1', 'beta'))?.version).toBe('1.2.0');
    });

    it('a beta on the stable channel goes back to the latest stable, even an older one', async () => {
      manifests.stable = { version: '1.1.1' };
      expect(await checkForUpdate('1.2.0-beta.1', 'stable')).toMatchObject({ version: '1.1.1', downgrade: true });
      // On the beta channel it stays.
      expect(await checkForUpdate('1.2.0-beta.1', 'beta')).toBeUndefined();
      // A stable build never downgrades.
      expect(await checkForUpdate('1.2.0', 'stable')).toBeUndefined();
    });

    it('an unreachable server is an UpdateProblem', async () => {
      await expect(checkForUpdate('1.1.1', 'stable')).rejects.toMatchObject({ code: 'unreachable' });
    });

    it('manual releases are announced the same way', async () => {
      invoke.mockRejectedValue('manual: install from the download page');
      manifests.stable = { version: '1.2.0' };
      expect((await checkForUpdate('1.1.1', 'stable'))?.url).toBe(officialDownloadPage);
    });
  });
});
