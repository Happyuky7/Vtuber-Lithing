/**
 * Calibration profiles: named snapshots of what tracking has learned about the
 * user's face, glasses, room light and camera ("Day", "Night + glasses"), to
 * switch between in one click instead of calibrating again.
 *
 * They live with the app-wide settings (this machine, every avatar), not in an
 * avatar profile: the eyes behind glasses at night are the same whichever
 * avatar is open. Nothing that shapes the avatar's motion (intensities, ranges,
 * mapping) is included; the hand calibration is, because it measures the user
 * and the camera (where the wrists sit in a reference pose), not the avatar.
 */
import type { Translate } from '../locales';
import { defaultSettings, type AppSettings } from './settings';
import { normalizeEyeCalibration, type EyeCalibration } from './eye-openness';
import { normalizeGazeCalibration, type GazeCalibration } from './gaze';
import { normalizeHandCalibration, type HandCalibration } from './hand-calibration';
import { defaultCheekCalibration, defaultTongueCalibration } from './perfect-sync';

/** Bumped when CalibrationData changes shape; normalizeCalibrationData migrates older entries. */
export const CALIBRATION_PROFILE_VERSION = 1;
const MAX_PROFILES = 20;
const MAX_NAME = 60;
/** The built-in profile with the factory calibration; never stored, renamed or deleted. */
export const DEFAULT_CALIBRATION_PROFILE = 'builtin:default';

/** The factory calibration: nothing learned yet and every level at its default. */
export function defaultCalibrationData(): CalibrationData {
  return normalizeCalibrationData({});
}

export interface CalibrationData {
  /** Calibrate eyes: the lids open and closed, which glasses and dim light shift most. */
  eyeCalibration: EyeCalibration | null;
  /** Calibrate pupils and Automatic pupils. */
  gazeCalibration: GazeCalibration | null;
  gazeAuto: boolean;
  /** Calibrate hands (experimental): the user's reach and the camera's view of it. */
  handCalibration: HandCalibration | null;
  eyeOpenness: number;
  glassesTrackingMode: boolean;
  lowLightMode: boolean;
  highLightMode: boolean;
  /** More smoothing hides the jitter of a noisy, dark image. */
  trackingStability: number;
  /** Native engine: exposure priority off in low light. */
  keepCameraFrameRate: boolean;
  /** Perfect Sync tongue and cheek captures: image levels, so they follow the light, not the avatar. */
  tongueLevels: { inLevel: number; outLevel: number };
  cheekLevels: { relaxedLevel: number; puffedLevel: number };
}

export interface CalibrationProfile {
  id: string;
  name: string;
  updatedAt: number;
  version: number;
  data: CalibrationData;
}

/** Settings a calibration profile writes; a patch touching one may change whether the active profile still matches. */
export const CALIBRATION_SETTING_KEYS: ReadonlyArray<keyof AppSettings> = ['eyeCalibration', 'gazeCalibration', 'gazeAuto', 'handCalibration', 'eyeOpenness', 'glassesTrackingMode', 'lowLightMode', 'highLightMode', 'trackingStability', 'keepCameraFrameRate', 'perfectSync'];

export function touchesCalibration(patch: Partial<AppSettings>): boolean {
  return CALIBRATION_SETTING_KEYS.some((key) => key in patch);
}

export function captureCalibration(settings: AppSettings): CalibrationData {
  return normalizeCalibrationData({
    eyeCalibration: settings.eyeCalibration,
    gazeCalibration: settings.gazeCalibration,
    gazeAuto: settings.gazeAuto,
    handCalibration: settings.handCalibration,
    eyeOpenness: settings.eyeOpenness,
    glassesTrackingMode: settings.glassesTrackingMode,
    lowLightMode: settings.lowLightMode,
    highLightMode: settings.highLightMode,
    trackingStability: settings.trackingStability,
    keepCameraFrameRate: settings.keepCameraFrameRate,
    tongueLevels: { inLevel: settings.perfectSync.tongue.inLevel, outLevel: settings.perfectSync.tongue.outLevel },
    cheekLevels: { relaxedLevel: settings.perfectSync.cheeks.relaxedLevel, puffedLevel: settings.perfectSync.cheeks.puffedLevel }
  });
}

/** The settings patch that applies `data` over `settings` (the Perfect Sync levels merge into its own tuning). */
export function calibrationPatch(data: CalibrationData, settings: Pick<AppSettings, 'perfectSync'>): Partial<AppSettings> {
  const copy = structuredClone(data);
  return {
    eyeCalibration: copy.eyeCalibration,
    gazeCalibration: copy.gazeCalibration,
    gazeAuto: copy.gazeAuto,
    handCalibration: copy.handCalibration,
    eyeOpenness: copy.eyeOpenness,
    glassesTrackingMode: copy.glassesTrackingMode,
    lowLightMode: copy.lowLightMode,
    highLightMode: copy.highLightMode,
    trackingStability: copy.trackingStability,
    keepCameraFrameRate: copy.keepCameraFrameRate,
    perfectSync: {
      ...settings.perfectSync,
      tongue: { ...settings.perfectSync.tongue, ...copy.tongueLevels },
      cheeks: { ...settings.perfectSync.cheeks, ...copy.cheekLevels }
    }
  };
}

/**
 * While a calibration profile is in use it follows the user from avatar to
 * avatar: opening or creating one keeps the calibration in use now instead of
 * the one the avatar was last saved with. With none in use, avatars keep their own.
 */
export function carriedCalibration(activeId: string, from: AppSettings, into: Pick<AppSettings, 'perfectSync'>): Partial<AppSettings> {
  return activeId ? calibrationPatch(captureCalibration(from), into) : {};
}

export function sameCalibration(a: CalibrationData, b: CalibrationData): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function finite(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Validates one snapshot (an imported file can hold anything) and migrates it from `version`. */
export function normalizeCalibrationData(value: unknown, _version = CALIBRATION_PROFILE_VERSION): CalibrationData {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const tongue = (raw.tongueLevels ?? {}) as Record<string, unknown>;
  const cheeks = (raw.cheekLevels ?? {}) as Record<string, unknown>;
  const tongueDefaults = defaultTongueCalibration();
  const cheekDefaults = defaultCheekCalibration();
  const inLevel = finite(tongue.inLevel, 0, 1, tongueDefaults.inLevel);
  const relaxedLevel = finite(cheeks.relaxedLevel, 0, 4, cheekDefaults.relaxedLevel);
  const puffedLevel = finite(cheeks.puffedLevel, 0, 4, cheekDefaults.puffedLevel);
  const lowLightMode = flag(raw.lowLightMode, defaultSettings.lowLightMode);
  return {
    eyeCalibration: normalizeEyeCalibration(raw.eyeCalibration) ?? null,
    gazeCalibration: normalizeGazeCalibration(raw.gazeCalibration) ?? null,
    gazeAuto: flag(raw.gazeAuto, defaultSettings.gazeAuto),
    // Profiles saved before the hand calibration have none.
    handCalibration: normalizeHandCalibration(raw.handCalibration) ?? null,
    eyeOpenness: finite(raw.eyeOpenness, 0, 1, defaultSettings.eyeOpenness),
    glassesTrackingMode: flag(raw.glassesTrackingMode, defaultSettings.glassesTrackingMode),
    lowLightMode,
    // The two light modes exclude each other, as in normalizeSettings.
    highLightMode: !lowLightMode && flag(raw.highLightMode, defaultSettings.highLightMode),
    trackingStability: finite(raw.trackingStability, 0, 1, defaultSettings.trackingStability),
    keepCameraFrameRate: flag(raw.keepCameraFrameRate, defaultSettings.keepCameraFrameRate),
    // Same bounds as normalizePerfectSync.
    tongueLevels: { inLevel, outLevel: Math.max(inLevel + 0.03, finite(tongue.outLevel, 0, 2, tongueDefaults.outLevel)) },
    cheekLevels: { relaxedLevel, puffedLevel: relaxedLevel > 0 && puffedLevel > relaxedLevel ? puffedLevel : 0 }
  };
}

/** Repairs the stored list (hand edits, a complete export from another build): unique ids, names, at most MAX_PROFILES. */
export function normalizeCalibrationProfiles(value: unknown): CalibrationProfile[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const profiles: CalibrationProfile[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const { id, name, updatedAt, version, data } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || !id || seen.has(id) || typeof name !== 'string' || !name.trim()) continue;
    seen.add(id);
    const from = typeof version === 'number' && Number.isFinite(version) ? Math.min(version, CALIBRATION_PROFILE_VERSION) : CALIBRATION_PROFILE_VERSION;
    profiles.push({
      id,
      name: name.trim().slice(0, MAX_NAME),
      updatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : 0,
      version: CALIBRATION_PROFILE_VERSION,
      data: normalizeCalibrationData(data, from)
    });
    if (profiles.length >= MAX_PROFILES) break;
  }
  return profiles;
}

export interface CalibrationProfilesDeps {
  t: Translate;
  profiles: () => CalibrationProfile[];
  activeId: () => string;
  /** Stores the list and the profile in use (app-wide settings). */
  store: (profiles: CalibrationProfile[], activeId: string) => void;
  settings: () => AppSettings;
  /** Applies a settings patch to the running tracker and the editor's controls. */
  apply: (patch: Partial<AppSettings>) => void;
  askText: (message: string, initial: string, confirmLabel: string) => Promise<string | undefined>;
  confirm: (message: string, confirmLabel: string, danger?: boolean) => Promise<boolean>;
  status: (message: string, error?: boolean) => void;
}

export interface CalibrationProfilesView {
  /** Re-reads the list and whether the current settings still match the profile in use. */
  refresh(): void;
  /** The app hotkey: the next profile in the list, Default included (Default when none is in use). */
  cycle(): void;
  /** Switches to a stored profile by id (the camera assistant's suggestion); unknown ids do nothing. */
  use(id: string): void;
  dispose(): void;
}

/** The Calibration profile row of the Face tracking panel. */
export function mountCalibrationProfiles(host: HTMLElement, deps: CalibrationProfilesDeps): CalibrationProfilesView {
  const { t } = deps;
  host.innerHTML = `<p class="subheading">${t('calibrationProfile')}</p>
    <div class="quick-row"><select data-cal-select aria-label="${t('calibrationProfile')}"></select><button type="button" class="secondary" data-cal-save>${t('calibrationProfileSaveAs')}</button></div>
    <div class="calibration-profile-actions" data-cal-actions><button type="button" class="secondary" data-cal-update>${t('calibrationProfileUpdate')}</button><button type="button" class="secondary" data-cal-rename>${t('calibrationProfileRename')}</button><button type="button" class="secondary" data-cal-delete>${t('delete')}</button></div>
    <p class="hint" data-cal-hint></p>`;
  const select = host.querySelector<HTMLSelectElement>('[data-cal-select]')!;
  const actions = host.querySelector<HTMLElement>('[data-cal-actions]')!;
  const updateButton = host.querySelector<HTMLButtonElement>('[data-cal-update]')!;
  const hint = host.querySelector<HTMLElement>('[data-cal-hint]')!;

  // The built-in Default heads the list; it is not part of the stored profiles.
  const builtIn = (): CalibrationProfile => ({ id: DEFAULT_CALIBRATION_PROFILE, name: t('calibrationProfileFactory'), updatedAt: 0, version: CALIBRATION_PROFILE_VERSION, data: defaultCalibrationData() });
  const all = () => [builtIn(), ...deps.profiles()];
  const active = () => all().find((profile) => profile.id === deps.activeId());
  const option = (value: string, label: string) => {
    const element = document.createElement('option');
    element.value = value;
    // Names are the user's own text.
    element.textContent = label;
    return element;
  };
  const refresh = () => {
    const current = active();
    const modified = current ? !sameCalibration(current.data, captureCalibration(deps.settings())) : false;
    select.replaceChildren(option('', t('calibrationProfileNone')), ...all().map((profile) => option(profile.id, profile.id === current?.id && modified ? `${profile.name} •` : profile.name)));
    select.value = current?.id ?? '';
    const factory = current?.id === DEFAULT_CALIBRATION_PROFILE;
    // Default cannot be updated, renamed or deleted; "Save as…" makes a copy of it.
    actions.hidden = !current || factory;
    updateButton.disabled = !modified;
    select.title = current ? '' : t('calibrationProfileNoneHint');
    hint.textContent = !current ? `${t('calibrationProfileNoneHint')} ${t('calibrationProfileHint')}` : factory ? (modified ? t('calibrationProfileFactoryModified') : t('calibrationProfileFactoryHint')) : modified ? t('calibrationProfileModified') : t('calibrationProfileInUse');
  };
  const use = (profile: CalibrationProfile | undefined) => {
    deps.store(deps.profiles(), profile?.id ?? '');
    if (profile) {
      deps.apply(calibrationPatch(profile.data, deps.settings()));
      deps.status(t('calibrationProfileApplied').replace('{name}', profile.name));
    }
    refresh();
  };
  const sameName = (name: string) => deps.profiles().find((profile) => profile.name.toLocaleLowerCase() === name.toLocaleLowerCase());

  select.addEventListener('change', () => use(all().find((profile) => profile.id === select.value)));
  host.querySelector('[data-cal-save]')!.addEventListener('click', async () => {
    const from = active();
    const name = (await deps.askText(t('calibrationProfileNameQuestion'), from && from.id !== DEFAULT_CALIBRATION_PROFILE ? from.name : `${t('calibrationProfileDefaultName')} ${deps.profiles().length + 1}`, t('save')))?.slice(0, MAX_NAME);
    if (!name) return;
    if (name.toLocaleLowerCase() === t('calibrationProfileFactory').toLocaleLowerCase()) { deps.status(t('calibrationProfileNameTaken'), true); return; }
    const existing = sameName(name);
    if (existing && !await deps.confirm(t('calibrationProfileReplace').replace('{name}', existing.name), t('save'))) return;
    if (!existing && deps.profiles().length >= MAX_PROFILES) { deps.status(t('calibrationProfileLimit'), true); return; }
    const saved: CalibrationProfile = { id: existing?.id ?? crypto.randomUUID(), name, updatedAt: Date.now(), version: CALIBRATION_PROFILE_VERSION, data: captureCalibration(deps.settings()) };
    deps.store(existing ? deps.profiles().map((profile) => profile.id === existing.id ? saved : profile) : [...deps.profiles(), saved], saved.id);
    deps.status(t('calibrationProfileSaved').replace('{name}', name));
    refresh();
  });
  updateButton.addEventListener('click', () => {
    const current = active();
    if (!current || current.id === DEFAULT_CALIBRATION_PROFILE) return;
    deps.store(deps.profiles().map((profile) => profile.id === current.id ? { ...profile, updatedAt: Date.now(), data: captureCalibration(deps.settings()) } : profile), current.id);
    deps.status(t('calibrationProfileSaved').replace('{name}', current.name));
    refresh();
  });
  host.querySelector('[data-cal-rename]')!.addEventListener('click', async () => {
    const current = active();
    if (!current || current.id === DEFAULT_CALIBRATION_PROFILE) return;
    const name = (await deps.askText(t('calibrationProfileNameQuestion'), current.name, t('calibrationProfileRename')))?.slice(0, MAX_NAME);
    if (!name || name === current.name) return;
    const clash = sameName(name);
    if (clash && clash.id !== current.id) { deps.status(t('calibrationProfileNameTaken'), true); return; }
    deps.store(deps.profiles().map((profile) => profile.id === current.id ? { ...profile, name } : profile), current.id);
    refresh();
  });
  host.querySelector('[data-cal-delete]')!.addEventListener('click', async () => {
    const current = active();
    if (!current || current.id === DEFAULT_CALIBRATION_PROFILE || !await deps.confirm(t('calibrationProfileDeleteConfirm').replace('{name}', current.name), t('delete'), true)) return;
    // The settings stay as they are; only the saved copy goes.
    deps.store(deps.profiles().filter((profile) => profile.id !== current.id), '');
    refresh();
  });
  refresh();

  return {
    refresh,
    cycle() {
      // Default is part of the cycle, so the hotkey always has somewhere to go.
      const profiles = all();
      const index = profiles.findIndex((profile) => profile.id === deps.activeId());
      use(profiles[(index + 1) % profiles.length]);
    },
    use(id) {
      const profile = all().find((entry) => entry.id === id);
      if (profile) use(profile);
    },
    dispose() { host.replaceChildren(); }
  };
}
