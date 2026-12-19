/**
 * "Who is using my camera?": when the camera cannot open because another app holds it, the
 * Rust command camera_users (src-tauri/src/camera_users.rs) names the apps using a camera and
 * this turns that into advice: "Zoom is using the camera: leave the call or turn its camera off".
 * It only informs (nothing is closed) and runs on this computer; nothing is sent anywhere.
 */
import type { Translate, TranslationKey } from '../locales';

export type CameraUserKind = 'obs' | 'streaming' | 'call' | 'browser' | 'vtuber' | 'effects' | 'webview' | 'other';

export interface CameraUser {
  /** A friendly name ("OBS Studio") or the program's file name. */
  name: string;
  /** The program's file name or package name. */
  process: string;
  pid?: number | null;
  kind: CameraUserKind;
}

export interface CameraUsersReport {
  /** Whether this system says which app uses the camera (Windows and Linux). */
  supported: boolean;
  users: CameraUser[];
}

/**
 * Whether an error from opening the camera means another app may hold it:
 * - `busy`: it says so (web: NotReadableError, Chromium's TrackStartError, "Could not start
 *   video source"; native: device busy, sharing violation, Media Foundation's "in use" codes);
 * - `maybe`: the camera did not open for a reason it does not give (worth a look, and only
 *   reported when an app is found);
 * - `other`: permission, no camera, a refused mode... another app is not the cause.
 */
export function classifyCameraError(error: unknown): 'busy' | 'maybe' | 'other' {
  const name = typeof error === 'object' && error !== null && 'name' in error ? String((error as { name: unknown }).name) : '';
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : String((error as { message?: unknown } | null)?.message ?? '');
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'busy';
  if (/could not start (video|camera) source|device (or resource )?busy|\bbusy\b|in use|being used|used by another|another (app|application|process)|ebusy|os error (16|32)|sharing violation|0x80070020|0xc00d3704|0xc00dabe[45]|0xa00f4243/i.test(text)) return 'busy';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'TypeError') return 'other';
  if (/permission|denied|not allowed|no camera|not found|no models?|model/i.test(text)) return 'other';
  if (/could not (open|start)|failed to (open|start)|cannot open|unable to open|camera|video source|device/i.test(text)) return 'maybe';
  return 'other';
}

const TIPS: Record<CameraUserKind, TranslationKey> = {
  obs: 'cameraUsersTipObs',
  streaming: 'cameraUsersTipStreaming',
  call: 'cameraUsersTipCall',
  browser: 'cameraUsersTipBrowser',
  vtuber: 'cameraUsersTipVtuber',
  effects: 'cameraUsersTipEffects',
  webview: 'cameraUsersTipOther',
  other: 'cameraUsersTipOther'
};

/** The advice for one kind of app. */
export function cameraUserTip(kind: CameraUserKind | string): TranslationKey {
  return TIPS[kind as CameraUserKind] ?? 'cameraUsersTipOther';
}

/**
 * The apps to name. `ownCameraOpen`: this app is tracking from a camera now, so a web view entry
 * (WebView2, WebKitGTK) may be this very app and is left out.
 */
export function relevantCameraUsers(report: CameraUsersReport | undefined, ownCameraOpen: boolean): CameraUser[] {
  if (!report?.supported) return [];
  return report.users.filter((user) => !(ownCameraOpen && user.kind === 'webview'));
}

/** One line per app: "Zoom is using the camera: leave the call or turn Zoom's camera off." */
export function describeCameraUsers(users: CameraUser[], t: Translate): string[] {
  return users.map((user) => {
    const name = user.name || user.process;
    const tip = t(cameraUserTip(user.kind)).replace(/\{name\}/g, name);
    return `${t('cameraUsersInUse').replace('{name}', name)}: ${tip}`;
  });
}

/**
 * What to say after a failed camera start, or undefined to keep the original error:
 * the apps found, or (for an error that said "busy" and no app was found) the generic advice.
 */
export function cameraBusyMessage(kind: 'busy' | 'maybe' | 'other', report: CameraUsersReport | undefined, t: Translate): string | undefined {
  if (kind === 'other') return undefined;
  const lines = describeCameraUsers(relevantCameraUsers(report, false), t);
  if (lines.length) return `${t('cameraUsersBusy')} ${lines.join(' · ')}`;
  return kind === 'busy' ? `${t('cameraUsersBusy')} ${t('cameraUsersNoneFound')}` : undefined;
}

/** The result of the one-click check (Camera assistant), for the line under its button. */
export function cameraUsersCheckResult(report: CameraUsersReport | undefined, ownCameraOpen: boolean, t: Translate): string {
  if (!report?.supported) return t('cameraUsersUnsupported');
  const lines = describeCameraUsers(relevantCameraUsers(report, ownCameraOpen), t);
  return lines.length ? lines.join(' · ') : t(ownCameraOpen ? 'cameraUsersNoneOthers' : 'cameraUsersNone');
}
