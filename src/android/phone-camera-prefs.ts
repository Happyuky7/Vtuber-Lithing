import { phoneCameraResolutions, PHONE_LINK_DEFAULT_PORT, type PhoneCameraFacing, type PhoneCameraResolution } from './phone-camera';

/**
 * "Use as PC camera" preferences, shared by the full-screen page and the
 * Settings section so both always show the same values. Stored under the key
 * the page has always used; the fields after `resolution` were added later and
 * fall back to their defaults when an older version saved the object.
 */

const storageKey = 'vtuber-lithing-phone-camera';
const changeEvent = 'vtuber-lithing-phone-camera-prefs';

export const phoneCameraFrameRates = [15, 24, 30] as const;
export type PhoneCameraFrameRate = typeof phoneCameraFrameRates[number];

export interface PhoneCameraPrefs {
  /** The PC last connected to; empty once forgotten. The pairing code is never stored. */
  host: string;
  port: number;
  facing: PhoneCameraFacing;
  /** `<width>x<height>`, one of phoneCameraResolutions. */
  resolution: string;
  frameRate: PhoneCameraFrameRate;
  /** Try to link again for about a minute when a working link drops. */
  autoReconnect: boolean;
  /** Hold a screen wake lock while linked. */
  keepAwake: boolean;
}

export const resolutionKey = (resolution: PhoneCameraResolution) => `${resolution.width}x${resolution.height}`;

export const defaultPhoneCameraPrefs: PhoneCameraPrefs = {
  host: '',
  port: PHONE_LINK_DEFAULT_PORT,
  facing: 'user',
  resolution: resolutionKey(phoneCameraResolutions[0]),
  frameRate: 30,
  autoReconnect: true,
  keepAwake: true
};

export function loadPhoneCameraPrefs(): PhoneCameraPrefs {
  let stored: Partial<Record<keyof PhoneCameraPrefs, unknown>> = {};
  try { stored = JSON.parse(localStorage.getItem(storageKey) ?? '{}') ?? {}; } catch { /* unreadable: defaults */ }
  const port = Number(stored.port);
  return {
    host: typeof stored.host === 'string' ? stored.host : defaultPhoneCameraPrefs.host,
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : defaultPhoneCameraPrefs.port,
    facing: stored.facing === 'environment' ? 'environment' : 'user',
    resolution: phoneCameraResolutions.some((option) => resolutionKey(option) === stored.resolution) ? stored.resolution as string : defaultPhoneCameraPrefs.resolution,
    frameRate: phoneCameraFrameRates.find((rate) => rate === stored.frameRate) ?? defaultPhoneCameraPrefs.frameRate,
    autoReconnect: typeof stored.autoReconnect === 'boolean' ? stored.autoReconnect : defaultPhoneCameraPrefs.autoReconnect,
    keepAwake: typeof stored.keepAwake === 'boolean' ? stored.keepAwake : defaultPhoneCameraPrefs.keepAwake
  };
}

/** Merges `patch` into the stored preferences and tells every open view. */
export function savePhoneCameraPrefs(patch: Partial<PhoneCameraPrefs>): PhoneCameraPrefs {
  const next = { ...loadPhoneCameraPrefs(), ...patch };
  try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* private storage unavailable */ }
  window.dispatchEvent(new CustomEvent<PhoneCameraPrefs>(changeEvent, { detail: next }));
  return next;
}

/** Runs `listener` whenever the preferences change; returns the unsubscribe. */
export function onPhoneCameraPrefs(listener: (prefs: PhoneCameraPrefs) => void): () => void {
  const handler = (event: Event) => listener((event as CustomEvent<PhoneCameraPrefs>).detail);
  window.addEventListener(changeEvent, handler);
  return () => window.removeEventListener(changeEvent, handler);
}

export function resolutionFromKey(key: string): PhoneCameraResolution {
  return phoneCameraResolutions.find((option) => resolutionKey(option) === key) ?? phoneCameraResolutions[0];
}
