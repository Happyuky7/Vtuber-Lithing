import type { TrackingData } from '../app/face-tracker';
import { headFollowTarget, restingHead, stepHeadFollow, type HeadOffset } from './head-follow';
import { resolveSprite, type PngAccessory, type PngExpression, type SpriteImages } from './sprite-set';
import { pickVowelFrame, type PngVowel, type VowelFrames } from './vowel-mouth';

/** Decoded vowel frames for the base set. */
export type VowelImages = Partial<Record<PngVowel, VowelFrames<HTMLImageElement>>>;

/** An accessory ready to draw: its settings plus the decoded image. */
export interface AccessoryLayer {
  accessory: PngAccessory;
  image: HTMLImageElement;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  size: number;
  spin: number;
  glyph: string;
  color: string;
}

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
  /** Follow the head with the camera (experimental, 1.2.0). Off for rigs saved before. */
  headFollow: boolean;
  /** Largest tilt in degrees. */
  headTilt: number;
  /** Largest shift as a fraction of the sprite's drawn size. */
  headShift: number;
  /** 0 follows at once, 1 eases slowly. */
  headSmoothing: number;
  /** Vowel mouths from the microphone (experimental, 1.2.0). Off for rigs saved before. */
  vowelMouths: boolean;
  /** Seconds a new vowel has to be heard before the mouth changes. */
  vowelHold: number;
  /** Scales the expected formants: lower for a deep voice, higher for a high one. */
  vowelVoice: number;
  /** Auto voice (1.2.0): set vowelVoice from the pitch of the first seconds of speech. */
  vowelVoiceAuto: boolean;
}

interface Box { left: number; top: number; width: number; height: number; }

export const defaultPngTuberOptions: PngTuberOptions = {
  threshold: 0.12,
  bounce: 0.045,
  autoBlink: true,
  blinkEvery: 3.6,
  scale: 0.85,
  offsetX: 0,
  offsetY: 0,
  headFollow: false,
  headTilt: 12,
  headShift: 0.06,
  headSmoothing: 0.5,
  vowelMouths: false,
  vowelHold: 0.08,
  vowelVoice: 1,
  vowelVoiceAuto: true
};

/** Where the sprite turns about, as a fraction of its height from the top: low, like a neck. */
const HEAD_PIVOT = 0.85;

const BLINK_DURATION = 0.11;
/** A reaction jump: seconds in the air and peak height as a fraction of the sprite height. */
const JUMP_DURATION = 0.55;
const JUMP_HEIGHT = 0.16;
const PARTICLE_LIFE = 1.6;
const MAX_PARTICLES = 160;
const particleGlyphs = ['★', '♥', '♪', '✦'];
const particleColors = ['#ffd45e', '#ff7aa8', '#8fd3ff', '#b78cff', '#7dffb0'];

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

  // Experimental 1.2.0 modules. All empty by default, which draws exactly as before.
  private expressionImages: Partial<Record<PngExpression, SpriteImages>> = {};
  private expression: PngExpression | undefined;
  private accessories: AccessoryLayer[] = [];
  private jumpTime = -1;
  private particles: Particle[] = [];
  private pendingBursts = 0;
  private head: HeadOffset = { ...restingHead };
  private vowelImages: VowelImages = {};
  private vowel: PngVowel | undefined;

  constructor(private readonly host: HTMLElement) {}

  get ready(): boolean {
    return this.images.idle !== undefined;
  }

  setImages(images: SpriteImages): void {
    this.images = images;
    if (this.ready) this.ensureCanvas();
    this.resize();
  }

  /** Sprite sets per emotion; an emotion without an idle image is ignored. */
  setExpressionImages(images: Partial<Record<PngExpression, SpriteImages>>): void {
    this.expressionImages = images;
  }

  /** The emotion shown, or undefined for the base set. */
  setExpression(expression: PngExpression | undefined): void {
    this.expression = expression;
  }

  /** Talking frames per vowel for the base set (experimental). */
  setVowelImages(images: VowelImages): void {
    this.vowelImages = images;
  }

  /** The vowel heard now, or undefined for the normal talking frame. */
  setVowel(vowel: PngVowel | undefined): void {
    this.vowel = vowel;
  }

  setAccessories(layers: AccessoryLayer[]): void {
    this.accessories = layers;
  }

  /** A hop, for stream reactions. Restarts if one is under way. */
  jump(): void {
    this.jumpTime = 0;
  }

  /** A burst of particles from the sprite, for stream reactions. */
  burst(count = 26): void {
    this.pendingBursts += count;
  }

  private ensureCanvas(): void {
    if (this.canvas) return;
    const canvas = document.createElement('canvas');
    canvas.id = 'pngtuber-canvas';
    this.host.append(canvas);
    this.canvas = canvas;
    this.context = canvas.getContext('2d') ?? undefined;
    // Not draggable: it stays where the position sliders put it, also while streaming. The
    // canvas still takes the pointer, so the hidden 3D avatar under it is never moved either.
    canvas.style.touchAction = 'none';
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    document.body.classList.add('pngtuber-active');
    this.resize();
  }

  private resize(): void {
    if (!this.canvas) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    // The canvas's own box (CSS sizes it: the whole stage, or a framed box in the editor).
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    this.context?.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  /**
   * @param mouthLevel Smoothed microphone level, 0..1.
   * @param tracking   Face tracking, used for real blinks when a camera is on.
   * @param head       The head pose for Follow the head, or undefined while no camera tracks it.
   */
  update(delta: number, mouthLevel: number, tracking: TrackingData, options: PngTuberOptions, head?: TrackingData): void {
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

    const emotion = this.expression ? this.expressionImages[this.expression] : undefined;
    // An emotion degrades within its own set (its idle stands in for a missing frame), so the
    // face never flips back to neutral mid-sentence; without its idle the base set is used.
    // Vowel mouths belong to the base set: an emotion keeps its own talking frames. A vowel
    // without an image (or none heard yet) uses the normal talking frame.
    const vowelSprite = !emotion?.idle && talking && options.vowelMouths ? pickVowelFrame(this.vowelImages, this.vowel, blinking, this.images.talkBlink) : undefined;
    const sprite = vowelSprite ?? (emotion?.idle ? resolveSprite(emotion, talking, blinking) : resolveSprite(this.images, talking, blinking));
    if (!sprite) return;

    const width = this.canvas.width / (this.context.getTransform().a || 1);
    const height = this.canvas.height / (this.context.getTransform().d || 1);
    this.context.clearRect(0, 0, width, height);

    const fit = Math.min(width / sprite.naturalWidth, height / sprite.naturalHeight) * options.scale;
    const drawWidth = sprite.naturalWidth * fit;
    const drawHeight = sprite.naturalHeight * fit;
    // Squash slightly as it rises, so the bounce has weight.
    const squash = 1 - this.bob * 0.06;
    let lift = this.bob * options.bounce * drawHeight;
    if (this.jumpTime >= 0) {
      this.jumpTime += delta;
      if (this.jumpTime >= JUMP_DURATION) this.jumpTime = -1;
      else lift += Math.sin((this.jumpTime / JUMP_DURATION) * Math.PI) * JUMP_HEIGHT * drawHeight;
    }

    // Follow the head: off, it stays exactly at rest; without tracking it eases back to rest.
    this.head = options.headFollow
      ? stepHeadFollow(this.head, headFollowTarget(head, { tilt: options.headTilt, shift: options.headShift, smoothing: options.headSmoothing }), delta, options.headSmoothing)
      : restingHead; // Never written to (stepHeadFollow returns a new offset): no allocation per frame while off.

    const box: Box = {
      left: (width - drawWidth) / 2 + options.offsetX * width + this.head.shiftX * drawWidth,
      top: (height - drawHeight * squash) / 2 - lift + options.offsetY * height + this.head.shiftY * drawHeight,
      width: drawWidth,
      height: drawHeight * squash
    };

    this.context.save();
    this.context.imageSmoothingQuality = 'high';
    if (this.head.tilt) {
      // Sprite and accessories turn together, so the accessories stay where they were placed on it.
      const pivotX = box.left + box.width / 2;
      const pivotY = box.top + box.height * HEAD_PIVOT;
      this.context.translate(pivotX, pivotY);
      this.context.rotate((this.head.tilt * Math.PI) / 180);
      this.context.translate(-pivotX, -pivotY);
    }
    this.drawAccessories(true, box);
    this.context.drawImage(sprite, box.left, box.top, box.width, box.height);
    this.drawAccessories(false, box);
    this.context.restore();

    this.updateParticles(delta, box);
  }

  private drawAccessories(behind: boolean, box: Box): void {
    const context = this.context;
    if (!context) return;
    for (const { accessory, image } of this.accessories) {
      if (!accessory.visible || accessory.behind !== behind || !image.naturalWidth) continue;
      const width = box.width * accessory.scale;
      const height = width * (image.naturalHeight / image.naturalWidth);
      context.save();
      context.translate(box.left + box.width * (0.5 + accessory.x), box.top + box.height * (0.5 + accessory.y));
      context.rotate((accessory.rotation * Math.PI) / 180);
      context.drawImage(image, -width / 2, -height / 2, width, height);
      context.restore();
    }
  }

  private updateParticles(delta: number, box: Box): void {
    const context = this.context;
    if (!context) return;
    for (; this.pendingBursts > 0 && this.particles.length < MAX_PARTICLES; this.pendingBursts--) {
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 0.9;
      const speed = box.height * (0.6 + Math.random() * 0.7);
      this.particles.push({
        x: box.left + box.width * (0.3 + Math.random() * 0.4),
        y: box.top + box.height * (0.25 + Math.random() * 0.2),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: PARTICLE_LIFE * (0.7 + Math.random() * 0.3),
        size: Math.max(10, box.height * (0.04 + Math.random() * 0.04)),
        spin: (Math.random() - 0.5) * 4,
        glyph: particleGlyphs[Math.floor(Math.random() * particleGlyphs.length)],
        color: particleColors[Math.floor(Math.random() * particleColors.length)]
      });
    }
    this.pendingBursts = 0;
    if (!this.particles.length) return;
    const gravity = box.height * 1.4;
    context.save();
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    this.particles = this.particles.filter((particle) => {
      particle.life -= delta;
      if (particle.life <= 0) return false;
      particle.vy += gravity * delta;
      particle.x += particle.vx * delta;
      particle.y += particle.vy * delta;
      context.globalAlpha = Math.min(1, particle.life / (PARTICLE_LIFE * 0.4));
      context.fillStyle = particle.color;
      context.font = `${Math.round(particle.size)}px sans-serif`;
      context.save();
      context.translate(particle.x, particle.y);
      context.rotate(particle.spin * (PARTICLE_LIFE - particle.life));
      context.fillText(particle.glyph, 0, 0);
      context.restore();
      return true;
    });
    context.restore();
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
    // A cross-origin sprite taints the canvas; no thumbnail then, but the profile must still be saved.
    try { return target.toDataURL('image/png'); }
    catch { return undefined; }
  }

  dispose(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    this.canvas?.remove();
    this.canvas = undefined;
    this.context = undefined;
    this.images = {};
    this.expressionImages = {};
    this.expression = undefined;
    this.accessories = [];
    this.jumpTime = -1;
    this.particles = [];
    this.pendingBursts = 0;
    this.head = { ...restingHead };
    this.vowelImages = {};
    this.vowel = undefined;
    document.body.classList.remove('pngtuber-active');
  }
}
