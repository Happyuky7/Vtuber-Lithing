import type { Locale } from './settings';
import { detectLocale, isSupportedLocale } from '../locales';
import { DEFAULT_CALIBRATION_PROFILE, normalizeCalibrationProfiles, type CalibrationProfile } from './calibration-profiles';
import { normalizeAccessibility, type InterfaceScale, type ReduceMotion, type TextScale } from './accessibility';
import { firstRunAssistantState, isFreshInstall, type FirstRunAssistantState } from './first-run-assistant';

export interface ApplicationSettings {
  locale: Locale;
  autoSave: boolean;
  profilePreviewsEnabled: boolean;
  confirmProfileDelete: boolean;
  enableExtensions: boolean;
  resetHotkey: string;
  streamHotkey: string;
  toggleUiHotkey: string;
  centerHotkey: string;
  calibrateHotkey: string;
  /** Switches to the next calibration profile; '' unassigned. */
  calibrationProfileHotkey: string;
  renderPowerPreference: 'high-performance' | 'default' | 'low-power';
  streamResolution:
  | 'window'
  | '640x360'
  | '854x480'
  | '960x540'
  | '1024x576'
  | '1280x720'
  | '1600x900'
  | '1920x1080';
  accentTheme: 'cyan' | 'purple' | 'red' | 'green' | 'orange' | 'blue';
  tutorialCompleted: boolean;
  /**
   * First-run assistant (experimental, 1.2.0): `pending` opens it once the tutorial closes.
   * Decided once, on the first start of 1.2.0 or later: only a fresh install gets `pending`.
   */
  firstRunAssistant: FirstRunAssistantState;
  trackingDeviceName: string;
  graphicsAdapterName: string;
  /** Ask GitHub for a newer release at startup, at most every few hours. */
  checkForUpdates: boolean;
  /** `beta` also offers pre-releases (beta.json on the update server); `stable` only releases. */
  updateChannel: UpdateChannel;
  lastUpdateCheck: number;
  /** A release the user chose to skip; it is not announced again. */
  skippedUpdateVersion: string;
  /** A newer version the last check found and that is not installed yet ('' when none): asked about again at the next start. */
  pendingUpdateVersion: string;
  /** Offer the Android app as a tracking camera over the LAN. Off hides it and never starts the server. */
  phoneCameraEnabled: boolean;
  /** First port the phone link server tries; the next nine are fallbacks when it is busy. */
  phoneCameraPort: number;
  /** Start face tracking as soon as the phone's video arrives. */
  phoneCameraAutoStart: boolean;
  /** Resolution asked of the phone once its video flows; `phone` leaves the choice to the phone. */
  phoneCameraQuality: PhoneCameraQuality;
  /** VTube Studio's API port (Settings → General there; 8001 by default). */
  vtubeStudioPort: number;
  /** The token VTube Studio gave when the user allowed the plugin; '' asks again. */
  vtubeStudioToken: string;
  /**
   * Copy picked avatars, models and images into the app library (Settings → Imported files).
   * Off, the app loads them from where they are, from a list only the backend writes.
   */
  copyImportedFiles: boolean;
  /** The Debug tab, its stage overlay and the HUD's rate counters. Off, none of them can be opened. */
  showDebugTools: boolean;
  /** Ask before any view shows the real camera image (camera-privacy.ts); off shows it without asking. */
  warnBeforeCameraImage: boolean;
  /**
   * Settings → Privacy → Share anonymous hardware specs (HARDWARE_SURVEY_POLICY.md). `ask`
   * until the user answers the one-time question; only `yes` ever sends.
   */
  hardwareSurvey: HardwareSurveyChoice;
  /** When the last report was accepted (ms), and the hash of the hardware it described. */
  hardwareSurveyLastSent: number;
  hardwareSurveyLastHash: string;
  /** Tracking → Calibration profile: named calibrations of this machine's user, camera and room (calibration-profiles.ts). */
  calibrationProfiles: CalibrationProfile[];
  /** The calibration profile in use ('' none); while set, it follows the user across avatars. */
  activeCalibrationProfile: string;
  /** Settings → Accessibility (accessibility.ts): interface motion, size, contrast, focus and links. */
  reduceMotion: ReduceMotion;
  interfaceScale: InterfaceScale;
  /** Text only, on top of the interface size; `system` (Android) follows the phone's font size. */
  textScale: TextScale;
  highContrast: boolean;
  alwaysShowFocus: boolean;
  underlineLinks: boolean;
  /** A short vibration on key actions (Android): tracking, recording, saving, switching profile. */
  haptics: boolean;
}

export type HardwareSurveyChoice = 'ask' | 'yes' | 'no';

export type UpdateChannel = 'stable' | 'beta';

export type PhoneCameraQuality = 'phone' | '640x480' | '854x480' | '960x540' | '1280x720' | '1920x1080';
/** Sizes the PC may ask the phone for; the phone takes the closest its camera offers. */
export const phoneCameraQualities: readonly PhoneCameraQuality[] = ['phone', '640x480', '854x480', '960x540', '1280x720', '1920x1080'];
export const PHONE_CAMERA_DEFAULT_PORT = 47830;
/** Ports below 1024 need elevated rights; the Rust server refuses them too. */
export const PHONE_CAMERA_MIN_PORT = 1024;
export const PHONE_CAMERA_MAX_PORT = 65535;

export function isValidPhoneCameraPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= PHONE_CAMERA_MIN_PORT && port <= PHONE_CAMERA_MAX_PORT;
}

const storageKey = 'vtuber-lite-application-settings';
export const defaultApplicationSettings: ApplicationSettings = {
  locale: 'en',
  autoSave: true,
  profilePreviewsEnabled: true,
  confirmProfileDelete: true,
  enableExtensions: true,
  resetHotkey: 'R',
  streamHotkey: 'F10',
  toggleUiHotkey: 'F9',
  centerHotkey: 'C',
  calibrateHotkey: 'K',
  calibrationProfileHotkey: '',
  renderPowerPreference: 'high-performance',
  streamResolution: '1280x720',
  accentTheme: 'cyan',
  tutorialCompleted: false,
  firstRunAssistant: 'done',
  trackingDeviceName: '',
  graphicsAdapterName: '',
  checkForUpdates: true,
  updateChannel: 'stable',
  lastUpdateCheck: 0,
  skippedUpdateVersion: '',
  pendingUpdateVersion: '',
  phoneCameraEnabled: true,
  phoneCameraPort: PHONE_CAMERA_DEFAULT_PORT,
  phoneCameraAutoStart: true,
  phoneCameraQuality: 'phone',
  vtubeStudioPort: 8001,
  vtubeStudioToken: '',
  copyImportedFiles: true,
  showDebugTools: true,
  warnBeforeCameraImage: true,
  hardwareSurvey: 'ask',
  hardwareSurveyLastSent: 0,
  hardwareSurveyLastHash: '',
  calibrationProfiles: [],
  activeCalibrationProfile: '',
  reduceMotion: 'auto',
  interfaceScale: 100,
  textScale: 'system',
  highContrast: false,
  alwaysShowFocus: false,
  underlineLinks: false,
  haptics: true
};

export function loadApplicationSettings(): ApplicationSettings {
  // Until a language is chosen, follow the system one when it is translated.
  const initialLocale = detectLocale(navigator.languages?.length ? navigator.languages : [navigator.language ?? '']) ?? defaultApplicationSettings.locale;
  try {
    const raw = localStorage.getItem(storageKey);
    const stored = JSON.parse(raw ?? '{}') as Partial<ApplicationSettings>;
    if (stored.firstRunAssistant !== 'pending' && stored.firstRunAssistant !== 'done') {
      // Decided now, before this start saves anything, and stored at once so the answer holds
      // even if the app closes before anything else is saved (the rest still follows the defaults).
      stored.firstRunAssistant = firstRunAssistantState(stored.firstRunAssistant, isFreshInstall({
        applicationSettings: raw,
        settings: localStorage.getItem('vtuber-lite-settings'),
        profiles: localStorage.getItem('vtuber-lite-avatar-profiles')
      }));
      localStorage.setItem(storageKey, JSON.stringify(stored));
    }
    const settings = { ...defaultApplicationSettings, locale: initialLocale, ...stored };
    if (!isSupportedLocale(settings.locale)) settings.locale = initialLocale;
    return sanitizePhoneCamera(settings);
  }
  catch { return { ...defaultApplicationSettings, locale: initialLocale }; }
}

/**
 * Settings saved before the phone camera existed lack these fields and take the
 * defaults through the spread above; this also repairs values edited by hand.
 */
function sanitizePhoneCamera(settings: ApplicationSettings): ApplicationSettings {
  repairApplicationTypes(settings);
  if (typeof settings.phoneCameraEnabled !== 'boolean') settings.phoneCameraEnabled = defaultApplicationSettings.phoneCameraEnabled;
  if (typeof settings.phoneCameraAutoStart !== 'boolean') settings.phoneCameraAutoStart = defaultApplicationSettings.phoneCameraAutoStart;
  if (!isValidPhoneCameraPort(settings.phoneCameraPort)) settings.phoneCameraPort = PHONE_CAMERA_DEFAULT_PORT;
  if (!phoneCameraQualities.includes(settings.phoneCameraQuality)) settings.phoneCameraQuality = defaultApplicationSettings.phoneCameraQuality;
  if (!isValidPhoneCameraPort(settings.vtubeStudioPort)) settings.vtubeStudioPort = defaultApplicationSettings.vtubeStudioPort;
  if (typeof settings.vtubeStudioToken !== 'string') settings.vtubeStudioToken = '';
  if (typeof settings.copyImportedFiles !== 'boolean') settings.copyImportedFiles = true;
  if (typeof settings.showDebugTools !== 'boolean') settings.showDebugTools = defaultApplicationSettings.showDebugTools;
  if (typeof settings.warnBeforeCameraImage !== 'boolean') settings.warnBeforeCameraImage = defaultApplicationSettings.warnBeforeCameraImage;
  if (settings.updateChannel !== 'beta') settings.updateChannel = 'stable';
  // Anything but an explicit yes or no (a hand edit, a damaged file) asks again rather than sending.
  if (!['ask', 'yes', 'no'].includes(settings.hardwareSurvey)) settings.hardwareSurvey = 'ask';
  if (typeof settings.hardwareSurveyLastSent !== 'number' || !Number.isFinite(settings.hardwareSurveyLastSent)) settings.hardwareSurveyLastSent = 0;
  if (typeof settings.hardwareSurveyLastHash !== 'string') settings.hardwareSurveyLastHash = '';
  // Calibration profiles arrived in 1.1.0; older settings start with none.
  if (typeof settings.calibrationProfileHotkey !== 'string') settings.calibrationProfileHotkey = '';
  settings.calibrationProfiles = normalizeCalibrationProfiles(settings.calibrationProfiles);
  if (settings.activeCalibrationProfile !== DEFAULT_CALIBRATION_PROFILE && !settings.calibrationProfiles.some((profile) => profile.id === settings.activeCalibrationProfile)) settings.activeCalibrationProfile = '';
  normalizeAccessibility(settings);
  return settings;
}

export const STREAM_RESOLUTIONS: readonly ApplicationSettings['streamResolution'][] = ['window', '640x360', '854x480', '960x540', '1024x576', '1280x720', '1600x900', '1920x1080'];
export const ACCENT_THEMES: readonly ApplicationSettings['accentTheme'][] = ['cyan', 'purple', 'red', 'green', 'orange', 'blue'];
const applicationChoices: Partial<Record<keyof ApplicationSettings, readonly unknown[]>> = {
  renderPowerPreference: ['high-performance', 'default', 'low-power'],
  streamResolution: STREAM_RESOLUTIONS,
  accentTheme: ACCENT_THEMES
};
/** Checked on their own (sanitizePhoneCamera, normalizeAccessibility, the locale and first-run checks in loadApplicationSettings). */
const checkedElsewhere = new Set<keyof ApplicationSettings>(['locale', 'firstRunAssistant', 'updateChannel', 'hardwareSurvey', 'phoneCameraQuality', 'phoneCameraPort', 'vtubeStudioPort', 'calibrationProfiles', 'reduceMotion', 'interfaceScale', 'textScale']);

/**
 * Hand-edited or damaged values of the wrong type get the default: switches must be true/false,
 * hotkeys and names text, times finite numbers, and choices one this version knows.
 */
function repairApplicationTypes(settings: ApplicationSettings): void {
  const target = settings as unknown as Record<string, unknown>;
  for (const [field, fallback] of Object.entries(defaultApplicationSettings)) {
    if (checkedElsewhere.has(field as keyof ApplicationSettings)) continue;
    const value = target[field];
    const choices = applicationChoices[field as keyof ApplicationSettings];
    if (choices) { if (!choices.includes(value)) target[field] = fallback; }
    else if (typeof fallback === 'number') { if (typeof value !== 'number' || !Number.isFinite(value)) target[field] = fallback; }
    else if (typeof fallback === 'boolean' || typeof fallback === 'string') { if (typeof value !== typeof fallback) target[field] = fallback; }
  }
}

export function saveApplicationSettings(settings: ApplicationSettings): void {
  localStorage.setItem(storageKey, JSON.stringify(settings));
}
