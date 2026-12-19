/**
 * OBS WebSocket: the part of the module's settings that belongs to one avatar (scene rules,
 * scene hotkeys, Stream mode scenes), kept in each profile's AppSettings as `obsScenes`.
 * The connection (address, port, auto-connect; the password in the credential store) stays
 * app-wide. Pure: no page and no storage, so it can be tested on its own.
 */
import type { SceneHotkey, SceneRule } from './protocol';
import { OBS_DEFAULT_HOST, OBS_DEFAULT_PORT } from './protocol';

export interface ObsAvatarSettings {
  hotkeys: SceneHotkey[];
  rules: SceneRule[];
  streamEnterScene: string;
  streamLeaveScene: string;
}

export interface ObsConnectionSettings {
  host: string;
  port: number;
  /** Set by Connect, cleared by Disconnect: reconnects when the app starts with the module on. */
  autoConnect: boolean;
}

/** Where 1.2.0-beta.1 kept everything (the per-avatar parts too); now only the connection. */
export const OBS_STORAGE_KEY = 'kyntrum-obs-websocket';

/** What kind of avatar is on stage, for which rule fields apply. */
export type ObsAvatarKind = 'vrm' | 'png' | 'none';

export function defaultObsAvatarSettings(): ObsAvatarSettings {
  return { hotkeys: [], rules: [], streamEnterScene: '', streamLeaveScene: '' };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const text = (value: unknown, max = 256): string => typeof value === 'string' ? value.slice(0, max) : '';
const validId = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0;

/** Keeps well-formed rows only (a hand edit, a damaged or foreign file); ids stay unique. */
export function normalizeObsAvatarSettings(value: unknown): ObsAvatarSettings {
  if (!isObject(value)) return defaultObsAvatarSettings();
  const ids = new Set<number>();
  const uniqueId = (id: unknown): number => {
    let next = validId(id) && !ids.has(id) ? id : Math.max(0, ...ids) + 1;
    while (ids.has(next)) next++;
    ids.add(next);
    return next;
  };
  const hotkeys = (Array.isArray(value.hotkeys) ? value.hotkeys : []).filter(isObject).slice(0, 100)
    .map((hotkey): SceneHotkey => ({ id: uniqueId(hotkey.id), key: text(hotkey.key, 32), scene: text(hotkey.scene) }));
  ids.clear();
  const rules = (Array.isArray(value.rules) ? value.rules : []).filter(isObject).slice(0, 100)
    .map((rule): SceneRule => ({
      id: uniqueId(rule.id),
      enabled: rule.enabled !== false,
      scene: text(rule.scene),
      expression: text(rule.expression),
      pngEmotion: text(rule.pngEmotion, 32)
    }));
  return { hotkeys, rules, streamEnterScene: text(value.streamEnterScene), streamLeaveScene: text(value.streamLeaveScene) };
}

/** True when there is anything to keep (an empty setup is the same as none). */
export function hasObsAvatarSettings(value: ObsAvatarSettings): boolean {
  return value.hotkeys.length > 0 || value.rules.length > 0 || value.streamEnterScene !== '' || value.streamLeaveScene !== '';
}

/**
 * The per-avatar parts of the global configuration 1.2.0-beta.1 saved (raw JSON text of
 * OBS_STORAGE_KEY), or undefined when it had none: the setup every existing profile adopts.
 */
export function legacyObsAvatarSettings(raw: string | null | undefined): ObsAvatarSettings | undefined {
  if (!raw) return undefined;
  try {
    const settings = normalizeObsAvatarSettings(JSON.parse(raw));
    return hasObsAvatarSettings(settings) ? settings : undefined;
  } catch { return undefined; }
}

/** The connection part of the stored configuration (raw JSON text), with defaults for anything missing or wrong. */
export function obsConnectionSettings(raw: string | null | undefined): ObsConnectionSettings {
  const fallback: ObsConnectionSettings = { host: OBS_DEFAULT_HOST, port: OBS_DEFAULT_PORT, autoConnect: false };
  try {
    const stored = JSON.parse(raw ?? 'null') as unknown;
    if (!isObject(stored)) return fallback;
    return {
      host: typeof stored.host === 'string' && stored.host.trim() ? stored.host.slice(0, 256) : fallback.host,
      port: Number.isInteger(stored.port) && (stored.port as number) > 0 && (stored.port as number) < 65536 ? stored.port as number : fallback.port,
      autoConnect: stored.autoConnect === true
    };
  } catch { return fallback; }
}

/**
 * The text to store for a new connection: the connection fields over what is there. The
 * beta.1 per-avatar fields stay in it untouched, so going back to that build keeps its setup.
 */
export function storedObsConnection(raw: string | null | undefined, connection: ObsConnectionSettings): string {
  let stored: Record<string, unknown> = {};
  try { const parsed = JSON.parse(raw ?? 'null') as unknown; if (isObject(parsed)) stored = parsed; } catch { /* replaced */ }
  return JSON.stringify({ ...stored, ...connection });
}

/**
 * Which rule fields a rule row shows: a 3D avatar's expression, a PNGTuber's emotion. With no
 * avatar on stage (Live2D, the home screen) both stay, so nothing saved is hidden from editing.
 */
export function obsRuleFields(kind: ObsAvatarKind): { expression: boolean; pngEmotion: boolean } {
  if (kind === 'vrm') return { expression: true, pngEmotion: false };
  if (kind === 'png') return { expression: false, pngEmotion: true };
  return { expression: true, pngEmotion: true };
}
