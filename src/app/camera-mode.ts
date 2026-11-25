/**
 * Camera modes (Tracking → Camera mode): the resolution / frame rate / format
 * a camera is opened with, like VSeeFace's "Camera resolution / FPS" list.
 * Auto (no mode) keeps each engine's own choice: the web tracker asks for the
 * hand quality's size at 60 FPS ideal, the native one ranks the device's
 * formats itself (MJPEG first, never below 15 FPS).
 *
 * A mode is remembered per camera, by its label, in the machine settings.
 */

/** One camera mode. `format` ('MJPEG', 'YUYV', 'NV12'...) is only known to the native engine. */
export interface CameraModeSetting {
  format?: string;
  width: number;
  height: number;
  fps: number;
}

/** The modes the web engine offers when the camera's ranges allow them. */
const WEB_PRESETS: readonly CameraModeSetting[] = [
  { width: 640, height: 480, fps: 30 }, { width: 640, height: 480, fps: 60 },
  { width: 1280, height: 720, fps: 30 }, { width: 1280, height: 720, fps: 60 },
  { width: 1920, height: 1080, fps: 30 }, { width: 1920, height: 1080, fps: 60 }
];

/** `MJPEG:1280x720@30` or `1280x720@30` (the native CLI's --mode syntax); the select's option values. */
export function cameraModeKey(mode: CameraModeSetting): string {
  return `${mode.format ? `${mode.format}:` : ''}${mode.width}x${mode.height}@${mode.fps}`;
}

export function parseCameraMode(text: string): CameraModeSetting | undefined {
  const match = /^(?:([A-Za-z0-9]+):)?(\d+)x(\d+)@(\d+)$/.exec(text.trim());
  if (!match) return undefined;
  const mode: CameraModeSetting = { width: Number(match[2]), height: Number(match[3]), fps: Number(match[4]) };
  if (match[1]) mode.format = match[1].toUpperCase();
  return mode.width > 0 && mode.height > 0 && mode.fps > 0 ? mode : undefined;
}

/** "1280×720 · 30 FPS · MJPEG" (the format only when known). */
export function cameraModeLabel(mode: CameraModeSetting): string {
  return `${mode.width}×${mode.height} · ${mode.fps} FPS${mode.format ? ` · ${mode.format}` : ''}`;
}

/** Same size and rate, and the same format when both name one (a web mode matches any format). */
export function sameCameraMode(a: CameraModeSetting, b: CameraModeSetting): boolean {
  return a.width === b.width && a.height === b.height && a.fps === b.fps && (!a.format || !b.format || a.format === b.format);
}

/** A stored value, if it is a usable mode (settings edited by hand, older builds). */
export function validCameraMode(value: unknown): CameraModeSetting | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { format, width, height, fps } = value as Partial<CameraModeSetting>;
  const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 16384;
  if (!whole(width) || !whole(height) || !whole(fps)) return undefined;
  return typeof format === 'string' && /^[A-Za-z0-9]{1,12}$/.test(format) ? { format: format.toUpperCase(), width, height, fps } : { width, height, fps };
}

export function validCameraModes(value: unknown): Record<string, CameraModeSetting> {
  const modes: Record<string, CameraModeSetting> = {};
  if (!value || typeof value !== 'object') return modes;
  for (const [label, mode] of Object.entries(value as Record<string, unknown>)) {
    const valid = validCameraMode(mode);
    if (label && valid) modes[label] = valid;
  }
  return modes;
}

/**
 * The native list made readable: the device's modes, highest resolution
 * first, then rate, then format (MJPEG, YUYV, NV12, others); modes below
 * 5 FPS left out.
 */
export function sortNativeModes(modes: readonly CameraModeSetting[]): CameraModeSetting[] {
  const rank = (format?: string) => ['MJPEG', 'YUYV', 'NV12'].indexOf(format ?? '') + 1 || 9;
  return modes
    .filter((mode) => mode.fps >= 5)
    .sort((a, b) => b.width * b.height - a.width * a.height || b.fps - a.fps || rank(a.format) - rank(b.format));
}

/**
 * The web presets a camera's capability ranges allow (`MediaTrackCapabilities`
 * of the device or of its open track), largest first. Nothing without ranges.
 */
export function webCameraModes(capabilities: MediaTrackCapabilities | undefined): CameraModeSetting[] {
  const width = capabilities?.width, height = capabilities?.height, rate = capabilities?.frameRate;
  if (!width?.max || !height?.max || !rate?.max) return [];
  const fits = (value: number, range: ULongRange | DoubleRange) => value <= (range.max ?? 0) + 0.5 && value >= (range.min ?? 0) - 0.5;
  // Width and height may be swapped on a portrait device; the presets are landscape.
  return WEB_PRESETS
    .filter((mode) => fits(mode.width, width) && fits(mode.height, height) && fits(mode.fps, rate))
    .sort((a, b) => b.width * b.height - a.width * a.height || b.fps - a.fps);
}

/**
 * A camera's capability ranges without opening it: `InputDeviceInfo.getCapabilities()`
 * (Chromium / WebView2, once the page has camera permission).
 */
export async function webDeviceCapabilities(cameraId: string): Promise<MediaTrackCapabilities | undefined> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((device) => device.kind === 'videoinput');
    const device = (cameraId ? inputs.find((input) => input.deviceId === cameraId) : inputs[0]) as (MediaDeviceInfo & { getCapabilities?: () => MediaTrackCapabilities }) | undefined;
    return typeof device?.getCapabilities === 'function' ? device.getCapabilities() : undefined;
  } catch { return undefined; }
}

/** The label of camera `cameraId` ('' = the default, the first camera), the key its mode is stored under. */
export async function cameraLabel(cameraId: string): Promise<string> {
  try {
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'videoinput');
    return (cameraId ? inputs.find((input) => input.deviceId === cameraId) : inputs[0])?.label ?? '';
  } catch { return ''; }
}
