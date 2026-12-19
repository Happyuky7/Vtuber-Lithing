/**
 * The one place that knows every in-window key in use: the app's own keys (reset, center,
 * calibrate, Stream mode, hide interface, next calibration profile), the 3D expression keys,
 * the VRM animation keys, the outfit keys, the PNGTuber expression and accessory keys and the
 * OBS scene keys and the Hand Props keys (hold, drink). Each feature lists its keys here with `provideKeyUses`; every key-capture UI
 * asks `keyTakenBy` before it saves a key, so one press never fires two things.
 *
 * Keys saved before this check existed are never changed: two that already clash keep working
 * (both fire) and `newKeyClashes` reports them once so the app can warn.
 */

import type { Translate } from '../locales';

export interface KeyUse {
  /** Stable id of the thing the key triggers (`app:resetHotkey`, `outfit:<id>`…). */
  id: string;
  /** The key as the feature stores it (`R`, `F10`, `Ctrl+Shift+A`, `Space`). Empty = unassigned. */
  key: string;
  /** What the user sees: "Reset avatar", "Outfits: Casual"… */
  name: string;
  /** Uses in the same group may share a key on purpose (one key toggling several PNGTuber accessories). */
  shareGroup?: string;
}

export type KeyUseProvider = () => KeyUse[];

const providers = new Map<string, KeyUseProvider>();

/** Lists the keys of one feature (replacing what `source` listed before). Returns the removal. */
export function provideKeyUses(source: string, provider: KeyUseProvider): () => void {
  providers.set(source, provider);
  return () => { if (providers.get(source) === provider) providers.delete(source); };
}

/** Every assigned key the app knows right now. A provider that throws is skipped. */
export function allKeyUses(): KeyUse[] {
  const uses: KeyUse[] = [];
  for (const provider of providers.values()) {
    try { uses.push(...provider().filter((use) => use.key)); } catch { /* a feature mid-rebuild: its keys come back next time */ }
  }
  return uses;
}

const aliases: Record<string, string> = { control: 'ctrl', cmd: 'super', command: 'super', meta: 'super', os: 'super', option: 'alt', ' ': 'space', spacebar: 'space', esc: 'escape' };

/** Order- and case-insensitive form: `Shift+ctrl+a`, `Ctrl+Shift+A` and `ctrl+shift+A` are one key; ` ` is `Space`. */
export function canonicalKey(key: string): string {
  if (!key) return '';
  if (key === ' ' || key === '+') return key === ' ' ? 'space' : '+';
  const parts = key.split('+').map((part) => part.trim().toLowerCase()).filter(Boolean).map((part) => aliases[part] ?? part);
  if (key.endsWith('++')) parts.push('+');
  const last = parts.pop() ?? '';
  return [...new Set(parts)].sort().concat(last).join('+');
}

/**
 * Who already uses `key`, leaving out `selfId` (the thing being assigned keeps its own key) and,
 * with `shareGroup`, the uses of that group. Undefined when the key is free (or empty).
 */
export function findKeyOwner(uses: KeyUse[], key: string, selfId: string, shareGroup?: string): KeyUse | undefined {
  const wanted = canonicalKey(key);
  if (!wanted) return undefined;
  return uses.find((use) => use.id !== selfId && !(shareGroup && use.shareGroup === shareGroup) && canonicalKey(use.key) === wanted);
}

/** `findKeyOwner` over every key the app knows now. */
export function keyTakenBy(key: string, selfId: string, shareGroup?: string): KeyUse | undefined {
  return findKeyOwner(allKeyUses(), key, selfId, shareGroup);
}

export interface KeyClash { key: string; uses: KeyUse[] }

/** Keys used by two or more things (not counting uses that share a key on purpose). */
export function findKeyClashes(uses: KeyUse[]): KeyClash[] {
  const byKey = new Map<string, KeyUse[]>();
  for (const use of uses) {
    const key = canonicalKey(use.key);
    if (!key) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), use]);
  }
  const clashes: KeyClash[] = [];
  for (const list of byKey.values()) {
    // One entry per share group: three accessories on one key are a single (wanted) use.
    const distinct = list.filter((use, index) => !use.shareGroup || list.findIndex((other) => other.shareGroup === use.shareGroup) === index);
    if (distinct.length > 1) clashes.push({ key: distinct[0].key, uses: distinct });
  }
  return clashes;
}

const warned = new Set<string>();

/** Clashes not reported before in this session (so a warning shows once, not on every redraw). */
export function newKeyClashes(): KeyClash[] {
  return findKeyClashes(allKeyUses()).filter((clash) => {
    const signature = `${canonicalKey(clash.key)}|${clash.uses.map((use) => use.id).sort().join('|')}`;
    if (warned.has(signature)) return false;
    warned.add(signature);
    return true;
  });
}

/** "That key is already used by Reset avatar." */
export function keyTakenMessage(t: Translate, use: KeyUse): string {
  return t('keyUsedBy').replace('{name}', use.name);
}

/** "The key H does several things at once (Expressions: happy, Outfits: Casual)…" */
export function keyClashMessage(t: Translate, clash: KeyClash): string {
  return t('keyClashWarning').replace('{key}', clash.key).replace('{names}', clash.uses.map((use) => use.name).join(', '));
}

/** For tests: forgets every provider and every warning. */
export function resetKeyRegistry(): void {
  providers.clear();
  warned.clear();
}
