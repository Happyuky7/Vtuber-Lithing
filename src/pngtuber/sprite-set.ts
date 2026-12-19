import { defaultPngTuberOptions, type PngTuberOptions } from './pngtuber-stage';
import { isPngVowel, type PngVowel, type VowelFrames } from './vowel-mouth';

/**
 * The classic PNGTuber sprite set: mouth open/closed crossed with eyes
 * open/closed. Only the idle frame is required -- everything else falls back to
 * it, so a single image already works and a four-image set is the full rig.
 *
 * Each rig is stored under its own key rather than in AppSettings. PNGTuber is a
 * separate module from the 3D path, so its data stays inside it and a profile
 * only carries the link, as `png://<configId>` in its `path`.
 */

export type SpriteSlot = 'idle' | 'talk' | 'blink' | 'talkBlink';

export const spriteSlots: readonly SpriteSlot[] = ['idle', 'talk', 'blink', 'talkBlink'];

export type SpritePaths = Partial<Record<SpriteSlot, string>>;

/** The emotions a rig can carry a sprite set for (experimental, 1.2.0). */
export type PngExpression = 'happy' | 'angry' | 'sad' | 'surprised';

export const pngExpressions: readonly PngExpression[] = ['happy', 'angry', 'sad', 'surprised'];

export function isPngExpression(value: unknown): value is PngExpression {
  return typeof value === 'string' && (pngExpressions as readonly string[]).includes(value);
}

/** A sprite set for one emotion plus the in-window key that switches to it ('' = none). */
export interface ExpressionSet {
  paths: SpritePaths;
  key: string;
}

/**
 * An image drawn over (or behind) the sprite (experimental, 1.2.0). Position and size are
 * relative to the sprite as drawn, so it follows the bounce, the scale and the position sliders.
 */
export interface PngAccessory {
  id: string;
  name: string;
  path: string;
  /** In-window key that shows or hides it ('' = none). */
  key: string;
  visible: boolean;
  /** Centre, as a fraction of the sprite's drawn width / height from the sprite's centre. */
  x: number;
  y: number;
  /** Width as a fraction of the sprite's drawn width. */
  scale: number;
  /** Degrees, clockwise. */
  rotation: number;
  /** Drawn under the sprite instead of over it (a held sign behind the body, a cape). */
  behind: boolean;
}

export interface PngTuberConfig {
  paths: SpritePaths;
  options: PngTuberOptions;
  /** Added in 1.2.0; rigs saved before load with none, which draws exactly as before. */
  expressions: Partial<Record<PngExpression, ExpressionSet>>;
  /** Added in 1.2.0; empty for older rigs. */
  accessories: PngAccessory[];
  /**
   * Vowel mouths (experimental, 1.2.0): talking frames per vowel for the base set. Added in
   * 1.2.0; empty for older rigs, and only used while `options.vowelMouths` is on.
   */
  vowels: Partial<Record<PngVowel, VowelFramePaths>>;
}

export type VowelFramePaths = VowelFrames<string>;

export function emptyConfig(): PngTuberConfig {
  return { paths: {}, options: { ...defaultPngTuberOptions }, expressions: {}, accessories: [], vowels: {} };
}

const configPrefix = 'vtuber-lite-pngtuber:';
const pathPrefix = 'png://';

export function isPngTuberPath(path: string): boolean {
  return path.startsWith(pathPrefix);
}

export function pngTuberPath(configId: string): string {
  return `${pathPrefix}${configId}`;
}

export function configIdFromPath(path: string): string | undefined {
  return isPngTuberPath(path) ? path.slice(pathPrefix.length) : undefined;
}

export function newConfigId(): string {
  return crypto.randomUUID();
}

function cleanPaths(stored: unknown): SpritePaths {
  const source = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  return spriteSlots.reduce<SpritePaths>((result, slot) => {
    const value = source[slot];
    if (typeof value === 'string' && value) result[slot] = value;
    return result;
  }, {});
}

function finite(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function cleanExpressions(stored: unknown): PngTuberConfig['expressions'] {
  const result: PngTuberConfig['expressions'] = {};
  if (!stored || typeof stored !== 'object') return result;
  for (const [name, value] of Object.entries(stored as Record<string, unknown>)) {
    if (!isPngExpression(name) || !value || typeof value !== 'object') continue;
    const entry = value as Partial<ExpressionSet>;
    const paths = cleanPaths(entry.paths);
    const key = typeof entry.key === 'string' ? entry.key : '';
    if (Object.keys(paths).length || key) result[name] = { paths, key };
  }
  return result;
}

/** Keeps the vowels with at least one image path; anything else is dropped. */
export function cleanVowels(stored: unknown): PngTuberConfig['vowels'] {
  const result: PngTuberConfig['vowels'] = {};
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return result;
  for (const [name, value] of Object.entries(stored as Record<string, unknown>)) {
    if (!isPngVowel(name) || !value || typeof value !== 'object') continue;
    const entry = value as Record<string, unknown>;
    const frames: VowelFramePaths = {};
    if (typeof entry.talk === 'string' && entry.talk) frames.talk = entry.talk;
    if (typeof entry.talkBlink === 'string' && entry.talkBlink) frames.talkBlink = entry.talkBlink;
    if (frames.talk || frames.talkBlink) result[name] = frames;
  }
  return result;
}

export function newAccessory(path: string, name: string): PngAccessory {
  return { id: crypto.randomUUID(), name, path, key: '', visible: true, x: 0, y: -0.35, scale: 0.5, rotation: 0, behind: false };
}

function cleanAccessories(stored: unknown): PngAccessory[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((value): PngAccessory[] => {
    if (!value || typeof value !== 'object') return [];
    const entry = value as Partial<PngAccessory>;
    if (typeof entry.path !== 'string' || !entry.path) return [];
    return [{
      id: typeof entry.id === 'string' && entry.id ? entry.id : crypto.randomUUID(),
      name: typeof entry.name === 'string' ? entry.name : '',
      path: entry.path,
      key: typeof entry.key === 'string' ? entry.key : '',
      visible: entry.visible !== false,
      x: finite(entry.x, 0, -1.5, 1.5),
      y: finite(entry.y, -0.35, -1.5, 1.5),
      scale: finite(entry.scale, 0.5, 0.02, 3),
      rotation: finite(entry.rotation, 0, -180, 180),
      behind: entry.behind === true
    }];
  });
}

/** Options over the defaults; Follow the head (1.2.0) is off for rigs saved before it, which draw as they did. */
function cleanOptions(stored: unknown): PngTuberOptions {
  const raw: Partial<PngTuberOptions> = stored && typeof stored === 'object' ? stored as Partial<PngTuberOptions> : {};
  const options: PngTuberOptions = { ...defaultPngTuberOptions, ...raw };
  const defaults = defaultPngTuberOptions;
  return {
    ...options,
    headFollow: options.headFollow === true,
    headTilt: finite(options.headTilt, defaults.headTilt, 0, 30),
    headShift: finite(options.headShift, defaults.headShift, 0, 0.25),
    headSmoothing: finite(options.headSmoothing, defaults.headSmoothing, 0, 1),
    // Vowel mouths (1.2.0): off for rigs saved before it.
    vowelMouths: options.vowelMouths === true,
    vowelHold: finite(options.vowelHold, defaults.vowelHold, 0, 0.4),
    vowelVoice: finite(options.vowelVoice, defaults.vowelVoice, 0.8, 1.3),
    // Auto voice (added in a 1.2.0 beta): on, unless an earlier rig had its Voice slider moved by hand.
    vowelVoiceAuto: typeof raw.vowelVoiceAuto === 'boolean' ? raw.vowelVoiceAuto : finite(options.vowelVoice, defaults.vowelVoice, 0.8, 1.3) === defaults.vowelVoice
  };
}

/** Reads a rig. Fields added later get their defaults, so rigs saved by older versions load unchanged. */
export function loadConfig(configId: string): PngTuberConfig {
  try {
    const stored = JSON.parse(localStorage.getItem(configPrefix + configId) ?? '{}') as Partial<PngTuberConfig>;
    return {
      paths: cleanPaths(stored.paths),
      options: cleanOptions(stored.options),
      expressions: cleanExpressions(stored.expressions),
      accessories: cleanAccessories(stored.accessories),
      vowels: cleanVowels(stored.vowels)
    };
  } catch {
    return emptyConfig();
  }
}

/** Every file a rig points at, for the imported-files library (files in use are kept). */
export function configFilePaths(config: Partial<PngTuberConfig>): string[] {
  const paths = Object.values(cleanPaths(config.paths));
  for (const set of Object.values(cleanExpressions(config.expressions))) paths.push(...Object.values(set?.paths ?? {}));
  for (const accessory of cleanAccessories(config.accessories)) paths.push(accessory.path);
  for (const frames of Object.values(cleanVowels(config.vowels))) paths.push(...Object.values(frames ?? {}).filter((path): path is string => !!path));
  return paths;
}

export function saveConfig(configId: string, config: PngTuberConfig): void {
  try { localStorage.setItem(configPrefix + configId, JSON.stringify(config)); }
  catch { /* private mode */ }
}

export function deleteConfig(configId: string): void {
  try { localStorage.removeItem(configPrefix + configId); }
  catch { /* nothing to clean up */ }
}

export type SpriteImages = Partial<Record<SpriteSlot, HTMLImageElement>>;

function decodeImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener('load', () => resolve(image));
    image.addEventListener('error', () => reject(new Error(`Could not load ${src}`)));
    image.src = src;
  });
}

/**
 * An image straight from the asset protocol is cross-origin to the page, so a canvas it is drawn
 * on is tainted and the profile thumbnail (toDataURL) throws. Read through a same-origin blob
 * first; where the bytes cannot be fetched, the plain URL still shows the sprite.
 */
export async function loadImage(url: string): Promise<HTMLImageElement> {
  if (!url.startsWith('data:') && !url.startsWith('blob:')) {
    try {
      const response = await fetch(url);
      if (response.ok) return await decodeImage(URL.createObjectURL(await response.blob()));
    } catch { /* fall back to the URL itself */ }
  }
  return decodeImage(url);
}

/**
 * Resolves each stored path through `toUrl` (the asset protocol on desktop, the
 * IndexedDB store on Android) and decodes it. A slot that fails is dropped
 * rather than failing the whole set.
 */
export async function loadSpriteImages(paths: SpritePaths, toUrl: (path: string) => Promise<string>): Promise<SpriteImages> {
  const entries = await Promise.all(spriteSlots.map(async (slot) => {
    const path = paths[slot];
    if (!path) return [slot, undefined] as const;
    try { return [slot, await loadImage(await toUrl(path))] as const; }
    catch { return [slot, undefined] as const; }
  }));

  const images: SpriteImages = {};
  for (const [slot, image] of entries) if (image) images[slot] = image;
  return images;
}

/** Picks the best available image for a state, degrading towards idle. */
export function resolveSprite(images: SpriteImages, talking: boolean, blinking: boolean): HTMLImageElement | undefined {
  if (talking && blinking) return images.talkBlink ?? images.talk ?? images.blink ?? images.idle;
  if (talking) return images.talk ?? images.idle;
  if (blinking) return images.blink ?? images.idle;
  return images.idle;
}
