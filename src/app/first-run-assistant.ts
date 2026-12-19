/**
 * First-run assistant (experimental, 1.2.0): the pure part. Which steps apply to an avatar type
 * on a platform, whether this start is a fresh install, and the state kept across a reload.
 * The dialog itself is first-run-assistant-view.ts; main.ts wires it to the app.
 *
 * The welcome tutorial explains (and asks for the language and the permissions); the assistant
 * then does: avatar type → avatar → camera → microphone → calibrate → ready for OBS.
 */

export type AssistantStep = 'welcome' | 'avatarType' | 'avatar' | 'camera' | 'microphone' | 'calibrate' | 'ready';
export type AssistantAvatarKind = 'vrm' | 'png' | 'vts';
/** `windows` also offers the virtual camera; `android` records on the phone or lends its camera to a PC. */
export type AssistantPlatform = 'windows' | 'desktop' | 'android';
/** `pending` shows the assistant at the next start; `done` never again by itself (Settings → General still opens it). */
export type FirstRunAssistantState = 'pending' | 'done';

export interface AssistantContext {
  kind: AssistantAvatarKind;
  platform: AssistantPlatform;
  /** Editor → Tracking → Ultra-light mouth-only mode: the camera is never opened. */
  mouthOnly: boolean;
}

const ALL_STEPS: readonly AssistantStep[] = ['welcome', 'avatarType', 'avatar', 'camera', 'microphone', 'calibrate', 'ready'];

/** The avatar types offered: VTube Studio (Live2D) runs on a PC only. */
export function assistantAvatarKinds(platform: AssistantPlatform): AssistantAvatarKind[] {
  return platform === 'android' ? ['vrm', 'png'] : ['vrm', 'vts', 'png'];
}

/**
 * Whether the camera (and so calibrating) belongs in the flow. A PNGTuber is voice-driven (its
 * Follow the head option opens a light camera session of its own), and mouth-only mode never
 * opens the camera.
 */
export function assistantUsesCamera(context: AssistantContext): boolean {
  return context.kind !== 'png' && !context.mouthOnly;
}

/** The steps of the flow for this avatar type and platform, in order. */
export function assistantSteps(context: AssistantContext): AssistantStep[] {
  const camera = assistantUsesCamera(context);
  return ALL_STEPS.filter((step) => (step !== 'camera' && step !== 'calibrate') || camera);
}

/** The step after `current` (the same step when it is the last; the first when `current` is not in the flow). */
export function nextAssistantStep(steps: readonly AssistantStep[], current: AssistantStep): AssistantStep {
  const index = steps.indexOf(current);
  if (index < 0) return steps[0] ?? 'welcome';
  return steps[Math.min(steps.length - 1, index + 1)];
}

export function previousAssistantStep(steps: readonly AssistantStep[], current: AssistantStep): AssistantStep {
  const index = steps.indexOf(current);
  return index <= 0 ? steps[0] ?? 'welcome' : steps[index - 1];
}

/**
 * A step that is not in the flow any more (the avatar type changed after a reload, say) maps to
 * the closest one that is, looking forward first so finished steps are not repeated.
 */
export function closestAssistantStep(steps: readonly AssistantStep[], wanted: AssistantStep): AssistantStep {
  if (steps.includes(wanted)) return wanted;
  const order = ALL_STEPS.indexOf(wanted);
  return steps.find((step) => ALL_STEPS.indexOf(step) > order) ?? steps[steps.length - 1] ?? 'welcome';
}

/** What the "ready for OBS" step says, as translation keys in order (the view adds the controls). */
export type ReadyTip = 'fraReadyWindowCapture' | 'fraReadyBackground' | 'fraReadyVirtualCamera' | 'fraReadyLeaveStream'
  | 'fraReadyAndroidRecord' | 'fraReadyAndroidPcCamera' | 'fraReadyVts';

export function assistantReadyTips(kind: AssistantAvatarKind, platform: AssistantPlatform): ReadyTip[] {
  if (kind === 'vts') return ['fraReadyVts'];
  if (platform === 'android') return ['fraReadyAndroidRecord', 'fraReadyAndroidPcCamera'];
  return platform === 'windows'
    ? ['fraReadyWindowCapture', 'fraReadyBackground', 'fraReadyVirtualCamera', 'fraReadyLeaveStream']
    : ['fraReadyWindowCapture', 'fraReadyBackground', 'fraReadyLeaveStream'];
}

/** Whether the last step offers to enter Stream mode (scene mode on a phone); VTube Studio is captured itself. */
export function assistantOffersStreamMode(kind: AssistantAvatarKind): boolean {
  return kind !== 'vts';
}

/** The raw web-storage entries a previous run of the app leaves behind (null when missing). */
export interface StorageSnapshot {
  applicationSettings: string | null;
  settings: string | null;
  profiles: string | null;
}

/**
 * A truly fresh install: no app-wide settings, no avatar settings and no saved avatar. The first
 * start of any older version writes at least one of them, so people upgrading never count as new.
 * An empty avatar list (`[]`, which loading the list writes on a first start) is no avatar.
 */
export function isFreshInstall(snapshot: StorageSnapshot): boolean {
  if (snapshot.applicationSettings !== null || snapshot.settings !== null) return false;
  if (snapshot.profiles === null) return true;
  try {
    const profiles = JSON.parse(snapshot.profiles) as unknown;
    return Array.isArray(profiles) && profiles.length === 0;
  } catch { return false; }
}

/**
 * The stored state, or the one to store when there is none yet (settings saved before 1.2.0, or
 * none at all): `pending` only on a fresh install.
 */
export function firstRunAssistantState(stored: unknown, freshInstall: boolean): FirstRunAssistantState {
  if (stored === 'pending' || stored === 'done') return stored;
  return freshInstall ? 'pending' : 'done';
}

/** What survives a reload mid-flow (creating a VTube Studio profile reloads the page). */
export interface AssistantResume {
  step: AssistantStep;
  kind: AssistantAvatarKind;
  /** The "Don't show again" tick. */
  dismiss: boolean;
  /** Opened from Settings rather than by itself on a first start. */
  manual: boolean;
}

export function parseAssistantResume(raw: string | null): AssistantResume | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<AssistantResume> | null;
    if (!value || typeof value !== 'object') return undefined;
    if (!ALL_STEPS.includes(value.step as AssistantStep)) return undefined;
    if (!(['vrm', 'png', 'vts'] as const).includes(value.kind as AssistantAvatarKind)) return undefined;
    return { step: value.step as AssistantStep, kind: value.kind as AssistantAvatarKind, dismiss: value.dismiss !== false, manual: value.manual === true };
  } catch { return undefined; }
}

/** What the camera and calibrate steps read from the tracker (TrackingDebugInfo, of either engine). */
export interface AssistantFaceSignals {
  /** The web engine's landmarks of the last face detection (the native engine sends none). */
  faceLandmarks?: ArrayLike<unknown>;
  /** The last face detection's blendshapes: both engines report them, and only while a face is found. */
  blendshapes?: ArrayLike<unknown>;
}

/**
 * `face` once the tracker sees a face, `running` while it looks for one, `off` without tracking.
 * The native engine sends no landmarks over the wire, so the blendshapes (empty without a face in
 * both engines) count too; landmarks alone were why it stayed on "looking for your face".
 */
export function assistantTrackingState(active: boolean, debug: AssistantFaceSignals | undefined): 'off' | 'running' | 'face' {
  if (!active) return 'off';
  return debug && ((debug.faceLandmarks?.length ?? 0) > 0 || (debug.blendshapes?.length ?? 0) > 0) ? 'face' : 'running';
}

/** The calibrate step: Calibrate is offered only while a face is seen (a pose without one is no resting pose). */
export function assistantCanCalibrate(state: 'off' | 'running' | 'face', calibration: 'idle' | 'running' | 'done'): boolean {
  return state === 'face' && calibration !== 'running';
}
