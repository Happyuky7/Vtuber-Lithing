import './style.css';
import './app/settings.css';
import './app/theme.css';
import './extensions/modules.css';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import { ExpressionStudio, type ExpressionStudioChange } from './app/expression-studio';
import { applyCustomExpressions } from './app/custom-expressions';
import { TONGUE_SIGNALS, type MappingSignal } from './app/expression-mapping';
import { drivesGroup, PerfectSyncDriver, suppressedSignals, TongueLipGuard, type FaceSourceExtras } from './app/perfect-sync';
import { AvatarController, type ExpressionInput, type FingerOptions } from './app/avatar-controller';
import { AudioMouthTracker } from './app/audio-mouth-tracker';
import { EyeCalibrationCapture } from './app/eye-openness';
import { EyeLink } from './app/eye-link';
import { FaceTracker, neutralTracking, type DetectionThread, type HandPose, type TrackingData } from './app/face-tracker';
import { NativeTracker, nativeTrackingAvailable, type TrackingEngine } from './app/native-tracker';
import { cameraLabel, parseCameraMode, webCameraModes, webDeviceCapabilities, type CameraModeSetting } from './app/camera-mode';
import { FrameProfiler } from './app/frame-profiler';
import { PerformanceGovernor } from './app/performance-governor';
import { resizeStreamWindow, setAlwaysOnTop, setStreamMode } from './app/obs-mode';
import { AvatarRenderer, NEUTRAL_VIEWPORT_BACKGROUND } from './app/renderer';
import { avatarSettingsFile, defaultSettings, loadSettings, machineSettings, saveSettings, settingsFromFile, type AppSettings, type ImportedSettings } from './app/settings';
import { createUi, type AppPaths, type HardwareDevice, type Ui, type UiEvents } from './app/ui';
import { VrmLoadCancelledError, VrmLoader } from './app/vrm-loader';
import type { AvatarTransform } from './app/settings';
import { deleteProfile, findProfile, loadProfiles, profileNameFromPath, saveProfile, type AvatarProfile } from './app/profiles';
import { loadApplicationSettings, saveApplicationSettings, type ApplicationSettings } from './app/app-settings';
import { VTubeStudioLink } from './app/vtube-studio';
import { VrchatOscLink } from './app/vrchat-osc';
import type { VrchatExpressionBinding } from './app/vrchat-expressions';
import { initVTubeStudioMode, isVTubeStudioPath, VTUBE_STUDIO_PATH_PREFIX, type VTubeStudioMode } from './app/vtube-studio-mode';
import { askConfirm, askText, showMessage } from './app/notice';
import { configureCameraPrivacy, revokeCameraImage } from './app/camera-privacy';
import { runGazeWizard } from './app/gaze-wizard';
import { runHandWizard } from './app/hand-wizard';
import { HandCalibrator, stampHandCalibrationMirror } from './app/hand-calibration';
import { AutoGaze } from './app/gaze';
import { deleteExtension, describeManifestError, loadExtensions, parseExtensionManifest, saveExtension, sdkIncompatibility, verifyInstalledFiles, type ExtensionManifest } from './app/extensions';
import { emitHostEvent, setAppState } from './app/host-state';
import type { HandGesture } from './app/hand-pose';
import { SDK_VERSION } from './sdk/version';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { translator, type TranslationKey } from './locales';
import { checkForUpdate, compareVersions, installUpdate, officialDownloadPage, showUpdateDialog, showUpdateNotice, updateCheckInterval, UpdateProblem } from './app/update-checker';
import { checkExtensionUpdates } from './app/extension-updates';
import { askHardwareSurvey, HARDWARE_SURVEY_POLICY_URL, hardwareHash, hardwareSurveyAvailable, hardwareSurveyDue, hardwareSurveyPreview, sendHardwareSurvey, showHardwareSurveyPreview } from './app/hardware-survey';
import { APP_VERSION, APP_VERSION_LABEL } from './app/version';
import { installRangeFill } from './app/range-fill';
import { watchIconButtons } from './app/accessibility';
import { ExtensionRuntimeHost } from './app/extension-runtime';
import { referencedAssets } from './extensions/props/model';
import { PHONE_LINK_CAMERA, PhoneLink, showPhoneLinkDialog, type PhoneLinkDialog, type PhoneLinkEnd, type PhoneLinkInfo, type PhoneServerStatus } from './app/phone-link';
import { startHandover } from './app/handover';
import { writePublicFile } from './android/public-storage';
import { deleteStoredAvatar, initMobileLayer, isMobile, isMobileDevice, isPhoneCameraActive, mobilePixelRatio, pickAvatarFile, pickExtensionZip, resolveAvatarUrl, type MobileLayer } from './android';
import { CAMERA_CLAIM_EVENT, type CameraClaim } from './android/camera-claim';
import { fileUrl, fileUrlSync, isUserFilePath, pickUserFile, runFileAccessMigration, usableFilePath } from './app/file-access';
import { mountFileLibrary, type FileLibraryView } from './app/file-library-ui';
import { carriedCalibration, mountCalibrationProfiles, touchesCalibration, type CalibrationProfilesView } from './app/calibration-profiles';
import { createVrmAnimations } from './app/vrm-animations-ui';
import { CameraAssistantView } from './app/camera-assistant-view';
import { FirstRunAssistantView } from './app/first-run-assistant-view';
import { assistantTrackingState } from './app/first-run-assistant';
import { findLowLightProfile } from './app/camera-assistant';
import { cameraBusyMessage, cameraUsersCheckResult, classifyCameraError, type CameraUsersReport } from './app/camera-users';
import { createOutfits } from './app/outfits-ui';
import { allKeyUses, keyClashMessage, newKeyClashes, provideKeyUses, type KeyUse } from './app/key-registry';
import { applyOutfit, indexOutfitParts } from './app/outfit-parts';
import { normalizeOutfits } from './app/outfit-sets';
import { pngHeadCameraStep } from './app/png-head-camera';
import { axisForKey, dragTransformPatch, invertTurn, type RotationAxis } from './app/avatar-drag';
import { deleteConfig as deletePngConfig, initPngTuber, isPngTuberPath, pngTuberPath, type PngTuberAvatar, type PngTuberModule } from './pngtuber';

const root = document.querySelector<HTMLElement>('#app')!;
let settings = loadSettings();
let applicationSettings = loadApplicationSettings();
let t = translator(applicationSettings.locale);
const pendingProfileId = sessionStorage.getItem('vtuber-lite-open-profile');
sessionStorage.removeItem('vtuber-lite-open-profile');
// A reload (Vite applying a code change in dev, F5, a crash of the web view) used to drop back to
// the home screen with tracking off, leaving a live stream without an avatar. The state is
// written on unload and picked up again here.
const resumeKey = 'vtuber-lithing-resume';
const resume = readResumeState();
let currentProfile = pendingProfileId ? findProfile(pendingProfileId) : resume?.profileId ? findProfile(resume.profileId) : undefined;
const uiEvents: UiEvents = {
  onLoadModel: () => void loadModel(),
  onCamera: (id) => void startTracking(id),
  onCameraSelected: (id) => void refreshCameraModes(id),
  onCameraMode: (id, mode) => void changeCameraMode(id, mode),
  onMicrophone: (id, enabled) => void startMicrophone(id, enabled),
  onRequestPermissions: () => void requestMediaPermissions(),
  onCheckCameraUsers: () => void checkCameraUsers(),
  onHandTracking: (enabled) => void toggleHandTracking(enabled),
  onOpenProfile: (id) => openProfile(id),
  onPreviewProfile: (id) => void previewProfile(id),
  onSelectPreview: () => selectPreviewProfile(),
  onClosePreview: () => closePreview(),
  onBack: () => backToHome(),
  onLocale: (locale, reopenSettings) => changeLocale(locale, reopenSettings),
  onSave: () => saveCurrentProfile(true),
  onDeleteProfile: (id) => void removeProfile(id),
  onApplicationSettings: (patch) => updateApplicationSettings(patch),
  onInstallExtension: () => void installExtension(),
  onToggleExtension: (id, enabled) => toggleExtension(id, enabled),
  onDeleteExtension: (id) => removeExtension(id),
  onUpdatePreview: () => updateCurrentPreview(),
  onCheckUpdates: () => void runUpdateCheck(true),
  onExportSettings: (complete) => void exportAvatarSettings(complete),
  onImportSettings: (file) => void importAvatarSettings(file),
  onExpression: (expression, enabled) => controller.setExpression(expression, enabled),
  onCaptureNeutral: () => captureNeutralFace(),
  onTongueCapture: (kind) => captureTongueLevel(kind),
  onCheekCapture: (kind) => captureCheekLevel(kind),
  onOpenExpressionStudio: () => expressionStudio?.open(),
  onCalibrate: () => calibrateTracking(),
  onCalibrateEyes: () => calibrateEyes(),
  onCalibrateGaze: () => void calibrateGaze(),
  onCalibrateHands: () => void calibrateHands(),
  onSettings: (patch) => updateSettings(patch),
  onResetAvatar: () => resetAvatar(),
  // Normals are repaired while loading, so a new mode needs the avatar loaded again.
  onShadingRepair: () => { if (currentProfile && !isPngTuberPath(currentProfile.path)) void loadModel(currentProfile.path, currentProfile); },
  onCenterAvatar: () => centerAvatarFace(),
  onStreamMode: (enabled) => toggleStreamMode(enabled),
  onVirtualCamera: (enabled) => void toggleVirtualCamera(enabled),
  onVirtualCameraPreview: (visible) => virtualCamera?.setPreviewVisible(visible),
  onInstallVirtualCamera: () => void installVirtualCamera(),
  onVirtualCameraBackground: () => void selectVirtualCameraBackground(),
  onClearVirtualCameraBackground: () => updateSettings({ virtualCameraBackgroundImage: '' }),
  onOpenExternal: (url) => void openExternal(url),
  onChangeStorage: (kind, reset) => void changeStorageLocation(kind, reset),
  onPhoneCamera: (action) => void phoneCameraAction(action),
  onDebugPanel: (visible) => void setDebugPanel(visible),
  onHardwareSurveyPreview: () => void showHardwareSurveyPreview(t),
  onOpenFirstRunAssistant: () => firstRunAssistant.show({ manual: true })
};
installRangeFill();
watchIconButtons();
let ui: Ui = createUi(root, settings, applicationSettings, uiEvents);
// The app's own keys and the 3D expression keys, for the shared key check (key-registry.ts).
provideKeyUses('app', () => {
  const app: Array<[KeyUse['id'], string, TranslationKey]> = [
    ['resetHotkey', applicationSettings.resetHotkey, 'resetAvatar'], ['centerHotkey', applicationSettings.centerHotkey, 'centerFace'],
    ['calibrateHotkey', applicationSettings.calibrateHotkey, 'calibrateShort'], ['streamHotkey', applicationSettings.streamHotkey, 'streamMode'],
    ['toggleUiHotkey', applicationSettings.toggleUiHotkey, 'toggleInterface'], ['calibrationProfileHotkey', applicationSettings.calibrationProfileHotkey, 'calibrationProfileNext']
  ];
  return [
    ...app.map(([field, key, name]) => ({ id: `app:${field}`, key, name: t(name) })),
    ...Object.entries(settings.expressionHotkeys).map(([name, key]) => ({ id: `expression:${name}`, key, name: `${t('expressionsTab')}: ${name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ')}` }))
  ];
});
/** Keys saved before the shared check (or in imported settings) may clash: both keep firing, the user is told once. */
function warnKeyClashes(): void {
  const clash = newKeyClashes()[0];
  if (clash) ui.setStatus(keyClashMessage(t, clash), true);
}
/** Every in-window key in use, for checks that only need the keys (extension global hotkeys). */
const inWindowKeys = (): string[] => allKeyUses().map((use) => use.key);
const vrmAnimations = createVrmAnimations({
  t: () => t,
  getVrm: () => loader.vrm,
  getEntries: () => settings.vrmAnimations,
  setEntries: (entries) => { updateSettings({ vrmAnimations: entries }); streamIntegrations?.refreshAnimations(); },
  canPlay: () => appView === 'editor' && !pngTuber?.active && !vtsMode?.active,
  status: (text, error) => ui.setStatus(text, error),
  onImportProgress: (percent, name) => importProgress(percent, name)
});
vrmAnimations.mount(root.querySelector<HTMLElement>('#vrm-animations'));
/** Avatar → Outfits (experimental): parts of the VRM shown or hidden per outfit, saved with the avatar. */
const outfits = createOutfits({
  t: () => t,
  getVrm: () => loader.vrm,
  get: () => settings.outfits,
  set: (next) => { updateSettings({ outfits: next }); announceOutfit(); },
  canSwitch: vrmOnStage,
  status: (text, error) => ui.setStatus(text, error)
});
outfits.mount(root.querySelector<HTMLElement>('#outfit-sets'));
/** A 3D avatar is on stage in the editor (not a PNGTuber, VTube Studio or the home screen). */
function vrmOnStage(): boolean {
  return appView === 'editor' && Boolean(loader.vrm) && !pngTuber?.active && !vtsMode?.active;
}
/** Outfits as extensions (SDK 1.2.0) and Stream Integrations rules see them. */
const outfitAccess = {
  list: () => settings.outfits.sets.map((set) => ({ id: set.id, name: set.name })),
  current: () => settings.outfits.active,
  wear: (id: string) => outfits.wear(id)
};
let announcedOutfit: { id: string; name: string } | null = null;
let outfitListSignature = '';
/** Tells extensions the worn outfit changed (`outfit-change`) and redraws the stream rules' outfit lists when the outfits changed. */
function announceOutfit(): void {
  const signature = JSON.stringify(settings.outfits.sets.map((set) => [set.id, set.name]));
  if (signature !== outfitListSignature) { outfitListSignature = signature; streamIntegrations?.refreshOutfits(); }
  const worn = settings.outfits.sets.find((set) => set.id === settings.outfits.active);
  const outfit = worn ? { id: worn.id, name: worn.name } : null;
  if (outfit?.id === announcedOutfit?.id) return;
  const previous = announcedOutfit;
  announcedOutfit = outfit;
  streamIntegrations?.outfitChanged();
  extensionRuntime.emit('outfit-change', { outfit, previous });
}
let fileLibrary: FileLibraryView | undefined = mountLibrary();
let calibrationProfiles: CalibrationProfilesView | undefined = mountCalibrationPanel();
/** Tracking → Experimental → Camera assistant: a hint in the HUD about light, distance and camera rate. */
const cameraAssistant = new CameraAssistantView({
  t: () => t,
  // Follow the head's light session runs a small, slow camera on purpose: nothing to judge there.
  enabled: () => settings.cameraAssistant && trackingActive && appView === 'editor' && !streamMode && !pngHeadCamera && !settings.mouthOnlyMode,
  debug: () => tracker.getDebugInfo(),
  context: (engine) => ({
    engine,
    lowLightMode: settings.lowLightMode,
    keepCameraFrameRate: settings.keepCameraFrameRate,
    glasses: settings.glassesTrackingMode,
    eyeCalibrated: Boolean(settings.eyeCalibration),
    lowLightProfile: settings.lowLightMode ? undefined : findLowLightProfile(applicationSettings.calibrationProfiles.map((profile) => ({ id: profile.id, name: profile.name, lowLightMode: profile.data.lowLightMode })), applicationSettings.activeCalibrationProfile)
  }),
  apply: (action) => {
    if (action.kind === 'profile') { calibrationProfiles?.use(action.id); return; }
    updateSettings(action.kind === 'lowLightMode' ? { lowLightMode: true, highLightMode: false } : { keepCameraFrameRate: true });
    ui.syncCalibrationControls(settings);
  }
});
/** The first-run assistant (experimental): see first-run-assistant-view.ts and startFirstRunAssistant(). */
const firstRunAssistant = new FirstRunAssistantView({
  t: () => t,
  platform: isMobileDevice() ? 'android' : /Windows/i.test(navigator.userAgent) ? 'windows' : 'desktop',
  locale: () => applicationSettings.locale,
  setLocale: (locale) => changeLocale(locale, false),
  mouthOnly: () => settings.mouthOnlyMode,
  currentAvatar: () => {
    if (appView !== 'editor' || !currentProfile) return undefined;
    const kind = isPngTuberPath(currentProfile.path) ? 'png' : isVTubeStudioPath(currentProfile.path) ? 'vts' : 'vrm';
    return { id: currentProfile.id, kind, name: currentProfile.name };
  },
  selectKind: (kind) => root.querySelector<HTMLButtonElement>(`[data-avatar-kind="${kind}"]`)?.click(),
  createAvatar: () => loadModel(),
  openExternal: (url) => void openExternal(url),
  needsPermission: () => !mediaAccessGranted,
  requestPermission: () => void requestMediaPermissions(),
  cameras: () => deviceOptionsOf('#home-camera'),
  selectedCamera: () => settings.cameraId,
  startCamera: (id) => {
    if (id !== settings.cameraId) updateSettings({ cameraId: id });
    // The editor's lists show the camera that is tracking.
    for (const selector of ['#camera', '#home-camera']) { const select = root.querySelector<HTMLSelectElement>(selector); if (select) select.value = id; }
    void startTracking(id);
  },
  // Both engines: the native one sends no landmarks, but its blendshapes say a face is found.
  trackingState: () => assistantTrackingState(trackingActive && !pngHeadCamera, trackingActive && !pngHeadCamera ? tracker.getDebugInfo() : undefined),
  cameraProblem: () => cameraProblem,
  microphones: () => deviceOptionsOf('#home-microphone'),
  selectedMicrophone: () => settings.microphoneId,
  useMicrophone: (id) => {
    for (const selector of ['#microphone', '#home-microphone']) { const select = root.querySelector<HTMLSelectElement>(selector); if (select) select.value = id; }
    const mouth = root.querySelector<HTMLInputElement>('#microphone-mouth');
    if (mouth) mouth.checked = true;
    void startMicrophone(id, true);
  },
  micState: () => {
    const running = audioMouthTracker.running;
    const signal = audioMouthTracker.signal;
    const gate = audioMouthTracker.gate;
    return { running, hearing: running && signal > gate, level: Math.min(1, signal / Math.max(gate * 4, 0.02)) };
  },
  calibrate: () => calibrateTracking(),
  calibrating: () => calibrationTimer !== undefined,
  background: () => settings.backgroundMode,
  setBackground: (mode) => {
    // Through the editor's own list, so it shows the choice and saves it like a pick there.
    const select = root.querySelector<HTMLSelectElement>('#background-mode');
    if (!select) { updateSettings({ backgroundMode: mode }); return; }
    select.value = mode;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  },
  streamHotkey: () => applicationSettings.streamHotkey,
  enterStreamMode: () => { if (!streamMode) toggleStreamMode(true); },
  docsUrl: () => `https://vtuber-lithing.happyuky7.com${applicationSettings.locale === 'en' ? '' : `/${applicationSettings.locale}`}/docs/guide/streaming`,
  onClose: (dismiss) => { if (dismiss && applicationSettings.firstRunAssistant !== 'done') updateApplicationSettings({ firstRunAssistant: 'done' }); }
});
/** Home → Live2D: our face tracking drives a Live2D model in VTube Studio (desktop only; see vtube-studio-mode.ts). */
const vtubeStudio = isMobileDevice() ? undefined : new VTubeStudioLink({
  onState: (state) => vtsMode?.setState(state),
  onToken: (token) => {
    applicationSettings = { ...applicationSettings, vtubeStudioToken: token };
    saveApplicationSettings(applicationSettings);
  }
});
/** Stream → VRChat (OSC, Beta): face tracking to VRChat as VRCFaceTracking parameters (desktop only; see vrchat-osc.ts). */
const vrchatOsc = isMobileDevice() ? undefined : new VrchatOscLink((state, error, avatar) => ui.setVrchatOscStatus(state, error, avatar, settings.vrchatExpressionMappings));
// Experimental: the worn avatar's own parameters, for mapping expressions to them (vrchat-expressions.ts).
if (vrchatOsc) vrchatOsc.onParameters = (avatar) => ui.setVrchatAvatarParameters(avatar);
const NO_VRCHAT_BINDINGS: readonly VrchatExpressionBinding[] = [];
const avatarRenderer = new AvatarRenderer(document.querySelector<HTMLElement>('#canvas-host')!, applicationSettings.renderPowerPreference);
const loader = new VrmLoader(avatarRenderer);
/** The web tracker (MediaPipe in the WebView): the default, and always the phone camera's. */
const webTracker = new FaceTracker();
/** The native tracker (Settings → Tracking engine, Beta); created the first time it is used. */
let nativeTracker: NativeTracker | undefined;
/**
 * Whether this build has the native plugin. Answered once; a run left over from
 * before a reload (the page went, the Rust tracker kept the camera) is stopped first.
 */
const nativeReady: Promise<boolean> = nativeTrackingAvailable().then(async (available) => {
  if (available) await invoke('plugin:lithing-tracking|stop').catch(() => undefined);
  return available;
});
/** Whether this build may send the hardware survey: official releases on Windows and Linux only. */
const hardwareSurveyReady: Promise<boolean> = isMobileDevice() ? Promise.resolve(false) : hardwareSurveyAvailable();
/** The engine tracking now (or last); see engineFor(). */
let tracker: TrackingEngine = webTracker;
/** Set while a native start found no camera matching the chosen one and opened the first. */
let nativeCameraFellBack = false;
/** The last camera start failed because another app holds the camera: who, and what to do (the first-run assistant shows it too). */
let cameraProblem: string | undefined;
let cameraProblemRequest = 0;
/** The camera whose modes the Camera mode list shows (the one picked in the camera list), and the latest listing. */
let modeCameraId: string | undefined;
let cameraModesRequest = 0;
/** Engine and camera of the modes on show ('' after the interface is rebuilt). */
let shownCameraModes = '';
const audioMouthTracker = new AudioMouthTracker();
// The saved microphone was missing when the mouth tracker last opened, so it
// is running on the system default and should retry once devices change.
let microphoneFellBack = false;
const controller = new AvatarController();
const vrchatExpressionLevel = (name: string): number => controller.expressionLevel(loader.vrm, name);
let expressionStudio: ExpressionStudio | undefined = createExpressionStudio();
let lastMappingMeter = 0;
const canvas = avatarRenderer.renderer.domElement;
let tracking: TrackingData = neutralTracking;
let trackingActive = false;
/**
 * The camera was opened by the PNGTuber's Follow the head (experimental) as a light session: face
 * pose only (no hands, no tongue), a small capture and a low detection rate. A voice-only
 * PNGTuber never opens it.
 */
let pngHeadCamera = false;
/** Follow the head is on for the rig on screen (what the PNGTuber last asked for). */
let pngHeadWanted = false;
/** The light session is being opened (it holds no camera yet, so it must not be dropped as lost). */
let pngHeadOpening = false;
/** Something else ended or took over the light session: it comes back once the camera is free (syncPngHeadCamera). */
let pngHeadResume = false;
/** While Follow the head is on: checks every few seconds that its camera came back after another path stopped it. */
let pngHeadWatch: number | undefined;
/** Follow the head's camera request (ideal values) and detection rate; the sprite's own easing fills the gaps. */
const PNG_HEAD_CAPTURE = { width: 320, height: 240, fps: 15 };
const PNG_HEAD_FACE_FPS = 12;
/** Until when the arms keep easing to rest after hand tracking turns off (see the render loop). */
let handsReleaseUntil = 0;
/** Calibrate hands (experimental): fits the tracked wrists to the user's reach before the arms read them. */
const handCalibrator = new HandCalibrator();
/** What the expression mapping reads besides the tracking data; reused every frame. */
const expressionInput: ExpressionInput = { mapping: settings.expressionMapping, blendshapes: {}, microphone: 0 };
const NO_BLENDSHAPES: Readonly<Record<string, number>> = {};
/** Drives the avatar's own face-tracking shape keys (Perfect Sync / Hybrid). */
const perfectSync = new PerfectSyncDriver();
// Automatic pupils (see updateAutoGaze). Declared up here: applySettings() runs while this module
// loads and reaches them when the saved settings have automatic pupils on.
const autoGaze = new AutoGaze();
let autoGazeFrame = -1;
let autoGazeSample = 0;
let autoGazePushed = 0;
/** Mapping signals Perfect Sync takes over this frame; reused. */
const suppressedMapping = new Set<MappingSignal>();
expressionInput.suppressed = suppressedMapping;
const faceSourceExtras: FaceSourceExtras = { blinkLeft: 0, blinkRight: 0, microphone: 0 };
/** Holds back the lip shapes MediaPipe confuses with a tongue held out, before mapping and Perfect Sync see them. */
const tongueLipGuard = new TongueLipGuard();
/** Set while a tongue calibration capture runs (it needs the detector even if nothing else does). */
let tongueCapture: 'in' | 'out' | undefined;
/** Set while a cheek calibration capture runs. */
let cheekCapture: 'relaxed' | 'puffed' | undefined;
// Set once the camera or microphone has actually opened. Device labels alone are
// not enough: Android's WebView (and WebView2 at times) keeps them blank after a grant.
let mediaAccessGranted = false;
let streamMode = false;
let renderFrames = 0;
/** Last gesture announced per side, to report changes only. */
const announcedGestures: Record<HandPose['handedness'], HandGesture> = { left: 'none', right: 'none' };
const NO_HANDS: readonly HandPose[] = [];
const HAND_SIDES = ['left', 'right'] as const;
const currentFingerOptions: FingerOptions = { tracking: true, snapping: true, snapStrength: 0.6 };
/** The finger settings for this frame, in one reused object. */
function fingerOptions(): FingerOptions {
  currentFingerOptions.tracking = settings.handFingerTracking;
  currentFingerOptions.snapping = settings.handGestureSnapping;
  currentFingerOptions.snapStrength = settings.handGestureSnapStrength;
  return currentFingerOptions;
}
let trackingFrames = 0;
/** Frames rendered in the last full second, for the Debug tab. */
let lastRenderFps = 0;
/** The Debug tab's live view; loaded the first time the tab opens. */
let trackingDebug: import('./app/tracking-debug').TrackingDebugView | undefined;
let debugPanelWanted = false;
let metricStart = performance.now();
let lastRender = 0;
/** When the render cap wants the next frame (see loop). */
let nextRenderAt = 0;
/** Loop calls (one per display refresh) in the current second, and the display rate they add up to. */
let displayTicks = 0;
let displayFps = 60;
/** Time the stages of each frame take, for the Debug tab; recorded only while it is open. */
const frameProfiler = new FrameProfiler();
/** Main-thread work of each frame (always measured: two clock reads), for the automatic performance level. */
const frameWork = new Float32Array(512);
let frameWorkCount = 0;
/** Milliseconds of face and hand detection run on the main thread in the current second. */
let mainDetectionMs = 0;
/** The automatic performance level (Adaptive performance); see performance-governor.ts. */
const governor = new PerformanceGovernor();
let mouseLook: { x: number; y: number } | undefined;
let profileSaveTimer: number | undefined;
let previewingProfile: AvatarProfile | undefined;
let previewAngle = 0;
let previewTransform: AvatarTransform | undefined;
let previewRequestId = 0;
let accessoryStudio: import('./extensions/accessory-studio').AccessoryStudio | undefined;
let handProps: import('./extensions/props/studio').HandProps | undefined;
let avatarCollisions: import('./extensions/avatar-collisions').AvatarCollisions | undefined;
let throwables: import('./extensions/throwables').ThrowablesPlayground | undefined;
let streamIntegrations: import('./extensions/stream-integrations').StreamIntegrations | undefined;
let obsWebSocket: import('./extensions/obs-websocket').ObsWebSocketModule | undefined;
let extensionSdk: import('./extensions/extension-sdk').ExtensionSdkExplorer | undefined;
/**
 * The module sync in progress. Syncs run one after another: each awaits the module's code, so two
 * at once (the startup sync and a language change or a switch flipped meanwhile) would both see a
 * module missing and both create it, and the copy left behind would stay on screen and keep running
 * after the module or the whole extension system is turned off.
 */
let moduleSync: Promise<void> = Promise.resolve();
let virtualCamera: import('./extensions/virtual-camera').VirtualCameraOutput | undefined;
let phoneLink: PhoneLink | undefined;
let phoneLinkDialog: PhoneLinkDialog | undefined;
// The phone camera is the chosen tracking source: track its stream whenever it
// arrives, including after the phone reconnects.
let phoneTrackingWanted = false;
const extensionRuntime = new ExtensionRuntimeHost({
  renderer: avatarRenderer,
  loader,
  controller,
  report: (message, error) => ui.setStatus(message, error),
  spawnProjectile: (options) => {
    if (!avatarCollisions) {
      throw new Error('Avatar Collisions is not active. Add it as a manifest dependency.');
    }
    avatarCollisions.spawnProjectile(options);
  },
  getLocale: () => applicationSettings.locale,
  t: () => t,
  animations: { names: () => vrmAnimations.names(), play: (name, loop) => vrmAnimations.playByName(name, loop), stop: () => vrmAnimations.stop() },
  outfits: outfitAccess,
  appHotkeys: inWindowKeys,
  saveGrants: (id, grants) => {
    const extension = loadExtensions().find((item) => item.id === id);
    if (extension) saveExtension({ ...extension, grants });
  },
  disable: (id, reason, options) => disablePlugin(id, reason, options?.revokeConsent ?? false)
});
setAppState({ platform: isMobile() ? 'mobile' : 'desktop' });
let appView: 'home' | 'editor' | 'preview' = currentProfile ? 'editor' : 'home';

installMouseControls(canvas);

applySettings();
// Settings → Privacy: the warning before any view shows the real camera image.
configureCameraPrivacy({
  warn: () => applicationSettings.warnBeforeCameraImage,
  stopWarning: () => { updateApplicationSettings({ warnBeforeCameraImage: false }); ui.setCameraWarning(false); }
});
ui.setProfiles(loadProfiles());
ui.setExtensions(loadExtensions());
void syncBuiltInModules().then(watchDevExtensions);
void refreshDevices();
void checkStoredMediaPermission();
void refreshHardwareDevices();
void refreshAppPaths();
void refreshVirtualCameraDriver();
// A reload leaves the backend's phone link running with nobody answering it.
invoke('phone_link_stop').catch(() => undefined);
void nativeReady.then((available) => ui.setNativeTrackingAvailable(available));
void hardwareSurveyReady.then((available) => {
  ui.setHardwareSurveyAvailable(available);
  if (available) void startHardwareSurvey();
});
// Leave startup to finish before reaching out to GitHub. Every 12 hours, or at once when the
// last check found a newer version that is still not installed (left with "Remind me later" or
// the dialog closed): it is offered again at the next start instead of 12 hours later.
const pendingUpdate = applicationSettings.pendingUpdateVersion;
// Usually newer; on a beta switched to the Stable channel it can be the older stable release.
const updatePending = Boolean(pendingUpdate) && compareVersions(pendingUpdate, APP_VERSION) !== 0 && pendingUpdate !== applicationSettings.skippedUpdateVersion;
if (applicationSettings.checkForUpdates && (updatePending || Date.now() - applicationSettings.lastUpdateCheck > updateCheckInterval)) window.setTimeout(() => void runUpdateCheck(false), 5000);
// PNGTuber first: it injects a sidebar panel, and the mobile layer tags the
// sidebar's rows for touch as it initialises.
let pngTuber: PngTuberModule | undefined = initPngTuber(root, pngTuberDeps());
let vtsMode: VTubeStudioMode | undefined = createVTubeStudioMode();
let mobileLayer: MobileLayer | undefined = initMobileLayer(root, settings, t);
scheduleNextLoop();
// Once after the update that narrowed the asset protocol: confirm the files saved profiles use.
// Loading a profile waits for it (see usableFilePath).
if (!isMobile()) void runFileAccessMigration(t);
// For the native app to come: this app's settings and avatars, in a file it can read.
if (!isMobileDevice()) startHandover();
if (currentProfile) {
  ui.showEditor();
  // A PNGTuber profile points at a sprite rig, not at a file for the VRM loader.
  const opened = isPngTuberPath(currentProfile.path)
    ? Promise.resolve(pngTuber?.open(currentProfile.path, currentProfile.name))
    : isVTubeStudioPath(currentProfile.path) ? Promise.resolve(openVTubeStudioMode())
      : loadModel(currentProfile.path, currentProfile);
  if (resume && !pendingProfileId) void opened.then(() => {
    // The phone link needs pairing again after a reload, so only a local camera resumes by itself.
    if (resume.tracking && resume.cameraId !== PHONE_LINK_CAMERA) void startTracking(resume.cameraId);
    if (resume.streamMode) toggleStreamMode(true);
  });
} else ui.showHome();
void startFirstRunAssistant();

/**
 * The first-run assistant opens by itself on a fresh install (app-settings.ts decides that once),
 * after the welcome tutorial, or again after a reload in the middle of it.
 */
async function startFirstRunAssistant(): Promise<void> {
  const resume = FirstRunAssistantView.pendingResume();
  if (!resume && applicationSettings.firstRunAssistant !== 'pending') return;
  await firstRunTutorialClosed();
  if (firstRunAssistant.open || streamMode) return;
  firstRunAssistant.show({ manual: false, resume });
}

/** The entries of one of the home screen's device lists (filled by refreshDevices). */
function deviceOptionsOf(selector: string): Array<{ value: string; label: string }> {
  const select = root.querySelector<HTMLSelectElement>(selector);
  return select ? [...select.options].map((option) => ({ value: option.value, label: option.textContent ?? '' })) : [];
}

interface ResumeState { profileId?: string; tracking: boolean; cameraId: string; streamMode: boolean }

function readResumeState(): ResumeState | null {
  try { return JSON.parse(sessionStorage.getItem(resumeKey) ?? 'null') as ResumeState | null; }
  catch { return null; }
  finally { sessionStorage.removeItem(resumeKey); }
}

async function loadModel(pathOverride?: string, profile?: AvatarProfile): Promise<void> {
  // The avatar type switch decides which module a fresh create goes to. Opening
  // an existing profile passes a path, so it never lands here.
  if (!pathOverride && ui.selectedAvatarKind() === 'png') { await pngTuber?.create(); return; }
  if (!pathOverride && ui.selectedAvatarKind() === 'vts') { await createVTubeStudioProfile(); return; }
  try {
    // Android's picker returns a content:// URI the asset protocol cannot read,
    // so on mobile the webview's own file input supplies the bytes instead.
    // The desktop dialog is opened by the backend, which copies the file into the app
    // library (or remembers it) so the asset protocol may serve it.
    const selected = pathOverride ?? (isMobile()
      ? await pickAvatarFile()
      : await pickUserFile('avatar', t('vrmAvatarFile'), { onProgress: importProgress }));
    let path = selected;
    if (!path) return;
    let savedProfile = profile ?? loadProfiles().find((item) => item.path === path);
    if (savedProfile && !profile) { openProfile(savedProfile.id); return; }
    // A profile saved before files had to be allowed: confirm it, or pick it again.
    if (savedProfile && isUserFilePath(path) && !isMobile()) {
      const usable = await usableFilePath(path, 'avatar', t, { onProgress: importProgress });
      if (!usable) { ui.setStatus(t('fileAccessUnavailable'), true); return; }
      if (usable !== path) {
        path = usable;
        savedProfile = saveProfile({ ...savedProfile, path });
        if (currentProfile?.id === savedProfile.id) currentProfile = savedProfile;
      }
    }
    if (!savedProfile) {
      if (currentProfile) saveCurrentProfile(false);
      settings = {
        ...structuredClone(defaultSettings),
        ...machineSettings(settings),
        ...carriedCalibration(applicationSettings.activeCalibrationProfile, settings, defaultSettings)
      };
      saveSettings(settings);
      loader.setTransform(settings.avatarTransform);
      ui.resetAvatarControls(settings.avatarTransform);
      ui.resetLightingControls(settings.lighting);
      ui.resetExpressionControls(settings);
      if (accessoryStudio) await accessoryStudio.setDefinitions([]);
      handProps?.setSettings(settings.props);
    } else if (accessoryStudio) {
      await accessoryStudio.setDefinitions(savedProfile.settings.accessories ?? []);
    }
    ui.setStatus(t('loadingAvatar'));
    pngTuber?.deactivate();
    extensionRuntime.emit('avatar-before-load', { path });
    accessoryStudio?.beforeAvatarLoad();
    handProps?.beforeAvatarLoad();
    avatarCollisions?.beforeAvatarLoad();
    expressionStudio?.close(true);
    loader.shadingRepair = settings.shadingRepair;
    await loader.load(await resolveAvatarUrl(path) ?? await fileUrl(path));
    if (loader.vrm) applyCustomExpressions(loader.vrm, settings.customExpressions);
    outfits.onAvatarLoaded();
    announceOutfit();
    ui.setPerfectSyncDetection(perfectSync.attach(loader.vrm));
    if (!savedProfile) {
      const centered = loader.getCenteredTransform(settings.cameraFraming.height);
      settings = { ...settings, avatarTransform: centered };
      saveSettings(settings);
      loader.setTransform(centered);
      loader.settleSpringBones();
      ui.resetAvatarControls(centered);
    }
    tracking = neutralTracking;
    controller.reset();
    vrmAnimations.refresh();
    streamIntegrations?.refreshAnimations();
    tracker.calibrate();
    accessoryStudio?.onAvatarLoaded();
    handProps?.onAvatarLoaded();
    avatarCollisions?.onAvatarLoaded();
    extensionRuntime.emit('avatar-loaded', { path, preview: false });
    loader.setMaterialLighting(settings.lighting);
    controller.restoreExpressions(settings.activeExpressions);
    currentProfile = savedProfile ?? { id: crypto.randomUUID(), name: profileNameFromPath(path), path, updatedAt: Date.now(), settings: structuredClone(settings) };
    ui.setAvatarExpressions(loader.getExpressions());
    ui.setLightingRecommendation(loader.getLightingRecommendation());
    ui.showEditor();
    appView = 'editor';
    if (settings.microphoneMouthEnabled) void startMicrophone(settings.microphoneId, true);
    ui.setStatus(t('avatarLoaded'));
    warnKeyClashes();
    obsWebSocket?.avatarChanged();
    if (applicationSettings.profilePreviewsEnabled) {
      const preview = await captureProfileThumbnail();
      if (currentProfile) {
        currentProfile = saveProfile({ ...currentProfile, kind: 'vrm', preview: preview ?? currentProfile.preview, settings: structuredClone(settings) });
        ui.setProfiles(loadProfiles());
      }
    }
  } catch (error) {
    if (error instanceof VrmLoadCancelledError) return;
    ui.setStatus(`${t('loadVrmError')}: ${message(error)}`, true);
  }
}

async function startTracking(cameraId: string): Promise<void> {
  if (cameraId === PHONE_LINK_CAMERA && applicationSettings.phoneCameraEnabled) { await startPhoneTracking(); return; }
  if (phoneLink) await stopPhoneLink();
  // A phone choice saved before the phone camera was switched off falls back to the default camera.
  await openTracking(cameraId === PHONE_LINK_CAMERA ? '' : cameraId);
}

/** Starts face tracking from a local camera, or from the phone's stream when one is given. */
async function openTracking(cameraId: string, stream?: MediaStream, light = false): Promise<void> {
  // A full start takes the camera over from Follow the head's light session (and its 12 detections a second).
  if (!light) {
    const tookOverLight = pngHeadCamera;
    pngHeadCamera = false;
    cameraProblem = undefined;
    cameraProblemRequest++;
    if (tookOverLight) applyPerformanceLevel();
  }
  // The light session runs on the web tracker, whose camera request and rates it sets here.
  webTracker.setCaptureOverride(light ? PNG_HEAD_CAPTURE : undefined);
  try {
    ui.setStatus(t('initCamera'));
    await useEngine(light ? webTracker : await engineFor(stream));
    // Shown instead of "ready" when the native engine could not do what was asked.
    let notice: string | undefined;
    nativeCameraFellBack = false;
    // Tracking → Camera mode of this camera (Auto for the phone's stream).
    const cameraMode = stream || light ? null : await storedCameraMode(cameraId);
    try {
      await tracker.initialize();
      tracker.setCameraMode(cameraMode);
      await tracker.start(cameraId, stream);
    } catch (error) {
      if (tracker !== nativeTracker) throw error;
      // No models, no camera of its own...: the web tracker takes over for this session.
      notice = `${t('nativeTrackingFailed')}: ${message(error)}`;
      await useEngine(webTracker);
      await tracker.initialize();
      tracker.setCameraMode(cameraMode);
      await tracker.start(cameraId, stream);
    }
    if (nativeCameraFellBack) notice = t('nativeTrackingCameraFallback');
    // A mode the camera refused: it opened in Auto.
    const modeWarning = tracker.getDebugInfo().cameraModeWarning;
    if (modeWarning && !notice) notice = `${t('cameraModeFallback')}: ${modeWarning}`;
    tracker.setLowLightMode(settings.lowLightMode);
    await tracker.setHandTracking(settings.handTracking && !light);
    if (light) {
      // Turned off while the camera was opening.
      if (!pngHeadCamera) { tracker.stop(); webTracker.setCaptureOverride(undefined); return; }
      tracker.setTongueTracking(false);
      applyPerformanceLevel();
    }
    trackingActive = true;
    // The native engine opens the camera itself; that grants the page nothing.
    if (!stream && tracker === webTracker) noteMediaAccess(true);
    // The light session leaves the chosen camera and the device list as they are.
    if (light) { ui.setStatus(t('pngHeadFollowActive')); return; }
    updateSettings({ cameraId });
    await refreshDevices();
    // Opening the camera can be what finally exposes the real device list;
    // reopen the chosen microphone if it had to fall back to the default.
    if (settings.microphoneMouthEnabled && (microphoneFellBack || !audioMouthTracker.running)) await startMicrophone(settings.microphoneId, true);
    if (notice) { ui.setStatus(notice, true); return; }
    ui.setStatus(t(tracker === nativeTracker ? 'nativeTrackingReady' : 'trackingReady'));
    window.setTimeout(() => ui.setStatus(t('trackingActiveStatus')), 1800);
  } catch (error) {
    // Follow the head without a camera: the sprite simply stays still.
    if (light && pngHeadCamera) { pngHeadCamera = false; webTracker.setCaptureOverride(undefined); applyPerformanceLevel(); }
    ui.setStatus(`${t('trackingError')}: ${message(error)}`, true);
    if (!light && !stream) void explainCameraFailure(error);
  }
}

/**
 * A camera another app holds: names that app and says how to free it (camera_users reads what
 * the system records, on this computer only). Other failures keep their own message.
 */
async function explainCameraFailure(error: unknown): Promise<void> {
  const kind = classifyCameraError(error);
  if (kind === 'other') return;
  const request = ++cameraProblemRequest;
  let report: CameraUsersReport | undefined;
  try { report = await invoke<CameraUsersReport>('camera_users'); } catch { report = undefined; }
  // Another start began meanwhile.
  if (request !== cameraProblemRequest || trackingActive) return;
  const text = cameraBusyMessage(kind, report, t);
  if (!text) return;
  cameraProblem = text;
  ui.setStatus(`${t('trackingError')}: ${text}`, true);
}

/** Tracking → Experimental → Who is using my camera? */
async function checkCameraUsers(): Promise<void> {
  ui.setCameraUsersResult(t('cameraUsersChecking'));
  let report: CameraUsersReport | undefined;
  try { report = await invoke<CameraUsersReport>('camera_users'); } catch { report = undefined; }
  ui.setCameraUsersResult(cameraUsersCheckResult(report, trackingActive, t));
}

/**
 * Follow the head (PNGTuber, experimental): opens the light camera session when a rig on screen
 * wants it and closes it when not. A camera the user already started is used as it is.
 */
async function setPngHeadTracking(wanted: boolean): Promise<void> {
  const wasWanted = pngHeadWanted;
  pngHeadWanted = wanted;
  if (wanted) pngHeadWatch ??= window.setInterval(syncPngHeadCamera, 2000);
  else { window.clearInterval(pngHeadWatch); pngHeadWatch = undefined; pngHeadResume = false; }
  if (wanted) {
    // Turned off and on again while the camera is still opening: that open goes on instead of closing.
    if (pngHeadOpening) { if (!wasWanted) pngHeadCamera = true; return; }
    if (trackingActive || pngHeadCamera) return;
    // Mouth only asks for no camera: the watch opens it once Mouth only is turned off.
    if (settings.mouthOnlyMode) { pngHeadResume = true; return; }
    pngHeadCamera = true;
    pngHeadOpening = true;
    try {
      // The phone camera needs pairing; the light session takes a local camera (the default one then).
      await openTracking(settings.cameraId === PHONE_LINK_CAMERA ? '' : settings.cameraId, undefined, true);
    } finally { pngHeadOpening = false; }
    return;
  }
  if (!pngHeadCamera) return;
  pngHeadCamera = false;
  if (trackingActive) tracker.stop();
  trackingActive = false;
  tracking = { ...neutralTracking };
  webTracker.setCaptureOverride(undefined);
  applyPerformanceLevel();
}

/**
 * PNGTuber → Follow the head → Camera: the app's one camera choice (the home screen's and the
 * 3D tracking's lists show it too). A light session that is running reopens on the new camera.
 */
async function changePngHeadCamera(cameraId: string): Promise<void> {
  updateSettings({ cameraId });
  for (const selector of ['#camera', '#home-camera']) { const select = root.querySelector<HTMLSelectElement>(selector); if (select) select.value = cameraId; }
  void refreshCameraModes(cameraId);
  if (!pngHeadCamera || pngHeadOpening || !trackingActive) return;
  tracker.stop();
  trackingActive = false;
  pngHeadCamera = false;
  webTracker.setCaptureOverride(undefined);
  await setPngHeadTracking(true);
}

/** Nothing else wants the camera: the editor shows the rig, no phone stream is (to be) tracked, no PC-camera page on Android. */
function pngHeadCameraFree(): boolean {
  // Android's "Use as PC camera" page holds the camera from the moment it opens (m-phone-cam-open), not only while linked.
  const pcCameraPage = isMobileDevice() && (isPhoneCameraActive() || document.body.classList.contains('m-phone-cam-open'));
  return appView === 'editor' && Boolean(pngTuber?.active) && !settings.mouthOnlyMode && !(phoneTrackingWanted && phoneLink?.stream) && !pcCameraPage;
}

/**
 * Keeps Follow the head's light session in step with paths that stop or take the camera
 * (phone link, Android's PC camera, a full start, a stream that ended…): forgets a session
 * whose camera was stopped and reopens it when the camera is free and the option still on.
 */
function syncPngHeadCamera(): void {
  const step = pngHeadCameraStep({ wanted: pngHeadWanted, opening: pngHeadOpening, lightSession: pngHeadCamera, trackingActive, cameraFree: pngHeadCameraFree(), resume: pngHeadResume });
  pngHeadResume = step.resume;
  if (step.dropSession) {
    pngHeadCamera = false;
    tracking = { ...neutralTracking };
    webTracker.setCaptureOverride(undefined);
    applyPerformanceLevel();
  }
  if (step.open) void setPngHeadTracking(true);
}

/**
 * The engine for the next start: native when Settings asks for it and this
 * build has it (desktop and Android), the web tracker for the phone's stream and otherwise.
 */
async function engineFor(stream?: MediaStream): Promise<TrackingEngine> {
  if (stream || !await nativeEngineWanted()) return webTracker;
  return ensureNativeTracker();
}

/** Whether a local camera opens on the native engine (Settings asks for it and this build has it). */
async function nativeEngineWanted(): Promise<boolean> {
  return settings.trackingEngine === 'native' && await nativeReady;
}

function ensureNativeTracker(): NativeTracker {
  if (!nativeTracker) {
    nativeTracker = new NativeTracker();
    nativeTracker.onCameraFallback = () => { nativeCameraFellBack = true; };
    nativeTracker.onError = (reason) => {
      if (tracker !== nativeTracker) return;
      trackingActive = false;
      ui.setStatus(`${t('nativeTrackingStopped')}: ${reason}`, true);
      syncPngHeadCamera();
    };
    nativeTracker.setKeepFrameRate(settings.keepCameraFrameRate);
  }
  return nativeTracker;
}

/** Camera modes are stored by camera label (deviceIds change between sessions); the id without one. */
async function cameraModeKeyFor(cameraId: string): Promise<string> {
  return await cameraLabel(cameraId) || cameraId;
}

/** The Camera mode stored for camera `cameraId`, or null for Auto. */
async function storedCameraMode(cameraId: string): Promise<CameraModeSetting | null> {
  if (cameraId === PHONE_LINK_CAMERA) return null;
  const key = await cameraModeKeyFor(cameraId);
  return (key && settings.cameraModes[key]) || null;
}

/**
 * Fills the Camera mode list with the modes of camera `cameraId` on the engine
 * that would open it: the native plugin's list of the device's formats, or the
 * web presets its capability ranges allow. Never opens a camera stream.
 */
async function refreshCameraModes(cameraId = modeCameraId ?? settings.cameraId): Promise<void> {
  modeCameraId = cameraId;
  const request = ++cameraModesRequest;
  if (cameraId === PHONE_LINK_CAMERA) { ui.setCameraModes([], null, 'none'); return; }
  const selected = await storedCameraMode(cameraId);
  const native = await nativeEngineWanted();
  // Another camera or engine: show that its modes are being read (a re-read of the same keeps the list).
  const listing = `${native ? 'native' : 'web'}|${cameraId}`;
  if (listing !== shownCameraModes) ui.setCameraModes([], selected, 'loading');
  let modes: CameraModeSetting[] = [];
  try {
    modes = native ? await ensureNativeTracker().listCameraModes(cameraId) : webCameraModes(await webDeviceCapabilities(cameraId));
  } catch { /* busy, unplugged, or a plugin without the command: Auto only */ }
  if (request !== cameraModesRequest) return;
  shownCameraModes = listing;
  ui.setCameraModes(modes, selected, modes.length ? 'ready' : 'none');
}

/** Stores the mode picked for camera `cameraId` ('' = Auto) and reopens it if it is the one tracking. */
async function changeCameraMode(cameraId: string, key: string): Promise<void> {
  const storageKey = await cameraModeKeyFor(cameraId);
  if (!storageKey) { ui.setCameraModes([], null, 'none'); return; }
  const mode = key ? parseCameraMode(key) : undefined;
  const cameraModes = { ...settings.cameraModes };
  if (mode) cameraModes[storageKey] = mode;
  else delete cameraModes[storageKey];
  updateSettings({ cameraModes });
  if (trackingActive && cameraId === settings.cameraId && !phoneTrackingWanted) void startTracking(cameraId);
}

/** Makes `next` the tracker, after the other one has let go of the camera, with every tracking setting applied. */
async function useEngine(next: TrackingEngine): Promise<void> {
  if (next === tracker) return;
  if (tracker === nativeTracker) await nativeTracker.release();
  else {
    const hadCamera = trackingActive && settings.cameraId !== PHONE_LINK_CAMERA;
    tracker.stop();
    // The WebView closes a stopped camera in its own process a moment later; opening it natively sooner finds it busy.
    if (hadCamera) await new Promise((resolve) => window.setTimeout(resolve, 400));
  }
  tracker = next;
  applyTrackerSettings();
}

/** Every setting the trackers take, for the one just switched to (applySettings sends only changes). */
function applyTrackerSettings(): void {
  tracker.setLowLightMode(settings.lowLightMode);
  tracker.setHighLightMode(settings.highLightMode);
  tracker.setDelegate(settings.trackingDelegate);
  tracker.setTrackingStability(settings.trackingStability);
  tracker.setDetectionThread(detectionThread());
  tracker.setWorkerFallback(settings.detectionWorkerFallback);
  tracker.setHandWorker(settings.handTrackingWorker);
  tracker.setHandQuality(settings.handTrackingQuality);
  tracker.setFingerSmoothing(settings.handFingerSmoothing);
  tracker.setMirrorHandTracking(settings.mirrorHandTracking);
  tracker.setMirrorFaceTracking(settings.mirrorFaceTracking);
  tracker.setGlassesTrackingMode(settings.glassesTrackingMode);
  tracker.setFastHeadTurns(settings.fastHeadTurns);
  tracker.setEyeOpenness(settings.eyeOpenness);
  tracker.setEyeCalibration(settings.eyeCalibration ?? undefined);
  applyGazeCalibration();
  applyPerformanceLevel();
}

/** The phone link server as Settings → Phone camera shows it. */
function phoneServerStatus(): PhoneServerStatus {
  if (!phoneLink || phoneLink.state === 'stopped') return { state: 'stopped' };
  // After a disconnect the server listens for a while for the phone to come back.
  const state = phoneLink.stream ? 'receiving' : phoneLink.state === 'connected' ? 'connected' : 'waiting';
  return { state, device: state === 'waiting' ? undefined : phoneLink.device, info: phoneLink.info };
}

function syncPhoneServerStatus(): void {
  ui.setPhoneServerStatus(phoneServerStatus());
}

const phoneLinkEndTexts: Record<PhoneLinkEnd, TranslationKey> = {
  expired: 'phoneLinkEndedExpired',
  lost: 'phoneLinkEndedLost',
  'wrong-codes': 'phoneLinkEndedWrongCodes'
};

/** Asks the phone for the resolution chosen in Settings; phones that predate the request ignore it. */
function requestPhoneQuality(): void {
  const quality = applicationSettings.phoneCameraQuality;
  if (quality === 'phone' || !phoneLink) return;
  const [width, height] = quality.split('x').map(Number);
  void phoneLink.request(width, height);
}

/** Starts the phone link server (or returns the running one's details). */
async function startPhoneServer(): Promise<PhoneLinkInfo | undefined> {
  if (!applicationSettings.phoneCameraEnabled) return undefined;
  phoneLink ??= new PhoneLink({
    onState: (state, device) => {
      phoneLinkDialog?.setState(state, device);
      if (state === 'connected') ui.setStatus(`${t('phoneLinkConnected')}${device ? ` · ${device}` : ''}`);
      else if (state === 'disconnected' && phoneTrackingWanted) ui.setStatus(t('phoneLinkDisconnected'), true);
      syncPhoneServerStatus();
    },
    onStream: (stream) => {
      phoneLinkDialog?.setState('receiving', phoneLink?.device);
      syncPhoneServerStatus();
      requestPhoneQuality();
      // Tracking off the home screen would run for an avatar nobody sees.
      if (!phoneTrackingWanted || appView === 'home') return;
      // Leave the success state on screen for a moment; the dialog has done its job.
      window.setTimeout(() => phoneLinkDialog?.close(), 1200);
      void openTracking(PHONE_LINK_CAMERA, stream);
    },
    onStreamEnded: () => {
      syncPhoneServerStatus();
      if (!phoneTrackingWanted) return;
      tracker.stop();
      trackingActive = false;
      ui.setStatus(t('phoneLinkDisconnected'), true);
      syncPngHeadCamera();
    },
    onStopped: (reason) => {
      // The dialog's code is no longer valid; pairing again shows a new one.
      phoneTrackingWanted = false;
      phoneLinkDialog?.close();
      ui.setStatus(t(phoneLinkEndTexts[reason]), true);
      syncPhoneServerStatus();
      syncPngHeadCamera();
    },
    onError: (error) => ui.setStatus(`${t('phoneLinkError')}: ${message(error)}`, true)
  });
  try {
    const info = await phoneLink.start(applicationSettings.phoneCameraPort);
    syncPhoneServerStatus();
    return info;
  } catch (error) {
    ui.setStatus(`${t('phoneLinkError')}: ${message(error)}`, true);
    syncPhoneServerStatus();
    return undefined;
  }
}

/**
 * Starts tracking the phone's camera: at once when its video is already
 * flowing, otherwise when it arrives -- unless Settings asks to wait for the
 * pairing dialog's Start tracking button.
 */
async function startPhoneTracking(): Promise<void> {
  updateSettings({ cameraId: PHONE_LINK_CAMERA });
  const info = await startPhoneServer();
  if (!info || !phoneLink) return;
  if (phoneLink.stream) { phoneTrackingWanted = true; await openTracking(PHONE_LINK_CAMERA, phoneLink.stream); return; }
  if (applicationSettings.phoneCameraAutoStart) phoneTrackingWanted = true;
  showPhonePairing(info);
}

/** Opens the pairing dialog for a running server. */
function showPhonePairing(info: PhoneLinkInfo): void {
  if (!phoneLink) return;
  if (!phoneLinkDialog?.open) {
    phoneLinkDialog = showPhoneLinkDialog(t, info, {
      disconnect: () => { void stopPhoneLink().then(() => ui.setStatus(t('phoneLinkStopped'))); },
      closed: () => { phoneLinkDialog = undefined; },
      // Nothing is tracked on the home screen, so the button only shows in the editor.
      startTracking: applicationSettings.phoneCameraAutoStart || appView === 'home' ? undefined : () => {
        phoneTrackingWanted = true;
        if (phoneLink?.stream) void openTracking(PHONE_LINK_CAMERA, phoneLink.stream);
      }
    });
  }
  phoneLinkDialog.setState(phoneLink.stream ? 'receiving' : phoneLink.state === 'stopped' ? 'waiting' : phoneLink.state, phoneLink.device);
  if (!phoneLink.stream) ui.setStatus(t('phoneLinkWaiting'));
}

/** Settings → Phone camera actions. */
async function phoneCameraAction(action: 'pair' | 'new-code' | 'stop'): Promise<void> {
  if (action === 'stop') {
    await stopPhoneLink();
    ui.setStatus(t('phoneLinkStopped'));
    return;
  }
  if (action === 'new-code') {
    if (phoneLink?.state === 'connected' && !await askConfirm(t, t('phoneSettingsNewCodeConfirm'), t('phoneSettingsNewCode'))) return;
    // A fresh code needs a fresh server; whoever was linked has to pair again.
    const wanted = phoneTrackingWanted;
    const dialogOpen = Boolean(phoneLinkDialog?.open);
    await stopPhoneLink();
    const info = await startPhoneServer();
    phoneTrackingWanted = wanted;
    if (info && dialogOpen) showPhonePairing(info);
    return;
  }
  const info = await startPhoneServer();
  if (!info) return;
  // Pairing from Settings in the editor is choosing the phone as the camera.
  if (applicationSettings.phoneCameraAutoStart && appView !== 'home') phoneTrackingWanted = true;
  const trackingPhone = trackingActive && settings.cameraId === PHONE_LINK_CAMERA;
  if (phoneTrackingWanted && phoneLink?.stream && !trackingPhone) { await openTracking(PHONE_LINK_CAMERA, phoneLink.stream); return; }
  showPhonePairing(info);
}

/** Closes the phone link, and stops tracking if it was following the phone. */
async function stopPhoneLink(): Promise<void> {
  if (phoneTrackingWanted && trackingActive) { tracker.stop(); trackingActive = false; }
  phoneTrackingWanted = false;
  phoneLinkDialog?.close();
  const link = phoneLink;
  phoneLink = undefined;
  try { await link?.stop(); } catch { /* the backend link is already gone */ }
  syncPhoneServerStatus();
  // The light session may have been the one stopped above, or the phone's stream had the camera.
  syncPngHeadCamera();
}

async function refreshDevices(): Promise<void> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    // Without permission the browser lists devices with blank ids and labels.
    const inputs = devices.filter((device) => device.kind === 'videoinput' || device.kind === 'audioinput');
    ui.setMediaPermissionNeeded(!devices.some((device) => device.kind === 'audioinput') || inputs.some((device) => !device.deviceId || !device.label));
    // Any labelled input means access was allowed; no devices leaves nothing to allow.
    noteMediaAccess(inputs.length === 0 || inputs.some((device) => device.label));
    ui.setCameras(devices.filter((device) => device.kind === 'videoinput'), settings.cameraId);
    ui.setMicrophones(devices.filter((device) => device.kind === 'audioinput'), settings.microphoneId);
    void refreshCameraModes(settings.cameraId);
  } catch { ui.setStatus(t('deviceListError'), true); }
}

async function requestMediaPermissions(): Promise<void> {
  try {
    // Ask for each separately: a camera that is busy in another app must not
    // also cost the microphone permission.
    const failures: string[] = [];
    // The native engine holds the camera while it tracks; asking for it now would only fight over it.
    const requests: MediaStreamConstraints[] = trackingActive && tracker === nativeTracker ? [{ audio: true }] : [{ audio: true }, { video: true }];
    for (const constraints of requests) {
      try {
        const permissionStream = await navigator.mediaDevices.getUserMedia(constraints);
        permissionStream.getTracks().forEach((track) => track.stop());
      } catch (error) { failures.push(`${constraints.audio ? t('microphone') : t('camera')}: ${message(error)}`); }
    }
    // A camera busy in another app still counts: the permission itself went through.
    if (failures.length < requests.length) noteMediaAccess(true);
    await refreshDevices();
    if (settings.microphoneMouthEnabled && (microphoneFellBack || !audioMouthTracker.running)) await startMicrophone(settings.microphoneId, true);
    if (failures.length) ui.setStatus(`${t('mediaPermissionsError')}: ${failures.join(' · ')}`, true);
    else ui.setStatus(t('mediaPermissionsGranted'));
  } catch (error) {
    ui.setStatus(`${t('mediaPermissionsError')}: ${message(error)}`, true);
  }
}

function noteMediaAccess(granted: boolean): void {
  if (granted) mediaAccessGranted = true;
  ui.setMediaPermissionsGranted(mediaAccessGranted);
}

/** Picks up a permission granted in an earlier session before any device is opened. */
async function checkStoredMediaPermission(): Promise<void> {
  try {
    const states = await Promise.all((['camera', 'microphone'] as const).map((name) => navigator.permissions.query({ name: name as PermissionName })));
    if (states.some((state) => state.state === 'granted')) noteMediaAccess(true);
  } catch { /* the Permissions API does not know these names here */ }
}

async function refreshHardwareDevices(): Promise<void> {
  try { ui.setHardwareDevices(await invoke<HardwareDevice[]>('list_hardware_devices')); }
  catch { ui.setHardwareDevices([]); }
}

interface DevExtension { path: string; manifest: unknown; stamp: number; }

/**
 * Extension authors start the app with VTUBER_LITHING_DEV_EXTENSIONS=<project folder>
 * (debug builds) to load an unpacked extension from its folder; it is reloaded whenever
 * its build output changes. Entries left over from an earlier dev session are dropped.
 */
async function watchDevExtensions(): Promise<void> {
  const stamps = new Map<string, number>();
  const poll = async () => {
    let found: DevExtension[];
    try { found = await invoke<DevExtension[]>('dev_extensions'); } catch { found = []; }
    const ids = new Set<string>();
    let changed = false;
    for (const item of found) {
      let manifest: ExtensionManifest;
      try { manifest = parseExtensionManifest({ ...(item.manifest as object), installPath: item.path }); }
      catch (error) { ui.setStatus(`${item.path}: ${describeManifestError(error, t, item.path)}`, true); continue; }
      ids.add(manifest.id);
      if (stamps.get(manifest.id) === item.stamp) continue;
      const previous = loadExtensions().find((extension) => extension.id === manifest.id);
      saveExtension({ ...manifest, dev: true, enabled: previous?.dev ? previous.enabled : true, grants: previous?.grants });
      stamps.set(manifest.id, item.stamp);
      changed = true;
    }
    for (const stale of loadExtensions().filter((extension) => extension.dev && !ids.has(extension.id))) {
      deleteExtension(stale.id);
      changed = true;
    }
    if (changed) {
      ui.setExtensions(loadExtensions());
      await extensionRuntime.reload(loadExtensions(), applicationSettings.enableExtensions);
    }
    if (found.length > 0) window.setTimeout(() => void poll(), 1500);
  };
  await poll();
}

/**
 * Moves the data or the extensions folder. The files are moved while the app is closed (the
 * web view keeps its profile open), so this records the new place and restarts.
 */
async function changeStorageLocation(kind: 'data' | 'extensions', reset: boolean): Promise<void> {
  let path: string | null = null;
  if (!reset) {
    const picked = await open({ directory: true, multiple: false, title: t(kind === 'data' ? 'dataDirectory' : 'pluginsDirectory') });
    if (typeof picked !== 'string') return;
    path = picked;
  }
  let target: string;
  try {
    target = await invoke<string>('set_storage_location', { kind, path, apply: false });
  } catch {
    await showMessage(t, t('storagePickInvalid'));
    return;
  }
  if (!await askConfirm(t, t('storageMoveConfirm').replace('{path}', target), t('storageMoveButton'))) return;
  try {
    await invoke('set_storage_location', { kind, path, apply: true });
  } catch (error) {
    await showMessage(t, t('storageMoveFailed').replace('{error}', String(error)));
    return;
  }
  await invoke('restart_app');
}

async function refreshAppPaths(): Promise<void> {
  try {
    const paths = await invoke<AppPaths>('get_app_paths');
    ui.setAppPaths(paths);
    // On Android get_app_paths moves installed extensions to the public Documents
    // folder; point manifests saved with the old internal path at the new one.
    const root = paths.extensionsDir.replace(/[\/]$/, '');
    let moved = false;
    for (const extension of loadExtensions()) {
      if (!extension.installPath || extension.installPath.startsWith(root)) continue;
      saveExtension({ ...extension, installPath: `${root}/${extension.id}` });
      moved = true;
    }
    if (moved) ui.setExtensions(loadExtensions());
  } catch {}
}

/**
 * A PNGTuber is a profile like any other. saveProfile() dedupes on path, and the
 * rig's own id is in that path, so this both creates and updates.
 */
function persistPngTuberProfile(avatar: PngTuberAvatar): void {
  const path = pngTuberPath(avatar.configId);
  const existing = loadProfiles().find((profile) => profile.path === path);
  // A new rig starts with no OBS scene setup of its own, like a new 3D avatar (the previous avatar keeps its own).
  if (!existing && currentProfile?.path !== path) { settings = { ...settings, obsScenes: structuredClone(defaultSettings.obsScenes) }; saveSettings(settings); }
  currentProfile = saveProfile({
    id: existing?.id ?? crypto.randomUUID(),
    name: avatar.name,
    path,
    kind: 'png',
    preview: avatar.preview ?? existing?.preview,
    updatedAt: Date.now(),
    settings: structuredClone(settings)
  });
  ui.setProfiles(loadProfiles());
  ui.setSaveState('saved');
}

function createVTubeStudioMode(): VTubeStudioMode | undefined {
  if (!vtubeStudio) return undefined;
  return initVTubeStudioMode(root, {
    t,
    link: vtubeStudio,
    settings: () => settings,
    patch: (patch) => updateSettings(patch),
    port: () => applicationSettings.vtubeStudioPort,
    setPort: (port) => updateApplicationSettings({ vtubeStudioPort: port }),
    trackingRunning: () => trackingActive,
    startTracking: (cameraId) => void startTracking(cameraId),
    calibrate: () => calibrateTracking(),
    calibrateEyes: () => calibrateEyes(),
    calibrateGaze: () => void calibrateGaze(),
    setMicrophone: (id, enabled) => void startMicrophone(id, enabled),
    nativeAvailable: nativeReady,
    back: () => backToHome(),
    modelId: () => settings.vtubeStudioModelId,
    setModelId: (id) => updateSettings({ vtubeStudioModelId: id })
  });
}

/**
 * Home → Live2D → New: asks for a name (usually the Live2D model's) and makes a
 * VTube Studio profile of it, so each model keeps its own tracking settings.
 * It opens like any profile, which starts clean.
 */
async function createVTubeStudioProfile(): Promise<void> {
  if (!vtubeStudio) return;
  const count = loadProfiles().filter((profile) => profile.kind === 'vts').length;
  const name = await askText(t, t('vtsNameQuestion'), `${t('vtsNameDefault')} ${count + 1}`, t('vtsCreate'));
  if (!name) return;
  if (currentProfile) saveCurrentProfile(false);
  const id = crypto.randomUUID();
  saveProfile({
    id,
    name,
    path: `${VTUBE_STUDIO_PATH_PREFIX}${id}`,
    kind: 'vts',
    updatedAt: Date.now(),
    settings: { ...structuredClone(defaultSettings), ...machineSettings(settings), ...carriedCalibration(applicationSettings.activeCalibrationProfile, settings, defaultSettings) }
  });
  openProfile(id);
}

/**
 * A VTube Studio profile opened (start-up after openProfile): nothing is
 * loaded; the mode's screen connects to VTube Studio, and Back disconnects.
 */
function openVTubeStudioMode(): void {
  if (!vtubeStudio || !vtsMode || !currentProfile) {
    // A Live2D profile that came over from a PC (a restored backup or the like): a phone has
    // no VTube Studio to drive, so say so instead of leaving an empty editor open.
    if (currentProfile && isMobileDevice()) {
      backToHome();
      void showMessage(t, t('vtsProfilePcOnly'));
    }
    return;
  }
  ui.showEditor();
  appView = 'editor';
  vtsMode.open(currentProfile.name);
  vtubeStudio.configure(true, applicationSettings.vtubeStudioPort, applicationSettings.vtubeStudioToken);
}

function pngTuberDeps() {
  return {
    t,
    // Android's picker returns content:// URIs, so there the bytes go through
    // the IndexedDB store; on desktop the asset protocol serves the path.
    toUrl: async (path: string) => (await resolveAvatarUrl(path)) ?? await fileUrl(path),
    pickImage: async () => {
      if (isMobile()) return pickAvatarFile('image/png,image/webp,image/jpeg,image/gif');
      return pickUserFile('image', t('imageFile'), { onProgress: importProgress });
    },
    setStatus: (message: string, error?: boolean) => ui.setStatus(message, error),
    ensureMicrophone: () => { if (!settings.microphoneMouthEnabled) void startMicrophone(settings.microphoneId, true); },
    showStage: () => {
      // A tab a sprite has no use for (hidden by pngtuber.css) must not stay open behind the others.
      // Modules stays while Stream Integrations or OBS WebSocket is on (their rules react with the PNGTuber).
      const modulesKept = Boolean(document.querySelector('.integrations-panel, .obs-websocket-panel'));
      const hiddenTabs = `[data-sidebar-tab="expressions"], ${modulesKept ? '' : '[data-sidebar-tab="modules"], '}[data-sidebar-tab="debug"]`;
      if (document.querySelector(`[data-sidebar-tab].active:is(${hiddenTabs})`)) {
        document.querySelector<HTMLButtonElement>('[data-sidebar-tab="tracking"]')?.click();
      }
      // Coming from a VRM preview on the home screen: that preview must not stay up with the sprite.
      if (previewingProfile) { previewRequestId++; loader.cancelPendingLoad(); previewingProfile = undefined; previewTransform = undefined; ui.hideAvatarPreview(); }
      ui.showEditor();
      appView = 'editor';
    },
    onAvatarReady: (avatar: PngTuberAvatar) => { persistPngTuberProfile(avatar); warnKeyClashes(); obsWebSocket?.avatarChanged(); },
    setHeadTracking: (wanted: boolean) => void setPngHeadTracking(wanted),
    setHeadCamera: (cameraId: string) => void changePngHeadCamera(cameraId),
    // Vowel mouths (experimental): a second, finer analyser on the microphone already open.
    setVowelAnalysis: (wanted: boolean) => audioMouthTracker.setSpectrumWanted(wanted),
    readSpectrum: () => audioMouthTracker.readSpectrum()
  };
}

/** Settings → Imported files (desktop; Android keeps avatars in the web view's storage). */
function mountLibrary(): FileLibraryView | undefined {
  const host = root.querySelector<HTMLElement>('#file-library');
  if (!host || isMobileDevice() || isMobile()) return undefined;
  return mountFileLibrary(host, {
    t,
    copyImportedFiles: () => applicationSettings.copyImportedFiles,
    setCopyImportedFiles: (value) => updateApplicationSettings({ copyImportedFiles: value }),
    confirm: (text, button) => askConfirm(t, text, button, true),
    extraInUse: () => [currentProfile?.path, settings.virtualCameraBackgroundImage, ...(settings.accessories ?? []).map((accessory) => accessory.path), ...(settings.vrmAnimations ?? []).map((animation) => animation.path)]
  });
}

/** Tracking → Calibration profile (calibration-profiles.ts); stored with the app-wide settings. */
function mountCalibrationPanel(): CalibrationProfilesView | undefined {
  const host = root.querySelector<HTMLElement>('#calibration-profiles');
  if (!host) return undefined;
  return mountCalibrationProfiles(host, {
    t,
    profiles: () => applicationSettings.calibrationProfiles,
    activeId: () => applicationSettings.activeCalibrationProfile,
    store: (calibrationProfiles, activeCalibrationProfile) => updateApplicationSettings({ calibrationProfiles, activeCalibrationProfile }),
    settings: () => settings,
    apply: (patch) => {
      updateSettings(patch);
      ui.syncCalibrationControls(settings);
      ui.resetExpressionControls(settings);
    },
    askText: (text, initial, button) => askText(t, text, initial, button),
    confirm: (text, button, danger) => askConfirm(t, text, button, danger),
    status: (text, error) => ui.setStatus(text, error)
  });
}

/** Status line while a picked file is copied into the app library. */
function importProgress(percent: number, name: string): void {
  ui.setStatus(t('fileImporting').replace('{name}', name).replace('{percent}', String(percent)));
}

async function openExternal(url: string): Promise<void> {
  try { await openUrl(url); }
  catch (error) { ui.setStatus(`${t('openLinkError')}: ${message(error)}`, true); }
}

function updateSettings(patch: Partial<AppSettings>): void {
  // A hand calibration from before 1.2.0 does not say which mirror setting it was taken with: the one it was used with.
  if (patch.mirrorHandTracking !== undefined && patch.mirrorHandTracking !== settings.mirrorHandTracking && settings.handCalibration && settings.handCalibration.mirrored === undefined && patch.handCalibration === undefined) {
    patch = { ...patch, handCalibration: stampHandCalibrationMirror(settings.handCalibration, settings.mirrorHandTracking) };
  }
  const delegateChanged = patch.trackingDelegate !== undefined && patch.trackingDelegate !== settings.trackingDelegate;
  const engineChanged = patch.trackingEngine !== undefined && patch.trackingEngine !== settings.trackingEngine;
  settings = { ...settings, ...patch };
  saveSettings(settings);
  applySettings(patch);
  if (patch.avatarTransform) ui.resetAvatarControls(settings.avatarTransform);
  if (touchesCalibration(patch)) calibrationProfiles?.refresh();
  // A new engine starts over on the same camera; the phone camera always stays on the web tracker.
  if ((delegateChanged || (engineChanged && settings.cameraId !== PHONE_LINK_CAMERA)) && trackingActive) void startTracking(settings.cameraId);
  // Each engine lists its own modes; a restart above refreshes them once the camera is open.
  else if (engineChanged) void refreshCameraModes();
  if (patch.mouthOnlyMode !== undefined) {
    if (settings.mouthOnlyMode) {
      tracker.stop();
      trackingActive = false;
      // Mouth only asks for no camera: Follow the head waits until it is turned off.
      if (pngHeadCamera) { pngHeadCamera = false; webTracker.setCaptureOverride(undefined); applyPerformanceLevel(); }
      pngHeadResume = false;
      phoneTrackingWanted = false;
      if (!settings.microphoneMouthEnabled) void startMicrophone(settings.microphoneId, true);
      ui.setStatus(t('mouthOnlyActive'));
    } else {
      ui.setStatus(t('mouthOnlyDisabled'));
      if (pngHeadWanted) { pngHeadResume = true; syncPngHeadCamera(); }
    }
  }
  if (currentProfile) {
    currentProfile = { ...currentProfile, settings: structuredClone(settings), updatedAt: Date.now() };
    ui.setSaveState(applicationSettings.autoSave ? 'saving' : 'dirty');
    window.clearTimeout(profileSaveTimer);
    if (applicationSettings.autoSave) profileSaveTimer = window.setTimeout(() => saveCurrentProfile(false), 400);
  }
}

function applySettings(patch?: Partial<AppSettings>): void {
  if (!patch || patch.backgroundMode !== undefined || patch.chromaColor !== undefined) {
    applyBackground();
  }
  if (!patch || patch.quality !== undefined) avatarRenderer.setQuality(settings.quality);
  if (!patch || patch.vrchatOscEnabled !== undefined || patch.vrchatOscHost !== undefined || patch.vrchatOscPort !== undefined) vrchatOsc?.configure(settings.vrchatOscEnabled, settings.vrchatOscHost, settings.vrchatOscPort);
  // A mapping added or removed changes whether the "no face tracking" warning applies.
  if (vrchatOsc && (!patch || patch.vrchatExpressionMappings !== undefined)) ui.setVrchatOscStatus(vrchatOsc.current, vrchatOsc.lastError, vrchatOsc.avatarInfo, settings.vrchatExpressionMappings);
  if ((!patch || patch.quality !== undefined) && isMobile()) avatarRenderer.setPixelRatioCap(mobilePixelRatio(settings.quality));
  if (!patch || patch.cameraFraming !== undefined) avatarRenderer.setCameraFraming(settings.cameraFraming);
  if (!patch || patch.lighting !== undefined) {
    avatarRenderer.setLighting(settings.lighting);
    loader.setMaterialLighting(settings.lighting);
  }
  if (!patch || patch.avatarTransform !== undefined) loader.setTransform(settings.avatarTransform);
  if (!patch || patch.armRestAngle !== undefined) loader.setRestArmAngle(settings.armRestAngle);
  if (!patch || patch.lowLightMode !== undefined) tracker.setLowLightMode(settings.lowLightMode);
  if (!patch || patch.highLightMode !== undefined) tracker.setHighLightMode(settings.highLightMode);
  if (!patch || patch.backgroundMode !== undefined || patch.chromaColor !== undefined || patch.virtualCameraUseStreamBackground !== undefined || patch.virtualCameraBackgroundColor !== undefined || patch.virtualCameraBackgroundImage !== undefined || patch.virtualCameraResolution !== undefined || patch.virtualCameraFps !== undefined || patch.virtualCameraMirror !== undefined) virtualCamera?.updateOptions(virtualCameraOptions());
  if (!patch || patch.trackingDelegate !== undefined) tracker.setDelegate(settings.trackingDelegate);
  if (!patch || patch.faceTrackingFps !== undefined || patch.handTrackingFps !== undefined || patch.adaptivePerformance !== undefined) {
    if (patch?.adaptivePerformance !== undefined) governor.reset();
    applyPerformanceLevel();
  }
  if (!patch || patch.trackingStability !== undefined) tracker.setTrackingStability(settings.trackingStability);
  if (!patch || patch.motionPrediction !== undefined || patch.trackingStability !== undefined) {
    // The spring's time follows the stability setting: 30 ms at 0, 60 ms at 1 (52 ms at the default 0.72).
    controller.setMotionSmoothing(settings.motionPrediction ? 0.03 + 0.03 * settings.trackingStability : 0);
  }
  if (!patch || patch.detectionThread !== undefined) tracker.setDetectionThread(detectionThread());
  if (!patch || patch.detectionWorkerFallback !== undefined) tracker.setWorkerFallback(settings.detectionWorkerFallback);
  if (!patch || patch.handTrackingWorker !== undefined) tracker.setHandWorker(settings.handTrackingWorker);
  if (!patch || patch.handTrackingQuality !== undefined) {
    tracker.setHandQuality(settings.handTrackingQuality);
    // The camera size is chosen when it opens: reopen it if the quality wants another.
    if (patch && trackingActive && !pngHeadCamera && tracker.captureSizeDiffers(settings.handTrackingQuality)) void startTracking(settings.cameraId);
  }
  if (!patch || patch.handFingerSmoothing !== undefined) tracker.setFingerSmoothing(settings.handFingerSmoothing);
  if (!patch || patch.mirrorHandTracking !== undefined) tracker.setMirrorHandTracking(settings.mirrorHandTracking);
  if (!patch || patch.mirrorFaceTracking !== undefined) tracker.setMirrorFaceTracking(settings.mirrorFaceTracking);
  if (!patch || patch.glassesTrackingMode !== undefined) tracker.setGlassesTrackingMode(settings.glassesTrackingMode);
  if (!patch || patch.keepCameraFrameRate !== undefined) nativeTracker?.setKeepFrameRate(settings.keepCameraFrameRate);
  if (!patch || patch.fastHeadTurns !== undefined) {
    tracker.setFastHeadTurns(settings.fastHeadTurns);
    controller.setFastHeadTurns(settings.fastHeadTurns);
    // The native engine sends the landmarks this needs only from its next start.
    if (trackingActive && tracker === nativeTracker && nativeTracker.needsRestart) void startTracking(settings.cameraId);
  }
  if (!patch || patch.eyeOpenness !== undefined) tracker.setEyeOpenness(settings.eyeOpenness);
  if (!patch || patch.eyeCalibration !== undefined) tracker.setEyeCalibration(settings.eyeCalibration ?? undefined);
  if (!patch || patch.gazeCalibration !== undefined || patch.gazeAuto !== undefined) applyGazeCalibration();
  if (!patch || patch.alwaysOnTop !== undefined) void setAlwaysOnTop(streamMode && settings.alwaysOnTop);
}

function applyBackground(): void {
  const transparent = settings.backgroundMode === 'transparent' || (settings.backgroundMode === 'transparent-stream' && streamMode);
  const chroma = settings.backgroundMode === 'chroma';
  document.documentElement.classList.toggle('transparent-mode', transparent);
  document.documentElement.classList.toggle('chroma-mode', chroma);
  document.body.classList.toggle('transparent-mode', transparent);
  document.body.classList.toggle('chroma-mode', chroma);
  avatarRenderer.setBackground(transparent ? 'transparent' : 'chroma', settings.backgroundMode === 'transparent-stream' ? NEUTRAL_VIEWPORT_BACKGROUND : settings.chromaColor);
}

async function selectVirtualCameraBackground(): Promise<void> {
  const path = await pickUserFile('background', t('backgroundImageFile'), { onProgress: importProgress });
  if (path) updateSettings({ virtualCameraBackgroundImage: path });
}
function toggleStreamMode(enabled: boolean): void {
  streamMode = enabled;
  applyBackground();
  void setAlwaysOnTop(enabled && settings.alwaysOnTop);
  void setStreamMode(enabled, applicationSettings.streamResolution);
  ui.setStreamMode(enabled);
  setAppState({ streamMode: enabled });
  obsWebSocket?.streamModeChanged(enabled);
}

interface VirtualCameraDriverStatus {
  installed: boolean;
  registered32Bit: boolean;
  registered64Bit: boolean;
  installerAvailable: boolean;
  branded: boolean;
}

async function refreshVirtualCameraDriver(): Promise<VirtualCameraDriverStatus | undefined> {
  try {
    const status = await invoke<VirtualCameraDriverStatus>('virtual_camera_driver_status');
    ui.setVirtualCameraDriverState(status.installed, status.installerAvailable, false, status.branded);
    return status;
  } catch (error) {
    ui.setVirtualCameraDriverState(false, false);
    ui.setStatus(t('virtualCameraInstallError') + ': ' + message(error), true);
  }
}

async function installVirtualCamera(): Promise<void> {
  ui.setVirtualCameraDriverState(false, true, true);
  try {
    const status = await invoke<VirtualCameraDriverStatus>('install_virtual_camera_driver');
    ui.setVirtualCameraDriverState(status.installed, status.installerAvailable, false, status.branded);
    ui.setStatus(t('virtualCameraInstallSuccess'));
  } catch (error) {
    await refreshVirtualCameraDriver();
    ui.setStatus(t('virtualCameraInstallError') + ': ' + message(error), true);
  }
}
function virtualCameraOptions() {
  const sharedBackground = settings.virtualCameraUseStreamBackground;
  return {
    backgroundColor: sharedBackground
      ? settings.backgroundMode === 'chroma' ? settings.chromaColor : NEUTRAL_VIEWPORT_BACKGROUND
      : settings.virtualCameraBackgroundColor,
    backgroundImage: !sharedBackground && settings.virtualCameraBackgroundImage ? fileUrlSync(settings.virtualCameraBackgroundImage) : '',
    resolution: settings.virtualCameraResolution,
    fps: settings.virtualCameraFps,
    mirror: settings.virtualCameraMirror
  };
}

async function toggleVirtualCamera(enabled: boolean): Promise<void> {
  if (!virtualCamera) {
    ui.setVirtualCameraActive(false);
    ui.setStatus(t('virtualCameraModuleDisabled'), true);
    return;
  }
  try {
    if (enabled) {
      await virtualCamera.start(virtualCameraOptions());
      ui.setStatus(t('virtualCameraReady'));
    } else {
      await virtualCamera.stop();
      ui.setStatus(t('virtualCameraStopped'));
    }
    ui.setVirtualCameraActive(enabled);
  } catch (error) {
    void virtualCamera.stop();
    ui.setVirtualCameraActive(false);
    ui.setStatus(t('virtualCameraError') + ': ' + message(error), true);
  }
}

// The WebView's own menu (reload, inspect…) has no place in the app; text fields
// keep it for copy and paste.
document.addEventListener('contextmenu', (event) => {
  if (!(event.target as HTMLElement | null)?.closest('input, textarea, [contenteditable="true"]')) event.preventDefault();
});
// Release builds also drop the browser reload and DevTools shortcuts, which
// would throw away the live tracking session.
if (import.meta.env.PROD) {
  window.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    if (key === 'f5' || key === 'f12' || (ctrl && key === 'r') || (ctrl && event.shiftKey && ['i', 'j', 'c'].includes(key)) || (ctrl && ['u', 'p'].includes(key))) event.preventDefault();
  }, true);
}

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && streamMode) toggleStreamMode(false);
  const target = event.target as HTMLElement | null;
  if (target?.matches('input, select, textarea')) return;
  if (document.body.classList.contains('accessory-editing') && ['w', 'e', 'r', 'f', 'escape'].includes(event.key.toLowerCase())) return;
  const pressed = normalizeHotkey(event.key);
  // The VTube Studio screen has no avatar, scene or Stream mode: only calibrating applies there.
  if (vtsMode?.active) {
    if (pressed === normalizeHotkey(applicationSettings.calibrateHotkey)) calibrateTracking();
    return;
  }
  if (pressed === normalizeHotkey(applicationSettings.resetHotkey)) {
    resetAvatar();
    return;
  }
  if (pressed === normalizeHotkey(applicationSettings.centerHotkey)) {
    centerAvatarFace();
    return;
  }
  if (pressed === normalizeHotkey(applicationSettings.calibrateHotkey)) {
    calibrateTracking();
    return;
  }
  if (pressed === normalizeHotkey(applicationSettings.streamHotkey)) {
    toggleStreamMode(!streamMode);
    return;
  }
  if (applicationSettings.calibrationProfileHotkey && pressed === normalizeHotkey(applicationSettings.calibrationProfileHotkey)) {
    calibrationProfiles?.cycle();
    return;
  }
  if (pressed === normalizeHotkey(applicationSettings.toggleUiHotkey)) {
    document.body.classList.toggle('ui-hidden');
    return;
  }
  const assignment = Object.entries(settings.expressionHotkeys).find(([, key]) => key === pressed);
  if (assignment) {
    event.preventDefault();
    ui.triggerExpression(assignment[0]);
  }
});
window.addEventListener('beforeunload', () => {
  const state: ResumeState = { profileId: appView === 'editor' ? currentProfile?.id : undefined, tracking: trackingActive && !pngHeadCamera, cameraId: settings.cameraId, streamMode };
  try { sessionStorage.setItem(resumeKey, JSON.stringify(state)); } catch { /* storage unavailable: start fresh */ }
});
window.addEventListener('beforeunload', () => { vrchatOsc?.release(); void phoneLink?.stop(); tracker.stop(); audioMouthTracker.stop(); virtualCamera?.dispose(); streamIntegrations?.dispose(); obsWebSocket?.dispose(); void extensionRuntime.shutdown(); avatarRenderer.dispose(); });
// Closing the window waits (a few seconds at most) for every extension to clean
// up, so a plugin driving hardware can switch it off before the process ends.
if ('__TAURI_INTERNALS__' in window && !isMobileDevice()) {
  // Tells the dev window apart from the installed app or the streaming copy at a glance. A fixed
  // title rather than appending, since every reload in dev runs this again.
  if (import.meta.env.DEV) void getCurrentWindow().setTitle('Vtuber-Lithing [DEV]').catch(() => undefined);
  void getCurrentWindow().onCloseRequested(async () => { await extensionRuntime.shutdown(); }).catch(() => undefined);
}
// Android gives no close event: the activity is paused, stopped, and may be
// killed without warning. Extensions get the pause as app-suspend instead.
if (isMobileDevice()) {
  // "Use as PC camera" opens the camera in the WebView; a phone has one camera user at a
  // time, so native tracking (Camera2 in the app) closes it before the page asks.
  document.addEventListener(CAMERA_CLAIM_EVENT, (event) => {
    // Follow the head's light session (web tracker) lets go too; it comes back when the page closes (syncPngHeadCamera).
    if (pngHeadCamera && tracker === webTracker) { tracker.stop(); trackingActive = false; syncPngHeadCamera(); return; }
    if (tracker !== nativeTracker || !nativeTracker) return;
    const native = nativeTracker;
    trackingActive = false;
    (event as CustomEvent<CameraClaim>).detail.waitFor.push(native.release());
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void extensionRuntime.suspend();
    else extensionRuntime.resume();
  });
  window.addEventListener('pagehide', () => void extensionRuntime.shutdown());
}

function scheduleNextLoop(): void {
  const cameraFps = virtualCamera?.targetFps ?? 0;
  if (cameraFps > 60) {
    window.setTimeout(() => loop(performance.now()), Math.max(1, 1000 / cameraFps - 1));
  } else {
    requestAnimationFrame(loop);
  }
}

function loop(now: number): void {
  scheduleNextLoop();
  // While the phone streams its camera to the PC the avatar is not on screen;
  // skipping the frame saves the battery the link needs.
  if (document.hidden || appView === 'home' || isPhoneCameraActive()) return;
  displayTicks++;
  const frameDuration = renderFrameDuration();
  if (frameDuration > 0) {
    // Render on the refresh nearest each due time. Waiting for the full frame time rounded every
    // frame up to the next refresh: a 60 FPS cap gave 53 FPS on a 320 Hz display, and could halve.
    const refresh = 1000 / Math.max(24, displayFps);
    if (now < nextRenderAt - refresh * 0.5) return;
    if (now - nextRenderAt > frameDuration) nextRenderAt = now;
    nextRenderAt += frameDuration;
  }
  const workStart = performance.now();
  const profiling = frameProfiler.enabled;
  if (profiling) frameProfiler.begin();
  const delta = Math.min((now - lastRender || frameDuration || 1000 / 60) / 1000, 0.1);
  lastRender = now;
  // Follow the head's light session tracks the face also in mouth-only mode (its pose only).
  const update = settings.mouthOnlyMode && !pngHeadCamera ? undefined : tracker.update(settings.trackingFrameSkip);
  if (update) { trackingFrames++; if (!settings.motionPrediction) tracking = update; }
  updateAutoGaze(now);
  const trackerDebug = tracker.getDebugInfo();
  cameraAssistant.tick(now);
  // Detection run on this thread in this frame: not render work (see adaptPerformance).
  const detectionMs = settings.mouthOnlyMode ? 0 : trackerDebug.frameFaceMs + trackerDebug.frameHandMs;
  mainDetectionMs += detectionMs;
  // With motion prediction the head moves on between detections, at this frame's time.
  if (settings.motionPrediction && trackingActive && (!settings.mouthOnlyMode || pngHeadCamera)) tracking = tracker.predict(now);
  // One pair of eyes for everything that reads them; frames without a new reading keep the last ones.
  if (settings.blinkTogether && trackingActive && (update || settings.motionPrediction)) tracking = eyeLink.apply(tracking, settings.mirrorFaceTracking, now);
  if (trackingActive) tracking = steadyGaze(tracking, now);
  if (profiling) {
    frameProfiler.end('tracker');
    frameProfiler.add('tracker', -detectionMs);
    frameProfiler.add('face', trackerDebug.frameFaceMs);
    frameProfiler.add('hands', trackerDebug.frameHandMs);
  }
  // Read once per frame and share it: update() advances its own smoothing, so a
  // second call in the same frame would step the envelope twice.
  const micLevel = settings.microphoneMouthEnabled ? audioMouthTracker.update(settings.microphoneSensitivity, delta) : 0;
  if (vtsMode?.active && vtubeStudio) {
    const shapes = trackingActive ? trackedShapes() : NO_BLENDSHAPES;
    vtubeStudio.send(tracking, shapes, hasEntries(shapes), now, micLevel, settings.eyeSensitivity);
    vtsMode.update(now);
  }
  const handsActive = settings.handTracking && !settings.mouthOnlyMode;
  const hands = tracker.getHands();
  announceHandGestures(handsActive ? hands : NO_HANDS);
  // The arms and held props get the calibrated wrists; the gestures, the debug view and the
  // hand calibration itself read the tracker's own. Uncalibrated, these are the same array.
  const armHands = handCalibrator.apply(hands, settings.handCalibration, settings.mirrorHandTracking);
  if (loader.vrm) {
    if (previewingProfile && previewTransform && !isMobile()) {
      previewAngle = (previewAngle + delta * 22) % 360;
      loader.setTransform({ ...previewTransform, rotationY: previewAngle });
      loader.update(delta, true);
    } else {
      // The camera mouth mapping governs the camera only; the microphone has its own switch
      // and the mapper combines the two (see ExpressionMapper.update).
      const poseTracking = settings.mouthOnlyMode ? neutralTracking : settings.invertHeadTurn ? invertTurn(tracking) : tracking;
      expressionInput.mapping = settings.expressionMapping;
      expressionInput.blendshapes = trackingActive && !settings.mouthOnlyMode ? tongueLipGuard.apply(trackedShapes(), settings.perfectSync.tongue.lipDamping, delta) : NO_BLENDSHAPES;
      expressionInput.microphone = settings.microphoneMouthEnabled ? micLevel : 0;
      const faceSeen = hasEntries(expressionInput.blendshapes);
      const driveMode = settings.perfectSync.mode;
      // Only with a face: without one the presets take over again (the microphone mouth, idle).
      if (driveMode !== 'expressions' && faceSeen) suppressedSignals(driveMode, perfectSync.detection.groups, suppressedMapping);
      else suppressedMapping.clear();
      tracker.setTongueTracking(tongueWanted(), settings.perfectSync.tongue);
      tracker.setCheekTuning(settings.perfectSync.cheeks);
      controller.updateGestureExpressions(settings.expressionGestures, handsActive ? hands : NO_HANDS, delta);
      // Hands the bones the last frame's animation posed back to tracking.
      vrmAnimations.beginFrame();
      controller.apply(loader.vrm, poseTracking, settings.headSensitivity, settings.bodyMovementRange, settings.mouthSensitivity, settings.mouthThreshold, settings.mouthMax, settings.mouthSmoothing, settings.eyeSensitivity, expressionInput, delta, trackingActive || settings.mouthOnlyMode ? undefined : mouseLook, settings.idleAnimation && !settings.mouthOnlyMode);
      if (profiling) { frameProfiler.end('apply'); frameProfiler.add('apply', -controller.mappingMs); frameProfiler.add('mapping', controller.mappingMs); }
      // Turning hand tracking off left the arms where the last hand was. Keep easing them (and
      // the fingers) back to rest with no hands for a moment after hands go off.
      if (handsActive) handsReleaseUntil = now + 1500;
      if (handsActive || now < handsReleaseUntil) controller.applyHands(loader.vrm, handsActive ? armHands : NO_HANDS, settings.armRestAngle, settings.handArmSensitivity, settings.handDepthSensitivity, settings.handMovementRange, fingerOptions(), delta);
      if (profiling) frameProfiler.end('arms');
      // After the hands: a held prop poses the arm and fingers over them.
      if (!settings.mouthOnlyMode) handProps?.update(handsActive ? armHands : NO_HANDS, handsActive, settings.armRestAngle, delta);
      if (profiling) frameProfiler.end('props');
      // A playing .vrma clip blends over the tracked body; the face stays tracked.
      vrmAnimations.update(delta);
      loader.update(delta, settings.springBones && !settings.mouthOnlyMode, settings.adaptivePerformance ? governor.current.springRate : 0);
      if (profiling) frameProfiler.end('vrm');
      // After vrm.update(): the expression manager has reset and applied its morphs; the shape keys go on top.
      if (driveMode !== 'expressions' && perfectSync.detection.shapes.length) {
        const smoothed = controller.smoothedTracking;
        faceSourceExtras.blinkLeft = smoothed.blinkLeft;
        faceSourceExtras.blinkRight = smoothed.blinkRight;
        faceSourceExtras.microphone = expressionInput.microphone;
        faceSourceExtras.difficulty = (settings.lowLightMode ? 1 : 0) + (settings.glassesTrackingMode ? 1 : 0);
        perfectSync.update(expressionInput.blendshapes, settings.expressionMapping.neutral, faceSourceExtras, settings.perfectSync, faceSeen && !controller.trackingPaused, delta);
        perfectSync.write();
      } else if (perfectSync.writing) perfectSync.release();
      if (profiling) frameProfiler.end('perfectSync');
    }
  }
  if (vrchatOsc && settings.vrchatOscEnabled) {
    // The VRM path already ran the tongue lip guard this frame (running it twice would step its smoothing twice).
    const oscShapes = loader.vrm && !(previewingProfile && previewTransform && !isMobile()) ? expressionInput.blendshapes : trackingActive && !settings.mouthOnlyMode ? trackedShapes() : NO_BLENDSHAPES;
    vrchatOsc.send(oscShapes, settings.expressionMapping.neutral, tracking, hasEntries(oscShapes), now, micLevel, settings.eyeSensitivity);
    // Expressions to the worn avatar's own parameters (experimental); nothing goes out without a mapping,
    // and the worn avatar is only asked for while some avatar has mappings or their panel is open.
    const vrchatAvatar = vrchatOsc.avatarParameters;
    const watchVrchatAvatar = hasEntries(settings.vrchatExpressionMappings) || ui.vrchatMappingPanelOpen();
    vrchatOsc.sendExpressions(vrchatAvatar ? settings.vrchatExpressionMappings[vrchatAvatar.id] ?? NO_VRCHAT_BINDINGS : NO_VRCHAT_BINDINGS, vrchatExpressionLevel, now, watchVrchatAvatar);
  }
  // The head pose only while a camera tracks it (in the 3D avatar's convention, Invert head turn included).
  const headTracked = trackingActive && Boolean(pngTuber?.active) && (!settings.mouthOnlyMode || pngHeadCamera);
  pngTuber?.update(delta, micLevel, tracking, headTracked ? (settings.invertHeadTurn ? invertTurn(tracking) : tracking) : undefined);
  ui.setMicLevel(micLevel, audioMouthTracker.signal, audioMouthTracker.gate, audioMouthTracker.running);
  if (!settings.mouthOnlyMode) avatarCollisions?.update(delta);
  accessoryStudio?.update();
  if (now - lastMappingMeter > 100) {
    lastMappingMeter = now;
    ui.setMappingLevels(controller.mapper.signals, controller.mapper.outputs);
    if (perfectSync.detection.shapes.length) ui.setDirectDriveLevels(perfectSync.levels, perfectSync.outputs);
  }
  if (profiling) frameProfiler.end('props');
  if (!pngTuber?.active && !vtsMode?.active) avatarRenderer.render();
  virtualCamera?.render(now);
  if (profiling) { frameProfiler.end('render'); frameProfiler.commit(workStart); }
  frameWork[frameWorkCount++ & 511] = performance.now() - workStart - detectionMs;
  if (trackingDebug?.active) trackingDebug.update(now);
  renderFrames++;
  if (now - metricStart > 1000) {
    const seconds = (now - metricStart) / 1000;
    displayFps = displayTicks / seconds;
    displayTicks = 0;
    lastRenderFps = renderFrames;
    ui.setMetrics(renderFrames, trackingFrames, tracker.getHands().length);
    adaptPerformance(renderFrames / seconds);
    renderFrames = 0;
    trackingFrames = 0;
    metricStart = now;
  }
}

/** Milliseconds between rendered frames under the render cap, the automatic level's cap and an output's needs (0: every display refresh). */
function renderFrameDuration(): number {
  const configured = settings.mouthOnlyMode ? Math.min(settings.renderFpsLimit || 15, 15) : settings.renderFpsLimit;
  const outputFps = virtualCamera?.targetFps ?? 0;
  const governorCap = settings.adaptivePerformance ? governor.current.fpsCap : 0;
  const capped = governorCap > 0 ? (configured > 0 ? Math.min(configured, governorCap) : governorCap) : configured;
  // A virtual camera output still gets the frames it sends.
  const limit = outputFps > 0 ? Math.max(capped, outputFps) : capped;
  return limit > 0 ? 1000 / limit : 0;
}

/** Once a second: lets the automatic performance level (Adaptive performance) step down or up. */
function adaptPerformance(renderFps: number): void {
  if (!settings.adaptivePerformance) {
    if (governor.renderStep || governor.detectionStep) { governor.reset(); applyPerformanceLevel(); }
    return;
  }
  const count = Math.min(frameWorkCount, frameWork.length);
  frameWorkCount = 0;
  const detectionShare = mainDetectionMs / 1000;
  mainDetectionMs = 0;
  if (!count || appView !== 'editor') return;
  const work = frameWork.subarray(0, count).sort();
  const duration = renderFrameDuration();
  const targetFps = Math.min(displayFps, duration > 0 ? 1000 / duration : displayFps);
  const configured = settings.renderFpsLimit > 0 ? Math.min(settings.renderFpsLimit, displayFps) : displayFps;
  const debug = tracker.getDebugInfo();
  const level = governor.current;
  // Detection cannot run more often than the tracker is called (frame skip).
  const reachable = renderFps / (settings.trackingFrameSkip + 1);
  const changed = governor.sample({
    renderFps, targetFps, fullTargetFps: configured,
    frameWorkP95: work[Math.min(count - 1, Math.floor(count * 0.95))],
    // Follow the head's light session runs at its own fixed low rate: nothing for the governor to judge.
    faceFps: debug.faceFps, faceWanted: trackingActive && !settings.mouthOnlyMode && !pngHeadCamera ? Math.min(reachable, settings.faceTrackingFps * level.faceRate) : 0,
    handFps: debug.handFps, handWanted: trackingActive && settings.handTracking && !settings.mouthOnlyMode ? Math.min(reachable, settings.handTrackingFps * level.handRate) : 0,
    cameraFps: debug.cameraFps || 30,
    detectionBusy: (debug.faceMs * debug.faceFps + (settings.handTracking ? debug.handMs * debug.handFps : 0)) / 1000,
    mainThreadDetection: detectionShare
  });
  if (changed) applyPerformanceLevel();
}

/** Applies the automatic level's render size and detection rates (level 0 when Adaptive performance is off). */
function applyPerformanceLevel(): void {
  const level = settings.adaptivePerformance ? governor.current : undefined;
  avatarRenderer.setRenderScale(level?.renderScale ?? 1);
  tracker.setFaceTrackingFps(pngHeadCamera ? PNG_HEAD_FACE_FPS : settings.faceTrackingFps * (level?.faceRate ?? 1));
  tracker.setHandTrackingFps(settings.handTrackingFps * (level?.handRate ?? 1));
}

/**
 * Where detection runs. 'auto': on the worker on a desktop (no render hitch at each detection, face and hands
 * still applied together); on the main thread on a phone, whose WebView's GPU delegate is not
 * known to work off the main thread.
 */
function detectionThread(): DetectionThread {
  // Phones have no control for it (mobile-shell.ts hides it), so a value imported from a PC is ignored.
  if (isMobileDevice()) return 'main';
  if (settings.detectionThread !== 'auto') return settings.detectionThread;
  return 'worker';
}

function hasEntries(record: Readonly<Record<string, unknown>>): boolean {
  for (const _ in record) return true;
  return false;
}

/** Whether anything uses the tongue: a tongue mapping rule with a target, or tongue shapes Perfect Sync drives. */
function tongueWanted(): boolean {
  if (tongueCapture || settings.mouthOnlyMode) return Boolean(tongueCapture);
  // VRChat face-tracking avatars usually have a tongue (TongueOut).
  if (vrchatOsc && settings.vrchatOscEnabled) return true;
  const mode = settings.perfectSync.mode;
  if (mode !== 'expressions' && drivesGroup(mode, 'tongue') && perfectSync.detection.groups.has('tongue')) return true;
  const rules = settings.expressionMapping.rules;
  for (let index = 0; index < TONGUE_SIGNALS.length; index++) {
    const rule = rules[TONGUE_SIGNALS[index]];
    if (rule.enabled && rule.target) return true;
  }
  return false;
}

/** Averages the tongue detector over about two seconds with the tongue in (or out) and saves it as that end of its range. */
function captureTongueLevel(kind: 'in' | 'out'): void {
  if (!trackingActive || !loader.vrm) { ui.setStatus(t('mappingNeedsTracking'), true); return; }
  if (tongueCapture || cheekCapture) return;
  // The native engine runs its tongue detector in Rust: it captures there (plugin command capture_level).
  if (tracker === nativeTracker && !nativeTracker.canCaptureLevels) { ui.setStatus(t('nativeTrackingTongueCapture'), true); return; }
  tongueCapture = kind;
  tracker.setTongueTracking(true, settings.perfectSync.tongue);
  ui.setTongueCapturing(kind);
  const run = calibrationRun;
  void captureCountdown(run).then(() => { if (run !== calibrationRun) return undefined; ui.setStatus(t('tongueCapturing')); return tracker.captureLevel('tongue', 30); }).then((level) => {
    // Back was pressed meanwhile: the result belongs to the screen that was left.
    if (run !== calibrationRun) return;
    tongueCapture = undefined;
    ui.setTongueCapturing(undefined);
    if (level === undefined) { ui.setStatus(t('tongueCaptureFailed'), true); return; }
    const tongue = { ...settings.perfectSync.tongue };
    const rounded = Math.round(level * 1000) / 1000;
    if (kind === 'in') {
      tongue.inLevel = rounded;
      tongue.outLevel = Math.max(tongue.outLevel, rounded + 0.05);
    } else {
      // Most of the way to the captured level counts as fully out.
      tongue.outLevel = Math.max(tongue.inLevel + 0.05, Math.round((tongue.inLevel + (level - tongue.inLevel) * 0.8) * 1000) / 1000);
    }
    updateSettings({ perfectSync: { ...settings.perfectSync, tongue } });
    ui.resetExpressionControls(settings);
    ui.setStatus(t('tongueCaptured'));
  });
}

/**
 * Three seconds to get into the pose after pressing the button (hand off the mouse, cheeks
 * puffed, tongue out) before a calibration capture averages it.
 */
async function captureCountdown(run: number): Promise<void> {
  for (let left = 3; left > 0; left--) {
    if (run !== calibrationRun) return;
    ui.setStatus(`${t('captureGetReady')} ${left}`);
    await new Promise((resolve) => window.setTimeout(resolve, 800));
  }
}

/** Averages the cheek width over about a second with the cheeks relaxed (or puffed) and saves it as that end of the range. */
function captureCheekLevel(kind: 'relaxed' | 'puffed'): void {
  if (!trackingActive || !loader.vrm) { ui.setStatus(t('mappingNeedsTracking'), true); return; }
  if (tongueCapture || cheekCapture) return;
  if (tracker === nativeTracker && !nativeTracker.canCaptureLevels) { ui.setStatus(t('cheekNativeCapture'), true); return; }
  // The puff is measured against the rest: that comes first.
  if (kind === 'puffed' && !settings.perfectSync.cheeks.relaxedLevel) { ui.setStatus(t('cheekCalibrationHint'), true); return; }
  cheekCapture = kind;
  ui.setCheekCapturing(kind);
  const run = calibrationRun;
  void captureCountdown(run).then(() => { if (run !== calibrationRun) return undefined; ui.setStatus(t('cheekCapturing')); return tracker.captureLevel('cheeks', 24); }).then((level) => {
    if (run !== calibrationRun) return;
    cheekCapture = undefined;
    ui.setCheekCapturing(undefined);
    if (level === undefined) { ui.setStatus(t('cheekCaptureFailed'), true); return; }
    const cheeks = { ...settings.perfectSync.cheeks };
    const rounded = Math.round(level * 10000) / 10000;
    if (kind === 'relaxed') {
      cheeks.relaxedLevel = rounded;
      // A puff captured before is kept while it is still wider than the new rest.
      if (cheeks.puffedLevel <= rounded) cheeks.puffedLevel = 0;
    } else {
      // Most of the way to the captured puff counts as fully puffed.
      cheeks.puffedLevel = rounded > cheeks.relaxedLevel ? Math.round((cheeks.relaxedLevel + (level - cheeks.relaxedLevel) * 0.85) * 10000) / 10000 : 0;
    }
    updateSettings({ perfectSync: { ...settings.perfectSync, cheeks } });
    ui.resetExpressionControls(settings);
    // A puff the camera barely sees (dim light) leaves a range that noise alone crosses: say so.
    const widened = kind === 'puffed' && cheeks.relaxedLevel > 0 ? (level - cheeks.relaxedLevel) / cheeks.relaxedLevel : 1;
    if (widened < 0.03) ui.setStatus(t('cheekCaptureWeak').replace('{percent}', (Math.max(0, widened) * 100).toFixed(1)), true);
    else ui.setStatus(t('cheekCaptured'));
  });
}

/**
 * Shows the gesture each hand holds next to the hand count and tells
 * extensions (`hand-gesture`), only when one changes.
 */
function announceHandGestures(hands: readonly HandPose[]): void {
  let changed = false;
  for (const side of HAND_SIDES) {
    let hand: HandPose | undefined;
    for (const candidate of hands) if (candidate.handedness === side) hand = candidate;
    const gesture = hand?.gesture ?? 'none';
    if (announcedGestures[side] === gesture) continue;
    announcedGestures[side] = gesture;
    changed = true;
    emitHostEvent('hand-gesture', { hand: side, gesture, confidence: Math.round((hand?.gestureConfidence ?? 0) * 100) / 100 });
  }
  // The avatar's right hand is on the viewer's left.
  if (changed) ui.setHandGestures(announcedGestures.right, announcedGestures.left);
}

/** Opens or closes the Debug tab's live view, which costs nothing while closed. */
async function setDebugPanel(visible: boolean): Promise<void> {
  // Settings → Privacy → Show debugging tools off: the view stays closed whatever asks for it.
  debugPanelWanted = visible && applicationSettings.showDebugTools;
  if (!debugPanelWanted) { trackingDebug?.setOpen(false); frameProfiler.enabled = false; return; }
  if (!trackingDebug) {
    const panel = document.querySelector<HTMLElement>('#tracking-debug');
    const stage = document.querySelector<HTMLElement>('.stage');
    if (!panel || !stage) return;
    const { TrackingDebugView } = await import('./app/tracking-debug');
    trackingDebug ??= new TrackingDebugView(panel, stage, {
      tracker: () => tracker,
      tracking: () => tracking,
      renderFps: () => lastRenderFps,
      displayFps: () => displayFps,
      profiler: frameProfiler,
      performanceLevel: () => settings.adaptivePerformance ? { render: governor.renderStep, renderMax: governor.renderSteps, detection: governor.detectionStep, detectionMax: governor.detectionSteps, level: governor.current } : undefined,
      wantedFaceFps: () => settings.faceTrackingFps,
      handsEnabled: () => settings.handTracking && !settings.mouthOnlyMode,
      perfectSync: () => perfectSync,
      driveMode: () => settings.perfectSync.mode,
      saveDiagnostic: (fileName, contents) => void saveDiagnostic(fileName, contents),
      diagnosticContext: () => ({
        engine: settings.trackingEngine, glasses: settings.glassesTrackingMode, lowLight: settings.lowLightMode, highLight: settings.highLightMode,
        mirrorFace: settings.mirrorFaceTracking, eyeOpenness: settings.eyeOpenness, eyeCalibrated: Boolean(settings.eyeCalibration),
        gazeAuto: settings.gazeAuto, gazeCalibrated: Boolean(settings.gazeCalibration), eyeSensitivity: settings.eyeSensitivity,
        faceFps: settings.faceTrackingFps, vts: Boolean(vtsMode?.active)
      })
    }, t);
  }
  trackingDebug.setOpen(debugPanelWanted);
  frameProfiler.enabled = debugPanelWanted;
  if (debugPanelWanted) frameProfiler.reset();
}

function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }

/** True for a text field or other editable element, where X/Y/Z are typed, not axis locks. */
function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
    || (target instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button', 'color'].includes(target.type)));
}

function installMouseControls(target: HTMLElement): void {
  target.style.touchAction = 'none';
  let dragMode: 'move' | 'rotate' | undefined;
  let rotateRoll = false;
  // Blender-style axis lock: holding X, Y or Z while moving or rotating changes that axis only
  // (see dragTransformPatch). The normal drag is unchanged.
  let heldAxis: RotationAxis | undefined;
  let dragAxis: RotationAxis | undefined;
  const axisBadge = document.createElement('div');
  axisBadge.className = 'axis-lock-badge';
  axisBadge.hidden = true;
  document.body.append(axisBadge);
  let dragStart = { x: 0, y: 0 };
  let startTransform: AvatarTransform = settings.avatarTransform;
  let pendingTransform: AvatarTransform | undefined;

  const previewTransformPatch = (patch: Partial<AvatarTransform>) => {
    pendingTransform = { ...(pendingTransform ?? startTransform), ...patch };
    loader.setTransform(pendingTransform);
    ui.resetAvatarControls(pendingTransform);
  };

  const finishDrag = (pointerId?: number) => {
    const transform = pendingTransform;
    dragMode = undefined;
    rotateRoll = false;
    dragAxis = undefined;
    axisBadge.hidden = true;
    pendingTransform = undefined;
    target.style.cursor = 'default';
    if (pointerId !== undefined && target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
    if (transform) updateSettings({ avatarTransform: transform });
  };

  target.addEventListener('contextmenu', (event) => event.preventDefault());
  target.addEventListener('pointerdown', (event) => {
    if (sceneEditorOpen()) return;
    if (event.button !== 0 && event.button !== 2) return;
    dragMode = event.button === 2 || event.altKey ? 'rotate' : 'move';
    rotateRoll = dragMode === 'rotate' && event.shiftKey;
    dragStart = { x: event.clientX, y: event.clientY };
    startTransform = { ...settings.avatarTransform };
    pendingTransform = { ...startTransform };
    target.setPointerCapture(event.pointerId);
    target.style.cursor = dragMode === 'rotate' ? 'grabbing' : 'move';
  });
  target.addEventListener('pointermove', (event) => {
    if (sceneEditorOpen()) { mouseLook = undefined; return; }
    const bounds = target.getBoundingClientRect();
    const normalizedX = bounds.width > 0 ? ((event.clientX - bounds.left) / bounds.width) * 2 - 1 : 0;
    const normalizedY = bounds.height > 0 ? (((event.clientY - bounds.top) / bounds.height) * 2 - 1) * -1 : 0;
    if (!dragMode) {
      mouseLook = { x: normalizedX, y: normalizedY };
      return;
    }
    const axis = settings.experimentalAxisLock ? heldAxis : undefined;
    if (axis !== dragAxis) {
      // The lock changed mid-drag: continue from where the avatar is now, without a jump.
      dragAxis = axis;
      dragStart = { x: event.clientX, y: event.clientY };
      startTransform = { ...(pendingTransform ?? startTransform) };
    }
    axisBadge.hidden = !axis;
    if (axis) {
      axisBadge.textContent = axis.toUpperCase();
      axisBadge.dataset.axis = axis;
      axisBadge.style.left = `${event.clientX + 16}px`;
      axisBadge.style.top = `${event.clientY + 16}px`;
    }
    previewTransformPatch(dragTransformPatch(dragMode, axis, rotateRoll, startTransform, event.clientX - dragStart.x, event.clientY - dragStart.y));
  });
  const axisKey = axisForKey;
  window.addEventListener('keydown', (event) => {
    // Axis lock off (the default): nothing to look at.
    if (!settings.experimentalAxisLock) return;
    const axis = axisKey(event);
    if (!axis || isEditableTarget(event.target)) return;
    heldAxis = axis;
    // During a drag (move or rotate) X/Y/Z only lock the axis: an expression, outfit, OBS or prop key on the same
    // letter must not fire too (capture phase, ahead of those listeners).
    if (dragMode) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  window.addEventListener('keyup', (event) => { if (heldAxis && axisKey(event) === heldAxis) heldAxis = undefined; });
  window.addEventListener('blur', () => { heldAxis = undefined; });
  target.addEventListener('pointerup', (event) => finishDrag(event.pointerId));
  target.addEventListener('pointercancel', (event) => finishDrag(event.pointerId));
  target.addEventListener('lostpointercapture', () => { if (dragMode) finishDrag(); });
  target.addEventListener('pointerleave', () => {
    mouseLook = undefined;
    if (!dragMode) target.style.cursor = 'default';
  });
  target.addEventListener('wheel', (event) => {
    if (sceneEditorOpen()) return;
    event.preventDefault();
    const nextScale = clamp(settings.avatarTransform.scale * (1 - event.deltaY * 0.001), 0.1, 6);
    patchAvatarTransform({ scale: nextScale });
  }, { passive: false });
}

function createExpressionStudio(): ExpressionStudio {
  return new ExpressionStudio({
    renderer: avatarRenderer,
    loader,
    controller,
    t,
    definitions: () => settings.customExpressions,
    onChange: (change) => applyExpressionStudioChange(change),
    setStatus: (message, error) => ui.setStatus(message, error)
  });
}

/**
 * Saves the studio's expressions, registers them on the avatar and carries
 * key bindings, gestures, active toggles and mapping targets over a rename.
 */
function applyExpressionStudioChange(change: ExpressionStudioChange): void {
  const patch: Partial<AppSettings> = { customExpressions: change.definitions };
  const rename = (name: string) => change.renamed && name === change.renamed.from ? change.renamed.to : name;
  if (change.renamed || change.deleted) {
    const keep = (name: string) => name !== change.deleted;
    const remap = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([name]) => keep(name)).map(([name, value]) => [rename(name), value]));
    patch.expressionHotkeys = remap(settings.expressionHotkeys);
    patch.expressionGestures = remap(settings.expressionGestures);
    patch.activeExpressions = settings.activeExpressions.filter(keep).map(rename);
    const mapping = structuredClone(settings.expressionMapping);
    for (const rule of Object.values(mapping.rules)) rule.target = keep(rule.target) ? rename(rule.target) : '';
    patch.expressionMapping = mapping;
    for (const name of settings.activeExpressions) if (!keep(name) || rename(name) !== name) controller.setExpression(name, false);
  }
  updateSettings(patch);
  if (loader.vrm) applyCustomExpressions(loader.vrm, settings.customExpressions);
  controller.restoreExpressions(settings.activeExpressions);
  ui.resetExpressionControls(settings);
  ui.setAvatarExpressions(loader.getExpressions());
}

function captureNeutralFace(): void {
  if (!trackingActive || !loader.vrm) { ui.setStatus(t('mappingNeedsTracking'), true); return; }
  if (controller.mapper.capturing) return;
  ui.setNeutralCapturing(true);
  ui.setStatus(t('mappingNeutralCapturing'));
  controller.mapper.captureNeutral(45, (neutral) => {
    ui.setNeutralCapturing(false);
    if (!Object.keys(neutral).length) { ui.setStatus(t('mappingNeutralFailed'), true); return; }
    updateSettings({ expressionMapping: { ...settings.expressionMapping, neutral } });
    ui.resetExpressionControls(settings);
    ui.setStatus(t('mappingNeutralSaved'));
  });
}

/** The Accessory Studio or Expression Studio owns the pointer while open. */
function sceneEditorOpen(): boolean {
  return document.body.classList.contains('accessory-editing') || document.body.classList.contains('expression-studio-open') || document.body.classList.contains('props-studio-open');
}

function patchAvatarTransform(patch: Partial<AvatarTransform>): void {
  updateSettings({ avatarTransform: { ...settings.avatarTransform, ...patch } });
}

function resetAvatar(): void {
  const framing = { ...defaultSettings.cameraFraming };
  tracking = { ...neutralTracking };
  mouseLook = undefined;
  tracker.calibrate();
  controller.reset();
  loader.setTransform({ ...defaultSettings.avatarTransform });
  loader.resetPose();
  const resetTransform = loader.getCenteredTransform(framing.height);
  updateSettings({ avatarTransform: resetTransform, cameraFraming: framing });
  loader.settleSpringBones();
  ui.clearExpressions();
  ui.resetAvatarControls(resetTransform);
  ui.resetCameraControls(framing);
  ui.setStatus(t('positionResetStatus'));
}

/**
 * Center: undoes an accidental right-drag turn or left-drag move — turn back to the default,
 * face in the middle — keeping the zoom (scale) and the camera framing, and without what
 * Initial pose also does (recalibrating tracking, clearing expressions, resetting the pose).
 */
function centerAvatarFace(): void {
  if (!loader.vrm) { ui.setStatus(t('loadBeforeCenter'), true); return; }
  const { rotationX, rotationY, rotationZ, positionZ } = defaultSettings.avatarTransform;
  loader.setTransform({ ...settings.avatarTransform, rotationX, rotationY, rotationZ, positionZ });
  loader.vrm.scene.updateMatrixWorld(true);
  const centered = loader.getCenteredTransform(settings.cameraFraming.height);
  updateSettings({ avatarTransform: centered });
  loader.settleSpringBones();
  ui.resetAvatarControls(centered);
  ui.setStatus(t('faceCentered'));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Bumped when the tracking screen is left (cancelCalibrations): a capture
 * still in flight compares its run with this and drops its result.
 */
let calibrationRun = 0;
let gazeWizardAbort: AbortController | undefined;
let handWizardAbort: AbortController | undefined;

/** Stops every calibration still running, so none outlives the tracking screen. */
function cancelCalibrations(): void {
  calibrationRun++;
  // Do not leave the status line on "hold still" or a capture countdown.
  if (calibrationTimer !== undefined || eyeCalibrationTimer !== undefined || tongueCapture || cheekCapture || gazeWizardAbort || handWizardAbort) ui.setStatus('');
  if (calibrationTimer !== undefined) { window.clearInterval(calibrationTimer); calibrationTimer = undefined; }
  ui.setCalibrationCountdown();
  if (eyeCalibrationTimer !== undefined) {
    window.clearInterval(eyeCalibrationTimer);
    eyeCalibrationTimer = undefined;
    ui.setEyeCalibrationState(undefined, 0, Boolean(settings.eyeCalibration));
  }
  if (tongueCapture) { tongueCapture = undefined; ui.setTongueCapturing(undefined); }
  if (cheekCapture) { cheekCapture = undefined; ui.setCheekCapturing(undefined); }
  gazeWizardAbort?.abort();
  gazeWizardAbort = undefined;
  handWizardAbort?.abort();
  handWizardAbort = undefined;
}

let calibrationTimer: number | undefined;
function calibrateTracking(): void {
  if (!trackingActive) { ui.setStatus(t('activateTrackingFirst'), true); return; }
  if (calibrationTimer !== undefined) return;
  let seconds = 3;
  const run = calibrationRun;
  ui.setCalibrationCountdown(seconds);
  ui.setStatus(t('holdStill'));
  calibrationTimer = window.setInterval(() => {
    seconds--;
    ui.setCalibrationCountdown(seconds);
    if (seconds > 0) return;
    window.clearInterval(calibrationTimer);
    calibrationTimer = undefined;
    tracker.calibrate();
    window.setTimeout(() => { if (run !== calibrationRun) return; ui.setCalibrationCountdown(); ui.setStatus(t('trackingCalibrated')); }, 1200);
  }, 1000);
}

let eyeCalibrationTimer: number | undefined;
/**
 * Calibrate eyes: about a second and a half of the eyes open looking at the
 * camera, then of the eyes closed, each after a moment to get ready. A tone
 * says when to open them again (the closed step cannot be read). Works with
 * either engine: both report the raw eye cues in their debug info.
 */
function calibrateEyes(): void {
  if (!trackingActive) { ui.setStatus(t('activateTrackingFirst'), true); return; }
  if (eyeCalibrationTimer !== undefined) return;
  const capture = new EyeCalibrationCapture();
  // Each step: get ready, then sample (milliseconds).
  const steps = [{ kind: 'open' as const, ready: 1500, sample: 1500 }, { kind: 'closed' as const, ready: 1500, sample: 2000 }];
  let step = 0;
  let stepStart = performance.now();
  let lastFrame = -1;
  ui.setStatus(t('eyesStepOpenHint'));
  playTone(660);
  eyeCalibrationTimer = window.setInterval(() => {
    const now = performance.now();
    const current = steps[step];
    const elapsed = now - stepStart;
    ui.setEyeCalibrationState(current.kind, Math.ceil((current.ready + current.sample - elapsed) / 1000), Boolean(settings.eyeCalibration));
    const eyes = tracker.getDebugInfo().eyes;
    if (elapsed >= current.ready && eyes && eyes.frame !== lastFrame) {
      lastFrame = eyes.frame;
      capture.add(current.kind, eyes.right, eyes.left);
    }
    if (elapsed < current.ready + current.sample) return;
    step++;
    stepStart = now;
    if (step < steps.length) { ui.setStatus(t('eyesStepClosedHint')); playTone(520); return; }
    window.clearInterval(eyeCalibrationTimer);
    eyeCalibrationTimer = undefined;
    playTone(880);
    const result = capture.result();
    if (result) updateSettings({ eyeCalibration: result });
    ui.setEyeCalibrationState(undefined, 0, Boolean(settings.eyeCalibration));
    ui.setStatus(t(result ? 'eyesCalibrationDone' : 'eyesCalibrationFailed'), !result);
  }, 30);
}

/**
 * With a pupil calibration (guided or automatic) a small raw gaze fills the eye, so what a
 * closing eye does to it shows: in a wink only one eye is left to read, and each eye reads a
 * little off the other, so the pupils jumped sideways. While an eye is closing the gaze keeps
 * its last value from both eyes open, and eases back once they are open again.
 */
const steadyGazeOut = {} as TrackingData;
const steadyGazeHeld = { x: 0, y: 0 };
let steadyGazeReleased = 0;
/** Blink with both eyes (eye-link.ts): links the finished tracking, whichever engine made it. */
const eyeLink = new EyeLink();
/** The tracker's blendshapes, with the lids of both eyes linked while that is on. */
function trackedShapes(): Readonly<Record<string, number>> {
  const shapes = tracker.getBlendshapes();
  return settings.blinkTogether ? eyeLink.applyShapes(shapes, tracking) : shapes;
}
function eyeClosing(data: TrackingData): boolean { return Math.max(data.blinkLeft, data.blinkRight) > 0.4; }
function steadyGaze(data: TrackingData, now: number): TrackingData {
  if (data === steadyGazeOut || !(settings.gazeAuto || settings.gazeCalibration)) return data;
  Object.assign(steadyGazeOut, data);
  if (eyeClosing(data)) {
    steadyGazeReleased = now;
    steadyGazeOut.eyeLookX = steadyGazeHeld.x;
    steadyGazeOut.eyeLookY = steadyGazeHeld.y;
    return steadyGazeOut;
  }
  const back = Math.min(1, (now - steadyGazeReleased) / 180);
  steadyGazeHeld.x += (data.eyeLookX - steadyGazeHeld.x) * back;
  steadyGazeHeld.y += (data.eyeLookY - steadyGazeHeld.y) * back;
  steadyGazeOut.eyeLookX = steadyGazeHeld.x;
  steadyGazeOut.eyeLookY = steadyGazeHeld.y;
  return steadyGazeOut;
}

/** Automatic pupils: the range learned from the raw gaze while tracking (see AutoGaze). */

/** The stored pupil calibration, or the start of a new automatic one. */
function applyGazeCalibration(): void {
  if (settings.gazeAuto) { autoGaze.reset(); autoGazeFrame = -1; autoGazePushed = 0; return; }
  tracker.setGazeCalibration(settings.gazeCalibration ?? undefined);
}

/** Feeds the automatic pupils each new face frame and hands the tracker what they learned, a few times a second. */
function updateAutoGaze(now: number): void {
  // A closing eye's gaze is garbage: it must not widen the learned range.
  if (!settings.gazeAuto || !trackingActive || gazeCalibrationOpen || eyeClosing(tracking)) return;
  const gaze = tracker.getDebugInfo().gaze;
  if (!gaze || gaze.frame === autoGazeFrame) return;
  autoGazeFrame = gaze.frame;
  autoGaze.add(gaze.x, gaze.y, (now - autoGazeSample) / 1000);
  autoGazeSample = now;
  if (now - autoGazePushed < 300) return;
  autoGazePushed = now;
  tracker.setGazeCalibration(autoGaze.calibration());
}

let gazeCalibrationOpen = false;
/**
 * Calibrate pupils (experimental): a guided dialog (gaze-wizard.ts) where the
 * user starts each of the five steps. It samples the raw gaze both engines
 * report in their debug info (before the forward baseline and mirroring), so
 * it does not depend on the forward calibration and leaves it alone.
 */
async function calibrateGaze(): Promise<void> {
  if (!trackingActive) { ui.setStatus(t('activateTrackingFirst'), true); return; }
  if (gazeCalibrationOpen) return;
  gazeCalibrationOpen = true;
  const abort = gazeWizardAbort = new AbortController();
  try {
    const result = await runGazeWizard({ t, gaze: () => tracker.getDebugInfo().gaze, glasses: settings.glassesTrackingMode, tone: playTone, signal: abort.signal });
    if (!result || abort.signal.aborted) return;
    updateSettings({ gazeCalibration: result });
    ui.setGazeCalibrationState(undefined, 0, true);
    ui.setStatus(t('gazeCalibrationDone'));
  } finally {
    gazeCalibrationOpen = false;
    if (gazeWizardAbort === abort) gazeWizardAbort = undefined;
  }
}

let handCalibrationOpen = false;
/**
 * Calibrate hands (experimental): a guided dialog (hand-wizard.ts) where the
 * user holds a reference pose while both wrists are sampled. It reads the
 * tracker's own hands (both engines report them in the same units), never the
 * calibrated ones, so calibrating again does not stack on the old calibration.
 */
async function calibrateHands(): Promise<void> {
  if (!trackingActive) { ui.setStatus(t('activateTrackingFirst'), true); return; }
  if (!settings.handTracking || settings.mouthOnlyMode) { ui.setStatus(t('handCalibrationNeedsHands'), true); return; }
  if (handCalibrationOpen) return;
  handCalibrationOpen = true;
  const abort = handWizardAbort = new AbortController();
  try {
    const result = await runHandWizard({ t, hands: () => tracker.getHands(), tone: playTone, signal: abort.signal });
    if (!result || abort.signal.aborted) return;
    // Remembers the mirror setting it was taken with, so toggling Mirror left and right keeps it right.
    updateSettings({ handCalibration: { ...result, mirrored: settings.mirrorHandTracking } });
    ui.setHandCalibrationState(true);
    ui.setStatus(t('handCalibrationDone'));
  } finally {
    handCalibrationOpen = false;
    if (handWizardAbort === abort) handWizardAbort = undefined;
  }
}

/** A short soft beep (the eye calibration's cue to open the eyes); silent where audio is unavailable. */
function playTone(frequency: number): void {
  try {
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, context.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.25);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.3);
    oscillator.onended = () => void context.close();
  } catch { /* no audio: the countdown on the button still shows the steps */ }
}

function normalizeHotkey(key: string): string { return key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key; }

async function startMicrophone(id: string, enabled: boolean): Promise<void> {
  updateSettings({ microphoneId: id, microphoneMouthEnabled: enabled });
  if (!enabled) { audioMouthTracker.stop(); return; }
  try {
    microphoneFellBack = await audioMouthTracker.start(id);
    noteMediaAccess(true);
    await refreshDevices();
    ui.setStatus(microphoneFellBack ? t('microphoneFallback') : t('microphoneActive'), microphoneFellBack);
  }
  catch (error) { updateSettings({ microphoneMouthEnabled: false }); ui.setStatus(`${t('microphoneError')}: ${message(error)}`, true); }
}

async function toggleHandTracking(enabled: boolean): Promise<void> {
  updateSettings({ handTracking: enabled });
  try { await tracker.setHandTracking(enabled); ui.setStatus(enabled ? t('handsActive') : t('handsDisabled')); }
  catch (error) { updateSettings({ handTracking: false }); ui.setStatus(`${t('handsError')}: ${message(error)}`, true); }
}

/**
 * A diagnostic recording from the debug view (numbers only), saved where the user chooses;
 * on Android, where there is no save dialog, in Documents/Vtuber-Lithing/Diagnostics.
 */
async function saveDiagnostic(fileName: string, contents: string): Promise<void> {
  try {
    if (isMobile()) {
      // No dialog to pick a name, so each recording gets its own instead of replacing the last.
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const written = await writePublicFile('data', `Diagnostics/${fileName.replace(/(\.json)?$/i, `-${stamp}.json`)}`, contents);
      if (!written) throw new Error(t('settingsExportError'));
      ui.setStatus(`${t('settingsExported')}: ${written}`);
      return;
    }
    const target = await save({ defaultPath: fileName, filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (!target) return;
    await invoke('write_settings_file', { path: target, contents });
    ui.setStatus(`${t('settingsExported')}: ${target}`);
  } catch (error) {
    ui.setStatus(`${t('settingsExportError')}: ${message(error)}`, true);
  }
}

async function exportAvatarSettings(complete: boolean): Promise<void> {
  if (!currentProfile) { ui.setStatus(t('loadBeforeSave'), true); return; }
  const contents = JSON.stringify(avatarSettingsFile(currentProfile.name, settings, complete, complete ? applicationSettings : undefined), null, 2);
  const fileName = `${currentProfile.name.replace(/[^\p{L}\p{N} _.-]+/gu, '').trim() || 'avatar'}-${complete ? 'complete' : 'settings'}.json`;
  try {
    if (isMobile()) {
      const written = await writePublicFile('data', `Settings/${fileName}`, contents);
      if (!written) throw new Error(t('settingsExportError'));
      ui.setStatus(`${t('settingsExported')}: ${written}`);
      return;
    }
    const target = await save({ defaultPath: fileName, filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (!target) return;
    await invoke('write_settings_file', { path: target, contents });
    ui.setStatus(`${t('settingsExported')}: ${target}`);
  } catch (error) {
    ui.setStatus(`${t('settingsExportError')}: ${message(error)}`, true);
  }
}

/**
 * Applies an exported settings file to the open avatar. The editor is rebuilt
 * from the saved profile, the same way opening a profile works, so every
 * control, accessory and expression binding picks the new values up.
 */
async function importAvatarSettings(file: File): Promise<void> {
  if (!currentProfile) { ui.setStatus(t('loadBeforeSave'), true); return; }
  let imported: ImportedSettings;
  try { imported = settingsFromFile(await file.text(), settings); }
  catch (error) { ui.setStatus(`${t('settingsImportError')}: ${message(error)}`, true); return; }
  // A complete export made on a PC carries that PC's devices, performance tier, tracking engine,
  // hotkeys, graphics adapter and VTube Studio token: a phone keeps its own of those.
  const completeOnPhone = imported.complete && isMobileDevice();
  if (completeOnPhone) {
    imported = {
      ...imported,
      settings: { ...imported.settings, ...machineSettings(settings), locale: imported.settings.locale, chromaColor: imported.settings.chromaColor },
      applicationSettings: portableApplicationSettings(imported.applicationSettings)
    };
  }
  const confirmKey = completeOnPhone ? 'importSettingsCompleteConfirmMobile' : imported.complete ? 'importSettingsCompleteConfirm' : 'importSettingsConfirm';
  if (!await askConfirm(t, t(confirmKey), t('importSettings'))) return;
  settings = imported.settings;
  saveSettings(settings);
  // The reload below reads app-wide settings back through
  // loadApplicationSettings(), which fills in anything missing or unknown.
  if (imported.applicationSettings) saveApplicationSettings({ ...applicationSettings, ...imported.applicationSettings } as ApplicationSettings);
  currentProfile = saveProfile({ ...currentProfile, settings: structuredClone(settings) });
  sessionStorage.setItem('vtuber-lite-open-profile', currentProfile.id);
  window.location.reload();
}

/** App-wide settings from a complete export that mean the same on a phone; the rest describes the PC it was made on. */
function portableApplicationSettings(imported: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!imported) return undefined;
  const portable: Array<keyof ApplicationSettings> = ['locale', 'autoSave', 'profilePreviewsEnabled', 'confirmProfileDelete', 'enableExtensions', 'accentTheme', 'checkForUpdates', 'updateChannel', 'showDebugTools', 'warnBeforeCameraImage', 'reduceMotion', 'interfaceScale', 'textScale', 'highContrast', 'alwaysShowFocus', 'underlineLinks', 'haptics'];
  return Object.fromEntries(portable.filter((key) => key in imported).map((key) => [key, imported[key]]));
}

function openProfile(id: string): void {
  previewRequestId++;
  loader.cancelPendingLoad();
  const profile = findProfile(id);
  if (!profile) return;
  // Keep the device and performance choices: the profile snapshot would
  // otherwise roll them back to whatever was current when it was last saved.
  saveSettings({ ...profile.settings, ...machineSettings(settings), ...carriedCalibration(applicationSettings.activeCalibrationProfile, settings, profile.settings) });
  sessionStorage.setItem('vtuber-lite-open-profile', profile.id);
  window.location.reload();
}

function backToHome(): void {
  cancelCalibrations();
  pngTuber?.deactivate();
  vtsMode?.deactivate();
  vtubeStudio?.configure(false, applicationSettings.vtubeStudioPort, applicationSettings.vtubeStudioToken);
  previewRequestId++;
  loader.cancelPendingLoad();
  tracker.stop();
  audioMouthTracker.stop();
  trackingActive = false;
  void stopPhoneLink();
  if (currentProfile) currentProfile = saveProfile({ ...currentProfile, settings: structuredClone(settings) });
  ui.setProfiles(loadProfiles());
  ui.hideAvatarPreview();
  previewingProfile = undefined;
  previewTransform = undefined;
  appView = 'home';
  ui.showHome();
  obsWebSocket?.avatarChanged();
}

async function previewProfile(id: string): Promise<void> {
  const requestId = ++previewRequestId;
  const profile = findProfile(id);
  if (!profile) return;
  // Only a VRM has a 3D preview; a PNGTuber or Live2D profile opens straight away.
  if (profile.kind && profile.kind !== 'vrm') { openProfile(id); return; }
  try {
    tracker.stop();
    audioMouthTracker.stop();
    trackingActive = false;
    previewingProfile = profile;
    previewTransform = undefined;
    appView = 'preview';
    previewAngle = 0;
    extensionRuntime.emit('avatar-before-load', { path: profile.path, preview: true });
    accessoryStudio?.beforeAvatarLoad();
    handProps?.beforeAvatarLoad();
    avatarCollisions?.beforeAvatarLoad();
    expressionStudio?.close(true);
    loader.shadingRepair = profile.settings.shadingRepair ?? 'standard';
    perfectSync.attach(undefined);
    let path = profile.path;
    if (isUserFilePath(path) && !isMobile()) {
      const usable = await usableFilePath(path, 'avatar', t, { onProgress: importProgress });
      if (requestId !== previewRequestId) return;
      if (!usable) throw new Error(t('fileAccessUnavailable'));
      if (usable !== path) {
        path = usable;
        previewingProfile = saveProfile({ ...profile, path });
        ui.setProfiles(loadProfiles());
      }
    }
    await loader.load(await resolveAvatarUrl(path) ?? await fileUrl(path));
    if (requestId !== previewRequestId) return;
    if (loader.vrm) applyCustomExpressions(loader.vrm, profile.settings.customExpressions ?? []);
    if (loader.vrm) { indexOutfitParts(loader.vrm); applyOutfit(loader.vrm, normalizeOutfits(profile.settings.outfits)); }
    if (accessoryStudio) await accessoryStudio.setDefinitions(profile.settings.accessories ?? []);
    if (requestId !== previewRequestId) return;
    accessoryStudio?.onAvatarLoaded();
    avatarCollisions?.onAvatarLoaded();
    extensionRuntime.emit('avatar-loaded', { path: profile.path, preview: true });
    loader.setRestArmAngle(profile.settings.armRestAngle ?? 68);
    const previewLighting = { ...profile.settings.lighting };
    avatarRenderer.setLighting(previewLighting);
    loader.setMaterialLighting(previewLighting);
    const previewView = loader.getPreviewView();
    previewTransform = { ...previewView.transform, rotationX: 0, rotationY: 0, rotationZ: 0 };
    loader.setTransform(previewTransform);
    loader.settleSpringBones();
    avatarRenderer.setCameraFraming(previewView.framing);
    avatarRenderer.setBackground('chroma', NEUTRAL_VIEWPORT_BACKGROUND);
    ui.showAvatarPreview(profile.name);
  } catch (error) {
    if (requestId !== previewRequestId || error instanceof VrmLoadCancelledError) return;
    previewingProfile = undefined;
    previewTransform = undefined;
    appView = 'home';
    ui.setStatus(`${t('previewOpenError')}: ${message(error)}`, true);
    ui.showHome();
  }
}

function closePreview(): void {
  previewRequestId++;
  loader.cancelPendingLoad();
  previewingProfile = undefined;
  previewTransform = undefined;
  appView = 'home';
  ui.hideAvatarPreview();
  applySettings();
  if (accessoryStudio) void accessoryStudio.setDefinitions(settings.accessories);
  handProps?.setSettings(settings.props);
  ui.showHome();
}

function selectPreviewProfile(): void {
  if (previewingProfile) openProfile(previewingProfile.id);
}

function changeLocale(locale: ApplicationSettings['locale'], reopenSettings: boolean): void {
  if (locale === applicationSettings.locale) return;
  applicationSettings = { ...applicationSettings, locale };
  saveApplicationSettings(applicationSettings);
  t = translator(locale);
  void rebuildLocalizedUi(reopenSettings);
  firstRunAssistant.refresh();
}

async function rebuildLocalizedUi(reopenSettings: boolean): Promise<void> {
  await extensionRuntime.dispose();
  accessoryStudio?.dispose();
  accessoryStudio = undefined;
  handProps?.dispose();
  handProps = undefined;
  streamIntegrations?.dispose();
  streamIntegrations = undefined;
  obsWebSocket?.dispose();
  obsWebSocket = undefined;
  avatarCollisions?.dispose();
  avatarCollisions = undefined;
  throwables?.dispose();
  throwables = undefined;
  extensionSdk?.dispose();
  extensionSdk = undefined;
  mobileLayer?.dispose();
  mobileLayer = undefined;
  pngTuber?.dispose();
  pngTuber = undefined;
  vtsMode?.dispose();
  vtsMode = undefined;
  expressionStudio?.dispose();
  ui.dispose();
  // The panel it drew into is replaced with the rest of the interface.
  trackingDebug?.dispose();
  trackingDebug = undefined;
  debugPanelWanted = false;
  fileLibrary?.dispose();
  calibrationProfiles?.dispose();
  ui = createUi(root, settings, applicationSettings, uiEvents);
  if (vrchatOsc) {
    ui.setVrchatOscStatus(vrchatOsc.current, vrchatOsc.lastError, vrchatOsc.avatarInfo, settings.vrchatExpressionMappings);
    ui.setVrchatAvatarParameters(vrchatOsc.avatarParameters);
  }
  vrmAnimations.mount(root.querySelector<HTMLElement>('#vrm-animations'));
  outfits.mount(root.querySelector<HTMLElement>('#outfit-sets'));
  fileLibrary = mountLibrary();
  calibrationProfiles = mountCalibrationPanel();
  cameraAssistant.refresh();
  shownCameraModes = '';
  expressionStudio = createExpressionStudio();
  syncPhoneServerStatus();
  void nativeReady.then((available) => ui.setNativeTrackingAvailable(available));
  void hardwareSurveyReady.then((available) => ui.setHardwareSurveyAvailable(available));
  noteMediaAccess(false);
  avatarRenderer.attach(document.querySelector<HTMLElement>('#canvas-host')!);
  virtualCamera?.setPreviewVisible(false);
  virtualCamera?.attachPreview(document.querySelector<HTMLElement>('#canvas-host')!);
  ui.setProfiles(loadProfiles());
  ui.setExtensions(loadExtensions());
  ui.setAvatarExpressions(loader.getExpressions());
  ui.setPerfectSyncDetection(perfectSync.detection);
  if (loader.vrm) ui.setLightingRecommendation(loader.getLightingRecommendation());
  if (appView === 'home') ui.showHome();
  else if (appView === 'preview' && previewingProfile) ui.showAvatarPreview(previewingProfile.name);
  else ui.showEditor();
  if (streamMode) ui.setStreamMode(true);
  if (reopenSettings) ui.openSettings();
  pngTuber = initPngTuber(root, pngTuberDeps());
  mobileLayer = initMobileLayer(root, settings, t);
  // The rebuilt module starts with an empty stage, so a sprite rig that was on
  // screen has to be brought back.
  if (currentProfile && isPngTuberPath(currentProfile.path)) await pngTuber?.open(currentProfile.path, currentProfile.name);
  vtsMode = createVTubeStudioMode();
  if (currentProfile && isVTubeStudioPath(currentProfile.path) && appView !== 'home') vtsMode?.open(currentProfile.name, true);
  await syncBuiltInModules();
  await refreshDevices();
  await refreshHardwareDevices();
  await refreshAppPaths();
  await refreshVirtualCameraDriver();
  window.dispatchEvent(new Event('resize'));
}

function saveCurrentProfile(showMessage: boolean): void {
  if (!currentProfile) { if (showMessage) ui.setStatus(t('loadBeforeSave'), true); return; }
  try {
    currentProfile = saveProfile({ ...currentProfile, settings: structuredClone(settings) });
    ui.setSaveState('saved');
    if (showMessage) ui.setStatus(t('profileSaved'));
  } catch (error) {
    ui.setSaveState('error');
    if (showMessage) ui.setStatus(`${t('profileSaveError')}: ${message(error)}`, true);
  }
}

async function removeProfile(id: string): Promise<void> {
  const profile = findProfile(id);
  if (!profile || (applicationSettings.confirmProfileDelete && !await askConfirm(t, `${t('deleteProfileConfirm')}\n${profile.name}`, t('delete'), true))) return;
  deleteProfile(id);
  void deleteStoredAvatar(profile.path);
  if (isPngTuberPath(profile.path)) deletePngConfig(profile.path.replace('png://', ''));
  if (currentProfile?.id === id) currentProfile = undefined;
  ui.setProfiles(loadProfiles());
}

/** Manual checks report every outcome; automatic ones stay silent unless there is something new. */
async function runUpdateCheck(manual: boolean): Promise<void> {
  if (manual) ui.setUpdateStatus(t('checkingUpdates'));
  // Installed extensions are compared with the website's list; a failure here
  // (offline, site down) never blocks the application check.
  void checkExtensionUpdates(loadExtensions()).then((updates) => ui.setExtensionUpdates(updates)).catch(() => undefined);
  try {
    const update = await checkForUpdate(APP_VERSION, applicationSettings.updateChannel);
    applicationSettings = { ...applicationSettings, lastUpdateCheck: Date.now(), pendingUpdateVersion: update?.version ?? '' };
    saveApplicationSettings(applicationSettings);
    if (!update) {
      if (manual) ui.setUpdateStatus(`${t('upToDate')} · ${APP_VERSION_LABEL}`);
      return;
    }
    ui.setUpdateStatus(`${t('updateAvailableTitle')}: v${update.version}`);
    if (!manual && update.version === applicationSettings.skippedUpdateVersion) return;
    showUpdateDialog(t, APP_VERSION, update, {
      download: () => void openExternal(update.url),
      // Nothing is installed until the user presses Update now.
      install: update.installable ? () => {
        // Shown in the status bar and in Settings; the app restarts when it is done.
        const show = (text: string, error = false) => { ui.setStatus(text, error); ui.setUpdateStatus(text); };
        show(t('updatingApp').replace('{percent}', '0'));
        void installUpdate((percent) => show(t('updatingApp').replace('{percent}', String(percent))))
          // Desktop restarts into the new version; Android is now in the system installer.
          .then(() => show(t('updateInstallerOpened')))
          .catch((error) => {
            if (error instanceof UpdateProblem && error.code === 'permission') { show(t('updateNeedsInstallPermission'), true); return; }
            show(`${t('updateInstallError')}: ${message(error)}`, true);
            if (error instanceof UpdateProblem && error.code === 'verification') showUnsafeUpdateNotice();
          });
      } : undefined,
      skip: () => updateApplicationSettings({ skippedUpdateVersion: update.version })
    });
  } catch (error) {
    const code = error instanceof UpdateProblem ? error.code : 'other';
    // A pause or a failed verification is a security matter: always shown, even at startup.
    if (code === 'paused') {
      ui.setUpdateStatus(t('updatesPausedTitle'));
      showUpdateNotice(t('updatesPausedTitle'), t('updatesPausedBody'), [
        { label: t('openOfficialSite'), primary: true, action: () => void openExternal(officialDownloadPage) },
        { label: t('remindLater') }
      ]);
    } else if (code === 'verification') {
      ui.setUpdateStatus(t('updateUnverifiedTitle'));
      showUnsafeUpdateNotice();
    } else if (code === 'downgrade') {
      // Android cannot install an older version over the app: a beta stays until the next stable.
      const version = message(error).match(/downgrade: (\S+)/)?.[1] ?? '';
      ui.setUpdateStatus(t('updateBackToStableAndroid').replace(/\{version\}/g, version).replace(/\{current\}/g, APP_VERSION));
    } else if (manual) {
      ui.setUpdateStatus(`${t('updateCheckError')}: ${message(error)}`);
    }
  }
}

/** An update failed its signature or version check: nothing was installed. */
function showUnsafeUpdateNotice(): void {
  showUpdateNotice(t('updateUnverifiedTitle'), t('updateUnverifiedBody'), [
    { label: t('openOfficialSite'), primary: true, action: () => void openExternal(officialDownloadPage) },
    { label: t('remindLater') }
  ]);
}

/**
 * The hardware survey (HARDWARE_SURVEY_POLICY.md), official releases only. The question is
 * asked once, after startup has settled and never over the welcome tutorial, another notice
 * or a stream; closing the app before it shows asks on the next start. Then a report goes
 * out when one is due.
 */
async function startHardwareSurvey(): Promise<void> {
  // Leave startup, the update check and its dialog to go first.
  await new Promise((resolve) => window.setTimeout(resolve, 20_000));
  if (applicationSettings.hardwareSurvey !== 'ask') { void sendHardwareSurveyIfDue(); return; }
  await screenFreeForQuestion();
  // Answered in Settings → Privacy meanwhile (a yes there has already sent).
  if (applicationSettings.hardwareSurvey !== 'ask') return;
  const answer = await askHardwareSurvey(t, () => void openExternal(HARDWARE_SURVEY_POLICY_URL));
  ui.setHardwareSurvey(answer === 'yes');
  updateApplicationSettings({ hardwareSurvey: answer });
}

/** Resolves once no tutorial or notice is on screen and the window is not being streamed. */
async function screenFreeForQuestion(): Promise<void> {
  const busy = () => document.querySelector('.notice-modal, #tutorial-modal:not(.hidden), .fra-modal') !== null
    || document.body.classList.contains('stream-mode')
    || document.body.classList.contains('preview-mode');
  while (busy()) await new Promise((resolve) => window.setTimeout(resolve, 2000));
}

let hardwareSurveySending = false;
/** Sends the report when the user said yes and it is due (30 days, or new hardware). Silent: a failure is retried on the next start. */
async function sendHardwareSurveyIfDue(): Promise<void> {
  if (hardwareSurveySending) return;
  hardwareSurveySending = true;
  try {
    if (applicationSettings.hardwareSurvey !== 'yes' || !await hardwareSurveyReady) return;
    const hash = hardwareHash(await hardwareSurveyPreview());
    // Checked again after the probe, which can take seconds: the switch may be off by now.
    if (applicationSettings.hardwareSurvey !== 'yes' || !hardwareSurveyDue(applicationSettings, hash)) return;
    await sendHardwareSurvey();
    applicationSettings = { ...applicationSettings, hardwareSurveyLastSent: Date.now(), hardwareSurveyLastHash: hash };
    saveApplicationSettings(applicationSettings);
  } catch { /* offline, server down or rate limited: tried again on the next start */ }
  finally { hardwareSurveySending = false; }
}

function updateApplicationSettings(patch: Partial<ApplicationSettings>): void {
  applicationSettings = { ...applicationSettings, ...patch };
  saveApplicationSettings(applicationSettings);
  ui.setProfiles(loadProfiles());
  if ('enableExtensions' in patch) void syncBuiltInModules();
  // Switched back on: ask again before the next camera image, and hide the ones shown now.
  if (patch.warnBeforeCameraImage) revokeCameraImage();
  if (patch.showDebugTools === false) void setDebugPanel(false);
  // Consent given (the question or Settings → Privacy): send now, unless a report went out recently.
  if (patch.hardwareSurvey === 'yes') void sendHardwareSurveyIfDue();
  if (patch.streamResolution) void resizeStreamWindow(patch.streamResolution);
  if (patch.phoneCameraEnabled !== undefined) {
    // Switched off: the server stops and the camera list loses the phone entry.
    if (!patch.phoneCameraEnabled) void stopPhoneLink();
    void refreshDevices();
  }
  if (patch.phoneCameraQuality !== undefined && phoneLink?.stream) requestPhoneQuality();
  if (patch.vtubeStudioPort !== undefined && vtsMode?.active) {
    vtubeStudio?.configure(true, applicationSettings.vtubeStudioPort, applicationSettings.vtubeStudioToken);
  }
}

async function installExtension(): Promise<void> {
  try {
    let installed: ExtensionManifest;
    if (isMobile()) {
      // Android's picker yields a content:// file with no path, so the bytes go to Rust instead.
      const file = await pickExtensionZip();
      if (!file) return;
      installed = await invoke<ExtensionManifest>('install_extension_zip_data', new Uint8Array(await file.arrayBuffer()));
    } else {
      const selected = await open({ multiple: false, filters: [{ name: t('extensionFile'), extensions: ['zip'] }] });
      const path = Array.isArray(selected) ? selected[0] : selected;
      if (!path) return;
      installed = await invoke<ExtensionManifest>('install_extension_zip', { zipPath: path });
    }
    let extension: ExtensionManifest;
    try {
      // The backend returns only the fields it knows; the checks read manifest.json as written (manifestVersion, author, icon…).
      const written = await readInstalledFile(installed.installPath, 'manifest.json');
      let source: unknown = installed;
      if (written) {
        try { source = { ...(JSON.parse(new TextDecoder().decode(written).replace(/^\uFEFF/, '')) as object), installPath: installed.installPath }; }
        catch { /* the backend already parsed it; keep its copy */ }
      }
      extension = parseExtensionManifest(source);
      await verifyInstalledFiles(extension, (path) => readInstalledFile(installed.installPath, path));
      const incompatible = sdkIncompatibility(extension);
      if (incompatible) throw new Error(fillText(t(incompatible.kind === 'newer' ? 'sdkNeedsNewerApp' : 'sdkIncompatible'), { name: extension.name, required: extension.sdkVersion ?? '', available: SDK_VERSION }));
    } catch (error) {
      await invoke('remove_extension_files', { id: installed.id }).catch(() => undefined);
      throw new Error(describeManifestError(error, t, installed.name || installed.id));
    }
    // An update keeps what the user already approved; new hosts or a newer consent are asked for on the next start.
    const previous = loadExtensions().find((item) => item.id === extension.id);
    saveExtension({ ...extension, grants: previous?.grants });
    ui.setExtensions(loadExtensions());
    ui.setStatus(`${t('extensionInstalled')} ${extension.name}`);
    // Updates install disabled, like new plugins: stop the version that was running.
    if (previous?.enabled) void syncBuiltInModules();
  } catch (error) { ui.setStatus(`${t('extensionInstallError')}: ${message(error)}`, true); }
}

/** A file of an extracted extension, read through the asset protocol like the runtime does, or undefined. */
async function readInstalledFile(installPath: string | undefined, path: string): Promise<Uint8Array | undefined> {
  if (!installPath) return undefined;
  try {
    const response = await fetch(convertFileSrc(`${installPath.replace(/[\\/]$/, '')}/${path}`));
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
  } catch { return undefined; }
}

/** A plugin switched itself off (api.extension.disable), or its consent was declined or withdrawn. */
function disablePlugin(id: string, reason: string, revokeConsent: boolean): void {
  const extension = loadExtensions().find((item) => item.id === id);
  if (!extension || extension.bundled) return;
  const grants = revokeConsent && extension.grants ? { ...extension.grants, consent: undefined } : extension.grants;
  saveExtension({ ...extension, enabled: false, grants });
  ui.setExtensions(loadExtensions());
  ui.setStatus(reason, true);
  void syncBuiltInModules();
}

function fillText(template: string, variables: Record<string, string>): string {
  return template.replace(/\{([a-zA-Z]+)\}/g, (match, name: string) => variables[name] ?? match);
}
function toggleExtension(id: string, enabled: boolean): void {
  const installed = loadExtensions();
  const extension = installed.find((item) => item.id === id);
  if (!extension) return;
  // Dependencies chain (Throwables → Avatar Collisions; Stream Integrations runs on its own), so walk them transitively.
  const cascade = (current: typeof extension): void => {
    const related = installed.filter((item) => enabled ? current.dependencies?.includes(item.id) : item.dependencies?.includes(current.id));
    for (const item of related) {
      if (item.enabled === enabled) continue;
      item.enabled = enabled;
      saveExtension({ ...item });
      cascade(item);
    }
  };
  cascade(extension);
  saveExtension({ ...extension, enabled });
  ui.setExtensions(loadExtensions());
  void syncBuiltInModules();
}

/** Prop images and models other saved profiles use (the open one tells its own). */
function propAssetsInUse(): Set<string> {
  const ids = new Set<string>();
  for (const profile of loadProfiles()) {
    if (profile.id === currentProfile?.id) continue;
    for (const id of referencedAssets(profile.settings.props)) ids.add(id);
  }
  return ids;
}

async function syncBuiltInModules(): Promise<void> {
  const run = moduleSync.then(syncModuleInstances);
  moduleSync = run.catch(() => undefined);
  await run;
  // Plugins may open their own dialogs (consent, permissions) on activation. On the first run
  // those would cover the welcome tutorial, where the language is chosen, and show in the
  // system language; start them once the tutorial is closed, in the language picked there.
  await firstRunTutorialClosed();
  await extensionRuntime.sync(loadExtensions(), applicationSettings.enableExtensions);
}

/** Creates the built-in modules that are on and disposes of the ones that are off (see syncBuiltInModules). */
async function syncModuleInstances(): Promise<void> {
  const installed = loadExtensions();
  const accessoriesEnabled = installed.some((extension) => extension.id === 'vtuber-lite.accessory-studio' && extension.enabled) && applicationSettings.enableExtensions;
  const collisionsEnabled = installed.some((extension) => extension.id === 'vtuber-lite.avatar-collisions' && extension.enabled) && applicationSettings.enableExtensions;
  const throwablesEnabled = installed.some((extension) => extension.id === 'vtuber-lite.throwables' && extension.enabled) && collisionsEnabled;
  // On its own (1.2.0): a PNGTuber-only user can run stream reactions; throwing objects needs Throwables too.
  const integrationsEnabled = installed.some((extension) => extension.id === 'vtuber-lite.stream-integrations' && extension.enabled) && applicationSettings.enableExtensions;
  const extensionSdkEnabled = installed.some((extension) => extension.id === 'vtuber-lite.extension-sdk' && extension.enabled) && applicationSettings.enableExtensions;
  // A phone has no virtual camera driver (ui.ts hides the module's switch there too).
  const virtualCameraEnabled = installed.some((extension) => extension.id === 'vtuber-lite.virtual-camera' && extension.enabled) && applicationSettings.enableExtensions && !isMobileDevice();
  const propsEnabled = installed.some((extension) => extension.id === 'vtuber-lite.hand-props' && extension.enabled) && applicationSettings.enableExtensions;
  // OBS on this PC or another one on the network, so a phone can use it too.
  const obsEnabled = installed.some((extension) => extension.id === 'vtuber-lite.obs-websocket' && extension.enabled) && applicationSettings.enableExtensions;
  if (accessoriesEnabled && !accessoryStudio) {
    const { AccessoryStudio } = await import('./extensions/accessory-studio');
    accessoryStudio = new AccessoryStudio(avatarRenderer, loader, settings.accessories, (accessories) => updateSettings({ accessories }), t);
  } else if (!accessoriesEnabled && accessoryStudio) {
    accessoryStudio.dispose();
    accessoryStudio = undefined;
  }
  if (propsEnabled && !handProps) {
    const { HandProps } = await import('./extensions/props/studio');
    handProps = new HandProps({
      renderer: avatarRenderer, loader, controller, t, settings: settings.props,
      onChange: (props) => updateSettings({ props }),
      setStatus: (text, error) => ui.setStatus(text, error),
      assetsInUse: () => propAssetsInUse()
    });
  } else if (!propsEnabled && handProps) {
    handProps.dispose();
    handProps = undefined;
  }
  if (collisionsEnabled && !avatarCollisions) {
    const { AvatarCollisions } = await import('./extensions/avatar-collisions');
    avatarCollisions = new AvatarCollisions(avatarRenderer, loader, t);
  } else if (!collisionsEnabled && avatarCollisions) {
    streamIntegrations?.setThrowables(undefined);
    throwables?.dispose();
    throwables = undefined;
    avatarCollisions.dispose();
    avatarCollisions = undefined;
  }
  if (throwablesEnabled && avatarCollisions && !throwables) {
    const { ThrowablesPlayground } = await import('./extensions/throwables');
    throwables = new ThrowablesPlayground(avatarCollisions, t);
    streamIntegrations?.setThrowables(throwables);
  } else if (!throwablesEnabled && throwables) {
    streamIntegrations?.setThrowables(undefined);
    throwables.dispose();
    throwables = undefined;
  }
  if (integrationsEnabled && !streamIntegrations) {
    const { StreamIntegrations } = await import('./extensions/stream-integrations');
    streamIntegrations = new StreamIntegrations(throwables, t, (event) => extensionRuntime.emit('stream-event', event), (reaction) => pngTuber?.react(reaction),
      { clips: () => settings.vrmAnimations ?? [], play: (id) => vrmAnimations.playById(id), onStage: vrmOnStage },
      { ...outfitAccess, list: () => settings.outfits.sets.map((set) => ({ id: set.id, name: outfits.displayName(set) })), onStage: vrmOnStage });
  } else if (!integrationsEnabled && streamIntegrations) {
    streamIntegrations.dispose();
    streamIntegrations = undefined;
  }
  if (obsEnabled && !obsWebSocket) {
    const { ObsWebSocketModule } = await import('./extensions/obs-websocket');
    obsWebSocket = new ObsWebSocketModule({
      t,
      expressions: () => (pngTuber?.active ? [] : loader.getExpressions().map((expression) => expression.name)),
      setExpression: (name, active) => ui.setExpressionActive(name, active),
      pngReact: (emotion) => pngTuber?.react(emotion),
      setStatus: (text, error) => ui.setStatus(text, error),
      // Per avatar (1.2.0-beta.2): the rules, scene keys and Stream mode scenes live in the profile's settings.
      avatarKind: () => pngTuber?.active ? 'png' : appView === 'editor' && loader.vrm ? 'vrm' : 'none',
      avatarSettings: () => settings.obsScenes,
      saveAvatarSettings: (obsScenes) => updateSettings({ obsScenes })
    });
  } else if (!obsEnabled && obsWebSocket) {
    obsWebSocket.dispose();
    obsWebSocket = undefined;
  }
  if (extensionSdkEnabled && !extensionSdk) {
    const { ExtensionSdkExplorer } = await import('./extensions/extension-sdk');
    extensionSdk = new ExtensionSdkExplorer(avatarRenderer, loader, t);
  } else if (!extensionSdkEnabled && extensionSdk) {
    extensionSdk.dispose();
    extensionSdk = undefined;
  }
  if (virtualCameraEnabled && !virtualCamera) {
    const { VirtualCameraOutput } = await import('./extensions/virtual-camera');
    virtualCamera = new VirtualCameraOutput(avatarRenderer);
  } else if (!virtualCameraEnabled && virtualCamera) {
    virtualCamera.dispose();
    virtualCamera = undefined;
    ui.setVirtualCameraActive(false);
  }
  ui.setVirtualCameraModule(virtualCameraEnabled);
  ui.setVirtualCameraActive(virtualCamera?.active ?? false);
}

/** Resolves once the welcome tutorial is not on screen (at once when it never showed). */
function firstRunTutorialClosed(): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      // The interface is rebuilt on a language change, so look the modal up every time.
      const modal = document.querySelector('#tutorial-modal');
      if (!modal || modal.classList.contains('hidden')) resolve();
      else window.setTimeout(check, 300);
    };
    check();
  });
}
async function removeExtension(id: string): Promise<void> {
  const extension = loadExtensions().find((item) => item.id === id);
  if (!extension || extension.bundled || !await askConfirm(t, `${t('deletePluginConfirm')}\n${extension.name}`, t('delete'), true)) return;
  try { await invoke('remove_extension_files', { id }); } catch (error) { ui.setStatus(`${t('removePluginFilesError')}: ${message(error)}`, true); return; }
  deleteExtension(id);
  ui.setExtensions(loadExtensions());
  // A plugin that was running stops (and cleans up) now rather than at the next sync.
  if (extension.enabled) void syncBuiltInModules();
}

async function updateCurrentPreview(): Promise<void> {
  if (!currentProfile || !loader.vrm) { ui.setStatus(t('loadBeforePreview'), true); return; }
  if (!applicationSettings.profilePreviewsEnabled) { ui.setStatus(t('enablePreviewsFirst'), true); return; }
  const preview = await captureProfileThumbnail();
  if (!currentProfile) return;
  currentProfile = saveProfile({ ...currentProfile, preview: preview ?? currentProfile.preview, settings: structuredClone(settings) });
  ui.setProfiles(loadProfiles());
  ui.setStatus(t('previewUpdated'));
}

async function captureProfileThumbnail(): Promise<string | undefined> {
  if (!loader.vrm) return;
  const savedTransform = { ...settings.avatarTransform };
  const savedFraming = { ...settings.cameraFraming };
  try {
    const previewView = loader.getPreviewView();
    loader.settleSpringBones();
    avatarRenderer.setCameraFraming(previewView.framing);
    await settleAvatarForThumbnail();
    return avatarRenderer.captureThumbnail();
  } finally {
    loader.setTransform(savedTransform);
    loader.settleSpringBones();
    avatarRenderer.setCameraFraming(savedFraming);
    avatarRenderer.render();
  }
}

async function settleAvatarForThumbnail(): Promise<void> {
  if (!loader.vrm) return;
  // Advance spring bones off-screen so hair, clothes and tails reach a stable pose
  // instead of capturing the first frame immediately after GLTF loading.
  for (let frame = 0; frame < 48; frame++) loader.update(1 / 60, settings.springBones);
  for (let frame = 0; frame < 4; frame++) await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
  avatarRenderer.render();
}
