interface WakeLockSentinelLike { released: boolean; release(): Promise<void>; }

import { ensureMicrophonePermission } from '../app/android-microphone';
import { PublicFileWriter } from './public-storage';
import { setAppState } from '../app/host-state';

let wakeLock: WakeLockSentinelLike | undefined;
// Scene mode and the phone-camera link both keep the screen on; the lock is
// released only once neither needs it.
const wakeLockHolders = new Set<string>();

async function requestWakeLock(): Promise<void> {
  const api = (navigator as { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } }).wakeLock;
  if (!api || (wakeLock && !wakeLock.released)) return;
  try { wakeLock = await api.request('screen'); } catch { /* denied or unsupported */ }
}

async function releaseWakeLock(): Promise<void> {
  try { await wakeLock?.release(); } catch { /* already gone */ }
  wakeLock = undefined;
}

export async function holdScreenAwake(holder: string, enabled: boolean): Promise<void> {
  if (enabled) wakeLockHolders.add(holder);
  else wakeLockHolders.delete(holder);
  if (wakeLockHolders.size > 0) await requestWakeLock();
  else await releaseWakeLock();
}

// Android drops the lock whenever the webview is backgrounded, so re-arm on return.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && wakeLockHolders.size > 0 && (!wakeLock || wakeLock.released)) void requestWakeLock();
});

let sceneActive = false;

export function isSceneActive(): boolean {
  return sceneActive;
}

export async function setSceneMode(enabled: boolean): Promise<void> {
  sceneActive = enabled;
  document.body.classList.toggle('scene-mode', enabled);
  setAppState({ sceneMode: enabled });
  await holdScreenAwake('scene', enabled);
}

// With a background, MP4 first: MediaRecorder's WebM has no duration header, so
// gallery apps cannot seek it. H.264 has no alpha channel, though, so a recording
// without background needs VP9/VP8 WebM, which keeps the transparency.
const transparentMimeTypes = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8'
];
const candidateMimeTypes = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1,opus',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm'
];

function pickMimeType(transparent = false): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return [...(transparent ? transparentMimeTypes : []), ...candidateMimeTypes].find((type) => MediaRecorder.isTypeSupported(type));
}

export function recordingSupported(): boolean {
  return pickMimeType() !== undefined;
}

export interface SceneRecording {
  stop(): Promise<SceneRecordingResult>;
  startedAt: number;
}

export interface SceneRecordingResult {
  /** Empty when the recording was streamed straight to the public folder. */
  blob: Blob;
  fileName: string;
  durationMs: number;
  /** Absolute path in Documents/Vtuber-Lithing/Recordings when saved natively on Android. */
  savedPath?: string;
}

export interface SceneRecordingOptions {
  canvas: HTMLCanvasElement;
  fps: number;
  microphoneId?: string;
  withAudio: boolean;
  /** CSS color painted behind the avatar; omitted records with a transparent background. */
  background?: string;
  /** Output frame; omitted records the canvas at its own size. */
  size?: { width: number; height: number };
  videoBitsPerSecond?: number;
}

// ---- Recording quality, chosen in the Scene panel and remembered per device.

export type RecordingResolution = 'native' | '720' | '1080';
export type RecordingQuality = 'low' | 'medium' | 'high';
export type RecordingOrientation = 'auto' | 'portrait' | 'landscape';

export interface RecordingPreferences {
  resolution: RecordingResolution;
  fps: 30 | 60;
  quality: RecordingQuality;
  orientation: RecordingOrientation;
}

const preferencesKey = 'vtuber-lithing-recording-options';

export function loadRecordingPreferences(): RecordingPreferences {
  let stored: Partial<RecordingPreferences> = {};
  try { stored = JSON.parse(localStorage.getItem(preferencesKey) ?? '{}') as Partial<RecordingPreferences>; } catch { /* use defaults */ }
  return {
    resolution: stored.resolution === 'native' || stored.resolution === '720' ? stored.resolution : '1080',
    fps: stored.fps === 60 ? 60 : 30,
    quality: stored.quality === 'low' || stored.quality === 'high' ? stored.quality : 'medium',
    orientation: stored.orientation === 'portrait' || stored.orientation === 'landscape' ? stored.orientation : 'auto'
  };
}

export function saveRecordingPreferences(preferences: RecordingPreferences): void {
  try { localStorage.setItem(preferencesKey, JSON.stringify(preferences)); } catch { /* keep it for this session */ }
}

// H.264 rejects odd dimensions.
const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/**
 * The frame a recording is encoded at. "Follow device" keeps the stage's own
 * aspect; a forced orientation uses 16:9 the other way round and letterboxes
 * the stage into it rather than cropping the avatar.
 */
export function recordingFrameSize(source: { width: number; height: number }, preferences: RecordingPreferences): { width: number; height: number } {
  const portrait = preferences.orientation === 'auto' ? source.height > source.width : preferences.orientation === 'portrait';
  const long = Math.max(source.width, source.height);
  const short = Math.min(source.width, source.height);
  if (preferences.resolution === 'native') {
    return portrait ? { width: even(short), height: even(long) } : { width: even(long), height: even(short) };
  }
  const target = Number(preferences.resolution);
  const ratio = preferences.orientation === 'auto' ? long / Math.max(1, short) : 16 / 9;
  return portrait ? { width: even(target), height: even(target * ratio) } : { width: even(target * ratio), height: even(target) };
}

/** Megabits per second at 1080p and 30 fps, scaled by pixel count and frame rate. */
const qualityMbps: Record<RecordingQuality, number> = { low: 4, medium: 8, high: 16 };

export function recordingBitrate(size: { width: number; height: number }, fps: number, quality: RecordingQuality): number {
  const scale = (size.width * size.height) / (1920 * 1080) * (fps / 30);
  return Math.round(Math.max(1.5, qualityMbps[quality] * scale) * 1_000_000);
}

/**
 * The avatar canvas is cleared to transparent and the stage color is CSS, so a
 * recording with background -- or at a size other than the canvas -- is drawn
 * onto a second canvas every frame. Without a color the copy keeps its alpha.
 */
function compositeStream(source: HTMLCanvasElement, size: { width: number; height: number }, fps: number, color?: string): { stream: MediaStream; stop(): void } {
  const target = document.createElement('canvas');
  target.width = size.width;
  target.height = size.height;
  const context = target.getContext('2d', { alpha: !color })!;
  context.imageSmoothingQuality = 'high';
  let frame = 0;
  const draw = () => {
    // Contain: the whole stage always fits and any bars take the background.
    const scale = Math.min(target.width / Math.max(1, source.width), target.height / Math.max(1, source.height));
    const width = source.width * scale;
    const height = source.height * scale;
    if (color) {
      context.fillStyle = color;
      context.fillRect(0, 0, target.width, target.height);
    } else {
      context.clearRect(0, 0, target.width, target.height);
    }
    if (width > 0 && height > 0) context.drawImage(source, (target.width - width) / 2, (target.height - height) / 2, width, height);
    frame = requestAnimationFrame(draw);
  };
  draw();
  return { stream: target.captureStream(fps), stop: () => cancelAnimationFrame(frame) };
}

/**
 * Captures the live canvas. The microphone is grabbed through its own
 * getUserMedia call so the mouth tracker keeps its stream untouched.
 */
export async function startSceneRecording(options: SceneRecordingOptions): Promise<SceneRecording> {
  const mimeType = pickMimeType(!options.background);
  if (!mimeType) throw new Error('MediaRecorder is not available in this webview.');

  const { canvas } = options;
  const resized = options.size && (options.size.width !== canvas.width || options.size.height !== canvas.height);
  // A transparent take at the canvas size records the WebGL canvas itself.
  const composite = options.background || resized
    ? compositeStream(canvas, options.size ?? { width: even(canvas.width), height: even(canvas.height) }, options.fps, options.background)
    : undefined;
  const stream = composite?.stream ?? canvas.captureStream(options.fps);
  let audioStream: MediaStream | undefined;
  if (options.withAudio) {
    try {
      await ensureMicrophonePermission();
      audioStream = await navigator.mediaDevices.getUserMedia({
        audio: options.microphoneId ? { deviceId: { exact: options.microphoneId } } : true
      });
      for (const track of audioStream.getAudioTracks()) stream.addTrack(track);
    } catch { /* record silent rather than failing outright */ }
  }

  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: options.videoBitsPerSecond ?? 8_000_000 });
  const startedAt = Date.now();
  const extension = mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
  const stamp = new Date(startedAt).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `vtuber-scene-${stamp}.${extension}`;
  // On Android each second goes straight to disk, so long takes do not pile up in memory.
  const writer = await PublicFileWriter.open('recordings', fileName);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size === 0) return;
    if (writer) writer.write(event.data);
    else chunks.push(event.data);
  };
  recorder.start(1000);

  return {
    startedAt,
    stop: () => new Promise<SceneRecordingResult>((resolve, reject) => {
      recorder.onerror = () => reject(new Error('Recording failed.'));
      recorder.onstop = () => {
        for (const track of stream.getTracks()) track.stop();
        composite?.stop();
        for (const track of audioStream?.getTracks() ?? []) track.stop();
        const durationMs = Date.now() - startedAt;
        if (!writer) { resolve({ blob: new Blob(chunks, { type: mimeType }), fileName, durationMs }); return; }
        writer.finish().then((savedPath) => resolve({ blob: new Blob([], { type: mimeType }), fileName, durationMs, savedPath }), reject);
      };
      recorder.stop();
    })
  };
}

export type SaveOutcome = 'gallery' | 'shared' | 'downloaded';

/**
 * Natively streamed recordings are already in the gallery. Otherwise (desktop
 * preview, or native storage unavailable) offer the system share sheet first and
 * fall back to a blob download.
 */
export async function saveRecording(result: SceneRecordingResult): Promise<SaveOutcome> {
  if (result.savedPath) return 'gallery';
  const file = new File([result.blob], result.fileName, { type: result.blob.type });
  const shareApi = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean };
  if (typeof navigator.share === 'function' && shareApi.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: result.fileName });
      return 'shared';
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') throw error;
    }
  }
  const url = URL.createObjectURL(result.blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = result.fileName;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'downloaded';
}
