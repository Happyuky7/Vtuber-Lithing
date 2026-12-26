import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import type { Expression } from './avatar-controller';
import type { AvatarExpressionInfo } from './vrm-loader';
import type { AvatarProfile } from './profiles';
import type { AvatarSourceKind } from './avatar-source';
import type { HandTrackingQuality } from './face-tracker';
import { defaultSettings, isHandTrackingQuality, performancePatch, type AppSettings, type AvatarTransform, type BackgroundMode, type GestureBinding, type Locale, type PerformancePreset, type Quality, type VirtualCameraResolution } from './settings';
import { localeOptions, translationInfo, translator, type Translate, type TranslationKey } from '../locales';
import { isValidPhoneCameraPort, PHONE_CAMERA_MAX_PORT, PHONE_CAMERA_MIN_PORT, phoneCameraQualities, type ApplicationSettings, type PhoneCameraQuality } from './app-settings';
import type { ExtensionManifest } from './extensions';
import type { ExtensionUpdate } from './extension-updates';
import { compareVersions } from './update-checker';
import { APP_VERSION_LABEL } from './version';
import { lightingPresets, matchingLightingPreset, type LightingMode } from './lighting-presets';
import { showNotice } from './notice';
import { createMappingPanel } from './expression-mapping-ui';
import type { MappingSignal } from './expression-mapping';
import type { PerfectSyncDetection } from './perfect-sync';
import { PHONE_LINK_CAMERA, type PhoneServerStatus } from './phone-link';
import { isMobileDevice } from '../android/platform';
import { HARDWARE_SURVEY_POLICY_URL } from './hardware-survey';
import { HAND_GESTURES, type HandGesture } from './hand-pose';
import { gestureIcon } from './gesture-icons';
import { cameraModeKey, cameraModeLabel, sameCameraMode, type CameraModeSetting } from './camera-mode';
import { createGesturePicker, gestureLabel, gestureTriggerHtml } from './gesture-picker';
import type { GazeStep } from './gaze';
import type { VrchatAvatar, VrchatOscState } from './vrchat-osc';
import { vrchatOscNotice, type VrchatAvatarParameters, type VrchatExpressionMappings } from './vrchat-expressions';
import { createVrchatExpressionPanel } from './vrchat-expressions-ui';
import { watchSelects } from './custom-select';
import { applyAccessibility, interfaceScales, scrollBehavior, textScales, type InterfaceScale, type ReduceMotion, type TextScale } from './accessibility';
import { iconPaths } from './icons';
import { aboutPaneHtml, showThirdPartyNotices } from './about';
import { keyTakenBy, keyTakenMessage, type KeyUse } from './key-registry';

/** The pupil calibration's button label and status hint per step. */
const GAZE_STEP_LABELS: Record<GazeStep, [TranslationKey, TranslationKey]> = {
  center: ['gazeStepCenter', 'gazeStepCenterHint'],
  left: ['gazeStepLeft', 'gazeStepLeftHint'],
  right: ['gazeStepRight', 'gazeStepRightHint'],
  up: ['gazeStepUp', 'gazeStepUpHint'],
  down: ['gazeStepDown', 'gazeStepDownHint']
};

export interface UiEvents {
  onLoadModel: () => void;
  onCamera: (id: string) => void;
  /** Another camera was picked in the list (tracking keeps running until the Tracking button): list its modes. */
  onCameraSelected: (id: string) => void;
  /** Tracking → Camera mode changed: a mode key (cameraModeKey) of the selected camera, or '' for Auto. */
  onCameraMode: (cameraId: string, mode: string) => void;
  onMicrophone: (id: string, enabled: boolean) => void;
  onRequestPermissions: () => void;
  onHandTracking: (enabled: boolean) => void;
  onOpenProfile: (id: string) => void;
  onPreviewProfile: (id: string) => void;
  onSelectPreview: () => void;
  onClosePreview: () => void;
  onBack: () => void;
  onLocale: (locale: Locale, reopenSettings: boolean) => void;
  onSave: () => void;
  onDeleteProfile: (id: string) => void;
  onApplicationSettings: (patch: Partial<ApplicationSettings>) => void;
  onInstallExtension: () => void;
  onToggleExtension: (id: string, enabled: boolean) => void;
  onDeleteExtension: (id: string) => void;
  onUpdatePreview: () => void;
  onCheckUpdates: () => void;
  onExportSettings: (complete: boolean) => void;
  onImportSettings: (file: File) => void;
  onExpression: (expression: Expression, enabled: boolean) => void;
  /** Starts the neutral-face capture of the expression mapping. */
  onCaptureNeutral: () => void;
  /** Captures the tongue detector's level with the tongue in or out (Perfect Sync section). */
  onTongueCapture: (kind: 'in' | 'out') => void;
  /** Captures the cheek detector's width with the cheeks relaxed or puffed (Perfect Sync section). */
  onCheekCapture: (kind: 'relaxed' | 'puffed') => void;
  onOpenExpressionStudio: () => void;
  onCalibrate: () => void;
  /** Starts the eye calibration (eyes open, then closed). */
  onCalibrateEyes: () => void;
  onCalibrateGaze: () => void;
  /** Opens Calibrate hands (experimental, hand-wizard.ts). */
  onCalibrateHands: () => void;
  onSettings: (patch: Partial<AppSettings>) => void;
  onResetAvatar: () => void;
  onShadingRepair: () => void;
  onCenterAvatar: () => void;
  onStreamMode: (enabled: boolean) => void;
  onVirtualCamera: (enabled: boolean) => void;
  onVirtualCameraPreview: (visible: boolean) => void;
  onInstallVirtualCamera: () => void;
  onVirtualCameraBackground: () => void;
  onClearVirtualCameraBackground: () => void;
  onOpenExternal: (url: string) => void;
  /** Move the data or the extensions folder; `reset` goes back to the default place. */
  onChangeStorage: (kind: 'data' | 'extensions', reset: boolean) => void;
  /** Settings → Phone camera: open the pairing dialog (starting the server), restart with a new code, or stop. */
  onPhoneCamera: (action: 'pair' | 'new-code' | 'stop') => void;
  /** The Debug tab opened or closed: its live view only runs while it is open. */
  onDebugPanel: (visible: boolean) => void;
  /** Settings → Privacy → See what is sent (the hardware survey report). */
  onHardwareSurveyPreview: () => void;
  /** Settings → General → Run the first-run assistant (experimental). */
  onOpenFirstRunAssistant: () => void;
  /** Tracking → Experimental → Who is using my camera? (desktop). */
  onCheckCameraUsers: () => void;
}

export interface Ui {
  setStatus(message: string, error?: boolean): void;
  setMetrics(renderFps: number, trackingFps: number, hands: number): void;
  /** Gestures the avatar's hands hold, shown as icons next to the hand count (right hand first, as on screen). */
  setHandGestures(right: HandGesture, left: HandGesture): void;
  /** Live microphone feedback: what drives the mouth, and whether it hears anything. */
  setMicLevel(level: number, signal: number, gate: number, running: boolean): void;
  setCameras(cameras: MediaDeviceInfo[], selected: string): void;
  /**
   * The modes of the selected camera for the Camera mode list ("Auto" first),
   * with the stored one selected (null: Auto). `state` 'loading' while they
   * are read, 'none' when the camera (phone, busy, older plugin) lists none.
   */
  setCameraModes(modes: readonly CameraModeSetting[], selected: CameraModeSetting | null, state: 'ready' | 'loading' | 'none'): void;
  setMicrophones(microphones: MediaDeviceInfo[], selected: string): void;
  /** Highlights the permission buttons while devices are still anonymous. */
  setMediaPermissionNeeded(needed: boolean): void;
  /** Lets the tutorial past its permissions step. */
  setMediaPermissionsGranted(granted: boolean): void;
  setUpdateStatus(message: string): void;
  setProfiles(profiles: AvatarProfile[]): void;
  /** "Don't ask again" in the camera warning turned Settings → Privacy's warning off. */
  setCameraWarning(enabled: boolean): void;
  /** Whether this build may send the hardware survey (official releases only); otherwise its switch is disabled. */
  setHardwareSurveyAvailable(available: boolean): void;
  /** The hardware survey question was answered: tick or untick Settings → Privacy's switch. */
  setHardwareSurvey(enabled: boolean): void;
  setExtensions(extensions: ExtensionManifest[]): void;
  /** Newer versions listed on the website, by extension id. */
  setExtensionUpdates(updates: Map<string, ExtensionUpdate>): void;
  showHome(): void;
  showEditor(): void;
  showAvatarPreview(name: string): void;
  hideAvatarPreview(): void;
  setAvatarExpressions(expressions: AvatarExpressionInfo[]): void;
  triggerExpression(expression: string): void;
  /** Turns an expression on or off (unlike triggerExpression, never toggles). */
  setExpressionActive(expression: string, active: boolean): void;
  clearExpressions(): void;
  /** Live levels of the expression mapping meters. */
  setMappingLevels(signals: Readonly<Record<MappingSignal, number>>, outputs: Readonly<Record<MappingSignal, number>>): void;
  setNeutralCapturing(capturing: boolean): void;
  /** The face-tracking shape keys found on the loaded avatar (Perfect Sync). */
  setPerfectSyncDetection(detection: PerfectSyncDetection): void;
  /** Live meters of the Perfect Sync shape table. */
  setDirectDriveLevels(levels: Float32Array, outputs: Float32Array): void;
  setTongueCapturing(kind: 'in' | 'out' | undefined): void;
  setCheekCapturing(kind: 'relaxed' | 'puffed' | undefined): void;
  resetAvatarControls(transform: AvatarTransform): void;
  resetCameraControls(framing: AppSettings['cameraFraming']): void;
  resetLightingControls(lighting: AppSettings['lighting']): void;
  setLightingRecommendation(mode: LightingMode): void;
  resetExpressionControls(expressionSettings: Pick<AppSettings, 'expressionMapping' | 'perfectSync' | 'expressionHotkeys' | 'expressionGestures' | 'activeExpressions'>): void;
  setStreamMode(enabled: boolean): void;
  setVirtualCameraModule(enabled: boolean): void;
  setVirtualCameraActive(enabled: boolean): void;
  setVirtualCameraDriverState(installed: boolean, installerAvailable: boolean, busy?: boolean, branded?: boolean): void;
  setSaveState(state: 'saved' | 'saving' | 'dirty' | 'error'): void;
  setCalibrationCountdown(seconds?: number): void;
  /** The eye calibration button and its status line: what to do now (with seconds left), or idle. */
  setEyeCalibrationState(step: 'open' | 'closed' | undefined, seconds: number, calibrated: boolean): void;
  setGazeCalibrationState(step: GazeStep | undefined, seconds: number, calibrated: boolean): void;
  /** Calibrate hands: the Forget button and the status line. */
  setHandCalibrationState(calibrated: boolean): void;
  /** A calibration profile was applied: the controls it covers show its values. */
  syncCalibrationControls(next: AppSettings): void;
  setHardwareDevices(devices: HardwareDevice[]): void;
  /** The line under "Who is using my camera?". */
  setCameraUsersResult(text: string): void;
  setAppPaths(paths: AppPaths): void;
  /** Live state of the phone link server for Settings → Phone camera. */
  setPhoneServerStatus(status: PhoneServerStatus): void;
  /** Whether this build has the native tracker (Settings → Tracking engine); without it only the web one is offered. */
  setNativeTrackingAvailable(available: boolean): void;
  /** Stream → VRChat (OSC): sending, waiting for a face, off, or the error the sender gave. */
  /** `mappings`: the expression mappings, so an avatar without face tracking but with mapped expressions gets no warning. */
  setVrchatOscStatus(state: VrchatOscState, error: string, avatar?: VrchatAvatar, mappings?: VrchatExpressionMappings): void;
  /** Stream → VRChat (OSC) → Expressions to avatar parameters (experimental): the worn avatar and its own parameters. */
  setVrchatAvatarParameters(avatar: VrchatAvatarParameters | null): void;
  /** The VRChat panel (with its expression mappings) is open on screen: the worn avatar is worth asking for. */
  vrchatMappingPanelOpen(): boolean;
  /** Which module the primary create action should use. */
  selectedAvatarKind(): AvatarSourceKind;
  openSettings(): void;
  dispose(): void;
}

export interface HardwareDevice { name: string; deviceType: 'cpu' | 'integratedGpu' | 'dedicatedGpu'; }
export interface AppPaths { installationDir: string; dataDir: string; extensionsDir: string; storage?: { movable: boolean; dataCustom: boolean; extensionsCustom: boolean; error: string | null }; }

export function createUi(root: HTMLElement, initialSettings: AppSettings, initialApplicationSettings: ApplicationSettings, events: UiEvents): Ui {
  let settings = initialSettings;
  let applicationSettings = initialApplicationSettings;
  document.documentElement.dataset.theme = applicationSettings.accentTheme;
  applyAccessibility(applicationSettings);
  // Picks the right CJK glyph variants and hyphenation for the interface language.
  document.documentElement.lang = applicationSettings.locale;
  const t = translator(applicationSettings.locale);
  // Android: hints that talk about a PC, keys or a mouse get a touch wording.
  const mobile = isMobileDevice();
  const eyesCalibratedKey: TranslationKey = mobile ? 'eyesCalibratedMobile' : 'eyesCalibrated';
  const gazeCalibratedKey: TranslationKey = mobile ? 'gazeCalibratedMobile' : 'gazeCalibrated';
  const localeInfo = translationInfo(applicationSettings.locale);
  root.innerHTML = `
    <section id="home-screen" class="home-screen">
      <div class="home-shell">
        <div class="home-header"><div class="brand large"><img class="brand-logo" src="/brand-logo.webp" alt="" /><div><strong>Vtuber-Lithing</strong><small>${t('homeTitle')} · ${APP_VERSION_LABEL}</small></div></div><div class="home-header-actions"><a href="https://vtuber-lithing.happyuky7.com/" target="_blank">${t('website')}</a><a href="https://discord.gg/shbsVYdBpJ" target="_blank">Discord</a><a href="https://github.com/Happyuky7/Vtuber-Lithing" target="_blank">GitHub</a><a href="https://vtuber-lithing.happyuky7.com/docs" target="_blank">${t('docsShort')}</a><a id="open-credits-home" href="#credits">${t('credits')}</a><button id="open-settings-home" class="settings-button">⚙ ${t('settings')}</button></div><p>${t('homeSubtitle')}</p></div>
        <div class="avatar-type-switch"><button class="active" data-avatar-kind="vrm"><strong>${t('avatar3d')}</strong><small>VRM · ${t('available')}</small></button>${isMobileDevice() ? `<button id="live2d-unavailable" class="type-unavailable"><strong>Live2D</strong><small>${t(isMobileDevice() ? 'pcOnly' : 'vtsKind')}</small></button>` : `<button data-avatar-kind="vts"><strong>Live2D</strong><small>${t('vtsKind')}</small></button>`}<button data-avatar-kind="png"><strong>PNGTuber</strong><small>${t('available')}</small></button></div>
        <div class="home-settings">
          <label class="home-camera-field"><span>${t('camera')}<span class="home-camera-optional"> ${t('cameraOptional')}</span></span> <select id="home-camera"><option value="">${t('defaultDevice')}</option></select><small class="hint home-camera-png-hint">${t('pngCameraOptionalHint')}</small></label>
          <label>${t('microphone')} <select id="home-microphone"><option value="">${t('defaultDevice')}</option></select></label>
          <button class="secondary media-permissions" data-media-permissions>${t('allowMediaPermissions')}</button>
          <label>${t('performance')} <select id="home-performance">${performanceOptions(settings.performancePreset, t)}</select></label>
          <label>${t('maxFps')} <select id="home-fps-limit">${fpsOptions(settings.renderFpsLimit, t)}</select></label>
          <label>${t('faceFps')} <input id="home-face-fps" type="number" min="5" max="240" step="1" value="${settings.faceTrackingFps}" /></label>
          <label>${t('language')} <select id="language">${localeOptions()}</select></label>
        </div>
        <div class="home-actions"><button id="home-load-model" class="primary">${t('newAvatar')}</button><small>${t('settingsSaved')}</small></div>
        <h2 class="library-heading"><span>${t('library')}</span><small id="profile-count"></small></h2><div id="profile-grid" class="profile-grid"><p class="empty-state">${t('noProfiles')}</p></div>
      </div>
    </section>
    <section id="settings-modal" class="settings-modal hidden"><div class="settings-dialog">
      <header><div><h1>${t('settings')}</h1><p>${t('globalBrandPreferences')}</p></div><button id="close-settings" aria-label="${t('close')}" title="${t('close')}">×</button></header>
      <nav class="settings-nav" role="tablist" aria-orientation="vertical" aria-label="${t('settingsCategories')}">${settingsNav(t)}</nav>
      <div class="settings-columns">
      <div class="settings-pane" ${settingsPaneAttributes('general', t('settingsCatGeneral'))}>
        <h2>${t('application')}</h2>
        <div class="settings-card">
          <label>${t('language')} <select id="app-language">${localeOptions()}</select></label>
          <label>${t('accentTheme')} <select id="accent-theme"><option value="cyan" data-swatch="#0891b2">${t('themeCyan')}</option><option value="purple" data-swatch="#7159e8">${t('themePurple')}</option><option value="red" data-swatch="#c94255">${t('themeRed')}</option><option value="green" data-swatch="#2f9b67">${t('themeGreen')}</option><option value="orange" data-swatch="#d36f2d">${t('themeOrange')}</option><option value="blue" data-swatch="#397bd9">${t('themeBlue')}</option></select></label>
        </div>
        <div class="settings-card">
          <label class="check"><input id="app-auto-save" type="checkbox" ${applicationSettings.autoSave ? 'checked' : ''} /> ${t('autoSave')}</label>
          <label class="check"><input id="app-previews" type="checkbox" ${applicationSettings.profilePreviewsEnabled ? 'checked' : ''} /> ${t('generatePreviews')}</label>
          <label class="check"><input id="app-confirm-delete" type="checkbox" ${applicationSettings.confirmProfileDelete ? 'checked' : ''} /> ${t('confirmDelete')}</label>
        </div>
        <div class="settings-card settings-nav-card"><button id="show-tutorial" class="secondary">${t('showTutorial')}</button><button id="open-first-run-assistant" class="secondary">${t('fraOpen')}</button></div>
      </div>
      <div class="settings-pane" ${settingsPaneAttributes('accessibility', t('settingsCatAccessibility'))}>
        <h2>${t('a11yHeadingMotion')}</h2>
        <div class="settings-card">
          <label>${t('a11yReduceMotion')} <select id="app-reduce-motion"><option value="auto">${t('a11yAuto')}</option><option value="on">${t('a11yOn')}</option><option value="off">${t('a11yOff')}</option></select></label>
          <p class="hint">${t('a11yReduceMotionHint')}</p>
        </div>
        <h2>${t('a11yHeadingDisplay')}</h2>
        <div class="settings-card">
          <label class="m-pc-only">${t('a11yInterfaceSize')} <select id="app-interface-scale">${interfaceScales.map((scale) => `<option value="${scale}">${scale} %</option>`).join('')}</select></label>
          <p class="hint m-pc-only">${t('a11yInterfaceSizeHint')}</p>
          <label>${t('a11yTextSize')} <select id="app-text-scale">${textScales.filter((scale) => scale !== 'system' || isMobileDevice()).map((scale) => `<option value="${scale}">${scale === 'system' ? t('a11yTextSizeSystem') : `${scale} %`}</option>`).join('')}</select></label>
          <p class="hint">${t('a11yTextSizeHint')}</p>
          <label class="check"><input id="app-high-contrast" type="checkbox" ${applicationSettings.highContrast ? 'checked' : ''} /> ${t('a11yHighContrast')}</label>
          <p class="hint">${t('a11yHighContrastHint')}</p>
          <label class="check"><input id="app-focus-always" type="checkbox" ${applicationSettings.alwaysShowFocus ? 'checked' : ''} /> ${t('a11yFocusAlways')}</label>
          <p class="hint">${t('a11yFocusAlwaysHint')}</p>
          <label class="check"><input id="app-underline-links" type="checkbox" ${applicationSettings.underlineLinks ? 'checked' : ''} /> ${t('a11yUnderlineLinks')}</label>
        </div>
        ${isMobileDevice() ? `<h2>${t('a11yHeadingTouch')}</h2>
        <div class="settings-card">
          <label class="check"><input id="app-haptics" type="checkbox" ${applicationSettings.haptics ? 'checked' : ''} /> ${t('a11yHaptics')}</label>
          <p class="hint">${t('a11yHapticsHint')}</p>
        </div>` : ''}
      </div>
      <div class="settings-pane" ${settingsPaneAttributes('updates', t('settingsCatUpdates'))}>
        <h2 class="settings-pane-dup">${t('settingsCatUpdates')}</h2>
        <div class="settings-card">
          <label class="check"><input id="app-check-updates" type="checkbox" ${applicationSettings.checkForUpdates ? 'checked' : ''} /> ${t('checkUpdatesAutomatically')}</label>
          <label>${t('updateChannel')} <select id="app-update-channel"><option value="stable" ${applicationSettings.updateChannel === 'beta' ? '' : 'selected'}>${t('updateChannelStable')}</option><option value="beta" ${applicationSettings.updateChannel === 'beta' ? 'selected' : ''}>${t('updateChannelBeta')}</option></select></label>
          <p class="hint">${t('updateChannelHint')}</p>
          <div class="update-row"><button id="check-updates" class="secondary">${t('checkUpdatesNow')}</button><small id="update-status">${APP_VERSION_LABEL}</small></div>
        </div>
      </div>
      <div class="settings-pane" ${settingsPaneAttributes('privacy', t('privacySettings'))}>
        <h2 class="settings-pane-dup">${t('privacySettings')}</h2>
        <div class="settings-card">
          <label class="check"><input id="app-debug-tools" type="checkbox" ${applicationSettings.showDebugTools ? 'checked' : ''} /> ${t('showDebugTools')}</label>
          <p class="hint">${t('showDebugToolsHint')}</p>
          <label class="check"><input id="app-camera-warning" type="checkbox" ${applicationSettings.warnBeforeCameraImage ? 'checked' : ''} /> ${t('warnCameraImage')}</label>
          <p class="hint">${t('warnCameraImageHint')}</p>
        </div>
        ${isMobileDevice() ? '' : `<div class="settings-card">
          <label class="check"><input id="app-hardware-survey" type="checkbox" disabled ${applicationSettings.hardwareSurvey === 'yes' ? 'checked' : ''} /> ${t('hardwareSurveyShare')}</label>
          <p id="hardware-survey-hint" class="hint">${t('hardwareSurveyUnavailable')}</p>
          <div class="hardware-survey-actions"><button id="hardware-survey-preview" type="button" class="secondary">${t('hardwareSurveySeeData')}</button><a href="${HARDWARE_SURVEY_POLICY_URL}" target="_blank">${t('hardwareSurveyPolicy')}</a></div>
        </div>`}
      </div>
      <div class="settings-pane" ${settingsPaneAttributes('controls', t('controlsHardware'))}>
        <h2 class="settings-pane-dup">${t('controlsHardware')}</h2>
        <h3>${t('settingsHotkeys')}</h3>
        <div class="settings-card">
          <button class="hotkey-capture" data-bind-app="resetHotkey"><span>${t('resetAvatar')}</span><kbd>${escapeHtml(applicationSettings.resetHotkey)}</kbd></button>
          <button class="hotkey-capture" data-bind-app="streamHotkey"><span>${t('streamMode')}</span><kbd>${escapeHtml(applicationSettings.streamHotkey)}</kbd></button>
          <button class="hotkey-capture" data-bind-app="toggleUiHotkey"><span>${t('toggleInterface')}</span><kbd>${escapeHtml(applicationSettings.toggleUiHotkey)}</kbd></button>
          <button class="hotkey-capture" data-bind-app="centerHotkey"><span>${t('centerFace')}</span><kbd>${escapeHtml(applicationSettings.centerHotkey)}</kbd></button>
          <button class="hotkey-capture" data-bind-app="calibrateHotkey"><span>${t('calibrateShort')}</span><kbd>${escapeHtml(applicationSettings.calibrateHotkey)}</kbd></button>
          <button class="hotkey-capture" data-bind-app="calibrationProfileHotkey" title="${t('calibrationProfileHotkeyHint')}"><span>${t('calibrationProfileNext')}</span><kbd>${escapeHtml(applicationSettings.calibrationProfileHotkey || t('unassignedKey'))}</kbd></button>
        </div>
        <h3>${t('settingsHardware')}</h3>
        <div class="settings-card">
          <label>${t('trackingProcessor')} <select id="tracking-device"><option value="">${t('automaticGpu')}</option></select></label>
          <label>${t('renderAdapter')} <select id="graphics-adapter"><option value="">${t('automaticGpu')}</option></select></label>
          <label>${t('windowSize')} <select id="stream-resolution"><option value="640x360">640 × 360</option><option value="854x480">854 × 480</option><option value="960x540">960 × 540</option><option value="1024x576">1024 × 576</option><option value="1280x720">1280 × 720</option><option value="1600x900">1600 × 900</option><option value="1920x1080">1920 × 1080</option><option value="window">${t('currentWindow')}</option></select></label>
          <p class="hint">${t('windowSizeHint')}</p>
        </div>
        <p class="hint">${t('restartGraphics')}</p>
      </div>
      ${isMobileDevice() ? '' : `<div class="settings-pane" ${settingsPaneAttributes('phone', t('phoneSettingsTitle'))}>${phoneCameraSettings(applicationSettings, t)}
      </div>`}
      <div class="settings-pane" ${settingsPaneAttributes('modules', t('officialModules'))}>
        <h2 class="settings-pane-dup">${t('officialModules')}</h2>
        <div class="settings-card">
          <label class="check"><input id="app-extensions" type="checkbox" ${applicationSettings.enableExtensions ? 'checked' : ''} /> ${t('enableExtensions')}</label>
        </div>
        <p class="hint">${t('officialBrandModulesInfo')}</p>
        <div id="module-list" class="extension-list"></div>
      </div>
      <div class="settings-pane" ${settingsPaneAttributes('plugins', t('plugins'))}>
        <h2 class="settings-pane-dup">${t('plugins')}</h2><p class="hint">${t('pluginsInfo')}</p><p class="plugin-warning">${t('pluginSafetyWarning')}</p>
        <button id="install-extension" class="secondary">${t('installExtension')}</button>
        <p id="settings-error" class="status"></p><div id="plugin-list" class="extension-list"></div>
      </div>
      <div class="settings-pane" ${settingsPaneAttributes('storage', t('settingsCatStorage'))}>
        <section class="storage-paths"><h2>${t('storageLocations')}</h2><p class="hint">${t('storageLocationsInfo')}</p><dl class="settings-card"><div><dt>${t('installationDirectory')}</dt><dd><code id="installation-directory">${t('loading')}</code><span class="storage-actions storage-open"><button type="button" class="secondary icon-button" data-open-folder="installation" title="${t('storageOpen')}" aria-label="${t('storageOpen')}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2h8.8A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg></button></span></dd></div><div><dt>${t('dataDirectory')}</dt><dd><code id="data-directory">${t('loading')}</code><span class="storage-actions storage-open"><button type="button" class="secondary icon-button" data-open-folder="data" title="${t('storageOpen')}" aria-label="${t('storageOpen')}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2h8.8A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg></button></span><span class="storage-actions" data-storage="data" hidden><button type="button" class="secondary" data-storage-change>${t('storageChange')}</button><button type="button" class="secondary" data-storage-reset hidden>${t('storageReset')}</button></span></dd></div><div><dt>${t('pluginsDirectory')}</dt><dd><code id="plugins-directory">${t('loading')}</code><span class="storage-actions storage-open"><button type="button" class="secondary icon-button" data-open-folder="extensions" title="${t('storageOpen')}" aria-label="${t('storageOpen')}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2h8.8A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg></button></span><span class="storage-actions" data-storage="extensions" hidden><button type="button" class="secondary" data-storage-change>${t('storageChange')}</button><button type="button" class="secondary" data-storage-reset hidden>${t('storageReset')}</button></span></dd></div></dl><p id="storage-error" class="hint error" hidden></p></section>
        <section id="file-library" class="storage-paths file-library" hidden></section>
      </div>
      <div class="settings-pane" ${settingsPaneAttributes('about', t('settingsCatAbout'))}>
        ${aboutPaneHtml(t, localeInfo)}
      </div>
      </div>
    </div></section>
    <section id="tutorial-modal" class="tutorial-modal ${applicationSettings.tutorialCompleted ? 'hidden' : ''}"><div class="tutorial-dialog" role="dialog" aria-modal="true" aria-labelledby="tutorial-step-label">
      <header class="tutorial-head"><span id="tutorial-step-label" class="tutorial-step-label" aria-live="polite"></span><button type="button" id="tutorial-skip" class="tutorial-skip">${t('tutorialSkip')}</button></header>
      <div class="tutorial-progress"><span class="active"></span>${'<span></span>'.repeat(5)}</div>
      <article class="tutorial-step active"><span class="tutorial-index">1 / 6</span><span class="tutorial-icon tutorial-logo" aria-hidden="true"><img src="/brand-logo.webp" alt="" /></span><h1>${t('tutorialBrandWelcome')}</h1><p>${t('tutorialWelcomeText')}</p><label class="tutorial-language">${t('tutorialChooseLanguage')}<select id="tutorial-language">${localeOptions()}</select></label></article>
      <article class="tutorial-step"><span class="tutorial-index">2 / 6</span><span class="tutorial-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/></svg></span><h1>${t('tutorialFormats')}</h1><p>${t('tutorialFormatsText')}</p><div class="tutorial-format-grid"><div><span class="format-visual format-3d"><i></i></span><strong>3D · VRM</strong><small>${t('available')}</small></div><div><span class="format-visual format-live2d"><i></i></span><strong>Live2D</strong><small>${t(isMobileDevice() ? 'pcOnly' : 'vtsKind')}</small></div><div><span class="format-visual format-png"><i></i></span><strong>PNGTuber</strong><small>${t('available')}</small></div></div></article>
      <article class="tutorial-step"><span class="tutorial-index">3 / 6</span><span class="tutorial-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.8l8 4.6v9.2l-8 4.6-8-4.6V7.4z"/><path d="M4 7.4l8 4.6 8-4.6M12 12v9.2"/></svg></span><h1>${t('tutorialAvatar')}</h1><p>${t('tutorialAvatarText')}</p><div class="tutorial-example scene-example"><span class="example-avatar"></span><span class="example-axis x"></span><span class="example-axis y"></span><span class="example-axis z"></span></div></article>
      <article class="tutorial-step"><span class="tutorial-index">4 / 6</span><span class="tutorial-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><circle cx="12" cy="11" r="3.2"/><path d="M7.5 17.2c1-1.8 2.6-2.7 4.5-2.7s3.5.9 4.5 2.7"/></svg></span><h1>${t('tutorialTracking')}</h1><p>${t('tutorialTrackingText')}</p><div class="tutorial-example tracking-example"><span class="example-face">◎</span><span class="tracking-points">••••••••</span><kbd>${escapeHtml(applicationSettings.calibrateHotkey)}</kbd></div><div class="tutorial-permission-status"><span class="permission-chip" data-permission-chip>${t('camera')}</span><span class="permission-chip" data-permission-chip>${t('microphone')}</span></div><button id="tutorial-permissions" class="primary">${t('allowMediaPermissions')}</button><small id="tutorial-permissions-hint" class="tutorial-permissions-hint">${t('tutorialPermissionsRequired')}</small></article>
      <article class="tutorial-step"><span class="tutorial-index">5 / 6</span><span class="tutorial-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"/></svg></span><h1>${t('tutorialStream')}</h1><p>${t('tutorialStreamText')}</p><div class="tutorial-stream-example"><span class="alpha-example">Alpha</span><span class="chroma-example">Chroma</span><strong>OBS</strong></div></article>
      <article class="tutorial-step"><span class="tutorial-index">6 / 6</span><span class="tutorial-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7 14h10"/></svg></span><h1>${t('tutorialControls')}</h1><p>${t('tutorialControlsText')}</p><div class="tutorial-key-grid"><kbd>${escapeHtml(applicationSettings.resetHotkey)}</kbd><span>${t('resetAvatar')}</span><kbd>${escapeHtml(applicationSettings.centerHotkey)}</kbd><span>${t('centerFace')}</span><kbd>${escapeHtml(applicationSettings.calibrateHotkey)}</kbd><span>${t('calibrateShort')}</span><kbd>${escapeHtml(applicationSettings.streamHotkey)}</kbd><span>${t('streamMode')}</span></div></article>
      <label class="check tutorial-dismiss"><input id="tutorial-dismiss" type="checkbox" checked /> ${t('dontShowAgain')}</label>
      <footer><button id="tutorial-previous" disabled>${t('previous')}</button><button id="tutorial-next" class="primary">${t('next')}</button></footer>
    </div></section>
    <aside class="sidebar">
      <div class="sidebar-top"><button id="back-home" class="back-button">← ${t('back')}</button><div class="brand"><img class="brand-logo" src="/brand-logo.webp" alt="" /><div><strong>Vtuber-Lithing</strong><small>${t('homeTitle')} · ${APP_VERSION_LABEL}</small></div></div><button id="open-settings-editor" class="settings-button" aria-label="${t('settings')}" title="${t('settings')}">⚙</button></div>
      <div class="editor-actions"><button id="load-model" class="primary">${t('loadAvatar')}</button><button id="update-preview" class="save-button">${t('thumbnail')}</button><button id="save-profile" class="save-button">${t('save')}</button></div>
      <div id="save-state" class="save-state saved">✓ ${t('saved')}</div>
      <p id="status" class="status">${t('initialStatus')}</p>
      <nav class="sidebar-tabs"><button class="active" data-sidebar-tab="tracking">${t('trackingCategory')}</button><button data-sidebar-tab="expressions">${t('expressionsTab')}</button><button data-sidebar-tab="avatar">${t('avatar')}</button><button data-sidebar-tab="modules">${t('modules')}</button><button id="plugins-tab" data-sidebar-tab="plugins" hidden>${t('plugins')}</button><button data-sidebar-tab="stream">${t('streamCategory')}</button><button id="virtual-camera-tab" data-sidebar-tab="virtual-camera" hidden>${t('virtualCameraTab')}</button><button id="debug-tab" data-sidebar-tab="debug">${t('debugTab')}</button></nav>
      <div class="device-panel" data-panel="tracking"><div class="quick-row"><label class="compact-label">${t('camera')} <select id="camera"><option value="">${t('defaultDevice')}</option></select></label><button id="start-camera" class="secondary">${t('tracking')}</button></div>
      <div class="quick-row camera-mode-row"><label class="compact-label">${t('cameraMode')} <select id="camera-mode"><option value="">${t('cameraModeAuto')}</option></select></label></div>
      <p class="hint camera-mode-hint" id="camera-mode-hint">${t(mobile ? 'cameraModeHintMobile' : 'cameraModeHint')}</p>
      <div class="quick-row"><label class="compact-label">${t('microphone')} <select id="microphone"><option value="">${t('defaultDevice')}</option></select></label><button class="secondary media-permissions" data-media-permissions title="${t('allowMediaPermissions')}">${t('permissions')}</button></div>
      </div>

      <details open data-panel="expressions"><summary>${t('expressions')}</summary>
        <p class="hint">${t('expressionsHint')}</p>
        <div id="preset-expressions" class="expression-grid"><span class="empty-state">${t('loadExpressionsHint')}</span></div>
        <div id="custom-expression-wrap" hidden><p class="subheading">${t('custom')}</p><div id="custom-expressions" class="expression-grid"></div></div>
        <p class="hint">${t('gestureBindingHint')}</p>
        <section class="expression-studio-entry"><p class="subheading">${t('exprStudioTitle')}</p><p class="hint">${t(mobile ? 'exprStudioHintMobile' : 'exprStudioHint')}</p><button id="open-expression-studio" class="secondary">${t('exprStudioOpen')}</button></section>
        <p class="subheading">${t('autoMapping')}</p>
        <div id="expression-mapping" class="expression-mapping"></div>
      </details>

      <details open data-panel="expressions" class="vrm-animations-panel"><summary>${t('animationsTitle')}</summary><div id="vrm-animations"></div></details>

      <details open data-panel="tracking"><summary data-png-title="${t('microphone')}">${t('facialTracking')}</summary>
        <label class="check"><input id="mouth-only-mode" type="checkbox" ${settings.mouthOnlyMode ? 'checked' : ''} /> ${t('mouthOnlyMode')}</label>
        <p class="hint">${t('mouthOnlyHint')}</p>
        <label class="check"><input id="idle-animation" type="checkbox" ${settings.idleAnimation ? 'checked' : ''} /> ${t('idleAnimation')}</label>
        <p class="hint">${t('idleAnimationHint')}</p>
        <button id="calibrate-tracking" class="secondary">${t('calibrate')}</button>
        <p class="hint">${t('calibrateHint')}</p>
        <div id="calibration-profiles" class="calibration-profiles"></div>
        <label>${t('mouthIntensity')} <input id="mouth-sensitivity" type="range" min="0.5" max="2" step="0.1" value="${settings.mouthSensitivity}" /><output id="mouth-sensitivity-output">${formatNumber(settings.mouthSensitivity)}</output></label>
        <label>${t('mouthThreshold')} <input id="mouth-threshold" type="range" min="0" max="0.4" step="0.01" value="${settings.mouthThreshold}" /><output id="mouth-threshold-output">${formatNumber(settings.mouthThreshold)}</output></label>
        <label>${t('mouthMax')} <input id="mouth-max" type="range" min="0.2" max="1" step="0.02" value="${settings.mouthMax}" /><output id="mouth-max-output">${formatNumber(settings.mouthMax)}</output></label>
        <label>${t('mouthResponse')} <input id="mouth-smoothing" type="range" min="0.05" max="0.5" step="0.01" value="${settings.mouthSmoothing}" /><output id="mouth-smoothing-output">${formatNumber(settings.mouthSmoothing)}</output></label>
        <label>${t('headRange')} <input id="head-sensitivity" type="range" min="0.3" max="5" step="0.1" value="${settings.headSensitivity}" /><output id="head-sensitivity-output">${formatNumber(settings.headSensitivity)}</output></label>
        <label>${t('bodyMovementRange')} <input id="body-movement-range" type="range" min="0" max="3" step="0.05" value="${settings.bodyMovementRange}" /><output id="body-movement-range-output">${formatNumber(settings.bodyMovementRange)}</output></label>
        <p class="hint">${t('bodyMovementHint')}</p>
        <label>${t('gazeIntensity')} <input id="eye-sensitivity" type="range" min="0" max="2.5" step="0.1" value="${settings.eyeSensitivity}" /><output id="eye-sensitivity-output">${formatNumber(settings.eyeSensitivity)}</output></label>
        <label class="check"><input id="mirror-face-tracking" type="checkbox" ${settings.mirrorFaceTracking ? 'checked' : ''} /> ${t('mirrorFace')}</label>
        <label class="check"><input id="glasses-tracking-mode" type="checkbox" ${settings.glassesTrackingMode ? 'checked' : ''} /> ${t('glassesMode')}</label>
        <p class="hint">${t('glassesModeHint')}</p>
        <label>${t('eyesOpenness')} <input id="eye-openness" type="range" min="0" max="1" step="0.05" value="${settings.eyeOpenness}" /><output id="eye-openness-output">${formatNumber(settings.eyeOpenness)}</output></label>
        <p class="hint">${t('eyesOpennessHint')}</p>
        <label class="check"><input id="blink-together" type="checkbox" ${settings.blinkTogether ? 'checked' : ''} /> ${t('blinkTogether')}</label>
        <p class="hint">${t('blinkTogetherHint')}</p>
        <div class="quick-row"><button id="calibrate-eyes" class="secondary">${t('eyesCalibrate')}</button><button id="clear-eye-calibration" class="secondary" ${settings.eyeCalibration ? '' : 'hidden'}>${t('eyesCalibrationClear')}</button></div>
        <p class="hint" id="eye-calibration-status">${t(settings.eyeCalibration ? eyesCalibratedKey : 'eyesNotCalibrated')}</p>
        <div class="experimental-notice"><strong>${t('experimentalFeature')}</strong><span>${t('gazeCalibrationExperimentalHint')}</span></div>
        <div class="quick-row"><button id="calibrate-gaze" class="secondary">${t('gazeCalibrate')}</button><button id="clear-gaze-calibration" class="secondary" ${settings.gazeCalibration ? '' : 'hidden'}>${t('gazeCalibrationClear')}</button></div>
        <label class="check"><input id="gaze-auto" type="checkbox" ${settings.gazeAuto ? 'checked' : ''} /> ${t('gazeAuto')}</label><p class="hint">${t('gazeAutoHint')}</p><p class="hint" id="gaze-calibration-status">${t(settings.gazeCalibration ? gazeCalibratedKey : 'gazeNotCalibrated')}</p>
        <label>${t('faceFps')} <input id="face-tracking-fps" type="range" min="5" max="240" step="1" value="${settings.faceTrackingFps}" /><output id="face-tracking-fps-output">${settings.faceTrackingFps}</output></label>
        <label>${t('trackingStability')} <input id="tracking-stability" type="range" min="0" max="1" step="0.05" value="${settings.trackingStability}" /><output id="tracking-stability-output">${formatNumber(settings.trackingStability)}</output></label>
        <p class="hint">${t('trackingStabilityHint')}</p>
        <label class="check"><input id="low-light" type="checkbox" ${settings.lowLightMode ? 'checked' : ''} /> ${t('lowLight')}</label>
        <label class="check"><input id="high-light" type="checkbox" ${settings.highLightMode ? 'checked' : ''} /> ${t('highLight')}</label>
        <label class="check"><input id="microphone-mouth" type="checkbox" ${settings.microphoneMouthEnabled ? 'checked' : ''} /> ${t('micMouth')}</label>
        <label>${t('micSensitivity')} <input id="microphone-sensitivity" type="range" min="0.5" max="3" step="0.1" value="${settings.microphoneSensitivity}" /><output id="microphone-sensitivity-output">${formatNumber(settings.microphoneSensitivity)}</output></label>
        <div class="mic-meter" id="mic-meter"><span class="mic-meter-fill"></span></div>
        <p class="hint" id="mic-meter-hint">${t('micMeterOff')}</p>
      </details>

      <details data-panel="tracking"><summary>${t('trackingAdvanced')}</summary>
        <p class="hint">${t(mobile ? 'trackingAdvancedHintMobile' : 'trackingAdvancedHint')}</p>
        <label class="check"><input id="motion-prediction" type="checkbox" ${settings.motionPrediction ? 'checked' : ''} /> ${t('perfMotionPrediction')}</label>
        <p class="hint">${t('perfMotionPredictionHint')}</p>
        <label>${t('perfDetectionThread')} <select id="detection-thread"><option value="auto">${t('perfDetectionAuto')}</option><option value="worker">${t('perfDetectionWorkerOption')}</option><option value="main">${t('perfDetectionMainOption')}</option></select></label>
        <p class="hint">${t('perfDetectionThreadHint')}</p>
        <label class="check"><input id="detection-worker-fallback" type="checkbox" ${settings.detectionWorkerFallback ? 'checked' : ''} /> ${t('perfWorkerFallback')}</label>
        <p class="hint">${t('perfWorkerFallbackHint')}</p>
        <div id="keep-frame-rate-row" ${nativeEngineAvailable() && settings.trackingEngine === 'native' ? '' : 'hidden'}><label class="check"><input id="keep-camera-frame-rate" type="checkbox" ${settings.keepCameraFrameRate ? 'checked' : ''} /> ${t('cameraModeKeepFrameRate')}</label>
        <p class="hint">${t('cameraModeKeepFrameRateHint')}</p></div>
      </details>

      <details data-panel="tracking"><summary>${t('trackingExperimental')}</summary>
        <div class="experimental-notice"><strong>${t('experimentalFeature')}</strong><span>${t('trackingExperimentalHint')}</span></div>
        ${nativeEngineAvailable() ? `<label>${t('nativeTrackingEngine')} <span class="module-badge costly">${t('nativeTrackingBeta')}</span> <select id="tracking-engine"><option value="web">${t('nativeTrackingEngineWeb')}</option><option value="native">${t('nativeTrackingEngineNative')}</option></select></label>
        <p class="hint" id="tracking-engine-hint">${t(nativeEngineHint())}</p>` : ''}
        <label class="check"><input id="hand-tracking-worker" type="checkbox" ${settings.handTrackingWorker ? 'checked' : ''} /> ${t('handWorker')}</label><p class="hint">${t('handWorkerHint')}</p>
        <label class="check"><input id="invert-head-turn" type="checkbox" ${settings.invertHeadTurn ? 'checked' : ''} /> ${t('invertHeadTurn')}</label><p class="hint">${t('invertHeadTurnHint')}</p>
        <label class="check"><input id="fast-head-turns" type="checkbox" ${settings.fastHeadTurns ? 'checked' : ''} /> <span>${t('fastHeadTurns')} <span class="module-badge">${t('experimentalFeature')}</span></span></label><p class="hint">${t('fastHeadTurnsHint')}</p>
        <label class="check"><input id="experimental-axis-lock" type="checkbox" ${settings.experimentalAxisLock ? 'checked' : ''} /> ${t('experimentalAxisLock')}</label><p class="hint">${t('axisLockControl')}</p>
        <label class="check"><input id="camera-assistant" type="checkbox" ${settings.cameraAssistant ? 'checked' : ''} /> ${t('cameraAssistant')}</label><p class="hint">${t('cameraAssistantHint')}</p>
        ${isMobileDevice() ? '' : `<div class="quick-row"><button id="camera-users-check" class="secondary">${t('cameraUsersCheck')}</button></div><p class="hint" id="camera-users-result" role="status" aria-live="polite" hidden></p><p class="hint">${t('cameraUsersHint')}</p>`}
      </details>

      <details data-panel="tracking"><summary>${t('handTracking')}</summary>
        <p class="hint">${t('handsHint')}</p>
        <p class="hint">${t('handExperimentalInfo')}</p>
        <label class="check"><input id="hand-tracking" type="checkbox" ${settings.handTracking ? 'checked' : ''} /> ${t('enableHands')}</label>
        <label class="check"><input id="mirror-hand-tracking" type="checkbox" ${settings.mirrorHandTracking ? 'checked' : ''} /> ${t('mirrorHands')}</label>
        <label>${t('handFps')} <input id="hand-tracking-fps" type="range" min="4" max="60" step="1" value="${settings.handTrackingFps}" /><output id="hand-tracking-fps-output">${settings.handTrackingFps}</output></label>
        <label>${t('handQuality')} <select id="hand-tracking-quality">${handQualityOptions(settings.handTrackingQuality, t)}</select></label>
        <p class="hint">${t('handQualityHint')}</p>
        <label>${t('armMovement')} <input id="hand-arm-sensitivity" type="range" min="0.4" max="1.8" step="0.1" value="${settings.handArmSensitivity}" /><output id="hand-arm-sensitivity-output">${formatNumber(settings.handArmSensitivity)}</output></label>
        <label>${t('movementRange')} <input id="hand-movement-range" type="range" min="0.5" max="3" step="0.1" value="${settings.handMovementRange}" /><output id="hand-movement-range-output">${formatNumber(settings.handMovementRange)}</output></label>
        <label>${t('handDepth')} <input id="hand-depth-sensitivity" type="range" min="0" max="2" step="0.1" value="${settings.handDepthSensitivity}" /><output id="hand-depth-sensitivity-output">${formatNumber(settings.handDepthSensitivity)}</output></label>
        <div class="experimental-notice"><strong>${t('experimentalFeature')}</strong><span>${t('handCalibrationExperimentalHint')}</span></div>
        <div class="quick-row"><button id="calibrate-hands" class="secondary">${t('handCalibrate')}</button><button id="clear-hand-calibration" class="secondary" ${settings.handCalibration ? '' : 'hidden'}>${t('handCalibrationClear')}</button></div>
        <p class="hint" id="hand-calibration-status">${t(settings.handCalibration ? 'handCalibrated' : 'handNotCalibrated')}</p>
        <p class="subheading">${t('handFingersHeading')}</p>
        <label class="check"><input id="hand-finger-tracking" type="checkbox" ${settings.handFingerTracking ? 'checked' : ''} /> ${t('handFingerTracking')}</label>
        <p class="hint">${t('handFingerTrackingHint')}</p>
        <label>${t('handFingerSmoothing')} <input id="hand-finger-smoothing" type="range" min="0" max="1" step="0.05" value="${settings.handFingerSmoothing}" /><output id="hand-finger-smoothing-output">${formatNumber(settings.handFingerSmoothing)}</output></label>
        <label class="check"><input id="hand-gesture-snapping" type="checkbox" ${settings.handGestureSnapping ? 'checked' : ''} /> ${t('handGestureSnapping')}</label>
        <p class="hint">${t('handGestureSnappingHint')}</p>
        <label>${t('handGestureSnapStrength')} <input id="hand-gesture-snap-strength" type="range" min="0" max="1" step="0.05" value="${settings.handGestureSnapStrength}" /><output id="hand-gesture-snap-strength-output">${formatNumber(settings.handGestureSnapStrength)}</output></label>
        <p class="hint">${t('handGesturesHint')}</p>
        <div class="gesture-strip">${HAND_GESTURES.map((gesture) => `<span title="${escapeHtml(gestureLabel(gesture, t))}">${gestureIcon(gesture)}</span>`).join('')}</div>
      </details>

      <details open data-panel="avatar"><summary>${t('avatarFrame')}</summary>
        <div class="control-guide"><strong>${t('controlsGuide')}</strong><span>${t('moveControl')}</span><span>${t('rotateControl')}</span><span>${t('rollControl')}</span><span>${t('zoomControl')}</span><span>${escapeHtml(applicationSettings.resetHotkey)} · ${t('resetAvatar')} · ${escapeHtml(applicationSettings.centerHotkey)} · ${t('centerFace')} · ${escapeHtml(applicationSettings.calibrateHotkey)} · ${t('calibrateShort')}</span></div>
        <label>${t('cameraHeight')} <input id="camera-height" type="range" min="-2" max="5" step="0.01" value="${settings.cameraFraming.height}" /><output id="camera-height-output">${formatNumber(settings.cameraFraming.height)}</output></label>
        <label>${t('distance')} <input id="camera-distance" type="range" min="0.35" max="8" step="0.01" value="${settings.cameraFraming.distance}" /><output id="camera-distance-output">${formatNumber(settings.cameraFraming.distance)}</output></label>
        <label>${t('fov')} <input id="camera-fov" type="range" min="1" max="75" step="1" value="${settings.cameraFraming.fov}" /><output id="camera-fov-output">${Math.round(settings.cameraFraming.fov)}°</output></label>
        ${range('avatar-x', t('positionX'), -5, 5, 0.01, settings.avatarTransform.positionX)}
        ${range('avatar-y', t('positionY'), -10, 10, 0.01, settings.avatarTransform.positionY)}
        ${range('avatar-z', t('positionZ'), -5, 5, 0.01, settings.avatarTransform.positionZ)}
        ${range('avatar-scale', t('scale'), 0.1, 6, 0.01, settings.avatarTransform.scale)}
        <label>${t('rotationX')} <input id="avatar-rotation-x" type="range" min="-180" max="180" step="1" value="${settings.avatarTransform.rotationX}" /><output id="avatar-rotation-x-output">${Math.round(settings.avatarTransform.rotationX)}°</output></label>
        <label>${t('rotationY')} <input id="avatar-rotation" type="range" min="-180" max="180" step="1" value="${settings.avatarTransform.rotationY}" /><output id="avatar-rotation-output">${Math.round(settings.avatarTransform.rotationY)}°</output></label>
        <label>${t('rotationZ')} <input id="avatar-rotation-z" type="range" min="-180" max="180" step="1" value="${settings.avatarTransform.rotationZ}" /><output id="avatar-rotation-z-output">${Math.round(settings.avatarTransform.rotationZ)}°</output></label>
        <label>${t('armRest')} <input id="arm-rest-angle" type="range" min="15" max="88" step="1" value="${settings.armRestAngle}" /><output id="arm-rest-angle-output">${Math.round(settings.armRestAngle)}°</output></label>
        <button id="avatar-reset" class="secondary">${t('resetPosition')}</button>
        <button id="avatar-center" class="secondary">${t('centerFace')}</button>
      </details>

      <details data-panel="avatar" class="outfits-panel"><summary>${t('outfitsTitle')} <span class="module-badge">${t('experimentalFeature')}</span></summary><div id="outfit-sets"></div></details>

      <details data-panel="avatar"><summary>${t('avatarSettingsFile')}</summary>
        <span class="hint">${t(mobile ? 'avatarSettingsFileHintMobile' : 'avatarSettingsFileHint')}</span>
        <div class="settings-file-actions"><button id="export-avatar-settings" class="secondary">${t('exportSettings')}</button><button id="export-all-settings" class="secondary" title="${t('exportSettingsCompleteHint')}">${t('exportSettingsComplete')}</button><button id="import-avatar-settings" class="secondary">${t('importSettings')}</button></div>
        <input id="import-avatar-settings-file" type="file" accept=".json,application/json" hidden />
      </details>

      <section class="module-overview" data-panel="modules">
        <h3>${t('modules3d')}</h3>
        <p id="modules-extensions-off" class="experimental-notice module-off-notice" ${applicationSettings.enableExtensions ? 'hidden' : ''}><span>${t('modulesExtensionsOff')}</span></p>
        <div id="module-list-editor" class="extension-list compact"></div>
      </section>

      <details data-panel="avatar"><summary>${t('renderLight')}</summary>
        <label>${t('performance')} <select id="performance-preset">${performanceOptions(settings.performancePreset, t)}</select></label>
        <label class="check"><input id="adaptive-performance" type="checkbox" ${settings.adaptivePerformance ? 'checked' : ''} /> ${t('adaptivePerformance')}</label>
        <p class="hint">${t(mobile ? 'perfAdaptiveHintMobile' : 'perfAdaptiveHint')}</p>
        <label>${t('quality')} <select id="quality"><option value="low">${t('qualityLow')} · 854p</option><option value="medium">${t('qualityMedium')} · 1280p</option><option value="high">${t('qualityHigh')} · 1920p</option></select></label>
        <label>${t('maxFps')} <select id="fps-limit">${fpsOptions(settings.renderFpsLimit, t)}</select></label>
        <label class="check"><input id="spring-bones" type="checkbox" ${settings.springBones ? 'checked' : ''} /> ${t('springBones')}</label>
        <label>${t('shadingRepair')} <select id="shading-repair"><option value="standard">${t('shadingRepairStandard')}</option><option value="extended">${t('shadingRepairExtended')}</option></select></label><p class="hint">${t('shadingRepairHint')}</p>
        <label>${t('lightingPreset')}
          <select id="lighting-preset">
            <option value="type1">${t('lightingType1')}</option>
            <option value="type2">${t('lightingType2')}</option>
            <option value="type3">${t('lightingType3')}</option>
            <option value="type4">${t('lightingType4')}</option>
            <option value="type5">${t('lightingType5')}</option>
            <option value="type6">${t('lightingType6')}</option>
            <option value="custom">${t('customOption')}</option>
          </select>
        </label>
        <p id="lighting-recommendation" class="hint" aria-live="polite"></p>
        <button id="apply-lighting-recommendation" class="secondary" disabled>${t('applyRecommendation')}</button>
        ${range('light-ambient', t('ambient'), 0, 4, 0.05, settings.lighting.ambient)}
        ${range('light-key', t('keyLight'), 0, 4, 0.05, settings.lighting.key)}
        ${range('light-fill', t('fillLight'), 0, 3, 0.05, settings.lighting.fill)}
        ${range('light-rim', t('rimLight'), 0, 2, 0.05, settings.lighting.rim)}
        ${range('light-toon-softness', t('toonSoftness'), 0, 1, 0.05, settings.lighting.toonSoftness)}
        ${range('light-dark-lift', t('darkClothes'), 0, 0.8, 0.05, settings.lighting.darkClothesLift)}
        <button id="reset-lighting" class="secondary">${t('resetLighting')}</button>
      </details>

      <details open data-panel="stream"><summary>${t('stream')}</summary>
        <label>${t('background')} <select id="background-mode"><option value="chroma" data-swatch="#00b140">${t('chromaKey')}</option><option value="transparent" data-swatch="checker">${t('alphaAlways')}</option><option value="transparent-stream" data-swatch="checker">${t('alphaStreamOnly')}</option></select></label>
        <label>${t(mobile ? 'backgroundColorMobile' : 'chromaPreset')} <select id="chroma-preset"><option value="#ff00ff" data-swatch="#ff00ff">${t('colorMagenta')}</option><option value="#00ff00" data-swatch="#00ff00">${t('themeGreen')}</option><option value="#0000ff" data-swatch="#0000ff">${t('themeBlue')}</option><option value="#00ffff" data-swatch="#00ffff">${t('themeCyan')}</option><option value="#000000" data-swatch="#000000">${t('colorBlack')}</option><option value="#ffffff" data-swatch="#ffffff">${t('colorWhite')}</option><option value="custom">${t('customOption')}</option></select></label>
        <label>${t('customColor')} <span class="color-row"><input id="chroma-color" type="color" value="${settings.chromaColor}" /><input id="chroma-hex" type="text" value="${settings.chromaColor}" maxlength="7" spellcheck="false" /></span></label>
        <label class="check"><input id="always-on-top" type="checkbox" ${settings.alwaysOnTop ? 'checked' : ''} /> ${t('alwaysOnTopStream')}</label>
        <p class="hint">${t('obsHint')} ${mobile ? '' : `<a class="hint-link" href="${docsPage('guide/streaming', applicationSettings.locale)}" target="_blank" rel="noreferrer">${t('streamObsGuide')}</a>`}</p>
        <button id="stream-mode" class="stream-button" data-hud-label="${t('enterStream')}"><span data-stream-label>${t('enterStream')}</span><kbd class="hud-key" data-hud-key="streamHotkey"></kbd></button>
      </details>
      ${mobile ? '' : `<details data-panel="stream"><summary>${t('vrchatOscTitle')} <span class="module-badge costly">${t('vrchatOscBeta')}</span><span class="osc-state-dot" data-state="${settings.vrchatOscEnabled ? 'waiting' : 'off'}" aria-hidden="true"></span></summary>
        <p class="hint">${t('vrchatOscHint')}</p>
        <label class="check"><input id="vrchat-osc-enabled" type="checkbox" ${settings.vrchatOscEnabled ? 'checked' : ''} /> ${t('vrchatOscEnable')}</label>
        <label>${t('vrchatOscHost')} <input id="vrchat-osc-host" type="text" maxlength="64" spellcheck="false" /></label>
        <label>${t('vrchatOscPort')} <input id="vrchat-osc-port" type="number" min="1" max="65535" step="1" value="${settings.vrchatOscPort}" /></label>
        <p class="hint">${t('vrchatOscHostHint')}</p>
        <p class="hint">${t('vrchatOscAvatarHint')}</p>
        <p class="hint status-chip" id="vrchat-osc-status" data-state="${settings.vrchatOscEnabled ? 'waiting' : 'off'}">${t(settings.vrchatOscEnabled ? 'vrchatOscWaiting' : 'vrchatOscOff')}</p>
        <p class="hint osc-warning" id="vrchat-osc-warning" hidden></p>
        <div class="vrc-expressions"><strong>${t('vrchatExpressionsTitle')}</strong>
          <div class="experimental-notice"><strong>${t('experimentalFeature')}</strong><span>${t('vrchatExpressionsHint')}</span></div>
          <div id="vrchat-expressions"></div>
        </div>
      </details>`}

      <section id="virtual-camera-controls" class="virtual-camera-controls" data-panel="virtual-camera" hidden>
        <h3>${t('virtualCameraTitle')}</h3>
        <p class="hint">${t('virtualCameraHint')}</p>
        <div class="control-guide virtual-camera-refresh"><strong>${t('discordRefreshTitle')}</strong><span>${t('discordRefreshHint')}</span></div>
        <div class="quick-row"><button id="virtual-camera-install" class="secondary">${t('installVirtualCamera')}</button><span id="virtual-camera-driver-status" class="hint">${t('checkingVirtualCamera')}</span></div>
        <label>${t('virtualCameraBackgroundSource')} <select id="virtual-camera-background-source"><option value="stream">${t('useStreamBackground')}</option><option value="independent">${t('useIndependentBackground')}</option></select></label>
        <div id="virtual-camera-independent-background">
          <label>${t('virtualCameraBackground')} <span class="color-row"><input id="virtual-camera-color" type="color" value="${settings.virtualCameraBackgroundColor}" /><input id="virtual-camera-hex" type="text" value="${settings.virtualCameraBackgroundColor}" maxlength="7" spellcheck="false" /></span></label>
          <div class="quick-row"><button id="virtual-camera-image" class="secondary">${t('chooseBackgroundImage')}</button><button id="virtual-camera-image-clear" class="secondary">${t('clearBackgroundImage')}</button></div>
        </div>
        <label>${t('virtualCameraResolution')} <select id="virtual-camera-resolution"><option value="640x360">640 × 360</option><option value="1280x720">1280 × 720</option><option value="1920x1080">1920 × 1080</option></select></label>
        <label class="check"><input id="virtual-camera-mirror" type="checkbox" ${settings.virtualCameraMirror ? 'checked' : ''} /> ${t('virtualCameraMirror')}</label>
        <label>${t('virtualCameraFps')} <select id="virtual-camera-fps"><option value="15">15 FPS</option><option value="24">24 FPS</option><option value="30">30 FPS</option><option value="45">45 FPS</option><option value="60">60 FPS · ${t('defaultOption')}</option><option value="75">75 FPS</option><option value="90">90 FPS</option><option value="120">120 FPS</option></select></label><p class="hint">${t('virtualCameraFpsHint')}</p>
        <button id="virtual-camera-toggle" class="stream-button">${t('startVirtualCamera')}</button>
      </section>

      <section id="tracking-debug" class="tracking-debug" data-panel="debug" hidden></section>
    </aside>
    <main class="stage"><div id="canvas-host"></div><div class="hud"><div class="metrics"><span>${t('renderMetric')} <b id="render-fps">0</b> FPS</span><span>${t('trackingCategory')} <b id="tracking-fps">0</b> FPS</span><span>${t('handsMetric')} <b id="hand-count">0</b><b id="hand-gesture" class="hand-gesture" title="${t('handGestureMetric')}"></b></span></div><div class="hud-actions"><button id="hud-save">${t('save')}</button><button id="hud-calibrate" class="countdown-button" data-hud-label="${t('calibrateShort')}"><span>${t('calibrateShort')}<kbd class="hud-key" data-hud-key="calibrateHotkey"></kbd></span><b id="calibration-countdown"></b></button><button id="hud-reset" data-hud-label="${t('initialPoseTitle')}">${t('initialPose')}<kbd class="hud-key" data-hud-key="resetHotkey"></kbd></button><button id="hud-center" data-hud-label="${t('centerViewTitle')}">${t('centerShort')}<kbd class="hud-key" data-hud-key="centerHotkey"></kbd></button></div></div><div id="avatar-preview-toolbar" class="avatar-preview-toolbar hidden"><strong id="preview-name"></strong><button id="close-avatar-preview">${t('close')}</button><button id="select-avatar-preview" class="primary">${t('useAvatar')}</button></div></main>`;

  const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const value = <T extends HTMLInputElement | HTMLSelectElement>(selector: string) => $(selector) as T;
  const activeExpressions = new Set<string>(settings.activeExpressions);
  let avatarExpressions: AvatarExpressionInfo[] = [];
  let pendingBinding: string | undefined;
  let pendingAppBinding: 'resetHotkey' | 'streamHotkey' | 'toggleUiHotkey' | 'centerHotkey' | 'calibrateHotkey' | 'calibrationProfileHotkey' | undefined;
  let profilePreviewTimer: number | undefined;
  let virtualCameraActive = false;
  const patch = (next: Partial<AppSettings>) => {
    settings = { ...settings, ...next, avatarTransform: next.avatarTransform ?? settings.avatarTransform, cameraFraming: next.cameraFraming ?? settings.cameraFraming, lighting: next.lighting ?? settings.lighting, expressionMapping: next.expressionMapping ?? settings.expressionMapping, perfectSync: next.perfectSync ?? settings.perfectSync, expressionHotkeys: next.expressionHotkeys ?? settings.expressionHotkeys, expressionGestures: next.expressionGestures ?? settings.expressionGestures };
    events.onSettings(next);
  };
  const patchApplication = (next: Partial<ApplicationSettings>) => {
    applicationSettings = { ...applicationSettings, ...next };
    events.onApplicationSettings(next);
  };
  const renderProfiles = () => {
    // Legacy profiles predate `kind` and are all VRM.
    const visible = allProfiles.filter((profile) => (profile.kind ?? 'vrm') === selectedKind);
    $('#profile-count').textContent = visible.length === 1 ? t('avatarCountOne') : t('avatarCountMany').replace('{count}', String(visible.length));
    const cards = visible.length ? visible.map((profile) => `<article class="profile-card"><button class="profile-open" data-preview-profile="${escapeHtml(profile.id)}">${applicationSettings.profilePreviewsEnabled && profile.preview ? `<span class="profile-visual"><img class="${profile.preview.startsWith('data:image/png') ? '' : 'legacy-profile-preview'}" src="${profile.preview}" alt="" /></span>` : `<span class="profile-placeholder">${profile.kind === 'png' ? 'PNG' : profile.kind === 'vts' ? 'VTS' : 'VRM'}</span>`}<span><strong>${escapeHtml(profile.name)}</strong><small>${new Date(profile.updatedAt).toLocaleDateString(applicationSettings.locale)}</small></span></button><div class="profile-card-actions"><button data-profile-id="${escapeHtml(profile.id)}">${t('use')}</button><button data-delete-profile="${escapeHtml(profile.id)}">${t('delete')}</button></div></article>`).join('') : `<p class="empty-state">${t('noProfiles')}</p>`;
    $('#profile-grid').innerHTML = `${cards}<button type="button" class="m-add-avatar" data-load-avatar><span>＋</span><strong>${t('newAvatar')}</strong></button>`;
    $('#profile-grid').querySelectorAll<HTMLImageElement>('img.legacy-profile-preview').forEach(normalizeLegacyProfilePreview);
  };

  const renderExpressions = () => {
    const presets = avatarExpressions.filter((expression) => expression.type === 'preset');
    const custom = avatarExpressions.filter((expression) => expression.type === 'custom');
    $('#preset-expressions').innerHTML = expressionButtons(presets, true, settings.expressionHotkeys, settings.expressionGestures, t) || `<span class="empty-state">${t('noPresets')}</span>`;
    $('#custom-expression-wrap').hidden = custom.length === 0;
    $('#custom-expressions').innerHTML = expressionButtons(custom, false, settings.expressionHotkeys, settings.expressionGestures, t);
    for (const name of activeExpressions) root.querySelector<HTMLButtonElement>(`[data-expression="${CSS.escape(name)}"]`)?.classList.add('active');
  };
  const toggleExpression = (name: string) => {
    if (name === 'neutral') {
      activeExpressions.clear();
      root.querySelectorAll('[data-expression].active').forEach((button) => button.classList.remove('active'));
      patch({ activeExpressions: [] });
      events.onExpression('neutral', true);
      return;
    }
    const enabled = !activeExpressions.has(name);
    if (enabled) activeExpressions.add(name); else activeExpressions.delete(name);
    patch({ activeExpressions: [...activeExpressions] });
    root.querySelector<HTMLButtonElement>(`[data-expression="${CSS.escape(name)}"]`)?.classList.toggle('active', enabled);
    events.onExpression(name, enabled);
  };
  value<HTMLSelectElement>('#quality').value = settings.quality;
  value<HTMLSelectElement>('#background-mode').value = settings.backgroundMode;
  value<HTMLSelectElement>('#virtual-camera-background-source').value = settings.virtualCameraUseStreamBackground ? 'stream' : 'independent';
  $('#virtual-camera-independent-background').toggleAttribute('hidden', settings.virtualCameraUseStreamBackground);
  value<HTMLSelectElement>('#virtual-camera-resolution').value = settings.virtualCameraResolution;
  value<HTMLSelectElement>('#virtual-camera-fps').value = String(settings.virtualCameraFps);
  value<HTMLSelectElement>('#chroma-preset').value = ['#ff00ff', '#00ff00', '#0000ff', '#00ffff', '#000000', '#ffffff'].includes(settings.chromaColor.toLowerCase()) ? settings.chromaColor.toLowerCase() : 'custom';
  value<HTMLSelectElement>('#performance-preset').value = settings.performancePreset;
  value<HTMLSelectElement>('#home-performance').value = settings.performancePreset;
  value<HTMLSelectElement>('#language').value = applicationSettings.locale;
  value<HTMLSelectElement>('#app-language').value = applicationSettings.locale;
  value<HTMLSelectElement>('#accent-theme').value = applicationSettings.accentTheme;
  value<HTMLSelectElement>('#tutorial-language').value = applicationSettings.locale;
  value<HTMLSelectElement>('#stream-resolution').value = applicationSettings.streamResolution;
  $('#install-extension').toggleAttribute('disabled', !applicationSettings.enableExtensions);
  $('#load-model').addEventListener('click', events.onLoadModel);
  $('#save-profile').addEventListener('click', events.onSave);
  $('#hud-save').addEventListener('click', events.onSave);
  $('#hud-calibrate').addEventListener('click', events.onCalibrate);
  $('#hud-reset').addEventListener('click', events.onResetAvatar);
  $('#hud-center').addEventListener('click', events.onCenterAvatar);
  // Each HUD button shows its shortcut as a keycap (none on a phone) and says it in the tooltip.
  const refreshHudKeys = () => {
    root.querySelectorAll<HTMLElement>('[data-hud-key]').forEach((keycap) => {
      const key = mobile ? '' : String(applicationSettings[keycap.dataset.hudKey as 'resetHotkey' | 'centerHotkey' | 'calibrateHotkey' | 'streamHotkey'] ?? '');
      keycap.textContent = key.length === 1 ? key.toUpperCase() : key;
      keycap.hidden = !key;
      const button = keycap.closest<HTMLElement>('[data-hud-label]');
      if (button) button.title = key ? `${button.dataset.hudLabel} (${keycap.textContent})` : button.dataset.hudLabel ?? '';
    });
  };
  refreshHudKeys();
  $('#update-preview').addEventListener('click', events.onUpdatePreview);
  $('#export-avatar-settings').addEventListener('click', () => events.onExportSettings(false));
  $('#export-all-settings').addEventListener('click', () => events.onExportSettings(true));
  const settingsFileInput = value<HTMLInputElement>('#import-avatar-settings-file');
  $('#import-avatar-settings').addEventListener('click', () => settingsFileInput.click());
  settingsFileInput.addEventListener('change', () => {
    const file = settingsFileInput.files?.[0];
    settingsFileInput.value = '';
    if (file) events.onImportSettings(file);
  });
  $('#home-load-model').addEventListener('click', events.onLoadModel);
  $('#back-home').addEventListener('click', events.onBack);
  for (const selector of ['#open-settings-home', '#open-settings-editor']) $(selector).addEventListener('click', () => $('#settings-modal').classList.remove('hidden'));
  // The switch picks which module the primary action creates with. It used to
  // launch the PNGTuber flow on click, which meant there was no way to just
  // select the type.
  let selectedKind: AvatarSourceKind = 'vrm';
  let allProfiles: AvatarProfile[] = [];
  let shownExtensions: ExtensionManifest[] = [];
  let extensionUpdates = new Map<string, ExtensionUpdate>();
  // Hidden again once the installed copy catches up.
  const newerVersion = (extension: ExtensionManifest) => {
    const update = extensionUpdates.get(extension.id);
    return update && compareVersions(update.version, extension.version) > 0 ? update.version : undefined;
  };
  const applyKind = () => {
    // A PNGTuber needs nothing but a microphone, so the camera and the face
    // tracking rate have no place on screen while it is the selected type.
    document.body.classList.toggle('select-kind-png', selectedKind === 'png');
    // Live2D goes through VTube Studio: nothing to create, the button opens that mode.
    $('#home-load-model').textContent = selectedKind === 'vts' ? t('vtsNewProfile') : t('newAvatar');
    renderProfiles();
  };
  root.querySelectorAll<HTMLButtonElement>('[data-avatar-kind]').forEach((button) => button.addEventListener('click', () => {
    selectedKind = (button.dataset.avatarKind ?? 'vrm') as AvatarSourceKind;
    // A VRM preview left open would stay on screen under the PNGTuber or Live2D list.
    if (selectedKind !== 'vrm' && $('#home-screen').classList.contains('preview-open')) events.onClosePreview();
    root.querySelectorAll('.avatar-type-switch button').forEach((other) => other.classList.toggle('active', other === button));
    applyKind();
  }));

  // Not disabled: a dead control with no feedback is worse than one that says
  // why it is unavailable.
  root.querySelector('#live2d-unavailable')?.addEventListener('click', () => showNotice(t, 'live2dUnavailable', 'live2dUnavailableReason', {
    label: 'live2dLicenseTerms',
    url: 'https://www.live2d.com/en/sdk/license/',
    open: events.onOpenExternal
  }));
  const selectSettingsCategory = bindSettingsNav(root);
  $('#open-credits-home').addEventListener('click', () => { selectSettingsCategory('about'); $('#settings-modal').classList.remove('hidden'); window.requestAnimationFrame(() => $('#credits-section').scrollIntoView({ behavior: scrollBehavior(), block: 'center' })); });
  $('#open-third-party').addEventListener('click', () => showThirdPartyNotices(t, events.onOpenExternal, applicationSettings.locale));
  root.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]').forEach((anchor) => anchor.addEventListener('click', (event) => { event.preventDefault(); events.onOpenExternal(anchor.href); }));
  root.querySelectorAll<HTMLButtonElement>('[data-open-folder]').forEach((button) => button.addEventListener('click', () => {
    void invoke('open_app_folder', { kind: button.dataset.openFolder }).catch((error) => {
      const box = $('#storage-error');
      box.hidden = false;
      box.textContent = String(error);
    });
  }));
  root.querySelectorAll<HTMLElement>('.storage-actions[data-storage]').forEach((actions) => {
    const kind = actions.dataset.storage === 'data' ? 'data' : 'extensions';
    actions.querySelector('[data-storage-change]')!.addEventListener('click', () => events.onChangeStorage(kind, false));
    actions.querySelector('[data-storage-reset]')!.addEventListener('click', () => events.onChangeStorage(kind, true));
  });
  $('#close-settings').addEventListener('click', () => $('#settings-modal').classList.add('hidden'));
  let tutorialStep = 0;
  const tutorialStepCount = root.querySelectorAll('.tutorial-step').length;
  // The permissions step holds the tutorial until camera and microphone are allowed.
  let mediaPermissionsGranted = false;
  const syncTutorialGate = () => {
    const blocked = !mediaPermissionsGranted && Boolean(root.querySelectorAll('.tutorial-step')[tutorialStep]?.querySelector('#tutorial-permissions'));
    $<HTMLButtonElement>('#tutorial-next').disabled = blocked;
    // Skipping past the permissions step is held back the same way as Next.
    $<HTMLButtonElement>('#tutorial-skip').disabled = blocked;
    $('#tutorial-permissions-hint').classList.toggle('hidden', !blocked);
    root.querySelectorAll<HTMLElement>('[data-permission-chip]').forEach((chip) => {
      chip.classList.toggle('granted', mediaPermissionsGranted);
      chip.dataset.state = t(mediaPermissionsGranted ? 'permissionAllowed' : 'permissionPending');
    });
  };
  const showTutorialStep = (next: number) => {
    tutorialStep = Math.max(0, Math.min(tutorialStepCount - 1, next));
    root.querySelectorAll('.tutorial-step').forEach((step, index) => step.classList.toggle('active', index === tutorialStep));
    root.querySelectorAll('.tutorial-progress span').forEach((step, index) => step.classList.toggle('active', index <= tutorialStep));
    $<HTMLButtonElement>('#tutorial-previous').disabled = tutorialStep === 0;
    $('#tutorial-next').textContent = tutorialStep === tutorialStepCount - 1 ? t('finish') : t('next');
    $('#tutorial-step-label').textContent = t('tutorialStepOf').replace('{n}', String(tutorialStep + 1)).replace('{total}', String(tutorialStepCount));
    $('#tutorial-skip').hidden = tutorialStep === tutorialStepCount - 1;
    syncTutorialGate();
  };
  const closeTutorial = () => {
    if (value<HTMLInputElement>('#tutorial-dismiss').checked) patchApplication({ tutorialCompleted: true });
    $('#tutorial-modal').classList.add('hidden');
  };
  $('#show-tutorial').addEventListener('click', () => { showTutorialStep(0); $('#tutorial-modal').classList.remove('hidden'); });
  $('#open-first-run-assistant').addEventListener('click', () => { $('#settings-modal').classList.add('hidden'); events.onOpenFirstRunAssistant(); });
  $('#tutorial-previous').addEventListener('click', () => showTutorialStep(tutorialStep - 1));
  $('#tutorial-next').addEventListener('click', () => {
    if (tutorialStep < tutorialStepCount - 1) { showTutorialStep(tutorialStep + 1); return; }
    closeTutorial();
  });
  $('#tutorial-skip').addEventListener('click', closeTutorial);
  // Enter goes on and Escape skips (both held at the permissions step, like the buttons).
  document.addEventListener('keydown', (event) => {
    if ($('#tutorial-modal').classList.contains('hidden') || document.querySelector('.notice-modal, .vs-select-menu')) return;
    const target = event.target as HTMLElement;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!$<HTMLButtonElement>('#tutorial-skip').disabled) closeTutorial(); return; }
    if (event.key === 'Enter' && !event.isComposing && !target.closest('button, select, input, a, .vs-select')) {
      event.preventDefault();
      const next = $<HTMLButtonElement>('#tutorial-next');
      if (!next.disabled) next.click();
    }
  });
  showTutorialStep(0);
  $('#start-camera').addEventListener('click', () => events.onCamera(value<HTMLSelectElement>('#camera').value));
  // Picking the phone goes straight to pairing; local cameras still wait for the Tracking button.
  bindSelect('#camera', (id) => { if (id === PHONE_LINK_CAMERA) events.onCamera(id); else events.onCameraSelected(id); });
  bindSelect('#camera-mode', (mode) => events.onCameraMode(value<HTMLSelectElement>('#camera').value, mode));
  $('#keep-camera-frame-rate').addEventListener('change', (event) => patch({ keepCameraFrameRate: (event.target as HTMLInputElement).checked }));
  $('#calibrate-tracking').addEventListener('click', events.onCalibrate);
  root.querySelectorAll<HTMLButtonElement>('[data-sidebar-tab]').forEach((button) => button.addEventListener('click', () => {
    // Settings → Privacy can switch the Debug tab off; the mobile menu's click must not open it either.
    if (button.dataset.sidebarTab === 'debug' && !applicationSettings.showDebugTools) return;
    root.querySelectorAll('[data-sidebar-tab]').forEach((tab) => tab.classList.toggle('active', tab === button));
    root.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => { panel.hidden = panel.dataset.panel !== button.dataset.sidebarTab; });
    events.onVirtualCameraPreview(button.dataset.sidebarTab === 'virtual-camera');
    events.onDebugPanel(button.dataset.sidebarTab === 'debug');
  }));
  root.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => { panel.hidden = panel.dataset.panel !== 'tracking'; });
  root.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const expressionButton = target.closest<HTMLButtonElement>('[data-expression]');
    if (expressionButton) toggleExpression(expressionButton.dataset.expression ?? 'neutral');
    const bindButton = target.closest<HTMLButtonElement>('[data-bind-expression]');
    if (bindButton) {
      pendingBinding = bindButton.dataset.bindExpression;
      bindButton.textContent = t('pressKey');
      bindButton.classList.add('listening');
    }
    const appBindButton = target.closest<HTMLButtonElement>('[data-bind-app]');
    if (appBindButton?.dataset.bindApp) {
      pendingAppBinding = appBindButton.dataset.bindApp as typeof pendingAppBinding;
      root.querySelectorAll('[data-bind-app]').forEach((button) => button.classList.remove('listening'));
      appBindButton.classList.add('listening');
      appBindButton.querySelector('kbd')!.textContent = t('pressKey');
    }
    const profileButton = target.closest<HTMLButtonElement>('[data-profile-id]');
    if (profileButton?.dataset.profileId) events.onOpenProfile(profileButton.dataset.profileId);
    const previewButton = target.closest<HTMLButtonElement>('[data-preview-profile]');
    if (previewButton?.dataset.previewProfile) {
      window.clearTimeout(profilePreviewTimer);
      profilePreviewTimer = window.setTimeout(() => events.onPreviewProfile(previewButton.dataset.previewProfile!), 220);
    }
    const deleteButton = target.closest<HTMLButtonElement>('[data-delete-profile]');
    if (deleteButton?.dataset.deleteProfile) events.onDeleteProfile(deleteButton.dataset.deleteProfile);
    if (target.closest('[data-load-avatar]')) events.onLoadModel();
    const deleteExtensionButton = target.closest<HTMLButtonElement>('[data-delete-extension]');
    if (deleteExtensionButton?.dataset.deleteExtension) events.onDeleteExtension(deleteExtensionButton.dataset.deleteExtension);
    const homepageButton = target.closest<HTMLButtonElement>('[data-extension-homepage]');
    const homepage = homepageButton ? shownExtensions.find((extension) => extension.id === homepageButton.dataset.extensionHomepage)?.homepage : undefined;
    if (homepage && /^https:\/\//i.test(homepage)) events.onOpenExternal(homepage);
    const updateExtensionButton = target.closest<HTMLButtonElement>('[data-extension-update]');
    const update = updateExtensionButton?.dataset.extensionUpdate ? extensionUpdates.get(updateExtensionButton.dataset.extensionUpdate) : undefined;
    if (update) events.onOpenExternal(update.url);
  });
  root.addEventListener('dblclick', (event) => {
    const previewButton = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-preview-profile]');
    if (previewButton?.dataset.previewProfile) {
      window.clearTimeout(profilePreviewTimer);
      events.onOpenProfile(previewButton.dataset.previewProfile);
    }
  });
  const keyRefused = (owner: KeyUse) => { const status = $('#status'); status.textContent = keyTakenMessage(t, owner); status.classList.add('error'); };
  const keydownHandler = (event: KeyboardEvent) => {
    if (pendingAppBinding) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const field = pendingAppBinding;
      pendingAppBinding = undefined;
      // The calibration profile key is optional: Delete or Backspace unassigns it.
      const clear = field === 'calibrationProfileHotkey' && (event.key === 'Delete' || event.key === 'Backspace');
      let next = clear ? '' : event.key === 'Escape' ? applicationSettings[field] : normalizedKey(event.key);
      // A key something else already uses is refused (key-registry.ts); the old key stays.
      const owner = next !== applicationSettings[field] ? keyTakenBy(next, `app:${field}`) : undefined;
      if (owner) {
        keyRefused(owner);
        next = applicationSettings[field];
      }
      patchApplication({ [field]: next });
      refreshHudKeys();
      const button = root.querySelector<HTMLButtonElement>(`[data-bind-app="${field}"]`)!;
      button.classList.remove('listening');
      button.querySelector('kbd')!.textContent = next || t('unassignedKey');
      return;
    }
    if (!pendingBinding) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const name = pendingBinding;
    pendingBinding = undefined;
    const next = { ...settings.expressionHotkeys };
    if (event.key === 'Escape' || event.key === 'Delete' || event.key === 'Backspace') delete next[name];
    else {
      const owner = keyTakenBy(normalizedKey(event.key), `expression:${name}`);
      if (owner) keyRefused(owner);
      else next[name] = normalizedKey(event.key);
    }
    patch({ expressionHotkeys: next });
    renderExpressions();
  };
  window.addEventListener('keydown', keydownHandler, true);
  bindSelect('#quality', (next) => patch({ quality: next as Quality }));
  bindSelect('#background-mode', (next) => patch({ backgroundMode: next as BackgroundMode }));
  bindSelect('#fps-limit', (next) => { value<HTMLSelectElement>('#home-fps-limit').value = next; patch({ renderFpsLimit: Number(next) }); });
  bindSelect('#home-fps-limit', (next) => { value<HTMLSelectElement>('#fps-limit').value = next; patch({ renderFpsLimit: Number(next) }); });
  value<HTMLInputElement>('#home-face-fps').addEventListener('change', (event) => {
    const next = Math.max(5, Math.min(240, Number((event.target as HTMLInputElement).value) || 30));
    value<HTMLInputElement>('#face-tracking-fps').value = String(next);
    value<HTMLInputElement>('#face-tracking-fps-output').value = String(next);
    patch({ faceTrackingFps: next });
  });
  bindRange('#mouth-sensitivity', '#mouth-sensitivity-output', (next) => patch({ mouthSensitivity: next }));
  bindRange('#mouth-threshold', '#mouth-threshold-output', (next) => patch({ mouthThreshold: next }));
  bindRange('#mouth-max', '#mouth-max-output', (next) => patch({ mouthMax: next }));
  bindRange('#mouth-smoothing', '#mouth-smoothing-output', (next) => patch({ mouthSmoothing: next }));
  bindRange('#head-sensitivity', '#head-sensitivity-output', (next) => patch({ headSensitivity: next }));
  bindRange('#body-movement-range', '#body-movement-range-output', (next) => patch({ bodyMovementRange: next }));
  bindRange('#eye-sensitivity', '#eye-sensitivity-output', (next) => patch({ eyeSensitivity: next }));
  bindRange('#eye-openness', '#eye-openness-output', (next) => patch({ eyeOpenness: next }));
  $('#blink-together').addEventListener('change', (event) => patch({ blinkTogether: (event.target as HTMLInputElement).checked }));
  $('#calibrate-eyes').addEventListener('click', events.onCalibrateEyes);
  $('#clear-eye-calibration').addEventListener('click', () => { patch({ eyeCalibration: null }); $('#clear-eye-calibration').hidden = true; $('#eye-calibration-status').textContent = t('eyesNotCalibrated'); });
  $('#calibrate-gaze').addEventListener('click', events.onCalibrateGaze);
  $('#gaze-auto').addEventListener('change', (event) => patch({ gazeAuto: (event.target as HTMLInputElement).checked }));
  $('#clear-gaze-calibration').addEventListener('click', () => { patch({ gazeCalibration: null }); $('#clear-gaze-calibration').hidden = true; $('#gaze-calibration-status').textContent = t('gazeNotCalibrated'); });
  bindRange('#face-tracking-fps', '#face-tracking-fps-output', (next) => patch({ faceTrackingFps: next }));
  bindRange('#tracking-stability', '#tracking-stability-output', (next) => patch({ trackingStability: next }));
  $('#motion-prediction').addEventListener('change', (event) => patch({ motionPrediction: (event.target as HTMLInputElement).checked }));
  const engineSelect = root.querySelector<HTMLSelectElement>('#tracking-engine');
  if (engineSelect) {
    engineSelect.value = settings.trackingEngine;
    engineSelect.addEventListener('change', () => {
      patch({ trackingEngine: engineSelect.value === 'native' ? 'native' : 'web' });
      $('#keep-frame-rate-row').hidden = settings.trackingEngine !== 'native';
    });
  }
  value<HTMLSelectElement>('#detection-thread').value = settings.detectionThread;
  bindSelect('#detection-thread', (next) => patch({ detectionThread: next as AppSettings['detectionThread'] }));
  $('#detection-worker-fallback').addEventListener('change', (event) => patch({ detectionWorkerFallback: (event.target as HTMLInputElement).checked }));
  bindRange('#microphone-sensitivity', '#microphone-sensitivity-output', (next) => patch({ microphoneSensitivity: next }));
  bindRange('#hand-tracking-fps', '#hand-tracking-fps-output', (next) => patch({ handTrackingFps: next }));
  bindSelect('#hand-tracking-quality', (quality) => { if (isHandTrackingQuality(quality)) patch({ handTrackingQuality: quality }); });
  $('#hand-tracking-worker').addEventListener('change', (event) => patch({ handTrackingWorker: (event.target as HTMLInputElement).checked }));
  $('#invert-head-turn').addEventListener('change', (event) => patch({ invertHeadTurn: (event.target as HTMLInputElement).checked }));
  $('#fast-head-turns').addEventListener('change', (event) => patch({ fastHeadTurns: (event.target as HTMLInputElement).checked }));
  $('#experimental-axis-lock').addEventListener('change', (event) => patch({ experimentalAxisLock: (event.target as HTMLInputElement).checked }));
  $('#camera-assistant').addEventListener('change', (event) => patch({ cameraAssistant: (event.target as HTMLInputElement).checked }));
  bindRange('#hand-arm-sensitivity', '#hand-arm-sensitivity-output', (next) => patch({ handArmSensitivity: next }));
  bindRange('#hand-movement-range', '#hand-movement-range-output', (next) => patch({ handMovementRange: next }));
  bindRange('#hand-depth-sensitivity', '#hand-depth-sensitivity-output', (next) => patch({ handDepthSensitivity: next }));
  $('#calibrate-hands').addEventListener('click', events.onCalibrateHands);
  $('#clear-hand-calibration').addEventListener('click', () => { patch({ handCalibration: null }); $('#clear-hand-calibration').hidden = true; $('#hand-calibration-status').textContent = t('handNotCalibrated'); });
  bindRange('#hand-finger-smoothing', '#hand-finger-smoothing-output', (next) => patch({ handFingerSmoothing: next }));
  bindRange('#hand-gesture-snap-strength', '#hand-gesture-snap-strength-output', (next) => patch({ handGestureSnapStrength: next }));
  $('#hand-finger-tracking').addEventListener('change', (event) => patch({ handFingerTracking: (event.target as HTMLInputElement).checked }));
  $('#hand-gesture-snapping').addEventListener('change', (event) => patch({ handGestureSnapping: (event.target as HTMLInputElement).checked }));
  const gesturePicker = createGesturePicker(root, t, (name) => settings.expressionGestures[name], (name, binding) => {
    const next = { ...settings.expressionGestures };
    if (binding) next[name] = binding;
    else delete next[name];
    patch({ expressionGestures: next });
  });
  bindRange('#arm-rest-angle', '#arm-rest-angle-output', (next) => patch({ armRestAngle: next }), true);
  bindRange('#camera-height', '#camera-height-output', (next) => patch({ cameraFraming: { ...settings.cameraFraming, height: next } }));
  bindRange('#camera-distance', '#camera-distance-output', (next) => patch({ cameraFraming: { ...settings.cameraFraming, distance: next } }));
  bindRange('#camera-fov', '#camera-fov-output', (next) => patch({ cameraFraming: { ...settings.cameraFraming, fov: next } }), true);
  for (const [id, field] of [['#avatar-x', 'positionX'], ['#avatar-y', 'positionY'], ['#avatar-z', 'positionZ'], ['#avatar-scale', 'scale'], ['#avatar-rotation-x', 'rotationX'], ['#avatar-rotation', 'rotationY'], ['#avatar-rotation-z', 'rotationZ']] as const) bindRange(id, `${id}-output`, (next) => patch({ avatarTransform: { ...settings.avatarTransform, [field]: next } }), id.includes('rotation'));
  let recommendedLighting: LightingMode | undefined;
  const syncLightingPreset = (lighting: AppSettings['lighting']) => {
    value<HTMLSelectElement>('#lighting-preset').value = matchingLightingPreset(lighting);
  };
  const applyLightingPreset = (mode: LightingMode | 'custom') => {
    const { savedCustom: previousCustom, custom: _custom, ...currentValues } = settings.lighting;
    const savedCustom = matchingLightingPreset(settings.lighting) === 'custom' ? currentValues : previousCustom;
    const lighting: AppSettings['lighting'] = mode === 'custom'
      ? { ...(savedCustom ?? currentValues), custom: true, savedCustom: savedCustom ?? currentValues }
      : { ...lightingPresets[mode], savedCustom };
    for (const [id, field] of [['#light-ambient', 'ambient'], ['#light-key', 'key'], ['#light-fill', 'fill'], ['#light-rim', 'rim'], ['#light-toon-softness', 'toonSoftness'], ['#light-dark-lift', 'darkClothesLift']] as const) {
      value<HTMLInputElement>(id).value = String(lighting[field]);
      value<HTMLInputElement>(`${id}-output`).value = String(lighting[field]);
    }
    patch({ lighting });
    syncLightingPreset(lighting);
  };
  syncLightingPreset(settings.lighting);
  bindSelect('#lighting-preset', mode => { if (mode === 'custom' || mode in lightingPresets) applyLightingPreset(mode as LightingMode | 'custom'); });
  $('#apply-lighting-recommendation').addEventListener('click', () => { if (recommendedLighting) applyLightingPreset(recommendedLighting); });
  for (const [id, field] of [['#light-ambient', 'ambient'], ['#light-key', 'key'], ['#light-fill', 'fill'], ['#light-rim', 'rim'], ['#light-toon-softness', 'toonSoftness'], ['#light-dark-lift', 'darkClothesLift']] as const) bindRange(id, `${id}-output`, (next) => {
    const { savedCustom: _saved, custom: _custom, ...values } = settings.lighting;
    const savedCustom = { ...values, [field]: next };
    const lighting = { ...savedCustom, custom: true, savedCustom };
    patch({ lighting });
    syncLightingPreset(lighting);
  });
  $('#reset-lighting').addEventListener('click', () => {
    const lighting = { ...defaultSettings.lighting, savedCustom: settings.lighting.savedCustom };
    syncLightingPreset(lighting);
    for (const [id, field] of [['#light-ambient', 'ambient'], ['#light-key', 'key'], ['#light-fill', 'fill'], ['#light-rim', 'rim'], ['#light-toon-softness', 'toonSoftness'], ['#light-dark-lift', 'darkClothesLift']] as const) {
      const next = lighting[field];
      value<HTMLInputElement>(id).value = String(next);
      value<HTMLInputElement>(`${id}-output`).value = String(next);
    }
    patch({ lighting });
  });
  $('#spring-bones').addEventListener('change', (event) => patch({ springBones: (event.target as HTMLInputElement).checked }));
  value<HTMLSelectElement>('#shading-repair').value = settings.shadingRepair;
  $('#shading-repair').addEventListener('change', (event) => { patch({ shadingRepair: (event.target as HTMLSelectElement).value as AppSettings['shadingRepair'] }); events.onShadingRepair(); });
  $('#adaptive-performance').addEventListener('change', (event) => patch({ adaptivePerformance: (event.target as HTMLInputElement).checked }));
  const setChromaColor = (color: string) => { if (!/^#[0-9a-f]{6}$/i.test(color)) return; value<HTMLInputElement>('#chroma-color').value = color; value<HTMLInputElement>('#chroma-hex').value = color.toLowerCase(); patch({ chromaColor: color.toLowerCase() }); };
  $('#chroma-color').addEventListener('input', (event) => { value<HTMLSelectElement>('#chroma-preset').value = 'custom'; setChromaColor((event.target as HTMLInputElement).value); });
  $('#chroma-hex').addEventListener('change', (event) => { value<HTMLSelectElement>('#chroma-preset').value = 'custom'; setChromaColor((event.target as HTMLInputElement).value); });
  bindSelect('#chroma-preset', (color) => { if (color !== 'custom') setChromaColor(color); });
  $('#always-on-top').addEventListener('change', (event) => patch({ alwaysOnTop: (event.target as HTMLInputElement).checked }));
  // VRChat (OSC): desktop only, so the panel may be missing.
  root.querySelector('#vrchat-osc-enabled')?.addEventListener('change', (event) => patch({ vrchatOscEnabled: (event.target as HTMLInputElement).checked }));
  // Set here, not in the markup: the host is free text.
  const vrchatOscHost = root.querySelector<HTMLInputElement>('#vrchat-osc-host');
  if (vrchatOscHost) vrchatOscHost.value = settings.vrchatOscHost;
  vrchatOscHost?.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    input.value = input.value.trim() || defaultSettings.vrchatOscHost;
    patch({ vrchatOscHost: input.value });
  });
  root.querySelector('#vrchat-osc-port')?.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    const port = Number(input.value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) { input.value = String(settings.vrchatOscPort); return; }
    patch({ vrchatOscPort: port });
  });
  const vrchatExpressionsHost = root.querySelector<HTMLElement>('#vrchat-expressions');
  const vrchatPanel = vrchatExpressionsHost?.closest('details') ?? null;
  const vrchatExpressions = vrchatExpressionsHost ? createVrchatExpressionPanel(vrchatExpressionsHost, t, settings.vrchatExpressionMappings, (vrchatExpressionMappings) => patch({ vrchatExpressionMappings })) : undefined;
  const setVirtualCameraColor = (color: string) => { if (!/^#[0-9a-f]{6}$/i.test(color)) return; value<HTMLInputElement>('#virtual-camera-color').value = color; value<HTMLInputElement>('#virtual-camera-hex').value = color.toLowerCase(); patch({ virtualCameraBackgroundColor: color.toLowerCase() }); };
  $('#virtual-camera-color').addEventListener('input', (event) => setVirtualCameraColor((event.target as HTMLInputElement).value));
  $('#virtual-camera-hex').addEventListener('change', (event) => setVirtualCameraColor((event.target as HTMLInputElement).value));
  bindSelect('#virtual-camera-background-source', (source) => { const shared = source === 'stream'; $('#virtual-camera-independent-background').toggleAttribute('hidden', shared); patch({ virtualCameraUseStreamBackground: shared }); });
  bindSelect('#virtual-camera-resolution', (resolution) => patch({ virtualCameraResolution: resolution as VirtualCameraResolution }));
  bindSelect('#virtual-camera-fps', (fps) => patch({ virtualCameraFps: Number(fps) as 15 | 24 | 30 | 45 | 60 | 75 | 90 | 120 }));
  $('#virtual-camera-toggle').addEventListener('click', () => { virtualCameraActive = !virtualCameraActive; events.onVirtualCamera(virtualCameraActive); });
  $('#virtual-camera-install').addEventListener('click', events.onInstallVirtualCamera);
  $('#virtual-camera-image').addEventListener('click', events.onVirtualCameraBackground);
  $('#virtual-camera-image-clear').addEventListener('click', events.onClearVirtualCameraBackground);
  $('#virtual-camera-mirror').addEventListener('change', (event) => patch({ virtualCameraMirror: (event.target as HTMLInputElement).checked }));
  $('#low-light').addEventListener('change', (event) => { const enabled = (event.target as HTMLInputElement).checked; if (enabled) value<HTMLInputElement>('#high-light').checked = false; patch({ lowLightMode: enabled, ...(enabled ? { highLightMode: false } : {}) }); });
  $('#high-light').addEventListener('change', (event) => { const enabled = (event.target as HTMLInputElement).checked; if (enabled) value<HTMLInputElement>('#low-light').checked = false; patch({ highLightMode: enabled, ...(enabled ? { lowLightMode: false } : {}) }); });
  $('#microphone-mouth').addEventListener('change', (event) => { const enabled = (event.target as HTMLInputElement).checked; patch({ microphoneMouthEnabled: enabled }); events.onMicrophone(value<HTMLSelectElement>('#microphone').value, enabled); });
  $('#hand-tracking').addEventListener('change', (event) => { const enabled = (event.target as HTMLInputElement).checked; patch({ handTracking: enabled }); events.onHandTracking(enabled); });
  $('#mirror-hand-tracking').addEventListener('change', (event) => patch({ mirrorHandTracking: (event.target as HTMLInputElement).checked }));
  $('#mirror-face-tracking').addEventListener('change', (event) => patch({ mirrorFaceTracking: (event.target as HTMLInputElement).checked }));
  $('#mouth-only-mode').addEventListener('change', (event) => patch({ mouthOnlyMode: (event.target as HTMLInputElement).checked }));
  $('#idle-animation').addEventListener('change', (event) => patch({ idleAnimation: (event.target as HTMLInputElement).checked }));
  $('#glasses-tracking-mode').addEventListener('change', (event) => patch({ glassesTrackingMode: (event.target as HTMLInputElement).checked }));
  document.querySelector('#tutorial-permissions')?.addEventListener('click', events.onRequestPermissions);
  document.querySelectorAll('[data-media-permissions]').forEach((button) => button.addEventListener('click', events.onRequestPermissions));
  // A PNGTuber listens to the microphone even with "mouth from microphone" off, so a new choice restarts it too.
  const updateMicrophone = (id: string) => {
    patch({ microphoneId: id });
    if (settings.microphoneMouthEnabled || document.body.classList.contains('avatar-kind-png')) events.onMicrophone(id, true);
  };
  bindSelect('#microphone', updateMicrophone);
  bindSelect('#home-microphone', updateMicrophone);
  bindSelect('#home-camera', (id) => {
    patch({ cameraId: id });
    // One camera choice: the PNGTuber's Follow the head list shows it too.
    const headCamera = root.querySelector<HTMLSelectElement>('#png-head-camera');
    if (headCamera) headCamera.value = id === PHONE_LINK_CAMERA ? '' : id;
  });
  const applyPerformance = (preset: string) => {
    const next = performancePatch(preset as PerformancePreset);
    patch(next);
    value<HTMLSelectElement>('#performance-preset').value = preset;
    value<HTMLSelectElement>('#home-performance').value = preset;
    if (next.quality) value<HTMLSelectElement>('#quality').value = next.quality;
    if (next.renderFpsLimit !== undefined) value<HTMLSelectElement>('#fps-limit').value = String(next.renderFpsLimit);
    if (next.faceTrackingFps !== undefined) { value<HTMLInputElement>('#face-tracking-fps').value = String(next.faceTrackingFps); value<HTMLInputElement>('#face-tracking-fps-output').value = String(next.faceTrackingFps); value<HTMLInputElement>('#home-face-fps').value = String(next.faceTrackingFps); }
    if (next.springBones !== undefined) value<HTMLInputElement>('#spring-bones').checked = next.springBones;
    if (next.shadingRepair !== undefined) value<HTMLSelectElement>('#shading-repair').value = next.shadingRepair;
    if (next.handTracking !== undefined) { value<HTMLInputElement>('#hand-tracking').checked = next.handTracking; events.onHandTracking(next.handTracking); }
    if (next.handTrackingFps !== undefined) { value<HTMLInputElement>('#hand-tracking-fps').value = String(next.handTrackingFps); $('#hand-tracking-fps-output').textContent = String(next.handTrackingFps); }
    if (next.handTrackingQuality !== undefined) value<HTMLSelectElement>('#hand-tracking-quality').value = next.handTrackingQuality;
    if (next.handTrackingWorker !== undefined) value<HTMLInputElement>('#hand-tracking-worker').checked = next.handTrackingWorker;
    if (next.invertHeadTurn !== undefined) value<HTMLInputElement>('#invert-head-turn').checked = next.invertHeadTurn;
    if (next.experimentalAxisLock !== undefined) value<HTMLInputElement>('#experimental-axis-lock').checked = next.experimentalAxisLock;
    if (next.cameraAssistant !== undefined) value<HTMLInputElement>('#camera-assistant').checked = next.cameraAssistant;
    if (next.lowLightMode !== undefined) value<HTMLInputElement>('#low-light').checked = next.lowLightMode;
    if (next.highLightMode !== undefined) value<HTMLInputElement>('#high-light').checked = next.highLightMode;
  };
  bindSelect('#performance-preset', applyPerformance);
  bindSelect('#home-performance', applyPerformance);
  const changeUiLocale = (locale: string) => {
    const reopenSettings = !$('#settings-modal').classList.contains('hidden');
    applicationSettings = { ...applicationSettings, locale: locale as Locale };
    value<HTMLSelectElement>('#language').value = locale;
    value<HTMLSelectElement>('#app-language').value = locale;
    events.onLocale(locale as Locale, reopenSettings);
  };
  bindSelect('#language', changeUiLocale);
  bindSelect('#app-language', changeUiLocale);
  bindSelect('#tutorial-language', changeUiLocale);
  bindSelect('#tracking-device', (device) => { patchApplication({ trackingDeviceName: device }); patch({ trackingDelegate: device.startsWith('cpu:') ? 'CPU' : 'GPU' }); });
  bindSelect('#graphics-adapter', (device) => patchApplication({ graphicsAdapterName: device, renderPowerPreference: device.startsWith('integratedGpu:') ? 'low-power' : device ? 'high-performance' : 'default' }));
  bindSelect('#stream-resolution', (resolution) => patchApplication({ streamResolution: resolution as ApplicationSettings['streamResolution'] }));
  bindSelect('#accent-theme', (theme) => {
    document.documentElement.dataset.theme = theme;
    patchApplication({ accentTheme: theme as ApplicationSettings['accentTheme'] });
  });
  // Settings → Accessibility: saved app-wide and applied to <html> at once.
  const patchAccessibility = (next: Partial<ApplicationSettings>) => { patchApplication(next); applyAccessibility(applicationSettings); };
  value<HTMLSelectElement>('#app-reduce-motion').value = applicationSettings.reduceMotion;
  value<HTMLSelectElement>('#app-interface-scale').value = String(applicationSettings.interfaceScale);
  $('#app-reduce-motion').addEventListener('change', (event) => patchAccessibility({ reduceMotion: (event.target as HTMLSelectElement).value as ReduceMotion }));
  $('#app-interface-scale').addEventListener('change', (event) => patchAccessibility({ interfaceScale: Number((event.target as HTMLSelectElement).value) as InterfaceScale }));
  $('#app-high-contrast').addEventListener('change', (event) => patchAccessibility({ highContrast: (event.target as HTMLInputElement).checked }));
  $('#app-focus-always').addEventListener('change', (event) => patchAccessibility({ alwaysShowFocus: (event.target as HTMLInputElement).checked }));
  $('#app-underline-links').addEventListener('change', (event) => patchAccessibility({ underlineLinks: (event.target as HTMLInputElement).checked }));
  value<HTMLSelectElement>('#app-text-scale').value = String(applicationSettings.textScale);
  $('#app-text-scale').addEventListener('change', (event) => {
    const raw = (event.target as HTMLSelectElement).value;
    patchAccessibility({ textScale: (raw === 'system' ? 'system' : Number(raw)) as TextScale });
  });
  root.querySelector('#app-haptics')?.addEventListener('change', (event) => patchAccessibility({ haptics: (event.target as HTMLInputElement).checked }));
  $('#app-auto-save').addEventListener('change', (event) => patchApplication({ autoSave: (event.target as HTMLInputElement).checked }));
  $('#app-previews').addEventListener('change', (event) => patchApplication({ profilePreviewsEnabled: (event.target as HTMLInputElement).checked }));
  $('#app-confirm-delete').addEventListener('change', (event) => patchApplication({ confirmProfileDelete: (event.target as HTMLInputElement).checked }));
  $('#app-check-updates').addEventListener('change', (event) => patchApplication({ checkForUpdates: (event.target as HTMLInputElement).checked }));
  // A new channel is checked at the next start, and a release skipped on the old one is offered again.
  $('#app-update-channel').addEventListener('change', (event) => patchApplication({ updateChannel: (event.target as HTMLSelectElement).value === 'beta' ? 'beta' : 'stable', lastUpdateCheck: 0, skippedUpdateVersion: '' }));
  $('#check-updates').addEventListener('click', events.onCheckUpdates);
  document.querySelector('#camera-users-check')?.addEventListener('click', events.onCheckCameraUsers);
  // Off hides every way into the Debug tab (body.debug-tools-off in style.css) and leaves it if open.
  const applyDebugTools = (enabled: boolean) => {
    document.body.classList.toggle('debug-tools-off', !enabled);
    if (!enabled && $('#debug-tab').classList.contains('active')) $<HTMLButtonElement>('[data-sidebar-tab="tracking"]').click();
  };
  applyDebugTools(applicationSettings.showDebugTools);
  $('#app-debug-tools').addEventListener('change', (event) => { const enabled = (event.target as HTMLInputElement).checked; patchApplication({ showDebugTools: enabled }); applyDebugTools(enabled); });
  $('#app-camera-warning').addEventListener('change', (event) => patchApplication({ warnBeforeCameraImage: (event.target as HTMLInputElement).checked }));
  // Absent on a phone: the survey covers Windows and Linux only.
  root.querySelector('#app-hardware-survey')?.addEventListener('change', (event) => patchApplication({ hardwareSurvey: (event.target as HTMLInputElement).checked ? 'yes' : 'no' }));
  root.querySelector('#hardware-survey-preview')?.addEventListener('click', events.onHardwareSurveyPreview);
  $('#app-extensions').addEventListener('change', (event) => { const enabled = (event.target as HTMLInputElement).checked; patchApplication({ enableExtensions: enabled }); $('#install-extension').toggleAttribute('disabled', !enabled); root.querySelectorAll<HTMLInputElement>('[data-toggle-extension]').forEach((input) => { input.disabled = !enabled; }); $('#modules-extensions-off').hidden = enabled; });
  $('#install-extension').addEventListener('click', events.onInstallExtension);
  // ---- Settings → Phone camera (absent on a phone, which is the camera itself).
  let phoneServerStatus: PhoneServerStatus = { state: 'stopped' };
  const renderPhoneServerStatus = () => {
    const block = root.querySelector<HTMLElement>('#phone-camera-status');
    if (!block) return;
    const { state, device, info } = phoneServerStatus;
    block.dataset.state = state;
    const name = device ? ` · ${device}` : '';
    block.querySelector('.phone-camera-state')!.textContent = state === 'stopped' ? t('phoneSettingsStateStopped')
      : state === 'waiting' ? t('phoneLinkWaiting')
        : state === 'connected' ? `${t('phoneLinkConnected')}${name}`
          : `${t('phoneLinkReceiving')}${name}`;
    const details = block.querySelector<HTMLElement>('.phone-camera-details')!;
    details.hidden = !info;
    if (info) {
      block.querySelector('.phone-camera-addresses')!.innerHTML = info.addresses.length
        ? info.addresses.map((address) => `<code>${escapeHtml(address)}</code>`).join('')
        : `<span class="phone-link-warning">${t('phoneLinkNoAddress')}</span>`;
      block.querySelector('.phone-camera-port-value')!.textContent = String(info.port);
      block.querySelector('.phone-camera-code')!.textContent = info.code;
    }
    $('#phone-camera-new-code').hidden = state === 'stopped';
    $('#phone-camera-stop').hidden = state === 'stopped';
  };
  if (root.querySelector('#phone-camera-settings')) {
    $('#phone-camera-enabled').addEventListener('change', (event) => {
      const enabled = (event.target as HTMLInputElement).checked;
      $('#phone-camera-options').hidden = !enabled;
      patchApplication({ phoneCameraEnabled: enabled });
    });
    $('#phone-camera-auto-start').addEventListener('change', (event) => patchApplication({ phoneCameraAutoStart: (event.target as HTMLInputElement).checked }));
    const portInput = value<HTMLInputElement>('#phone-camera-port');
    const portHint = $('#phone-camera-port-hint');
    portInput.addEventListener('change', () => {
      const next = Number(portInput.value.trim());
      const valid = portInput.value.trim() !== '' && isValidPhoneCameraPort(next);
      portHint.textContent = valid ? t('phoneSettingsPortHint') : t('phoneSettingsPortInvalid');
      portHint.classList.toggle('phone-camera-error', !valid);
      portInput.setAttribute('aria-invalid', String(!valid));
      if (!valid) { portInput.value = String(applicationSettings.phoneCameraPort); return; }
      if (next !== applicationSettings.phoneCameraPort) patchApplication({ phoneCameraPort: next });
    });
    portInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') portInput.blur(); });
    bindSelect('#phone-camera-quality', (quality) => patchApplication({ phoneCameraQuality: quality as PhoneCameraQuality }));
    $('#phone-camera-pair').addEventListener('click', () => events.onPhoneCamera('pair'));
    $('#phone-camera-new-code').addEventListener('click', () => events.onPhoneCamera('new-code'));
    $('#phone-camera-stop').addEventListener('click', () => events.onPhoneCamera('stop'));
  }
  for (const containerId of ['#module-list', '#module-list-editor', '#plugin-list']) $(containerId).addEventListener('change', (event) => { const input = (event.target as HTMLInputElement).closest<HTMLInputElement>('[data-toggle-extension]'); if (input?.dataset.toggleExtension) events.onToggleExtension(input.dataset.toggleExtension, input.checked); });
  const mappingPanel = createMappingPanel($('#expression-mapping'), t, settings.expressionMapping, (expressionMapping) => patch({ expressionMapping }), events.onCaptureNeutral, {
    initial: settings.perfectSync,
    onChange: (perfectSync) => patch({ perfectSync }),
    onTongueCapture: events.onTongueCapture,
    onCheekCapture: events.onCheekCapture
  });
  $('#open-expression-studio').addEventListener('click', events.onOpenExpressionStudio);
  $('#avatar-reset').addEventListener('click', events.onResetAvatar);
  $('#avatar-center').addEventListener('click', events.onCenterAvatar);
  let stream = false;
  $('#stream-mode').addEventListener('click', () => { stream = !stream; events.onStreamMode(stream); });
  $('#close-avatar-preview').addEventListener('click', events.onClosePreview);
  $('#select-avatar-preview').addEventListener('click', events.onSelectPreview);

  // Settings drop-downs get a styled list on desktop (custom-select.ts), also those added later.
  // The home screen and the editor sidebar too (cameras, mapping rows and module panels arrive later).
  for (const scope of ['#settings-modal', '#home-screen', '.sidebar', '#tutorial-modal']) watchSelects(root.querySelector<HTMLElement>(scope));

  return {
    setStatus(message, error = false) { const status = $('#status'); status.textContent = message; status.classList.toggle('error', error); },
    setMetrics(render, tracking, hands) { $('#render-fps').textContent = String(render); $('#tracking-fps').textContent = String(tracking); $('#hand-count').textContent = String(hands); },
    setHandGestures(right, left) {
      const shown = [right, left].filter((gesture) => gesture !== 'none');
      $('#hand-gesture').innerHTML = shown.map((gesture) => `<i title="${escapeHtml(gestureLabel(gesture, t))}">${gestureIcon(gesture)}</i>`).join('');
    },
    setMicLevel(level, signal, gate, running) {
      const fill = $('.mic-meter-fill');
      const hint = $('#mic-meter-hint');
      const hearing = running && signal > gate;
      fill.style.width = `${Math.round(Math.min(1, Math.max(0, level)) * 100)}%`;
      $('#mic-meter').classList.toggle('hearing', hearing);
      // Three states worth telling apart: off, hearing nothing, and hearing you
      // but gated below the threshold.
      const next = !running ? t('micMeterOff') : hearing ? t('micMeterHearing') : t('micMeterSilent');
      if (hint.textContent !== next) hint.textContent = next;
    },
    setCameras(cameras, selected) {
      // The phone link only runs in the desktop app, where the phone is a camera
      // source, and only while it is enabled in Settings → Phone camera.
      const phone = !isMobileDevice() && applicationSettings.phoneCameraEnabled;
      // With the phone switched off a saved phone choice shows as the default camera.
      const local = selected === PHONE_LINK_CAMERA ? '' : selected;
      const options = deviceOptions(cameras, local, t('camera'), t) + (phone ? `<option value="${PHONE_LINK_CAMERA}">${t('phoneLinkCamera')}</option>` : '');
      for (const selector of ['#camera', '#home-camera']) { const camera = value<HTMLSelectElement>(selector); camera.innerHTML = options; camera.value = phone ? selected : local; }
      // PNGTuber → Follow the head: the same cameras, local only (its light session does not pair a phone).
      const headCamera = root.querySelector<HTMLSelectElement>('#png-head-camera');
      if (headCamera) { headCamera.innerHTML = deviceOptions(cameras, local, t('camera'), t); headCamera.value = local; }
    },
    setCameraModes(modes, selected, state) {
      const select = value<HTMLSelectElement>('#camera-mode');
      const options = modes.map((mode) => ({ key: cameraModeKey(mode), label: cameraModeLabel(mode) }));
      const listed = selected ? modes.find((mode) => sameCameraMode(mode, selected)) : undefined;
      // A stored mode this camera did not list (the other engine's, a busy camera) stays visible and selected.
      if (selected && !listed) options.unshift({ key: cameraModeKey(selected), label: cameraModeLabel(selected) });
      const auto = state === 'loading' ? t('cameraModeLoading') : t('cameraModeAuto');
      select.innerHTML = `<option value="">${escapeHtml(auto)}</option>${options.map((option) => `<option value="${escapeHtml(option.key)}">${escapeHtml(option.label)}</option>`).join('')}`;
      select.value = selected ? cameraModeKey(listed ?? selected) : '';
      select.disabled = state === 'loading' || (state === 'none' && !selected);
      select.title = state === 'none' ? t('cameraModeNone') : '';
    },
    setUpdateStatus(message) { $('#update-status').textContent = message; },
    setMediaPermissionNeeded(needed) { document.querySelectorAll('[data-media-permissions]').forEach((button) => button.classList.toggle('attention', needed)); },
    setMediaPermissionsGranted(granted) { mediaPermissionsGranted = granted; syncTutorialGate(); },
    setMicrophones(microphones, selected) {
      const options = deviceOptions(microphones, selected, t('microphone'), t);
      for (const selector of ['#microphone', '#home-microphone']) { const select = value<HTMLSelectElement>(selector); select.innerHTML = options; select.value = selected; }
    },
    setProfiles(profiles) {
      allProfiles = profiles;
      renderProfiles();
    },
    setCameraWarning(enabled) {
      applicationSettings = { ...applicationSettings, warnBeforeCameraImage: enabled };
      value<HTMLInputElement>('#app-camera-warning').checked = enabled;
    },
    setHardwareSurveyAvailable(available) {
      const input = root.querySelector<HTMLInputElement>('#app-hardware-survey');
      if (input) input.disabled = !available;
      const hint = root.querySelector<HTMLElement>('#hardware-survey-hint');
      if (hint) hint.textContent = t(available ? 'hardwareSurveyHint' : 'hardwareSurveyUnavailable');
    },
    setHardwareSurvey(enabled) {
      applicationSettings = { ...applicationSettings, hardwareSurvey: enabled ? 'yes' : 'no' };
      const input = root.querySelector<HTMLInputElement>('#app-hardware-survey');
      if (input) input.checked = enabled;
    },
    setExtensionUpdates(updates) {
      extensionUpdates = updates;
      this.setExtensions(shownExtensions);
    },
    setExtensions(extensions) {
      shownExtensions = extensions;
      // No virtual camera driver exists on a phone: the module would only be a dead switch there.
      const modules = extensions.filter((extension) => extension.type === 'module' && !(mobile && extension.id === 'vtuber-lite.virtual-camera') && ['vtuber-lite.accessory-studio', 'vtuber-lite.avatar-collisions', 'vtuber-lite.throwables', 'vtuber-lite.stream-integrations', 'vtuber-lite.extension-sdk', 'vtuber-lite.virtual-camera', 'vtuber-lite.hand-props', 'vtuber-lite.obs-websocket'].includes(extension.id));
      const plugins = extensions.filter((extension) => extension.type !== 'module');
      // Manifest format 1 plugins: icon, author, license and a link to their website.
      const pluginIcon = (extension: ExtensionManifest) => {
        if (extension.bundled || !extension.icon || !extension.installPath) return '';
        try { return `<img class="extension-icon" src="${escapeHtml(convertFileSrc(`${extension.installPath.replace(/[\\/]$/, '')}/${extension.icon}`))}" alt="" />`; } catch { return ''; }
      };
      const pluginMeta = (extension: ExtensionManifest) => extension.bundled ? '' : [
        extension.author ? escapeHtml(t('extensionByAuthor').replace('{author}', extension.author.name)) : '',
        extension.license ? escapeHtml(t('extensionLicense').replace('{license}', extension.license)) : ''
      ].filter(Boolean).map((text) => ` · ${text}`).join('');
      const pluginHomepage = (extension: ExtensionManifest) => !extension.bundled && extension.homepage ? `<button type="button" class="extension-homepage" data-extension-homepage="${escapeHtml(extension.id)}" title="${escapeHtml(t('extensionHomepageHint'))}">${escapeHtml(t('extensionHomepage'))} ↗</button>` : '';
      const render = (items: ExtensionManifest[], compact = false) => items.length ? items.map((extension) => `<article class="extension-item ${compact ? 'compact' : ''}"><div class="${pluginIcon(extension) ? 'extension-with-icon' : ''}">${pluginIcon(extension)}<div><strong>${escapeHtml(extension.name)}</strong><small>v${escapeHtml(extension.version)}${pluginMeta(extension)} · ${escapeHtml(extensionDescription(extension.id, extension.description ?? '', t))}${extension.performanceCost === 'high' ? ` · ${t('mediumHighPc')}` : ''}</small>${pluginHomepage(extension)}</div></div><label class="check"><input type="checkbox" data-toggle-extension="${escapeHtml(extension.id)}" aria-label="${escapeHtml(`${extension.name}: ${t('active')}`)}" ${extension.enabled ? 'checked' : ''} ${applicationSettings.enableExtensions ? '' : 'disabled'} /> ${t('active')}</label>${newerVersion(extension) ? `<button class="primary" data-extension-update="${escapeHtml(extension.id)}" title="${escapeHtml(t('extensionUpdateHint'))}">${escapeHtml(t('extensionUpdate').replace('{version}', newerVersion(extension)!))}</button>` : ''}${extension.bundled ? '' : `<button type="button" class="danger" data-delete-extension="${escapeHtml(extension.id)}">${t('delete')}</button>`}</article>`).join('') : `<p class="empty-state">${t('noExtensions')}</p>`;
      $('#module-list').innerHTML = render(modules);
      $('#module-list-editor').innerHTML = render(modules, true);
      $('#plugin-list').innerHTML = render(plugins);
    },
    showHome() {
      $('#home-screen').classList.remove('hidden');
      document.body.classList.add('home-mode');
    },
    showEditor() {
      $('#home-screen').classList.add('hidden');
      document.body.classList.remove('home-mode');
    },
    showAvatarPreview(name) {
      $('#home-screen').classList.remove('hidden');
      $('#home-screen').classList.add('preview-open');
      $('#avatar-preview-toolbar').classList.remove('hidden');
      $('#preview-name').textContent = name;
      document.body.classList.remove('home-mode');
      document.body.classList.add('preview-mode');
      window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    },
    hideAvatarPreview() {
      $('#home-screen').classList.remove('preview-open');
      $('#avatar-preview-toolbar').classList.add('hidden');
      document.body.classList.remove('preview-mode');
      window.requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    },
    setAvatarExpressions(expressions) {
      gesturePicker.close();
      avatarExpressions = expressions;
      renderExpressions();
      mappingPanel.setExpressions(expressions);
      vrchatExpressions?.setExpressions(expressions);
    },
    resetExpressionControls(expressionSettings) {
      settings = {
        ...settings,
        expressionMapping: structuredClone(expressionSettings.expressionMapping),
        perfectSync: structuredClone(expressionSettings.perfectSync),
        expressionHotkeys: { ...expressionSettings.expressionHotkeys },
        expressionGestures: { ...expressionSettings.expressionGestures },
        activeExpressions: [...expressionSettings.activeExpressions]
      };
      gesturePicker.close();
      activeExpressions.clear();
      expressionSettings.activeExpressions.forEach((name) => activeExpressions.add(name));
      mappingPanel.setMapping(expressionSettings.expressionMapping);
      mappingPanel.setPerfectSync(expressionSettings.perfectSync);
      renderExpressions();
    },
    triggerExpression(expression) { toggleExpression(expression); },
    setExpressionActive(expression, active) { if (expression !== 'neutral' && activeExpressions.has(expression) !== active) toggleExpression(expression); },
    setMappingLevels(signals, outputs) { mappingPanel.setLevels(signals, outputs); },
    setNeutralCapturing(capturing) { mappingPanel.setNeutralCapturing(capturing); },
    setPerfectSyncDetection(detection) { mappingPanel.setDetection(detection); },
    setDirectDriveLevels(levels, outputs) { mappingPanel.setDirectLevels(levels, outputs); },
    setTongueCapturing(kind) { mappingPanel.setTongueCapturing(kind); },
    setCheekCapturing(kind) { mappingPanel.setCheekCapturing(kind); },
    clearExpressions() { toggleExpression('neutral'); },
    resetAvatarControls(transform) {
      settings = { ...settings, avatarTransform: { ...transform } };
      for (const [id, next] of [['#avatar-x', transform.positionX], ['#avatar-y', transform.positionY], ['#avatar-z', transform.positionZ], ['#avatar-scale', transform.scale], ['#avatar-rotation-x', transform.rotationX], ['#avatar-rotation', transform.rotationY], ['#avatar-rotation-z', transform.rotationZ]] as const) {
        const input = value<HTMLInputElement>(id);
        input.value = String(next);
        const numeric = value<HTMLInputElement>(`${id}-output`);
        numeric.value = String(next);
      }
    },
    resetCameraControls(framing) {
      settings = { ...settings, cameraFraming: { ...framing } };
      for (const [id, field] of [['#camera-height', 'height'], ['#camera-distance', 'distance'], ['#camera-fov', 'fov']] as const) {
        value<HTMLInputElement>(id).value = String(framing[field]);
        value<HTMLInputElement>(`${id}-output`).value = String(framing[field]);
      }
    },
    resetLightingControls(lighting) {
      settings = { ...settings, lighting: structuredClone(lighting) };
      syncLightingPreset(lighting);
      for (const [id, field] of [['#light-ambient', 'ambient'], ['#light-key', 'key'], ['#light-fill', 'fill'], ['#light-rim', 'rim'], ['#light-toon-softness', 'toonSoftness'], ['#light-dark-lift', 'darkClothesLift']] as const) {
        const next = lighting[field];
        value<HTMLInputElement>(id).value = String(next);
        value<HTMLInputElement>(`${id}-output`).value = String(next);
      }
    },
    setLightingRecommendation(mode) {
      recommendedLighting = mode;
      const reason = mode === 'type3' ? t('lightingReasonBrightShade') : mode === 'type2' ? t('lightingReasonHighContrast') : t('lightingReasonDefault');
      $('#lighting-recommendation').textContent = `${t('lightingRecommended').replace('{type}', mode.slice(-1))} ${reason}`;
      ($('#apply-lighting-recommendation') as HTMLButtonElement).disabled = false;
    },
    // Escape and the hotkey leave stream mode without this button, so keep its state in step.
    setStreamMode(enabled) {
      stream = enabled;
      // The label sits next to the hotkey's keycap (the phone replaces the whole text).
      const label = $('#stream-mode').querySelector('[data-stream-label]');
      if (label) label.textContent = enabled ? t('exitStream') : t('enterStream'); else $('#stream-mode').textContent = enabled ? t('exitStream') : t('enterStream');
    }
    , setVirtualCameraModule(enabled) {
      const tab = $('#virtual-camera-tab') as HTMLButtonElement;
      tab.hidden = !enabled;
      if (!enabled && tab.classList.contains('active')) root.querySelector<HTMLButtonElement>('[data-sidebar-tab="stream"]')?.click();
    }
    , setVirtualCameraActive(enabled) { virtualCameraActive = enabled; $('#virtual-camera-toggle').textContent = enabled ? t('stopVirtualCamera') : t('startVirtualCamera'); }
    , setVirtualCameraDriverState(installed, installerAvailable, busy = false, branded = false) {
      const install = $('#virtual-camera-install') as HTMLButtonElement;
      const toggle = $('#virtual-camera-toggle') as HTMLButtonElement;
      install.textContent = busy ? t('installingVirtualCamera') : !installed ? t('installVirtualCamera') : branded ? t('virtualCameraInstalled') : t('configureVirtualCameraName');
      install.disabled = busy || (installed && branded) || !installerAvailable;
      toggle.disabled = busy || !installed;
      $('#virtual-camera-driver-status').textContent = installed ? branded ? t('virtualCameraDriverReady') : t('virtualCameraNameMissing') : installerAvailable ? t('virtualCameraDriverMissing') : t('virtualCameraInstallerMissing');
    }
    , setSaveState(state) { const indicator = $('#save-state'); indicator.className = `save-state ${state}`; indicator.textContent = state === 'saving' ? `● ${t('saving')}` : state === 'dirty' ? `● ${t('unsavedChanges')}` : state === 'error' ? `× ${t('saveError')}` : `✓ ${t('saved')}`; $('#hud-save').classList.toggle('dirty', state === 'dirty' || state === 'error'); }
    , setEyeCalibrationState(step, seconds, calibrated) {
      const button = $('#calibrate-eyes') as HTMLButtonElement;
      button.disabled = Boolean(step);
      button.textContent = step ? `${t(step === 'open' ? 'eyesStepOpen' : 'eyesStepClosed')} · ${Math.max(0, seconds)}` : t('eyesCalibrate');
      $('#clear-eye-calibration').hidden = Boolean(step) || !calibrated;
      $('#eye-calibration-status').textContent = step ? t(step === 'open' ? 'eyesStepOpenHint' : 'eyesStepClosedHint') : t(calibrated ? eyesCalibratedKey : 'eyesNotCalibrated');
    }
    , setGazeCalibrationState(step, seconds, calibrated) {
      const button = $('#calibrate-gaze') as HTMLButtonElement;
      button.disabled = Boolean(step);
      button.textContent = step ? `${t(GAZE_STEP_LABELS[step][0])} · ${Math.max(0, seconds)}` : t('gazeCalibrate');
      $('#clear-gaze-calibration').hidden = Boolean(step) || !calibrated;
      $('#gaze-calibration-status').textContent = step ? t(GAZE_STEP_LABELS[step][1]) : t(calibrated ? gazeCalibratedKey : 'gazeNotCalibrated');
    }
    , setHandCalibrationState(calibrated) {
      $('#clear-hand-calibration').hidden = !calibrated;
      $('#hand-calibration-status').textContent = t(calibrated ? 'handCalibrated' : 'handNotCalibrated');
    }
    , syncCalibrationControls(next) {
      settings = { ...settings, eyeCalibration: next.eyeCalibration, gazeCalibration: next.gazeCalibration, gazeAuto: next.gazeAuto, handCalibration: next.handCalibration, eyeOpenness: next.eyeOpenness, glassesTrackingMode: next.glassesTrackingMode, lowLightMode: next.lowLightMode, highLightMode: next.highLightMode, trackingStability: next.trackingStability, keepCameraFrameRate: next.keepCameraFrameRate };
      value<HTMLInputElement>('#glasses-tracking-mode').checked = next.glassesTrackingMode;
      value<HTMLInputElement>('#low-light').checked = next.lowLightMode;
      value<HTMLInputElement>('#high-light').checked = next.highLightMode;
      value<HTMLInputElement>('#gaze-auto').checked = next.gazeAuto;
      value<HTMLInputElement>('#keep-camera-frame-rate').checked = next.keepCameraFrameRate;
      for (const [id, number] of [['eye-openness', next.eyeOpenness], ['tracking-stability', next.trackingStability]] as const) {
        value<HTMLInputElement>(`#${id}`).value = String(number);
        value<HTMLInputElement>(`#${id}-output`).value = String(number);
      }
      this.setEyeCalibrationState(undefined, 0, Boolean(next.eyeCalibration));
      this.setGazeCalibrationState(undefined, 0, Boolean(next.gazeCalibration));
      this.setHandCalibrationState(Boolean(next.handCalibration));
    }
    , setCalibrationCountdown(seconds) { const output = $('#calibration-countdown'); output.textContent = seconds && seconds > 0 ? String(seconds) : ''; $('#hud-calibrate').classList.toggle('counting', Boolean(seconds && seconds > 0)); $('#calibrate-tracking').textContent = seconds && seconds > 0 ? `${t('lookForward')} · ${seconds}` : t('calibrate'); }
    , setCameraUsersResult(text) {
      const result = document.querySelector<HTMLElement>('#camera-users-result');
      if (!result) return;
      result.textContent = text;
      result.hidden = !text;
    }
    , setHardwareDevices(devices) {
      const tracking = value<HTMLSelectElement>('#tracking-device');
      const graphics = value<HTMLSelectElement>('#graphics-adapter');
      const cpu = devices.filter((device) => device.deviceType === 'cpu');
      const gpus = devices.filter((device) => device.deviceType !== 'cpu');
      tracking.innerHTML = [...cpu, ...gpus].map((device) => hardwareOption(device, t)).join('') || `<option value="">${t('automaticGpu')}</option>`;
      graphics.innerHTML = `<option value="">${t('automaticGpu')}</option>` + gpus.map((device) => hardwareOption(device, t)).join('');
      tracking.value = applicationSettings.trackingDeviceName || (settings.trackingDelegate === 'CPU' ? tracking.querySelector<HTMLOptionElement>('option[value^="cpu:"]')?.value ?? '' : tracking.querySelector<HTMLOptionElement>('option[value^="dedicatedGpu:"]')?.value ?? tracking.querySelector<HTMLOptionElement>('option[value^="integratedGpu:"]')?.value ?? '');
      graphics.value = applicationSettings.graphicsAdapterName;
    },
    setAppPaths(paths) {
      $('#installation-directory').textContent = paths.installationDir;
      $('#data-directory').textContent = paths.dataDir;
      $('#plugins-directory').textContent = paths.extensionsDir;
      const storage = paths.storage;
      root.querySelectorAll<HTMLElement>('.storage-actions[data-storage]').forEach((actions) => {
        actions.hidden = !storage?.movable;
        const custom = actions.dataset.storage === 'data' ? storage?.dataCustom : storage?.extensionsCustom;
        actions.querySelector<HTMLElement>('[data-storage-reset]')!.hidden = !custom;
      });
      const error = $('#storage-error');
      error.hidden = !storage?.error;
      error.textContent = storage?.error ? t('storageMoveFailed').replace('{error}', storage.error) : '';
    },
    setPhoneServerStatus(status) { phoneServerStatus = status; renderPhoneServerStatus(); },
    setNativeTrackingAvailable(available) {
      const option = root.querySelector<HTMLOptionElement>('#tracking-engine option[value="native"]');
      if (option) option.disabled = !available;
      const hint = root.querySelector<HTMLElement>('#tracking-engine-hint');
      if (hint) hint.textContent = t(available ? nativeEngineHint() : 'nativeTrackingUnavailable');
      $('#keep-frame-rate-row').hidden = !available || settings.trackingEngine !== 'native';
    },
    setVrchatAvatarParameters(avatar) { vrchatExpressions?.setAvatar(avatar); },
    vrchatMappingPanelOpen() { return Boolean(vrchatPanel?.open && !vrchatPanel.hidden); },
    setVrchatOscStatus(state, error, avatar, mappings = {}) {
      const status = root.querySelector<HTMLElement>('#vrchat-osc-status');
      if (!status) return;
      status.classList.toggle('error', state === 'error');
      // Sending to an avatar without face tracking parameters moves nothing: shown as a warning,
      // unless the app's expressions are mapped to its own parameters (then those move it).
      const notice = vrchatOscNotice(state === 'sending', avatar, mappings);
      const noFaceTracking = notice === 'no-face-tracking';
      const shown = noFaceTracking ? 'waiting' : state;
      status.dataset.state = shown;
      root.querySelector<HTMLElement>('.osc-state-dot')?.setAttribute('data-state', shown);
      status.textContent = state === 'error' ? `${t('vrchatOscError')} ${error}` : t(notice === 'expressions-only' ? 'vrchatOscSendingExpressions' : state === 'sending' ? 'vrchatOscSending' : state === 'waiting' ? 'vrchatOscWaiting' : 'vrchatOscOff');
      // The avatar whose OSC config the values follow (VRChat on this PC); a wrong guess is fixed by changing avatar in VRChat.
      if (state !== 'off' && state !== 'error' && avatar?.name) status.textContent += ` ${t('vrchatOscAvatar')} ${avatar.name}`;
      // The warning goes on its own line under the chip, which stays one short line.
      const warning = root.querySelector<HTMLElement>('#vrchat-osc-warning');
      if (warning) { warning.hidden = !noFaceTracking; warning.textContent = noFaceTracking ? t('vrchatOscNoFaceTracking') : ''; }
    },
    selectedAvatarKind() { return selectedKind; },
    openSettings() { $('#settings-modal').classList.remove('hidden'); },
    dispose() { window.removeEventListener('keydown', keydownHandler, true); window.clearTimeout(profilePreviewTimer); gesturePicker.dispose(); }
  };
}

function normalizeLegacyProfilePreview(image: HTMLImageElement): void {
  const process = () => {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) return;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return;
    try {
      context.drawImage(image, 0, 0);
      const frame = context.getImageData(0, 0, width, height);
      const pixels = frame.data;
      const corners = [0, width - 1, (height - 1) * width, height * width - 1];
      const reference = [0, 0, 0];
      for (const pixel of corners) {
        reference[0] += pixels[pixel * 4];
        reference[1] += pixels[pixel * 4 + 1];
        reference[2] += pixels[pixel * 4 + 2];
      }
      reference[0] /= corners.length;
      reference[1] /= corners.length;
      reference[2] /= corners.length;

      const visited = new Uint8Array(width * height);
      const queue = new Int32Array(width * height);
      let head = 0;
      let tail = 0;
      const visit = (pixel: number) => {
        if (visited[pixel]) return;
        visited[pixel] = 1;
        const offset = pixel * 4;
        const difference = Math.abs(pixels[offset] - reference[0])
          + Math.abs(pixels[offset + 1] - reference[1])
          + Math.abs(pixels[offset + 2] - reference[2]);
        if (difference <= 72) queue[tail++] = pixel;
      };
      for (let x = 0; x < width; x++) { visit(x); visit((height - 1) * width + x); }
      for (let y = 1; y < height - 1; y++) { visit(y * width); visit(y * width + width - 1); }
      while (head < tail) {
        const pixel = queue[head++];
        const offset = pixel * 4;
        pixels[offset] = 80;
        pixels[offset + 1] = 80;
        pixels[offset + 2] = 80;
        if (pixel % width > 0) visit(pixel - 1);
        if (pixel % width < width - 1) visit(pixel + 1);
        if (pixel >= width) visit(pixel - width);
        if (pixel < width * (height - 1)) visit(pixel + width);
      }
      context.putImageData(frame, 0, 0);
      image.src = canvas.toDataURL('image/png');
      image.classList.remove('legacy-profile-preview');
    } catch {
      image.classList.remove('legacy-profile-preview');
    }
  };
  if (image.complete) process(); else image.addEventListener('load', process, { once: true });
}

function range(id: string, label: string, min: number, max: number, step: number, current: number): string { return `<label>${label} <input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${current}" /><output id="${id}-output">${formatNumber(current)}</output></label>`; }
function bindRange(selector: string, outputSelector: string, onChange: (value: number) => void, degrees = false): void {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  const oldOutput = document.querySelector<HTMLOutputElement>(outputSelector)!;
  const numeric = document.createElement('input');
  numeric.type = 'number';
  numeric.className = `range-number${degrees ? ' degrees' : ''}`;
  numeric.id = oldOutput.id;
  numeric.min = input.min;
  numeric.max = input.max;
  numeric.step = input.step;
  numeric.value = input.value;
  // Name the number box after its slider's visible label rather than an element id.
  numeric.setAttribute('aria-label', input.closest('label')?.firstChild?.textContent?.trim() || oldOutput.id);
  oldOutput.replaceWith(numeric);

  input.addEventListener('input', () => {
    const next = Number(input.value);
    numeric.value = String(next);
    onChange(next);
  });
  const commitNumeric = () => {
    if (numeric.value.trim() === '') { numeric.value = input.value; return; }
    const raw = Number(numeric.value);
    if (!Number.isFinite(raw)) { numeric.value = input.value; return; }
    const min = Number(input.min);
    const max = Number(input.max);
    const next = Math.min(max, Math.max(min, raw));
    input.value = String(next);
    numeric.value = input.value;
    onChange(Number(input.value));
  };
  numeric.addEventListener('change', commitNumeric);
  numeric.addEventListener('keydown', (event) => { if (event.key === 'Enter') numeric.blur(); });
}
function bindSelect(selector: string, onChange: (value: string) => void): void { document.querySelector<HTMLSelectElement>(selector)!.addEventListener('change', (event) => onChange((event.target as HTMLSelectElement).value)); }
function expressionButtons(expressions: AvatarExpressionInfo[], facial: boolean, hotkeys: Record<string, string>, gestures: Record<string, GestureBinding>, t: Translate): string {
  const all = facial ? [{ name: 'neutral', type: 'preset' as const }, ...expressions.filter((expression) => expression.name !== 'neutral')] : expressions;
  return all.map((expression) => `<div class="expression-item"><button data-expression="${escapeHtml(expression.name)}" title="${facial ? t('facialPresetTitle') : t('customControlTitle')}">${'studio' in expression && expression.studio ? '<span class="studio-badge">★</span> ' : ''}${escapeHtml(label(expression.name))}</button><button class="hotkey" data-bind-expression="${escapeHtml(expression.name)}" title="${t('assignKeyTitle')}">${escapeHtml(hotkeys[expression.name] ?? t('unassignedKey'))}</button>${expression.name === 'neutral' ? '<span></span>' : gestureTriggerHtml(expression.name, gestures[expression.name], t, escapeHtml)}</div>`).join('');
}
function label(name: string): string { return name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' '); }
function normalizedKey(key: string): string { return key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key; }
function performanceOptions(selected: PerformancePreset, t: Translate): string { return [['streaming', t('performanceStreaming')], ['low', t('performanceLow')], ['balanced', t('performanceBalanced')], ['quality', t('performanceQuality')], ['custom', t('performanceCustom')]].map(([value, label]) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`).join(''); }
function handQualityOptions(selected: HandTrackingQuality, t: Translate): string {
  const labels = { performance: t('handQualityPerformance'), balanced: t('handQualityBalanced'), precise: t('handQualityPrecise') } satisfies Record<HandTrackingQuality, string>;
  return (Object.keys(labels) as HandTrackingQuality[]).map((quality) => `<option value="${quality}" ${quality === selected ? 'selected' : ''}>${labels[quality]}</option>`).join('');
}
function fpsOptions(selected: number, t: Translate): string { return [10, 15, 20, 24, 30, 45, 60, 75, 90, 120, 144, 165, 240, 0].map((fps) => `<option value="${fps}" ${fps === selected ? 'selected' : ''}>${fps === 0 ? t('perfMatchDisplay') : `${fps} FPS`}</option>`).join(''); }
/**
 * Devices without permission come back with blank ids, which would all map to
 * the default device; leave them out. A saved device that is not listed yet
 * keeps an option of its own so refreshing the list cannot silently swap the
 * selection to the default.
 */
function deviceOptions(devices: MediaDeviceInfo[], selected: string, kindLabel: string, t: Translate): string {
  const listed = devices.filter((device) => device.deviceId);
  const options = listed.map((item, index) => `<option value="${escapeHtml(item.deviceId)}">${escapeHtml(item.label || `${kindLabel} ${index + 1}`)}</option>`);
  if (selected && !listed.some((device) => device.deviceId === selected)) options.push(`<option value="${escapeHtml(selected)}">${t('savedDevice')}</option>`);
  return `<option value="">${t('defaultDevice')}</option>${options.join('')}`;
}
function escapeHtml(value: string): string { const element = document.createElement('span'); element.textContent = value; return element.innerHTML; }
function formatNumber(value: number): string { return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''); }
/** Settings → Phone camera. Desktop only: on the phone the link runs the other way. */
/** The tracking engine choice exists in the app (desktop and Android); a browser always tracks on the web. */
function nativeEngineAvailable(): boolean {
  return '__TAURI_INTERNALS__' in window;
}

/** The engine hint: the phone runs native tracking on its CPU with its own camera. */
function nativeEngineHint(): TranslationKey {
  return isMobileDevice() ? 'nativeTrackingEngineHintAndroid' : 'nativeTrackingEngineHint';
}

function phoneCameraSettings(settings: ApplicationSettings, t: Translate): string {
  const quality = (value: PhoneCameraQuality, label: string) => `<option value="${value}" ${settings.phoneCameraQuality === value ? 'selected' : ''}>${label}</option>`;
  return `
        <h2 id="phone-camera-settings" class="settings-pane-dup">${t('phoneSettingsTitle')}</h2>
        <p class="hint">${t('phoneSettingsIntro')}</p>
        <div class="settings-card">
        <label class="check"><input id="phone-camera-enabled" type="checkbox" ${settings.phoneCameraEnabled ? 'checked' : ''} /> ${t('phoneSettingsEnable')}</label>
        <div id="phone-camera-options" class="phone-camera-options" ${settings.phoneCameraEnabled ? '' : 'hidden'}>
          <label class="check"><input id="phone-camera-auto-start" type="checkbox" ${settings.phoneCameraAutoStart ? 'checked' : ''} /> ${t('phoneSettingsAutoStart')}</label>
          <label>${t('phoneSettingsPort')} <input id="phone-camera-port" type="number" min="${PHONE_CAMERA_MIN_PORT}" max="${PHONE_CAMERA_MAX_PORT}" step="1" inputmode="numeric" value="${settings.phoneCameraPort}" /></label>
          <p id="phone-camera-port-hint" class="hint">${t('phoneSettingsPortHint')}</p>
          <label>${t('phoneSettingsQuality')} <select id="phone-camera-quality">${quality('phone', t('phoneSettingsQualityPhone'))}${phoneCameraQualities.filter((size) => size !== 'phone').map((size) => quality(size, size.replace('x', ' × '))).join('')}</select></label>
          <p class="hint">${t('phoneSettingsQualityHint')}</p>
          <div id="phone-camera-status" class="phone-camera-status" data-state="stopped" role="status" aria-live="polite">
            <p class="phone-camera-state">${t('phoneSettingsStateStopped')}</p>
            <dl class="phone-camera-details" hidden>
              <div><dt>${t('phoneLinkAddress')}</dt><dd class="phone-camera-addresses"></dd></div>
              <div><dt>${t('phoneLinkPort')}</dt><dd><code class="phone-camera-port-value"></code></dd></div>
              <div><dt>${t('phoneLinkCode')}</dt><dd><code class="phone-camera-code"></code></dd></div>
            </dl>
            <div class="phone-camera-actions">
              <button type="button" id="phone-camera-pair" class="secondary">${t('phoneSettingsShowPairing')}</button>
              <button type="button" id="phone-camera-new-code" class="secondary" hidden>${t('phoneSettingsNewCode')}</button>
              <button type="button" id="phone-camera-stop" class="secondary" hidden>${t('phoneSettingsStopServer')}</button>
            </div>
          </div>
        </div>
        </div>`;
}

/** Settings categories (desktop sidebar). The ids match the `data-settings-pane` panes in the settings markup. */
const settingsCategories: Array<{ id: string; label: TranslationKey; icon: string; desktopOnly?: boolean }> = [
  { id: 'general', label: 'settingsCatGeneral', icon: iconPaths.general },
  { id: 'accessibility', label: 'settingsCatAccessibility', icon: iconPaths.accessibility },
  { id: 'updates', label: 'settingsCatUpdates', icon: iconPaths.updates },
  { id: 'privacy', label: 'privacySettings', icon: iconPaths.privacy },
  { id: 'controls', label: 'controlsHardware', icon: iconPaths.controls },
  { id: 'phone', label: 'phoneSettingsTitle', icon: iconPaths.phone, desktopOnly: true },
  { id: 'modules', label: 'officialModules', icon: iconPaths.modules },
  { id: 'plugins', label: 'plugins', icon: iconPaths.plugins },
  { id: 'storage', label: 'settingsCatStorage', icon: iconPaths.storage },
  { id: 'about', label: 'settingsCatAbout', icon: iconPaths.about }
];
const settingsCategoryKey = 'vtuber-lite-settings-category';

function settingsNav(t: Translate): string {
  return settingsCategories.filter((category) => !category.desktopOnly || !isMobileDevice()).map((category) => `<button type="button" role="tab" id="settings-tab-${category.id}" aria-controls="settings-pane-${category.id}" aria-selected="false" tabindex="-1" data-settings-category="${category.id}"><svg viewBox="0 0 24 24" aria-hidden="true">${category.icon}</svg><span>${t(category.label)}</span></button>`).join('');
}
function docsPage(page: string, locale: string): string {
  return `https://vtuber-lithing.happyuky7.com${locale === 'en' ? '' : `/${locale}`}/docs/${page}`;
}
function settingsPaneAttributes(id: string, title: string): string {
  return `id="settings-pane-${id}" data-settings-pane="${id}" data-title="${escapeHtml(title)}" role="tabpanel" aria-labelledby="settings-tab-${id}"`;
}
/** Wires the category sidebar: one pane at a time on desktop, the last one remembered. Returns the selector. */
function bindSettingsNav(root: HTMLElement): (id: string) => void {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('#settings-modal [data-settings-category]')];
  const select = (id: string, focus = false) => {
    const tab = tabs.find((candidate) => candidate.dataset.settingsCategory === id) ?? tabs[0];
    if (!tab) return;
    const active = tab.dataset.settingsCategory!;
    for (const other of tabs) {
      const selected = other === tab;
      other.setAttribute('aria-selected', String(selected));
      other.tabIndex = selected ? 0 : -1;
    }
    root.querySelectorAll<HTMLElement>('#settings-modal [data-settings-pane]').forEach((pane) => pane.classList.toggle('active', pane.dataset.settingsPane === active));
    const scroller = root.querySelector<HTMLElement>('#settings-modal .settings-columns');
    if (scroller) scroller.scrollTop = 0;
    if (focus) tab.focus();
    try { localStorage.setItem(settingsCategoryKey, active); } catch { /* private mode: not remembered */ }
  };
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => select(tab.dataset.settingsCategory!));
    tab.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
      const target = step ? tabs[(index + step + tabs.length) % tabs.length] : event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[tabs.length - 1] : undefined;
      if (!target) return;
      event.preventDefault();
      select(target.dataset.settingsCategory!, true);
    });
  });
  let saved: string | null = null;
  try { saved = localStorage.getItem(settingsCategoryKey); } catch { /* ignore */ }
  select(saved ?? 'general');
  return (id) => select(id);
}
function hardwareOption(device: HardwareDevice, t: Translate): string {
  const label = device.deviceType === 'cpu' ? t('cpu') : device.deviceType === 'integratedGpu' ? t('integratedGpu') : t('dedicatedGpu');
  return `<option value="${escapeHtml(`${device.deviceType}:${device.name}`)}">${escapeHtml(`${label} · ${device.name}`)}</option>`;
}
function extensionDescription(id: string, fallback: string, t: Translate): string {
  if (id === 'vtuber-lite.accessory-studio') return t('accessoryDescription');
  if (id === 'vtuber-lite.avatar-collisions') return t('collisionsDescription');
  if (id === 'vtuber-lite.throwables') return t('throwablesDescription');
  if (id === 'vtuber-lite.stream-integrations') return t('integrationsDescription');
  if (id === 'vtuber-lite.extension-sdk') return t('extensionSdkDescription');
  if (id === 'vtuber-lite.virtual-camera') return t('virtualCameraModuleDescription');
  if (id === 'vtuber-lite.hand-props') return t('propsModuleDescription');
  if (id === 'vtuber-lite.obs-websocket') return t('obsModuleDescription');
  return fallback;
}
