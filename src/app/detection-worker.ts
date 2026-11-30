/**
 * Runs the face AND hand landmarkers off the main thread, on the same camera
 * frame. A face detection blocks about 7 ms and a hand one about 15 ms; on
 * the main thread that time came out of the render loop, which showed as a
 * hitch at every detection on a high refresh monitor. Hands alone in a
 * worker (hand-worker.ts) fell out of step with the face; here both come
 * back in one reply, measured on one frame, and are applied in one render
 * frame, so they cannot drift apart.
 */
import { FaceLandmarker, FilesetResolver, HandLandmarker, type FaceLandmarkerResult, type HandLandmarkerResult } from '@mediapipe/tasks-vision';
import type { HandDetectorOptions } from './hand-worker';

export type FaceDetectorOptions = Pick<Parameters<FaceLandmarker['setOptions']>[0], 'minFaceDetectionConfidence' | 'minFacePresenceConfidence' | 'minTrackingConfidence'>;

/** How the face's copy of the frame is lit up or toned down (see FaceTracker's low / high light modes). */
export type LightProcessing = 'none' | 'low' | 'high';

export type DetectionWorkerRequest =
  | { type: 'init'; wasmPath: string; faceModelPath: string; handModelPath: string; delegate: 'GPU' | 'CPU'; faceOptions: FaceDetectorOptions; handOptions: HandDetectorOptions }
  | { type: 'faceOptions'; options: FaceDetectorOptions }
  | { type: 'handOptions'; options: HandDetectorOptions }
  | { type: 'hands'; enabled: boolean; delegate: 'GPU' | 'CPU' }
  | { type: 'detect'; frame: ImageBitmap; timestamp: number; face: boolean; hands: boolean; light: LightProcessing; delegate: 'GPU' | 'CPU'; probe?: boolean };

export interface DetectionResult {
  type: 'result';
  /** When the frame was taken (the main thread's performance.now()). */
  timestamp: number;
  face?: Pick<FaceLandmarkerResult, 'faceLandmarks' | 'faceBlendshapes'>;
  faceMs: number;
  hands?: Pick<HandLandmarkerResult, 'landmarks' | 'worldLandmarks' | 'handedness'>;
  handMs: number;
  width: number;
  height: number;
  /** The processor the face ran on. */
  delegate: 'GPU' | 'CPU';
  /** Echoes a probe request (see FaceTracker.probeWorker). */
  probe?: boolean;
}

export type DetectionWorkerReply =
  | { type: 'ready'; delegate: 'GPU' | 'CPU' }
  | { type: 'handsReady'; delegate: 'GPU' | 'CPU' }
  | { type: 'failed'; message: string }
  | DetectionResult
  | { type: 'dropped'; timestamp: number };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<DetectionWorkerRequest>) => void) | null;
  postMessage(message: DetectionWorkerReply): void;
};

type Delegate = 'GPU' | 'CPU';

let files: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | undefined;
let init: Extract<DetectionWorkerRequest, { type: 'init' }> | undefined;
/**
 * Landmarkers per processor. The tracker can move detection from the GPU to the CPU while a game
 * keeps the GPU busy (see FaceTracker's automatic processor); keeping both loaded makes the switch
 * instant instead of pausing tracking while a model loads.
 */
const faces: Partial<Record<Delegate, FaceLandmarker>> = {};
const hands: Partial<Record<Delegate, HandLandmarker>> = {};
const starting = new Set<string>();
/** Landmarkers that could not be created here (a GPU the WebView refuses): not tried again. */
const failed = new Set<string>();
let handsWanted = false;
let faceOptions: FaceDetectorOptions | undefined;
const lastTimestamps = new Map<object, number>();
let lightCanvas: OffscreenCanvas | undefined;
let lightContext: OffscreenCanvasRenderingContext2D | null = null;
let meterCanvas: OffscreenCanvas | undefined;
let meterContext: OffscreenCanvasRenderingContext2D | null = null;
let lowLightBrightness = 1.38;

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === 'init') void initialize(message);
  else if (message.type === 'faceOptions') {
    faceOptions = message.options;
    for (const landmarker of Object.values(faces)) void landmarker?.setOptions(message.options).catch(() => undefined);
  } else if (message.type === 'handOptions') {
    if (init) init.handOptions = message.options;
    for (const landmarker of Object.values(hands)) void landmarker?.setOptions(message.options).catch(() => undefined);
  } else if (message.type === 'hands') {
    handsWanted = message.enabled;
    if (message.enabled && init) void loadHands(message.delegate).then((ready) => { if (ready) scope.postMessage({ type: 'handsReady', delegate: ready }); });
  } else detect(message);
};

/**
 * The module build of MediaPipe's WASM loader publishes its factory on the global scope when it is
 * first imported, and every landmarker created takes it away again; an import of the same module
 * does not run it twice, so a second landmarker found none ("ModuleFactory not set"). Put it back.
 */
async function restoreModuleFactory(): Promise<void> {
  const scopeWithFactory = self as unknown as { ModuleFactory?: unknown };
  if (scopeWithFactory.ModuleFactory || !files) return;
  const loader = await import(/* @vite-ignore */ files.wasmLoaderPath) as { default?: unknown };
  if (loader.default) scopeWithFactory.ModuleFactory = loader.default;
}

/** Loads the face landmarker for `delegate` (falling back to the CPU); resolves the processor it got, or undefined. */
async function loadFace(delegate: Delegate): Promise<Delegate | undefined> {
  if (faces[delegate]) return delegate;
  const key = `face:${delegate}`;
  if (failed.has(key)) return faces.CPU ? 'CPU' : undefined;
  if (!files || !init || starting.has(key)) return undefined;
  starting.add(key);
  try {
    await restoreModuleFactory();
    faces[delegate] = await FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: init.faceModelPath, delegate },
      runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: false, ...(faceOptions ?? init.faceOptions)
    });
    return delegate;
  } catch (error) {
    if (delegate === 'CPU') throw error;
    console.warn('Face landmarker on the GPU failed in the detection worker.', error);
    failed.add(key);
    starting.delete(key);
    return loadFace('CPU');
  } finally {
    starting.delete(key);
  }
}

async function loadHands(delegate: Delegate): Promise<Delegate | undefined> {
  if (hands[delegate]) return delegate;
  const key = `hands:${delegate}`;
  if (failed.has(key)) return delegate === 'GPU' && hands.CPU ? 'CPU' : undefined;
  if (!files || !init || starting.has(key)) return undefined;
  starting.add(key);
  try {
    await restoreModuleFactory();
    hands[delegate] = await HandLandmarker.createFromOptions(files, { ...init.handOptions, runningMode: 'VIDEO', baseOptions: { modelAssetPath: init.handModelPath, delegate } });
    return delegate;
  } catch (error) {
    console.warn(`Hand landmarker on the ${delegate} failed in the detection worker.`, error);
    failed.add(key);
    starting.delete(key);
    return delegate === 'GPU' ? loadHands('CPU') : undefined;
  } finally {
    starting.delete(key);
  }
}

async function initialize(message: Extract<DetectionWorkerRequest, { type: 'init' }>): Promise<void> {
  init = message;
  try {
    // The ES module build of the WASM loader: a module worker cannot importScripts the classic one.
    files = await FilesetResolver.forVisionTasks(message.wasmPath, true);
    const delegate = await loadFace(message.delegate);
    if (!delegate) throw new Error('No face landmarker');
    scope.postMessage({ type: 'ready', delegate });
  } catch (error) {
    scope.postMessage({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
  }
}

/** The landmarker for `delegate`, loading it in the background if needed and using the other one meanwhile. */
function pick<T>(set: Partial<Record<Delegate, T>>, delegate: Delegate, load: (delegate: Delegate) => Promise<unknown>): [T, Delegate] | undefined {
  const wanted = set[delegate];
  if (wanted) return [wanted, delegate];
  void load(delegate).catch(() => undefined);
  const other: Delegate = delegate === 'GPU' ? 'CPU' : 'GPU';
  const fallback = set[other];
  return fallback ? [fallback, other] : undefined;
}

/** VIDEO mode needs strictly increasing timestamps per landmarker. */
function fresh(landmarker: object, timestamp: number): boolean {
  if (timestamp <= (lastTimestamps.get(landmarker) ?? -Infinity)) return false;
  lastTimestamps.set(landmarker, timestamp);
  return true;
}

function detect(message: Extract<DetectionWorkerRequest, { type: 'detect' }>): void {
  const { frame, timestamp } = message;
  try {
    const reply: DetectionResult = { type: 'result', timestamp, faceMs: 0, handMs: 0, width: frame.width, height: frame.height, delegate: message.delegate, probe: message.probe };
    const face = message.face ? pick(faces, message.delegate, loadFace) : undefined;
    if (face && fresh(face[0], timestamp)) {
      const input = message.light === 'none' ? frame : processLight(frame, message.light);
      const start = performance.now();
      const result = face[0].detectForVideo(input, timestamp);
      reply.faceMs = performance.now() - start;
      reply.face = { faceLandmarks: result.faceLandmarks, faceBlendshapes: result.faceBlendshapes };
      reply.delegate = face[1];
    }
    const hand = message.hands && handsWanted ? pick(hands, message.delegate, loadHands) : undefined;
    if (hand && fresh(hand[0], timestamp)) {
      // The camera frame as it is: the face's light filter (blur, desaturation) only costs hands detail.
      const start = performance.now();
      // A hand detection that throws must not take this frame's face with it.
      try {
        const result = hand[0].detectForVideo(frame, timestamp);
        reply.hands = { landmarks: result.landmarks, worldLandmarks: result.worldLandmarks, handedness: result.handedness };
      } catch (error) {
        console.warn('Hand detection failed in the detection worker.', error);
      }
      reply.handMs = performance.now() - start;
    }
    scope.postMessage(reply);
  } catch {
    scope.postMessage({ type: 'dropped', timestamp });
  } finally {
    frame.close();
  }
}

/** The same filter the main thread uses for the face in low / high light (FaceTracker.update). */
function processLight(frame: ImageBitmap, light: LightProcessing): OffscreenCanvas | ImageBitmap {
  // The camera's own proportions (see FaceTracker.update): a squeezed face reads the eyes wrong.
  const height = Math.round(640 * (frame.height / Math.max(1, frame.width)));
  lightCanvas ??= new OffscreenCanvas(640, height);
  lightContext ??= lightCanvas.getContext('2d');
  const context = lightContext;
  if (!context) return frame;
  if (lightCanvas.height !== height) lightCanvas.height = height;
  if (light === 'low') {
    const luminance = measureLuminance(frame);
    const targetBrightness = Math.min(2.45, Math.max(1.12, 0.42 / Math.max(0.08, luminance)));
    lowLightBrightness += (targetBrightness - lowLightBrightness) * 0.16;
    const contrast = Math.min(1.2, Math.max(1.04, 1.04 + Math.max(0, 0.34 - luminance) * 0.48));
    const blur = lowLightBrightness > 1.8 ? 0.65 : 0.42;
    context.filter = `blur(${blur.toFixed(2)}px) brightness(${lowLightBrightness.toFixed(2)}) contrast(${contrast.toFixed(2)}) saturate(0.78)`;
  } else {
    context.filter = 'brightness(0.72) contrast(1.1) saturate(0.9)';
  }
  context.drawImage(frame, 0, 0, 640, height);
  context.filter = 'none';
  return lightCanvas;
}

function measureLuminance(frame: ImageBitmap): number {
  meterCanvas ??= new OffscreenCanvas(32, 24);
  meterContext ??= meterCanvas.getContext('2d', { willReadFrequently: true });
  const context = meterContext;
  if (!context) return 0.3;
  context.drawImage(frame, 0, 0, 32, 24);
  const pixels = context.getImageData(4, 2, 24, 20).data;
  let luminance = 0;
  for (let index = 0; index < pixels.length; index += 4) luminance += pixels[index] * 0.2126 + pixels[index + 1] * 0.7152 + pixels[index + 2] * 0.0722;
  return luminance / (pixels.length / 4) / 255;
}
