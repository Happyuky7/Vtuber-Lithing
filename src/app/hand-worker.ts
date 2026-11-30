/**
 * Runs MediaPipe's HandLandmarker off the main thread. A detection takes
 * 15-20 ms per hand even on a fast GPU, and on the main thread that time came
 * straight out of the render loop (and out of the face detection sharing it),
 * which starved both. Here it overlaps with rendering; the tracker sends the
 * newest camera frame whenever the previous one is done.
 */
import { FilesetResolver, HandLandmarker, type HandLandmarkerResult } from '@mediapipe/tasks-vision';

export interface HandDetectorOptions {
  numHands: number;
  minHandDetectionConfidence: number;
  minHandPresenceConfidence: number;
  minTrackingConfidence: number;
}

export type HandWorkerRequest =
  | { type: 'init'; wasmPath: string; modelPath: string; delegate: 'GPU' | 'CPU'; options: HandDetectorOptions }
  | { type: 'detect'; frame: VideoFrame | ImageBitmap; timestamp: number }
  | { type: 'options'; options: HandDetectorOptions };

export type HandWorkerReply =
  | { type: 'ready'; delegate: 'GPU' | 'CPU' }
  | { type: 'failed'; message: string }
  | { type: 'result'; timestamp: number; ms: number; result: Pick<HandLandmarkerResult, 'landmarks' | 'worldLandmarks' | 'handedness'> }
  | { type: 'dropped'; timestamp: number };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<HandWorkerRequest>) => void) | null;
  postMessage(message: HandWorkerReply): void;
};

let landmarker: HandLandmarker | undefined;
let lastTimestamp = -Infinity;

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === 'init') void initialize(message);
  else if (message.type === 'options') void landmarker?.setOptions(message.options).catch(() => undefined);
  else void detectFrame(message.frame, message.timestamp);
};

/**
 * MediaPipe takes a VideoFrame as it is, but the landmarks it gave for one
 * jittered about three times as much as for the same camera frame as an
 * ImageBitmap (measured on still hands), so frames are converted here first.
 */
async function detectFrame(frame: VideoFrame | ImageBitmap, timestamp: number): Promise<void> {
  if (!('displayWidth' in frame)) { detect(frame, timestamp); return; }
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(frame); } catch { frame.close(); scope.postMessage({ type: 'dropped', timestamp }); return; }
  frame.close();
  detect(bitmap, timestamp);
}

async function initialize(message: Extract<HandWorkerRequest, { type: 'init' }>): Promise<void> {
  try {
    // The ES module build of the WASM loader: a module worker cannot importScripts the classic one.
    const files = await FilesetResolver.forVisionTasks(message.wasmPath, true);
    const create = (delegate: 'GPU' | 'CPU') => HandLandmarker.createFromOptions(files, { ...message.options, runningMode: 'VIDEO', baseOptions: { modelAssetPath: message.modelPath, delegate } });
    let delegate = message.delegate;
    try {
      landmarker = await create(delegate);
    } catch (error) {
      if (delegate === 'CPU') throw error;
      delegate = 'CPU';
      landmarker = await create(delegate);
    }
    scope.postMessage({ type: 'ready', delegate });
  } catch (error) {
    scope.postMessage({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
  }
}

function detect(frame: VideoFrame | ImageBitmap, timestamp: number): void {
  try {
    // VIDEO mode needs strictly increasing timestamps.
    if (!landmarker || timestamp <= lastTimestamp) { scope.postMessage({ type: 'dropped', timestamp }); return; }
    lastTimestamp = timestamp;
    const start = performance.now();
    const result = landmarker.detectForVideo(frame, timestamp);
    scope.postMessage({ type: 'result', timestamp, ms: performance.now() - start, result: { landmarks: result.landmarks, worldLandmarks: result.worldLandmarks, handedness: result.handedness } });
  } catch {
    scope.postMessage({ type: 'dropped', timestamp });
  } finally {
    frame.close();
  }
}
