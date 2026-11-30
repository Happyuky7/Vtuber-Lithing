import { defaultPngTuberOptions, type PngTuberOptions } from './pngtuber-stage';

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

export interface PngTuberConfig {
  paths: SpritePaths;
  options: PngTuberOptions;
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

export function loadConfig(configId: string): PngTuberConfig {
  try {
    const stored = JSON.parse(localStorage.getItem(configPrefix + configId) ?? '{}') as Partial<PngTuberConfig>;
    const paths = spriteSlots.reduce<SpritePaths>((result, slot) => {
      const value = stored.paths?.[slot];
      if (typeof value === 'string' && value) result[slot] = value;
      return result;
    }, {});
    return { paths, options: { ...defaultPngTuberOptions, ...stored.options } };
  } catch {
    return { paths: {}, options: { ...defaultPngTuberOptions } };
  }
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
async function loadImage(url: string): Promise<HTMLImageElement> {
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
