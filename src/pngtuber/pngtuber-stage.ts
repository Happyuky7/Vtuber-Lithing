import type { TrackingData } from '../app/face-tracker';
import { resolveSprite, type SpriteImages } from './sprite-set';

/**
 * Draws the sprite set on a plain 2D canvas.
 *
 * No three.js and no new dependency: a PNGTuber is two axes of state and a
 * bounce, so a 2D context is both the lightest and the most faithful way to
 * render it.
 */

export interface PngTuberOptions {
  /** Mic level above which the mouth counts as open. */
  threshold: number;
  /** Bounce height as a fraction of the sprite height. */
  bounce: number;
  /** Blink on a timer. A PNGTuber has no camera, so this is the only source. */
  autoBlink: boolean;
  /** Average seconds between blinks. */
  blinkEvery: number;
  scale: number;
  /** Position as a fraction of the stage, 0 being centred. */
  offsetX: number;
  offsetY: number;
}

export const defaultPngTuberOptions: PngTuberOptions = {
  threshold: 0.12,
  bounce: 0.045,
  autoBlink: true,
  blinkEvery: 3.6,
  scale: 0.85,
  offsetX: 0,
  offsetY: 0
};

const BLINK_DURATION = 0.11;

export class PngTuberStage {
  private canvas?: HTMLCanvasElement;
  private context?: CanvasRenderingContext2D;
  private observer?: ResizeObserver;
  private images: SpriteImages = {};

  private bob = 0;
  private talkPhase = 0;
  private blinkTimer = 2.5;
  private blinkFor = 0;

  private options: PngTuberOptions = { ...defaultPngTuberOptions };
  private onMoved?: (offsetX: number, offsetY: number) => void;

  constructor(private readonly host: HTMLElement) {}

  /** Reports a drag so the offsets can be persisted and the sliders synced. */
  setMoveListener(listener: (offsetX: number, offsetY: number) => void): void {
    this.onMoved = listener;
  }

  get ready(): boolean {
    return this.images.idle !== undefined;
  }

  setImages(images: SpriteImages): void {
    this.images = images;
    if (this.ready) this.ensureCanvas();
    this.resize();
  }

  private ensureCanvas(): void {
    if (this.canvas) return;
    const canvas = document.createElement('canvas');
    canvas.id = 'pngtuber-canvas';
    this.host.append(canvas);
    this.canvas = canvas;
    this.context = canvas.getContext('2d') ?? undefined;
    this.installDrag(canvas);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.host);
    document.body.classList.add('pngtuber-active');
    this.resize();
  }

  /**
   * Dragging moves the sprite. The listeners go on this canvas, which sits above
   * the 3D one, so installMouseControls() never sees these events.
   */
  private installDrag(canvas: HTMLCanvasElement): void {
    canvas.style.touchAction = 'none';
    let start: { x: number; y: number; offsetX: number; offsetY: number } | undefined;

    canvas.addEventListener('pointerdown', (event) => {
      start = { x: event.clientX, y: event.clientY, offsetX: this.options.offsetX, offsetY: this.options.offsetY };
      canvas.setPointerCapture(event.pointerId);
      canvas.style.cursor = 'grabbing';
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!start) return;
      const width = Math.max(1, this.host.clientWidth);
      const height = Math.max(1, this.host.clientHeight);
      const offsetX = Math.min(1, Math.max(-1, start.offsetX + (event.clientX - start.x) / width));
      const offsetY = Math.min(1, Math.max(-1, start.offsetY + (event.clientY - start.y) / height));
      this.options.offsetX = offsetX;
      this.options.offsetY = offsetY;
      this.onMoved?.(offsetX, offsetY);
    });
    const end = (event: PointerEvent) => {
      if (!start) return;
      start = undefined;
      canvas.style.cursor = 'grab';
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.style.cursor = 'grab';
  }

  private resize(): void {
    if (!this.canvas) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.context?.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  /**
   * @param mouthLevel Smoothed microphone level, 0..1.
   * @param tracking   Face tracking, used for real blinks when a camera is on.
   */
  update(delta: number, mouthLevel: number, tracking: TrackingData, options: PngTuberOptions): void {
    this.options = options;
    if (!this.ready || !this.context || !this.canvas) return;

    const talking = mouthLevel > options.threshold;

    // Blink from the camera when it is tracking, otherwise on a timer, which is
    // what PNGTubers without a camera have always done.
    const trackedBlink = Math.max(tracking.blinkLeft, tracking.blinkRight);
    let blinking = trackedBlink > 0.5;
    if (options.autoBlink && trackedBlink <= 0.01) {
      this.blinkTimer -= delta;
      if (this.blinkTimer <= 0) {
        this.blinkFor = BLINK_DURATION;
        // Irregular spacing reads as alive; a fixed interval reads as a machine,
        // so the configured average is jittered by +/-40%.
        this.blinkTimer = options.blinkEvery * (0.6 + Math.random() * 0.8);
      }
      if (this.blinkFor > 0) {
        this.blinkFor -= delta;
        blinking = true;
      }
    }

    // The signature bob: rises while talking, settles when quiet.
    this.talkPhase += delta * 14;
    const targetBob = talking ? (0.55 + 0.45 * Math.sin(this.talkPhase)) * mouthLevel : 0;
    this.bob += (targetBob - this.bob) * Math.min(1, delta * 18);

    const sprite = resolveSprite(this.images, talking, blinking);
    if (!sprite) return;

    const width = this.canvas.width / (this.context.getTransform().a || 1);
    const height = this.canvas.height / (this.context.getTransform().d || 1);
    this.context.clearRect(0, 0, width, height);

    const fit = Math.min(width / sprite.naturalWidth, height / sprite.naturalHeight) * options.scale;
    const drawWidth = sprite.naturalWidth * fit;
    const drawHeight = sprite.naturalHeight * fit;
    // Squash slightly as it rises, so the bounce has weight.
    const squash = 1 - this.bob * 0.06;
    const lift = this.bob * options.bounce * drawHeight;

    this.context.save();
    this.context.imageSmoothingQuality = 'high';
    this.context.drawImage(
      sprite,
      (width - drawWidth) / 2 + options.offsetX * width,
      (height - drawHeight * squash) / 2 - lift + options.offsetY * height,
      drawWidth,
      drawHeight * squash
    );
    this.context.restore();
  }

  /**
   * Renders the idle frame on its own to a data URL. Profiles store previews as
   * PNG data, the same as the 3D path does with its render.
   */
  captureThumbnail(width = 240, height = 180): string | undefined {
    const sprite = this.images.idle;
    if (!sprite) return undefined;
    const target = document.createElement('canvas');
    target.width = width;
    target.height = height;
    const context = target.getContext('2d');
    if (!context) return undefined;
    const fit = Math.min(width / sprite.naturalWidth, height / sprite.naturalHeight) * 0.94;
    const drawWidth = sprite.naturalWidth * fit;
    const drawHeight = sprite.naturalHeight * fit;
    context.imageSmoothingQuality = 'high';
    context.drawImage(sprite, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
    return target.toDataURL('image/png');
  }

  dispose(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    this.canvas?.remove();
    this.canvas = undefined;
    this.context = undefined;
    this.images = {};
    document.body.classList.remove('pngtuber-active');
  }
}
