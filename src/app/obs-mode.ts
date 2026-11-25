import { getCurrentWindow } from '@tauri-apps/api/window';
import { LogicalSize, type PhysicalSize } from '@tauri-apps/api/dpi';

let previousWindowSize: PhysicalSize | undefined;
let streamTransition = false;

export async function setAlwaysOnTop(enabled: boolean): Promise<void> {
  try { await getCurrentWindow().setAlwaysOnTop(enabled); } catch { /* browser preview */ }
}

export async function setStreamMode(enabled: boolean, resolution: 'window' | `${number}x${number}` = 'window'): Promise<void> {
  if (streamTransition) return;
  streamTransition = true;
  document.body.classList.toggle('stream-mode', enabled);
  try {
    const currentWindow = getCurrentWindow();
    if (enabled) {
      previousWindowSize = await currentWindow.outerSize();
      await currentWindow.setMinSize(null);
      // Stream mode only hides the app UI. Keep the native title bar so the
      // window can still be dragged, minimized and closed while configuring OBS.
      await currentWindow.setDecorations(true);
      await resizeStreamWindow(resolution);
    } else if (previousWindowSize) {
      await currentWindow.setSize(previousWindowSize);
      await currentWindow.setMinSize(new LogicalSize(640, 360));
      previousWindowSize = undefined;
    }
  } catch { /* browser preview */ }
  finally { streamTransition = false; }
}

export async function resizeStreamWindow(resolution: 'window' | `${number}x${number}`): Promise<void> {
  if (resolution === 'window') return;
  const [width, height] = resolution.split('x').map(Number);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return;
  try { await getCurrentWindow().setSize(new LogicalSize(width, height)); } catch { /* browser preview */ }
}
