/**
 * Outfit sets (experimental, 1.2.0): named sets of avatar parts to show or hide, saved with the
 * avatar profile (AppSettings.outfits) and switched with a click or an in-window key.
 *
 * A part is a mesh primitive of the VRM (`mesh:` ids) or a toggle-like shape key that no
 * expression drives (`shape:` ids); see outfit-parts.ts. Kept free of three.js and the DOM so
 * settings.ts can import it and its rules can be tested on their own.
 *
 * Saved format (per avatar):
 *   { sets: [{ id, name, key, hidden: ['mesh:Cap/Hood#0', …], shapes: ['shape:Body/Glasses_off', …] }], active: '<set id>' | '' }
 * An avatar without sets, or with none active, is drawn exactly as before.
 */

export interface OutfitSet {
  id: string;
  /** Shown on its button; may be empty (the button then says "Outfit N"). */
  name: string;
  /** In-window key (as normalized by `normalizeOutfitKey`); empty when unassigned. */
  key: string;
  /** `mesh:` part ids this outfit hides. Parts not listed stay visible, so parts a newer export adds show up. */
  hidden: string[];
  /** `shape:` part ids this outfit turns on (weight 1). The others keep the weight the model was authored with. */
  shapes: string[];
}

export interface OutfitSettings {
  sets: OutfitSet[];
  /** Id of the outfit being worn; '' for the avatar as authored. */
  active: string;
}

export const MAX_OUTFITS = 24;
export const MAX_OUTFIT_PARTS = 512;
export const MAX_OUTFIT_NAME = 32;
const MAX_PART_ID = 240;

export function defaultOutfits(): OutfitSettings {
  return { sets: [], active: '' };
}

/** Same rule as the expression keys: one character upper-cased, Space spelled out, named keys as they are. */
export function normalizeOutfitKey(key: string): string {
  return key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key;
}

function partIds(value: unknown, prefix: 'mesh:' | 'shape:'): string[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  for (const item of value) {
    if (typeof item === 'string' && item.startsWith(prefix) && item.length <= MAX_PART_ID) ids.add(item);
    if (ids.size >= MAX_OUTFIT_PARTS) break;
  }
  return [...ids];
}

/**
 * Validates saved or imported outfits: anything malformed is dropped, names are trimmed and cut,
 * ids are unique, a key belongs to one outfit only and `active` points to an existing outfit.
 * Unknown part ids are kept: the same avatar file (or a newer export of it) may have them.
 */
export function normalizeOutfits(value: unknown): OutfitSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaultOutfits();
  const stored = value as { sets?: unknown; active?: unknown };
  const sets: OutfitSet[] = [];
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const item of Array.isArray(stored.sets) ? stored.sets : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Partial<Record<keyof OutfitSet, unknown>>;
    let id = typeof entry.id === 'string' && entry.id && entry.id.length <= 64 ? entry.id : newOutfitId();
    while (ids.has(id)) id = newOutfitId();
    ids.add(id);
    let key = typeof entry.key === 'string' && entry.key.length <= 24 ? normalizeOutfitKey(entry.key) : '';
    if (key && keys.has(key)) key = '';
    if (key) keys.add(key);
    sets.push({
      id,
      name: typeof entry.name === 'string' ? entry.name.trim().slice(0, MAX_OUTFIT_NAME) : '',
      key,
      hidden: partIds(entry.hidden, 'mesh:'),
      shapes: partIds(entry.shapes, 'shape:')
    });
    if (sets.length >= MAX_OUTFITS) break;
  }
  const active = typeof stored.active === 'string' && ids.has(stored.active) ? stored.active : '';
  return { sets, active };
}

export function newOutfitId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `outfit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A new outfit that starts from what is on screen now (the active outfit's parts, or everything visible). */
export function newOutfit(outfits: OutfitSettings, name: string): OutfitSet {
  const current = outfits.sets.find((set) => set.id === outfits.active);
  return { id: newOutfitId(), name: name.trim().slice(0, MAX_OUTFIT_NAME), key: '', hidden: [...(current?.hidden ?? [])], shapes: [...(current?.shapes ?? [])] };
}

/** The outfit a key press switches, or undefined. */
export function outfitForKey(outfits: OutfitSettings, key: string): OutfitSet | undefined {
  const pressed = normalizeOutfitKey(key);
  return pressed ? outfits.sets.find((set) => set.key && set.key === pressed) : undefined;
}

/** Pressing or clicking the outfit being worn goes back to the avatar as authored. */
export function toggledActive(outfits: OutfitSettings, id: string): string {
  return outfits.active === id || !outfits.sets.some((set) => set.id === id) ? '' : id;
}

/** Why a key cannot be given to `outfitId`: reserved by the app or an expression, or another outfit's. */
export function outfitKeyConflict(outfits: OutfitSettings, outfitId: string, key: string, reserved: string[]): 'reserved' | 'taken' | undefined {
  const wanted = normalizeOutfitKey(key);
  if (!wanted) return undefined;
  if (reserved.filter(Boolean).map(normalizeOutfitKey).includes(wanted)) return 'reserved';
  if (outfits.sets.some((set) => set.id !== outfitId && set.key === wanted)) return 'taken';
  return undefined;
}

/** What the avatar should show: the parts to hide and the shapes to turn on (both empty without an active outfit). */
export function outfitState(outfits: OutfitSettings): { hidden: Set<string>; shapes: Set<string> } {
  const set = outfits.sets.find((item) => item.id === outfits.active);
  return { hidden: new Set(set?.hidden ?? []), shapes: new Set(set?.shapes ?? []) };
}

/** `mesh:<node>/<material>#<n>`: n tells apart primitives with the same node and material names. */
export function meshPartId(node: string, material: string, occurrence: number): string {
  return `mesh:${node.slice(0, 100)}/${material.slice(0, 100)}#${occurrence}`;
}

export function shapePartId(node: string, shape: string): string {
  return `shape:${node.slice(0, 100)}/${shape.slice(0, 120)}`;
}

/**
 * A shape key that looks like it shows or hides something (glasses off, hide hat, jacket on…).
 * Facial shapes (blinks, visemes, ARKit / Perfect Sync names) never qualify.
 */
export function isToggleShapeName(name: string): boolean {
  if (!name) return false;
  if (/^(fcl_|vrc\.|v_|eye|mouth|brow|cheek|jaw|tongue|nose|blink|look)/i.test(name)) return false;
  return /hide|show|toggle|(^|[^a-z])(off|on)([^a-z]|$)|visible|invisible|glasses|megane|hat|cap($|[^a-z])|hood|jacket|coat|mask|helmet|ribbon|earring|accessor|(^|[^a-z])acc([^a-z]|$)|眼鏡|メガネ|めがね|帽子|非表示|表示|消し|衣装|上着|フード/i.test(name);
}

/** "Hair.baked_1" → "Hair"; the readable part of a glTF node or material name. */
export function readablePartName(name: string): string {
  const cleaned = name.replace(/\.(baked|001|002|003)$/i, '').replace(/(\.baked|baked)(_\d+)?$/i, '').replace(/_\d+$/, '').replace(/[_]+/g, ' ').trim();
  return cleaned || name;
}

/** The label of a mesh part: the node name, plus the material when the node has more than one primitive. */
export function meshPartLabel(node: string, material: string, sharedNode: boolean): string {
  const nodeName = readablePartName(node) || 'Mesh';
  const materialName = readablePartName(material);
  return sharedNode && materialName && materialName !== nodeName ? `${nodeName} · ${materialName}` : nodeName;
}

/** An outfit by id, or else by its name (trimmed, case-insensitive): how extensions pick one (SDK 1.2.0). */
export function findOutfit<T extends { id: string; name: string }>(outfits: readonly T[], idOrName: string): T | undefined {
  const byId = outfits.find((outfit) => outfit.id === idOrName);
  if (byId) return byId;
  const wanted = idOrName.trim().toLowerCase();
  return wanted ? outfits.find((outfit) => outfit.name.trim().toLowerCase() === wanted) : undefined;
}
