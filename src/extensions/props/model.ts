/**
 * Hand Props: the saved shape of a prop (a water bottle, a cup, a picture
 * card…) and the per-avatar holding settings. Pure data with no three.js, so
 * settings.ts can normalise imported profiles without loading the module.
 *
 * Every length is in metres of the avatar (props scale with it). A prop's
 * local frame: origin at the bottom centre, +Y up its axis, +Z the side that
 * faces the mouth when drinking; the label is centred on -Z, away from it.
 */
import { isHandGesture } from '../../app/hand-pose';
import type { BindableGesture, GestureBinding, GestureHand } from '../../app/settings';
import type { KeyUse } from '../../app/key-registry';

export type PropTemplate = 'bottle' | 'can' | 'cup' | 'mug' | 'glass' | 'boba' | 'card' | 'model';
export const PROP_TEMPLATES: readonly PropTemplate[] = ['bottle', 'can', 'cup', 'mug', 'glass', 'boba', 'card', 'model'];
export type PropHand = 'left' | 'right';

export interface PropDimensions {
  height: number;
  /** Body radius; at the base for tapered cups. */
  radius: number;
  /** Radius at the rim (cup, glass, boba). */
  topRadius: number;
  /** Bottle neck radius and height, shoulder height. */
  neckRadius: number;
  neckHeight: number;
  shoulderHeight: number;
  /** Bottle cap, cup lid. */
  capHeight: number;
}

export interface PropMaterial {
  color: string;
  /** 1 opaque; lower is see-through plastic or glass. */
  opacity: number;
  roughness: number;
  metalness: number;
}

export interface PropLabel {
  enabled: boolean;
  /** Image in the props asset store (see assets.ts); empty for a plain label. */
  imageId: string;
  /** `wrap` covers `arc` degrees around the body with a background; `decal` is a sticker sized to the image. */
  mode: 'wrap' | 'decal';
  background: string;
  transparentBackground: boolean;
  /** Degrees around the body (wrap mode). */
  arc: number;
  /** Label height and centre, as fractions of the prop height. */
  height: number;
  center: number;
  /** Turns the whole label around the prop axis, degrees (0 = facing away from the mouth). */
  turn: number;
  /** The image inside the label: scale (1 fits the label height), offset as fractions of the label, rotation in degrees. */
  imageScale: number;
  imageX: number;
  imageY: number;
  imageRotation: number;
}

export interface PropGrip {
  /** Where along the prop the hand closes, as a fraction of its height. */
  height: number;
  /** Extra offset in the palm frame, metres: x towards the fingertips, y towards the thumb, z out of the palm. */
  offset: [number, number, number];
  /** Extra rotation, degrees about the same axes. */
  rotation: [number, number, number];
  /** 0 relaxed fingers, 1 tight. */
  tightness: number;
}

export interface PropDefinition {
  id: string;
  name: string;
  template: PropTemplate;
  dimensions: PropDimensions;
  body: PropMaterial;
  /** Cap, lid, straw, handle, tab. */
  accent: string;
  liquid: { enabled: boolean; color: string; fill: number };
  label: PropLabel;
  /** Imported .glb in the asset store (template `model`). */
  modelId: string;
  /** Uniform scale over the dimensions (mostly for imported models). */
  scale: number;
  grip: PropGrip;
}

export type PropGestureMode = 'hold' | 'toggle';

export interface PropsSettings {
  items: PropDefinition[];
  /** The prop the hand holds. */
  activeId: string;
  hand: PropHand;
  /** Whether the hand holds the active prop now. */
  holding: boolean;
  toggleHotkey: string;
  drinkHotkey: string;
  /** Hand gesture that shows the prop: while held (`hold`) or each time it starts (`toggle`). */
  gesture?: GestureBinding;
  gestureMode: PropGestureMode;
  /** Drink when the tracked holding hand comes up to the mouth. */
  autoDrink: boolean;
  /** How close to the mouth counts, in the tracker's eye widths. */
  mouthDistance: number;
  /** Scale props to the avatar's hand (they are made for an adult hand). */
  fitToHand: boolean;
  /** Slight sway from the hand's movement. */
  sway: boolean;
  /** Seconds to refill an emptied drink; 0 keeps it empty until the editor resets it. */
  refillSeconds: number;
  /** How much each drink takes, as a fraction of a full drink per second of sipping. */
  sipRate: number;
  /** Nudges the estimated mouth position: up and forward, metres. */
  mouthOffset: [number, number];
}

const TEMPLATE_DEFAULTS: Record<PropTemplate, Omit<PropDefinition, 'id' | 'name' | 'template' | 'grip' | 'label' | 'modelId' | 'scale'> & { grip: Partial<PropGrip>; label: Partial<PropLabel> }> = {
  bottle: {
    dimensions: { height: 0.21, radius: 0.033, topRadius: 0.033, neckRadius: 0.0135, neckHeight: 0.018, shoulderHeight: 0.04, capHeight: 0.018 },
    body: { color: '#cfe9ff', opacity: 0.35, roughness: 0.12, metalness: 0 }, accent: '#2f7fd6',
    liquid: { enabled: true, color: '#9fd3ff', fill: 0.85 },
    grip: { height: 0.27 }, label: { arc: 360, height: 0.3, center: 0.55, background: '#2f7fd6' }
  },
  can: {
    dimensions: { height: 0.122, radius: 0.033, topRadius: 0.029, neckRadius: 0.029, neckHeight: 0, shoulderHeight: 0.012, capHeight: 0 },
    body: { color: '#d8dde4', opacity: 1, roughness: 0.32, metalness: 0.75 }, accent: '#b9c0c8',
    liquid: { enabled: false, color: '#c98b2c', fill: 0.9 },
    grip: { height: 0.45 }, label: { arc: 360, height: 0.78, center: 0.48, background: '#e2384d' }
  },
  cup: {
    dimensions: { height: 0.11, radius: 0.028, topRadius: 0.042, neckRadius: 0.02, neckHeight: 0, shoulderHeight: 0, capHeight: 0.012 },
    body: { color: '#f4efe6', opacity: 1, roughness: 0.75, metalness: 0 }, accent: '#3b2a20',
    liquid: { enabled: true, color: '#5a3520', fill: 0.85 },
    grip: { height: 0.3 }, label: { arc: 120, height: 0.4, center: 0.68, background: '#f4efe6', mode: 'decal', transparentBackground: true }
  },
  mug: {
    dimensions: { height: 0.095, radius: 0.04, topRadius: 0.04, neckRadius: 0.02, neckHeight: 0, shoulderHeight: 0, capHeight: 0 },
    body: { color: '#ffffff', opacity: 1, roughness: 0.4, metalness: 0 }, accent: '#ffffff',
    liquid: { enabled: true, color: '#6b3e22', fill: 0.85 },
    grip: { height: 0.5 }, label: { arc: 110, height: 0.55, center: 0.52, background: '#ffffff', mode: 'decal', transparentBackground: true }
  },
  glass: {
    dimensions: { height: 0.12, radius: 0.029, topRadius: 0.036, neckRadius: 0.02, neckHeight: 0, shoulderHeight: 0, capHeight: 0 },
    body: { color: '#e8f6ff', opacity: 0.25, roughness: 0.05, metalness: 0 }, accent: '#e8f6ff',
    liquid: { enabled: true, color: '#ff9b2e', fill: 0.7 },
    grip: { height: 0.4 }, label: { enabled: false, arc: 90, height: 0.35, center: 0.5, mode: 'decal', transparentBackground: true }
  },
  boba: {
    dimensions: { height: 0.15, radius: 0.034, topRadius: 0.045, neckRadius: 0.0055, neckHeight: 0.07, shoulderHeight: 0, capHeight: 0.008 },
    body: { color: '#f2f7ff', opacity: 0.3, roughness: 0.15, metalness: 0 }, accent: '#ff7eb6',
    liquid: { enabled: true, color: '#c99b74', fill: 0.85 },
    grip: { height: 0.32 }, label: { arc: 100, height: 0.32, center: 0.7, mode: 'decal', transparentBackground: true }
  },
  card: {
    dimensions: { height: 0.16, radius: 0.004, topRadius: 0.11, neckRadius: 0.02, neckHeight: 0, shoulderHeight: 0, capHeight: 0 },
    body: { color: '#ffffff', opacity: 1, roughness: 0.6, metalness: 0 }, accent: '#ffffff',
    liquid: { enabled: false, color: '#ffffff', fill: 0 },
    grip: { height: 0.12 }, label: { arc: 360, height: 1, center: 0.5, background: '#ffffff' }
  },
  model: {
    dimensions: { height: 0.2, radius: 0.03, topRadius: 0.03, neckRadius: 0.02, neckHeight: 0, shoulderHeight: 0, capHeight: 0 },
    body: { color: '#ffffff', opacity: 1, roughness: 0.5, metalness: 0 }, accent: '#ffffff',
    liquid: { enabled: false, color: '#ffffff', fill: 0 },
    grip: { height: 0.4 }, label: { enabled: false }
  }
};

const defaultLabel: PropLabel = {
  enabled: true, imageId: '', mode: 'wrap', background: '#ffffff', transparentBackground: false,
  arc: 360, height: 0.3, center: 0.45, turn: 0, imageScale: 0.8, imageX: 0, imageY: 0, imageRotation: 0
};

export const defaultPropsSettings: PropsSettings = {
  items: [], activeId: '', hand: 'right', holding: false, toggleHotkey: 'B', drinkHotkey: 'N', gestureMode: 'hold',
  autoDrink: true, mouthDistance: 1.7, fitToHand: true, sway: true, refillSeconds: 6, sipRate: 0.12, mouthOffset: [0, 0]
};

/** Tilt (degrees) a template is drunk at, at the end of a sip; 0 when it is not a drink. */
export function drinkTilt(template: PropTemplate): number {
  switch (template) {
    case 'bottle': return 105;
    case 'can': return 85;
    case 'cup': case 'mug': case 'glass': return 72;
    case 'boba': return 12;
    case 'model': return 60;
    default: return 0;
  }
}

export function createProp(template: PropTemplate, name: string): PropDefinition {
  const base = TEMPLATE_DEFAULTS[template];
  return {
    id: crypto.randomUUID(), name, template,
    dimensions: { ...base.dimensions }, body: { ...base.body }, accent: base.accent, liquid: { ...base.liquid },
    label: { ...defaultLabel, ...base.label }, modelId: '', scale: 1,
    grip: { height: 0.4, offset: [0, 0, 0], rotation: [0, 0, 0], tightness: 0.7, ...base.grip }
  };
}

/** Puts a template's shape and look back, keeping the name, label image and grip. */
export function resetPropShape(prop: PropDefinition, template: PropTemplate): PropDefinition {
  const fresh = createProp(template, prop.name);
  return { ...fresh, id: prop.id, label: { ...fresh.label, imageId: prop.label.imageId, enabled: prop.label.imageId ? true : fresh.label.enabled }, modelId: prop.modelId, grip: { ...prop.grip, height: fresh.grip.height } };
}

/** Asset ids (images, models) a settings object refers to. */
export function referencedAssets(settings: Partial<PropsSettings> | undefined): Set<string> {
  const ids = new Set<string>();
  for (const item of Array.isArray(settings?.items) ? settings.items : []) {
    if (item?.label?.imageId) ids.add(item.label.imageId);
    if (item?.modelId) ids.add(item.modelId);
  }
  return ids;
}

/**
 * Fills in defaults and drops anything malformed, so an imported or hand
 * edited profile cannot break the module.
 */
export function normalizeProps(value: unknown): PropsSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return structuredClone(defaultPropsSettings);
  const stored = value as Partial<PropsSettings>;
  const items = (Array.isArray(stored.items) ? stored.items : []).map(normalizeProp).filter((item): item is PropDefinition => Boolean(item)).slice(0, 64);
  const gesture = normalizeGesture(stored.gesture);
  return {
    items,
    activeId: items.some((item) => item.id === stored.activeId) ? stored.activeId! : items[0]?.id ?? '',
    hand: stored.hand === 'left' ? 'left' : 'right',
    holding: stored.holding === true && items.length > 0,
    toggleHotkey: hotkey(stored.toggleHotkey, defaultPropsSettings.toggleHotkey),
    drinkHotkey: hotkey(stored.drinkHotkey, defaultPropsSettings.drinkHotkey),
    ...(gesture ? { gesture } : {}),
    gestureMode: stored.gestureMode === 'toggle' ? 'toggle' : 'hold',
    autoDrink: stored.autoDrink !== false,
    mouthDistance: num(stored.mouthDistance, 0.6, 4, defaultPropsSettings.mouthDistance),
    fitToHand: stored.fitToHand !== false,
    sway: stored.sway !== false,
    refillSeconds: num(stored.refillSeconds, 0, 120, defaultPropsSettings.refillSeconds),
    sipRate: num(stored.sipRate, 0.01, 1, defaultPropsSettings.sipRate),
    mouthOffset: [num(stored.mouthOffset?.[0], -0.1, 0.1, 0), num(stored.mouthOffset?.[1], -0.1, 0.1, 0)]
  };
}

function normalizeProp(value: unknown): PropDefinition | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const stored = value as Partial<PropDefinition>;
  const template = (PROP_TEMPLATES as readonly unknown[]).includes(stored.template) ? stored.template! : undefined;
  if (!template || typeof stored.id !== 'string' || !stored.id) return undefined;
  const base = createProp(template, '');
  const dimensions = { ...base.dimensions };
  for (const key of Object.keys(dimensions) as (keyof PropDimensions)[]) dimensions[key] = num(stored.dimensions?.[key], 0, 2, base.dimensions[key]);
  const label = { ...base.label };
  const storedLabel = (stored.label ?? {}) as Partial<PropLabel>;
  label.enabled = typeof storedLabel.enabled === 'boolean' ? storedLabel.enabled : base.label.enabled;
  label.imageId = assetId(storedLabel.imageId);
  label.mode = storedLabel.mode === 'decal' ? 'decal' : storedLabel.mode === 'wrap' ? 'wrap' : base.label.mode;
  label.background = color(storedLabel.background, base.label.background);
  label.transparentBackground = typeof storedLabel.transparentBackground === 'boolean' ? storedLabel.transparentBackground : base.label.transparentBackground;
  label.arc = num(storedLabel.arc, 10, 360, base.label.arc);
  label.height = num(storedLabel.height, 0.02, 1, base.label.height);
  label.center = num(storedLabel.center, 0, 1, base.label.center);
  label.turn = num(storedLabel.turn, -180, 180, 0);
  label.imageScale = num(storedLabel.imageScale, 0.05, 4, base.label.imageScale);
  label.imageX = num(storedLabel.imageX, -1, 1, 0);
  label.imageY = num(storedLabel.imageY, -1, 1, 0);
  label.imageRotation = num(storedLabel.imageRotation, -180, 180, 0);
  const grip = stored.grip ?? {} as Partial<PropGrip>;
  return {
    id: stored.id.slice(0, 64),
    name: typeof stored.name === 'string' && stored.name.trim() ? stored.name.trim().slice(0, 40) : template,
    template, dimensions,
    body: {
      color: color(stored.body?.color, base.body.color),
      opacity: num(stored.body?.opacity, 0.05, 1, base.body.opacity),
      roughness: num(stored.body?.roughness, 0, 1, base.body.roughness),
      metalness: num(stored.body?.metalness, 0, 1, base.body.metalness)
    },
    accent: color(stored.accent, base.accent),
    liquid: { enabled: typeof stored.liquid?.enabled === 'boolean' ? stored.liquid.enabled : base.liquid.enabled, color: color(stored.liquid?.color, base.liquid.color), fill: num(stored.liquid?.fill, 0, 1, base.liquid.fill) },
    label,
    modelId: assetId(stored.modelId),
    scale: num(stored.scale, 0.05, 20, 1),
    grip: {
      height: num(grip.height, 0, 1, base.grip.height),
      offset: [0, 1, 2].map((axis) => num(grip.offset?.[axis], -0.3, 0.3, 0)) as [number, number, number],
      rotation: [0, 1, 2].map((axis) => num(grip.rotation?.[axis], -180, 180, 0)) as [number, number, number],
      tightness: num(grip.tightness, 0, 1, base.grip.tightness)
    }
  };
}

function normalizeGesture(value: unknown): GestureBinding | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { gesture, hand, rightGesture } = value as Record<string, unknown>;
  if (!isHandGesture(gesture)) return undefined;
  const side: GestureHand = hand === 'left' || hand === 'right' || hand === 'both' ? hand : 'any';
  return side === 'both' && isHandGesture(rightGesture) ? { gesture, hand: side, rightGesture: rightGesture as BindableGesture } : { gesture, hand: side };
}

function num(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}
function color(value: unknown, fallback: string): string { return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback; }
function hotkey(value: unknown, fallback: string): string { return typeof value === 'string' && value.length <= 24 ? value : fallback; }
function assetId(value: unknown): string { return typeof value === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(value) ? value : ''; }

/** The module's own keys (hold / put away, drink) for the shared key check (key-registry.ts). */
export function propsKeyUses(settings: Pick<PropsSettings, 'toggleHotkey' | 'drinkHotkey'>, names: { module: string; hold: string; drink: string }): KeyUse[] {
  return [
    { id: 'props:toggleHotkey', key: settings.toggleHotkey, name: `${names.module}: ${names.hold}` },
    { id: 'props:drinkHotkey', key: settings.drinkHotkey, name: `${names.module}: ${names.drink}` }
  ].filter((use) => use.key);
}
