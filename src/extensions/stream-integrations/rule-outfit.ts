/**
 * A Stream Integrations rule can wear one of the current 3D avatar's outfits (experimental, 1.2.0):
 * for a number of seconds and then go back to what was worn before, or until something else
 * changes it. Pure rules, kept apart from the panel so they can be tested on their own.
 */

/** A rule's outfit: by id, with its name kept for the log and as a fallback when the id is not found. */
export interface RuleOutfit {
  id: string;
  name: string;
  /** How long it stays on, 1–3600 s; 0 keeps it on until something else changes the outfit. */
  seconds: number;
}

/** The fields of an outfit (app/outfit-sets.ts) a rule needs. */
export interface OutfitChoice {
  id: string;
  name: string;
}

export const maxOutfitSeconds = 3600;
/** Seconds a newly chosen outfit stays on; the streamer can change it, 0 meaning "until changed". */
export const defaultOutfitSeconds = 30;

/** Whole seconds between 0 and `maxOutfitSeconds`; anything else counts as 0 ("until changed"). */
export function outfitSeconds(value: unknown): number {
  const seconds = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(maxOutfitSeconds, Math.round(seconds)) : 0;
}

/** A rule's saved outfit choice, or undefined when there is none or it is damaged. Missing on rules saved before 1.2.0. */
export function ruleOutfit(rule: { avatarOutfit?: unknown }): RuleOutfit | undefined {
  const value = rule.avatarOutfit;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { id, name, seconds } = value as Partial<Record<keyof RuleOutfit, unknown>>;
  const cleanId = typeof id === 'string' ? id.trim().slice(0, 64) : '';
  const cleanName = typeof name === 'string' ? name.trim().slice(0, 64) : '';
  return cleanId || cleanName ? { id: cleanId, name: cleanName, seconds: outfitSeconds(seconds) } : undefined;
}

/**
 * Finds a rule's outfit among the current avatar's outfits: by id first (survives renames), then by
 * name (case-insensitive; survives the outfit being made again or the rule being edited by hand).
 */
export function findRuleOutfit<T extends OutfitChoice>(choice: Pick<RuleOutfit, 'id' | 'name'> | undefined, outfits: readonly T[]): T | undefined {
  if (!choice) return undefined;
  const byId = choice.id ? outfits.find((outfit) => outfit.id === choice.id) : undefined;
  if (byId) return byId;
  const wanted = choice.name.trim().toLowerCase();
  return wanted ? outfits.find((outfit) => outfit.name.trim().toLowerCase() === wanted) : undefined;
}

/** A timed outfit waiting to be taken off: at `until` (ms), `returnTo` is put back if `wearing` is still on. */
export interface TimedOutfit {
  /** Outfit id worn before the first timed rule; '' for the avatar as authored. */
  returnTo: string;
  wearing: string;
  until: number;
}

/**
 * A rule just wore `target` (the outfit on before was `current`). Returns the pending return, or
 * undefined for "until changed" (which also cancels an earlier timed outfit: the new one stays).
 * Timed rules in a row keep the first return point, so the avatar goes back to what the streamer
 * wore, not to the previous reaction's outfit; the last rule's time counts.
 */
export function startTimedOutfit(pending: TimedOutfit | undefined, current: string, target: string, seconds: number, now: number): TimedOutfit | undefined {
  if (seconds <= 0) return undefined;
  const returnTo = pending && pending.wearing === current ? pending.returnTo : current;
  return { returnTo, wearing: target, until: now + seconds * 1000 };
}

/**
 * The outfit to put back once a timed outfit is due, or undefined: not due yet, or something else
 * (the streamer, a key, an extension, another avatar) changed the outfit meanwhile and wins.
 */
export function timedOutfitReturn(pending: TimedOutfit | undefined, current: string, now: number): string | undefined {
  if (!pending || now < pending.until || current !== pending.wearing || current === pending.returnTo) return undefined;
  return pending.returnTo;
}
