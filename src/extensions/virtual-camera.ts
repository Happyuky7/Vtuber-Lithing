import { invoke } from '@tauri-apps/api/core';
import type { AvatarRenderer } from '../app/renderer';
import type { VirtualCameraResolution } from '../app/settings';

export interface VirtualCameraOptions {
  backgroundColor: string;
  backgroundImage: string;
  resolution: VirtualCameraResolution;
  fps: 15 | 24 | 30 | 45 | 60 | 75 | 90 | 120;
  mirror: boolean;
}

interface WorkerReply {
  type: 'ready' | 'frame' | 'dropped';
  nv12?: ArrayBuffer;
  timestamp?: number;
}

/** Native camera producer. Frame composition and NV12 conversion run in a dedicated Worker. */
export class VirtualCameraOutput {
  private output?: HTMLCanvasElement;
  private worker?: Worker;
  private options?: VirtualCameraOptions;
  private lastFrame = -Infinity;
  private capturePending = false;
  private nativeWritePending = false;
  private queuedFrame?: { nv12: ArrayBuffer; timestamp: number; generation: number };
  private running = false;
  private previewVisible = false;
  private generation = 0;
  private backgroundLoad = 0;

  constructor(private readonly avatarRenderer: AvatarRenderer) {}

  get active(): boolean { return this.running; }
  get targetFps(): number { return this.running ? this.options?.fps ?? 0 : 0; }

  async start(options: VirtualCameraOptions): Promise<void> {
    await this.stop();
    const [width, height] = options.resolution.split('x').map(Number);
    await invoke('start_virtual_camera', { width, height, fps: options.fps });
    try {
      this.options = { ...options };
      this.output = document.createElement('canvas');
      this.output.className = 'virtual-camera-preview';
      this.output.width = width;
      this.output.height = height;
      this.output.hidden = !this.previewVisible;
      if (!('transferControlToOffscreen' in this.output)) throw new Error('Background camera processing is unavailable in this WebView.');
      const offscreen = this.output.transferControlToOffscreen();
      this.worker = new Worker(new URL('./virtual-camera-worker.ts', import.meta.url), { type: 'module' });
      const generation = this.generation;
      this.worker.onmessage = (event: MessageEvent<WorkerReply>) => this.handleWorkerReply(event.data, generation);
      this.worker.onerror = () => { if (generation === this.generation) this.capturePending = false; };
      this.worker.postMessage({
        type: 'init',
        canvas: offscreen,
        width,
        height,
        backgroundColor: options.backgroundColor,
        mirror: options.mirror
      }, [offscreen]);
      document.querySelector('#canvas-host')?.append(this.output);
      this.lastFrame = -Infinity;
      this.running = true;
      void this.loadBackground(options.backgroundImage);
    } catch (error) {
      await invoke('stop_virtual_camera').catch(() => undefined);
      this.releaseLocal();
      throw error;
    }
  }

  setPreviewVisible(visible: boolean): void {
    this.previewVisible = visible;
    if (this.output) this.output.hidden = !visible;
  }

  attachPreview(container: HTMLElement): void {
    if (this.output) container.append(this.output);
  }

  updateOptions(options: VirtualCameraOptions): void {
    const restart = this.active && (this.options?.resolution !== options.resolution || this.options.fps !== options.fps);
    const imageChanged = this.options?.backgroundImage !== options.backgroundImage;
    this.options = { ...options };
    this.worker?.postMessage({ type: 'options', backgroundColor: options.backgroundColor, mirror: options.mirror });
    if (imageChanged) void this.loadBackground(options.backgroundImage);
    if (restart) void this.start(options);
  }

  render(now: number): void {
    const worker = this.worker;
    if (!this.running || this.capturePending || !worker || !this.options) return;
    if (now - this.lastFrame < 1000 / this.options.fps) return;
    this.lastFrame = now;
    this.capturePending = true;
    const generation = this.generation;
    const timestamp = Math.round(now * 10_000);
    const [width, height] = this.options.resolution.split('x').map(Number);
    const source = this.avatarRenderer.renderer.domElement;
    const sourceAspect = source.width / source.height;
    const targetAspect = width / height;
    let cropX = 0;
    let cropY = 0;
    let cropWidth = source.width;
    let cropHeight = source.height;
    if (sourceAspect > targetAspect) {
      cropWidth = Math.max(1, Math.round(source.height * targetAspect));
      cropX = Math.round((source.width - cropWidth) / 2);
    } else if (sourceAspect < targetAspect) {
      cropHeight = Math.max(1, Math.round(source.width / targetAspect));
      cropY = Math.round((source.height - cropHeight) / 2);
    }
    void createImageBitmap(source, cropX, cropY, cropWidth, cropHeight, {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: 'low'
    })
      .then((bitmap) => {
        if (!this.running || generation !== this.generation || worker !== this.worker) {
          bitmap.close();
          return;
        }
        worker.postMessage({ type: 'frame', bitmap, timestamp }, [bitmap]);
      })
      .catch(() => { if (generation === this.generation) this.capturePending = false; });
  }

  async stop(): Promise<void> {
    const wasRunning = this.running;
    this.releaseLocal();
    if (wasRunning) await invoke('stop_virtual_camera').catch(() => undefined);
  }

  dispose(): void { void this.stop(); }

  private handleWorkerReply(reply: WorkerReply, generation: number): void {
    if (!this.running || generation !== this.generation) return;
    if (reply.type === 'ready' || reply.type === 'dropped') this.capturePending = false;
    if (reply.type !== 'frame' || !reply.nv12 || reply.timestamp === undefined) return;
    this.enqueueNativeFrame(reply.nv12, reply.timestamp, generation);
  }

  private enqueueNativeFrame(nv12: ArrayBuffer, timestamp: number, generation: number): void {
    if (!this.running || generation !== this.generation) return;
    if (this.nativeWritePending) {
      // Never build latency: retain only the newest converted frame while native IPC is busy.
      this.queuedFrame = { nv12, timestamp, generation };
      return;
    }

    this.nativeWritePending = true;
    void invoke('write_virtual_camera_frame', nv12, {
      headers: { 'x-frame-timestamp': String(timestamp) }
    })
      .catch(() => undefined)
      .finally(() => {
        if (generation !== this.generation) return;
        this.nativeWritePending = false;
        const next = this.queuedFrame;
        this.queuedFrame = undefined;
        if (next) this.enqueueNativeFrame(next.nv12, next.timestamp, next.generation);
      });
  }

  private releaseLocal(): void {
    this.generation++;
    this.backgroundLoad++;
    this.running = false;
    this.capturePending = false;
    this.nativeWritePending = false;
    this.queuedFrame = undefined;
    this.worker?.terminate();
    this.output?.remove();
    this.worker = undefined;
    this.output = undefined;
    this.lastFrame = -Infinity;
  }

  private async loadBackground(source: string): Promise<void> {
    const load = ++this.backgroundLoad;
    const worker = this.worker;
    if (!worker) return;
    if (!source) {
      worker.postMessage({ type: 'background' });
      return;
    }
    try {
      const image = new Image();
      image.decoding = 'async';
      image.src = source;
      await image.decode();
      const bitmap = await createImageBitmap(image);
      if (load !== this.backgroundLoad || worker !== this.worker) {
        bitmap.close();
        return;
      }
      worker.postMessage({ type: 'background', bitmap }, [bitmap]);
    } catch {
      if (load === this.backgroundLoad && worker === this.worker) worker.postMessage({ type: 'background' });
    }
  }
}