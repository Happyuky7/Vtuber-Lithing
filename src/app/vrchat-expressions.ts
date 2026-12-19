/**
 * VRChat (OSC), experimental: the app's expressions (happy, angry, surprised, the
 * ones on hotkeys...) sent to parameters the worn avatar really has, such as its
 * expression-menu toggles or int/float parameters, for avatars without face tracking.
 *
 * The parameters come from the avatar's OSC config, which the Rust side already
 * reads for face tracking (vrchat_osc.rs, `vrchat_osc_avatar_parameters`); the
 * mappings are kept per VRChat avatar id. Pure logic only: what to send for a set
 * of expression levels, and which of those values changed since the last packet.
 */

export type VrchatParameterKind = 'bool' | 'int' | 'float';
export interface VrchatAvatarParameter { name: string; kind: VrchatParameterKind }
/** The worn VRChat avatar and its own input parameters (face tracking ones left out). */
export interface VrchatAvatarParameters { id: string; name: string; parameters: VrchatAvatarParameter[] }

/** One app expression driving one avatar parameter. */
export interface VrchatExpressionBinding {
  /** The app's expression (as on the avatar's expression buttons). */
  expression: string;
  /** The avatar parameter's name, as its OSC config gives it. */
  parameter: string;
  /** The parameter's type when it was picked; the Rust side sends the type the config declares. */
  kind: VrchatParameterKind;
  /** Int: the number sent while the expression shows. Float: the value at full strength (scaled by it). Bool: always on (true). */
  on: number;
  /** Int: the number sent when the expression ends. Float: the value at rest. Bool: always off (false). */
  off: number;
}

/** By VRChat avatar id (`avtr_...`). */
export type VrchatExpressionMappings = Record<string, VrchatExpressionBinding[]>;

/** Bindings kept per avatar, and avatars kept. */
export const MAX_VRCHAT_BINDINGS = 32;
const MAX_AVATARS = 64;
/** From this level a bool or int mapping counts as on (an expression fading in or out). */
export const VRCHAT_ON_LEVEL = 0.5;
/** Once on, it stays on down to this level: an expression hovering at 0.5 (a smile) does not flicker a menu toggle. */
export const VRCHAT_OFF_LEVEL = 0.35;
/** Smaller float changes are not worth a packet (as the face tracking sends). */
const EPSILON = 0.004;
/** Everything mapped is sent again this often, so VRChat catches up after an avatar reset. */
const REFRESH_MS = 2000;
const AVATAR_ID = /^avtr_[A-Za-z0-9_-]{1,74}$/;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const isKind = (value: unknown): value is VrchatParameterKind => value === 'bool' || value === 'int' || value === 'float';

/** Keeps a value in the range of its kind: ints 0..255, floats -1..1 (VRChat's ranges). */
export function clampParameterValue(kind: VrchatParameterKind, value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (kind === 'int') return clamp(Math.round(value), 0, 255);
  if (kind === 'float') return clamp(Math.round(value * 1000) / 1000, -1, 1);
  return value >= 0.5 ? 1 : 0;
}

/** A new binding for `parameter`: on is true, 1 or full strength, off is false, 0 or 0. */
export function defaultBinding(expression: string, parameter: VrchatAvatarParameter): VrchatExpressionBinding {
  return { expression, parameter: parameter.name, kind: parameter.kind, on: 1, off: 0 };
}

function normalizeBinding(raw: unknown): VrchatExpressionBinding | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Partial<Record<keyof VrchatExpressionBinding, unknown>>;
  if (typeof value.expression !== 'string' || !value.expression || value.expression.length > 128) return undefined;
  if (typeof value.parameter !== 'string' || !value.parameter || value.parameter.length > 128) return undefined;
  if (!isKind(value.kind)) return undefined;
  const kind = value.kind;
  const number = (input: unknown, fallback: number) => clampParameterValue(kind, typeof input === 'number' ? input : fallback);
  return { expression: value.expression, parameter: value.parameter, kind, on: kind === 'bool' ? 1 : number(value.on, 1), off: kind === 'bool' ? 0 : number(value.off, 0) };
}

/** Stored mappings as they can be trusted: valid avatar ids, valid bindings, within the limits. */
export function normalizeVrchatExpressionMappings(raw: unknown): VrchatExpressionMappings {
  const mappings: VrchatExpressionMappings = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return mappings;
  let avatars = 0;
  for (const [id, list] of Object.entries(raw as Record<string, unknown>)) {
    if (avatars >= MAX_AVATARS) break;
    if (!AVATAR_ID.test(id) || !Array.isArray(list)) continue;
    const bindings = list.map(normalizeBinding).filter((binding): binding is VrchatExpressionBinding => Boolean(binding)).slice(0, MAX_VRCHAT_BINDINGS);
    if (!bindings.length) continue;
    mappings[id] = bindings;
    avatars++;
  }
  return mappings;
}

/**
 * What the VRChat status adds while sending: a warning when the worn avatar has no face
 * tracking parameters (nothing on it moves), or, when the app's expressions are mapped to its
 * own parameters, a softer "expressions only" line instead (those mappings do move it).
 */
export type VrchatOscNotice = 'none' | 'no-face-tracking' | 'expressions-only';
export function vrchatOscNotice(sending: boolean, avatar: { name: string; faceTracking: boolean; id?: string } | undefined, mappings: VrchatExpressionMappings): VrchatOscNotice {
  if (!sending || !avatar?.name || avatar.faceTracking !== false) return 'none';
  return avatar.id && mappings[avatar.id]?.length ? 'expressions-only' : 'no-face-tracking';
}

/** What one binding sends for an expression shown at `level` (0..1); `wasOn`: a bool or int sent on last time (stays on down to VRCHAT_OFF_LEVEL). */
export function bindingValue(binding: VrchatExpressionBinding, level: number, wasOn = false): number {
  const strength = Number.isFinite(level) ? clamp(level, 0, 1) : 0;
  const on = strength >= (wasOn ? VRCHAT_OFF_LEVEL : VRCHAT_ON_LEVEL);
  switch (binding.kind) {
    case 'bool': return on ? 1 : 0;
    case 'int': return on ? binding.on : binding.off;
    case 'float': return clampParameterValue('float', binding.off + (binding.on - binding.off) * strength);
  }
}

/** A parameter's value now and the value it rests at. */
export interface ParameterTarget { value: number; off: number }

/**
 * One value per mapped parameter for the current expression levels. When several
 * expressions share a parameter (an int "Face" with happy → 1 and angry → 2), the
 * strongest expression decides (the first listed on a tie); none showing gives the
 * first binding's off value.
 */
export function parameterTargets(bindings: readonly VrchatExpressionBinding[], levelOf: (expression: string) => number, out = new Map<string, ParameterTarget>(), sentValue?: (parameter: string) => number | undefined): Map<string, ParameterTarget> {
  out.clear();
  const strongest = new Map<string, number>();
  for (const binding of bindings) {
    const raw = levelOf(binding.expression);
    const level = Number.isFinite(raw) ? clamp(raw, 0, 1) : 0;
    const best = strongest.get(binding.parameter);
    if (best !== undefined && level <= best) continue;
    strongest.set(binding.parameter, level);
    const first = out.get(binding.parameter);
    // A bool or int this binding turned on last time keeps it on down to VRCHAT_OFF_LEVEL.
    const wasOn = binding.kind !== 'float' && sentValue !== undefined && sentValue(binding.parameter) === (binding.kind === 'bool' ? 1 : binding.on);
    out.set(binding.parameter, { value: bindingValue(binding, level, wasOn), off: first?.off ?? (binding.kind === 'bool' ? 0 : binding.off) });
  }
  return out;
}

/**
 * Remembers what was sent, so only changes go out (and everything again every
 * couple of seconds), and a parameter no longer mapped gets its off value once.
 */
export class ParameterSendFilter {
  private readonly sent = new Map<string, ParameterTarget>();
  private lastRefresh = -Infinity;

  /** The `[name, value]` pairs worth sending now. */
  changes(targets: ReadonlyMap<string, ParameterTarget>, now: number): Array<[string, number]> {
    const refresh = now - this.lastRefresh > REFRESH_MS;
    if (refresh) this.lastRefresh = now;
    const batch: Array<[string, number]> = [];
    for (const [name, previous] of this.sent) {
      if (targets.has(name)) continue;
      this.sent.delete(name);
      if (previous.value !== previous.off) batch.push([name, previous.off]);
    }
    for (const [name, target] of targets) {
      const previous = this.sent.get(name);
      // A parameter at rest is left alone until an expression first moves it (a menu toggle the user set stays as it is).
      const changed = previous ? target.value !== previous.value && (Math.abs(target.value - previous.value) >= EPSILON || target.value === target.off) : target.value !== target.off;
      // Resting parameters are not repeated either; ones held by an expression are, every refresh.
      const repeat = refresh && target.value !== target.off && previous !== undefined;
      this.sent.set(name, { value: changed || repeat || !previous ? target.value : previous.value, off: target.off });
      if (changed || repeat) batch.push([name, target.value]);
    }
    return batch;
  }

  /** The value last sent for a parameter (undefined: none since the last reset). */
  sentValue(name: string): number | undefined {
    return this.sent.get(name)?.value;
  }

  /** The off value of everything left on, then forgets it all (OSC switched off). */
  release(): Array<[string, number]> {
    const batch: Array<[string, number]> = [];
    for (const [name, previous] of this.sent) if (previous.value !== previous.off) batch.push([name, previous.off]);
    this.sent.clear();
    return batch;
  }

  /** Forgets what was sent (another avatar, a new connection). */
  reset(): void {
    this.sent.clear();
    this.lastRefresh = -Infinity;
  }
}
