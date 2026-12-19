import { defaultSettings, usesLegacyLighting, type AppSettings } from './settings';
import type { AvatarSourceKind } from './avatar-source';
import { invoke } from '@tauri-apps/api/core';
import { legacyObsAvatarSettings, OBS_STORAGE_KEY } from '../extensions/obs-websocket/avatar-settings';

export interface AvatarProfile {
  id: string;
  name: string;
  path: string;
  kind?: AvatarSourceKind;
  preview?: string;
  updatedAt: number;
  settings: AppSettings;
}

const storageKey = 'vtuber-lite-avatar-profiles';
const profileVersionKey = 'vtuber-lite-avatar-profiles-version';
const profileVersion = 16;

export function loadProfiles(): AvatarProfile[] {
  try {
    let profiles = JSON.parse(localStorage.getItem(storageKey) ?? '[]') as AvatarProfile[];
    const storedVersion = Number(localStorage.getItem(profileVersionKey) ?? 0);
    if (storedVersion < profileVersion) {
      // Version 16 made the OBS scene setup per avatar: every profile saved before adopts the app-wide one.
      const legacyObs = storedVersion < 16 ? legacyObsAvatarSettings(localStorage.getItem(OBS_STORAGE_KEY)) : undefined;
      profiles = profiles.map((profile) => ({ ...profile, settings: {
        ...(legacyObs && profile.settings.obsScenes === undefined ? { obsScenes: structuredClone(legacyObs) } : {}),
        ...profile.settings,
        renderFpsLimit: storedVersion < 7 && profile.settings.performancePreset === 'balanced' ? 30 : profile.settings.renderFpsLimit,
        headSensitivity: storedVersion < 8 ? Math.max(profile.settings.headSensitivity ?? 1.2, 1.2) : profile.settings.headSensitivity,
        mirrorFaceTracking: profile.settings.mirrorFaceTracking ?? true,
        idleAnimation: profile.settings.idleAnimation ?? true,
        trackingStability: profile.settings.trackingStability ?? defaultSettings.trackingStability,
        faceTrackingFps: storedVersion < 12 && profile.settings.performancePreset === 'balanced' && (profile.settings.faceTrackingFps ?? 20) <= 20 ? 30 : profile.settings.faceTrackingFps ?? defaultSettings.faceTrackingFps,
        bodyMovementRange: profile.settings.bodyMovementRange ?? defaultSettings.bodyMovementRange,
        handMovementRange: profile.settings.handMovementRange ?? 1.35,
        accessories: Array.isArray(profile.settings.accessories) ? profile.settings.accessories : [],
        avatarTransform: storedVersion < 8
          ? { ...profile.settings.avatarTransform, rotationX: defaultSettings.avatarTransform.rotationX, rotationY: 0, rotationZ: 0 }
          : profile.settings.avatarTransform,
        lighting: usesLegacyLighting(profile.settings.lighting) ? { ...defaultSettings.lighting } : profile.settings.lighting
      } }));
      localStorage.setItem(storageKey, JSON.stringify(profiles));
      localStorage.setItem(profileVersionKey, String(profileVersion));
    }
    return profiles.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch { return []; }
}

export function saveProfile(profile: AvatarProfile): AvatarProfile {
  const profiles = loadProfiles();
  const index = profiles.findIndex((item) => item.id === profile.id || item.path === profile.path);
  const saved = { ...profile, id: index >= 0 ? profiles[index].id : profile.id, updatedAt: Date.now() };
  if (index >= 0) profiles[index] = saved; else profiles.push(saved);
  localStorage.setItem(storageKey, JSON.stringify(profiles));
  void invoke('save_avatar_profile_json', {
    id: saved.id,
    profile: {
      id: saved.id,
      name: saved.name,
      path: saved.path,
      kind: saved.kind ?? 'vrm',
      updatedAt: saved.updatedAt,
      settings: saved.settings
    }
  }).catch(() => undefined);
  return saved;
}

export function findProfile(id: string): AvatarProfile | undefined {
  return loadProfiles().find((profile) => profile.id === id);
}

export function deleteProfile(id: string): void {
  localStorage.setItem(storageKey, JSON.stringify(loadProfiles().filter((profile) => profile.id !== id)));
  void invoke('delete_avatar_profile_json', { id }).catch(() => undefined);
}

export function profileNameFromPath(path: string): string {
  return path.split(/[\\/]/).pop()?.replace(/\.vrm$/i, '') || 'Avatar';
}
