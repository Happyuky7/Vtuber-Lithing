/**
 * Android: the microphone needs the system permission (RECORD_AUDIO) before getUserMedia can open
 * it. MainActivity's bridge asks for it; this waits for the answer. Elsewhere (desktop, a browser,
 * an APK without the bridge) it returns at once and getUserMedia asks as usual.
 */
interface MicrophoneBridge {
  microphoneGranted?(): boolean;
  requestMicrophone?(): void;
  microphoneAnswered?(): boolean;
}

let pending: Promise<void> | undefined;

export function ensureMicrophonePermission(): Promise<void> {
  const bridge = (window as unknown as { VtuberLithingAndroid?: MicrophoneBridge }).VtuberLithingAndroid;
  if (!bridge?.microphoneGranted || !bridge.requestMicrophone || !bridge.microphoneAnswered) return Promise.resolve();
  try { if (bridge.microphoneGranted()) return Promise.resolve(); } catch { return Promise.resolve(); }
  // One system dialog at a time, however many places want the microphone.
  pending ??= (async () => {
    bridge.requestMicrophone!();
    const until = performance.now() + 120_000;
    while (performance.now() < until) {
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      if (bridge.microphoneGranted!() || bridge.microphoneAnswered!()) return;
    }
  })().finally(() => { pending = undefined; });
  return pending;
}
